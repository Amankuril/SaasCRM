import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { callFinished } from '../rmdialer/rm.ingest.js';
import { RmCall, RmEmployee, RmIntegration, RmRecording, type RmCallDoc } from '../rmdialer/rm.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { CallingAccount, readCredentials } from './account.model.js';
import { FINAL_STATES, PROVIDERS, activeProvider, type CallUpdate, type CallbackStep, type CallingProviderKey, type StartCallInput } from './provider/index.js';

/** The business's account with the company calls go through now, or null when its keys are missing. */
export async function activeAccount(workspaceId: Types.ObjectId) {
  const provider = activeProvider();
  const account = await CallingAccount.findOne({ workspaceId, provider: provider.key });
  return account ? { provider, account, credentials: readCredentials(account) } : null;
}

const callbackUrl = (provider: string, callId: string, token: string) => (step: CallbackStep) => `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/webhooks/calling/${provider}/${callId}/${step}?s=${token}`;

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function withinHours(hours: { enabled?: boolean | null; start?: string | null; end?: string | null } | null | undefined, timeZone: string, now = new Date()): boolean {
  if (!(hours?.enabled ?? true)) return true;
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number) as [number, number];
  const at = h * 60 + m;
  return at >= minutes(hours?.start ?? '09:00') && at < minutes(hours?.end ?? '21:00');
}

/** Rings the staff member, then the customer. Consent, do-not-call and calling hours are checked first. */
export async function startCall(workspace: WorkspaceDoc, user: { _id: Types.ObjectId; name: string }, contact: ContactDoc | null, phoneE164: string): Promise<RmCallDoc> {
  const workspaceId = workspace._id;
  const active = await activeAccount(workspaceId);
  if (!active) throw conflict('CALLING_NOT_SET_UP', `Add your ${activeProvider().label} keys in Calling → Settings first.`);
  const [integration, employee] = await Promise.all([RmIntegration.findOne({ workspaceId }), RmEmployee.findOne({ workspaceId, userId: user._id, active: true })]);
  if (!employee?.mobile) throw conflict('CALLER_PHONE_MISSING', 'Add your own phone number first. We ring you, then connect the customer.');

  const rules = integration?.voice;
  const rm = contact?.rm;
  if (rm?.dnd) throw conflict('CALL_DND', 'This person is marked "Do not call".');
  if (rm?.callConsent === 'refused') throw conflict('CALL_NO_CONSENT', 'This person said no to calls.');
  if (rules?.requireConsent && rm?.callConsent !== 'granted') throw conflict('CALL_NO_CONSENT', 'Your rules only allow calls to people who agreed to be called. Mark their consent on the lead first.');
  if (!withinHours(rules?.hours, workspace.timezone)) throw conflict('CALL_OUTSIDE_HOURS', `Calls are only allowed between ${rules?.hours?.start ?? '09:00'} and ${rules?.hours?.end ?? '21:00'}.`);
  const busy = await RmCall.exists({ workspaceId, 'employee.id': employee.rmUserId, 'voice.state': { $in: ['ringing', 'in_progress'] }, callAt: { $gt: new Date(Date.now() - 2 * 60_000) } });
  if (busy) throw conflict('CALL_IN_PROGRESS', 'You already have a call ringing. Wait for it to finish.');

  const record = !!rules?.record && rm?.recordingConsent !== 'refused';
  const id = new Types.ObjectId();
  const token = randomBytes(18).toString('base64url');
  const call = await RmCall.create({
    _id: id,
    workspaceId,
    rmCallId: `zc-${id}`,
    contactId: contact?._id ?? null,
    phoneE164,
    contactName: contact?.name ?? contact?.profileName ?? null,
    callType: 'outgoing',
    callAt: new Date(),
    employee: { id: employee.rmUserId, name: employee.name || user.name },
    channel: active.provider.key,
    via: 'click_to_call',
    leadStatus: rm?.status ?? null,
    voice: { provider: active.provider.key, state: 'ringing', token, agentPhone: employee.mobile, callerId: active.credentials.callerId ?? '', record, announcementText: record ? (rules?.announcementText ?? null) : null },
  });
  try {
    const { providerCallId } = await active.provider.startCall(active.credentials, { ...inputOf(call), announcementAudioUrl: rules?.announcementAudioUrl || null });
    call.voice!.providerCallId = providerCallId;
    // A callback may already have moved the state on: only the id is written.
    await RmCall.updateOne({ _id: id, workspaceId }, { $set: { 'voice.providerCallId': providerCallId } });
  } catch (err) {
    await RmCall.updateOne({ _id: id, workspaceId }, { $set: { 'voice.state': 'failed', 'voice.error': (err as Error).message.slice(0, 300) } });
    throw err;
  }
  return call;
}

function inputOf(call: RmCallDoc): StartCallInput & { callerId: string } {
  const v = call.voice!;
  return {
    agentPhone: v.agentPhone,
    customerPhone: call.phoneE164!,
    record: v.record,
    announcementText: v.announcementText ?? null,
    announcementAudioUrl: null,
    callbackUrl: callbackUrl(v.provider, String(call._id), v.token),
    reference: String(call._id),
    callerId: v.callerId,
  };
}

/** Writes what the provider reported. Totals and automations run once, when the call first ends. */
export async function applyUpdate(call: RmCallDoc, update: CallUpdate): Promise<void> {
  const workspaceId = call.workspaceId;
  const filter = { _id: call._id, workspaceId };
  if (update.state) {
    const final = FINAL_STATES.includes(update.state);
    const talk = update.state === 'completed' ? (update.talkSeconds ?? 0) : 0;
    const ended = await RmCall.findOneAndUpdate(
      { ...filter, 'voice.state': { $nin: FINAL_STATES } },
      { $set: { 'voice.state': update.state, ...(final ? { durationSeconds: talk, connected: update.state === 'completed' && talk > 0 } : {}) } },
      { new: true },
    );
    if (ended && final) {
      // The customer was only rung when the caller picked up.
      const rang = update.state !== 'agent_no_answer' && update.state !== 'failed';
      if (call.contactId && rang) await Contact.updateOne({ _id: call.contactId, workspaceId, rm: { $ne: null } }, { $inc: { 'rm.callCount': 1, 'rm.talkSeconds': talk }, $set: { 'rm.called': true, 'rm.lastCallAt': call.callAt } });
      const contact = call.contactId ? await Contact.findOne({ _id: call.contactId, workspaceId }) : null;
      if (rang) await callFinished(contact, ended);
    }
  }
  if (update.recordingUrl) {
    const known = PROVIDERS[call.voice!.provider as CallingProviderKey];
    const account = await CallingAccount.findOne({ workspaceId, provider: known.key });
    // Only links on the provider's own servers are kept (and later fetched).
    if (!account || !known.recordingRequest(readCredentials(account), update.recordingUrl)) return;
    const fresh = await RmCall.findOneAndUpdate(filter, { $set: { recordingUrl: update.recordingUrl } }, { new: true });
    await RmRecording.updateOne(
      { workspaceId, rmRecordingId: call.rmCallId },
      { $set: { rmCallId: call.rmCallId, contactId: call.contactId, phoneE164: call.phoneE164, recordingUrl: update.recordingUrl, durationSeconds: update.recordingSeconds ?? fresh?.durationSeconds ?? 0, recordedAt: call.callAt, recordedBy: call.employee, mimeType: 'audio/mpeg' }, $setOnInsert: { workspaceId } },
      { upsert: true },
    );
  }
}

export async function handleCallback(providerKey: string, callId: string, step: CallbackStep, token: string, params: Record<string, unknown>, signature: string | undefined): Promise<{ xml?: string } | null> {
  const call = await RmCall.findOne({ _id: callId }).setOptions({ skipTenantScope: true });
  const v = call?.voice;
  if (!call || !v || v.provider !== providerKey) return null;
  const [a, b] = [Buffer.from(token), Buffer.from(v.token)];
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const provider = PROVIDERS[v.provider as CallingProviderKey];
  if (provider.verifyCallback) {
    const account = await CallingAccount.findOne({ workspaceId: call.workspaceId, provider: provider.key });
    const url = callbackUrl(v.provider, callId, v.token)(step);
    if (!account || !provider.verifyCallback(readCredentials(account), { url, signature, params: params as Record<string, string> })) return null;
  }
  const { update, xml } = provider.handleCallback(step, params, inputOf(call));
  if (update) await applyUpdate(call, update);
  return { xml };
}

/** Every minute: asks the provider about calls whose result never arrived. */
export async function reconcileCalls(now = new Date()): Promise<void> {
  const age = env.CALLING_PROVIDER === 'sandbox' ? 0 : 2 * 60_000;
  const open = await RmCall.find({ 'voice.state': { $in: ['ringing', 'in_progress'] }, callAt: { $lte: new Date(now.getTime() - age) } }).setOptions({ skipTenantScope: true }).sort({ callAt: 1 }).limit(50);
  for (const call of open) {
    const v = call.voice!;
    try {
      const provider = PROVIDERS[v.provider as CallingProviderKey];
      const account = await CallingAccount.findOne({ workspaceId: call.workspaceId, provider: provider.key });
      const update = account && v.providerCallId ? await provider.fetchCall(readCredentials(account), v.providerCallId) : null;
      if (update && FINAL_STATES.includes(update.state!)) await applyUpdate(call, update);
      // Nobody can say any more: stop asking.
      else if (now.getTime() - call.callAt.getTime() > 6 * 60 * 60_000) await RmCall.updateOne({ _id: call._id, workspaceId: call.workspaceId }, { $set: { 'voice.state': 'failed', 'voice.error': 'The result of this call never arrived.' } });
    } catch (err) {
      logger.warn({ err, callId: String(call._id) }, 'Could not check a call');
    }
  }
}

// ---- recordings: played through our server, so provider keys never reach the browser ----

const sign = (id: string, exp: number) => createHmac('sha256', env.JWT_ACCESS_SECRET).update(`calling-recording:${id}:${exp}`).digest('base64url');

/** A link that plays one recording for ten minutes. */
export function recordingLink(callId: string): string {
  const exp = Date.now() + 10 * 60_000;
  return `/api/calling/recordings/${callId}?exp=${exp}&sig=${sign(callId, exp)}`;
}

export async function openRecording(callId: string, exp: number, sig: string, range: string | undefined): Promise<Response | null> {
  const [a, b] = [Buffer.from(sig), Buffer.from(sign(callId, exp))];
  if (!(exp > Date.now()) || a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const call = await RmCall.findOne({ _id: callId }).setOptions({ skipTenantScope: true });
  if (!call?.voice || !call.recordingUrl) return null;
  const account = await CallingAccount.findOne({ workspaceId: call.workspaceId, provider: call.voice.provider });
  const target = account && PROVIDERS[call.voice.provider as CallingProviderKey].recordingRequest(readCredentials(account), call.recordingUrl);
  if (!target) return null;
  const res = await fetch(target.url, { headers: { ...target.headers, ...(range ? { Range: range } : {}) }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!res?.ok) throw new AppError(502, 'RECORDING_UNAVAILABLE', 'The recording is not ready yet. Try again in a minute.');
  return res;
}

