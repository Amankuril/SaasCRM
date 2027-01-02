import { Readable } from 'node:stream';
import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { FollowUp } from '../audience/followUp.model.js';
import { assertWithinLimit } from '../billing/billing.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizeImportPhone, normalizePhone } from '../contacts/contact.service.js';
import { afterCall } from '../panelAutomations/calls.service.js';
import { can, type Role } from '../roles.js';
import { setLeadStatus } from '../rmdialer/rm.automation.js';
import { refreshNextFollowup } from '../rmdialer/rm.ingest.js';
import { RmCall, RmEmployee, RmIntegration } from '../rmdialer/rm.model.js';
import { callerScope, ensureIntegration } from '../rmdialer/rm.routes.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { CallingAccount, readCredentials, sealCredentials } from './account.model.js';
import { activeAccount, handleCallback, openRecording, reconcileCalls } from './call.service.js';
import { activeProvider, type CallbackStep } from './provider/index.js';

/** What a caller picks after a call. `status` moves the lead along with it; `panel` / `not` say where it is offered. */
export const OUTCOMES: readonly { key: string; label: string; status: string | null; panel?: string; not?: string }[] = [
  { key: 'interested', label: 'Interested', status: 'Interested' },
  { key: 'callback', label: 'Call back later', status: 'Follow-Up' },
  { key: 'not_interested', label: 'Not interested', status: 'Not Interested' },
  { key: 'no_answer', label: 'No answer', status: 'No Response / Unreachable' },
  { key: 'wrong_number', label: 'Wrong number', status: null },
  { key: 'demo_required', label: 'Demo required', status: 'Interested', panel: 'education' },
  { key: 'fees_issue', label: 'Fees issue', status: 'Follow-Up', panel: 'education' },
  { key: 'admission_confirmed', label: 'Admission confirmed', status: 'Won', panel: 'education' },
  { key: 'converted', label: 'Converted', status: 'Won', not: 'education' },
  { key: 'do_not_call', label: 'Asked not to be called', status: 'Not Interested' },
];
const outcomesFor = (panel: string | null | undefined) => OUTCOMES.filter((o) => (!o.panel || o.panel === panel) && o.not !== panel).map(({ key, label, status }) => ({ key, label, status }));

export const callingRouter = Router({ mergeParams: true });
const view = requirePermission('calling:view');
const manage = requirePermission('calling:manage');
const edit = requirePermission('contacts:manage');

/** Calling contacts that look untouched by WhatsApp: safe to offer for hiding from Audience. */
const separable = (workspaceId: Types.ObjectId) => ({ workspaceId, source: 'rmdialer', callingOnly: { $ne: true }, lastInboundAt: null, lastOutboundAt: null, 'tags.0': { $exists: false }, 'lists.0': { $exists: false } });

async function settingsView(req: Request) {
  const workspaceId = req.workspace!._id;
  const provider = activeProvider();
  const manages = can(req.membership!, 'calling:manage');
  const [account, integration, me, shared] = await Promise.all([
    CallingAccount.findOne({ workspaceId, provider: provider.key }),
    RmIntegration.findOne({ workspaceId }).select('voice clickToCallKeyEnc').lean(),
    RmEmployee.findOne({ workspaceId, userId: req.user!._id }).select('mobile').lean(),
    manages ? Contact.countDocuments(separable(workspaceId)) : 0,
  ]);
  const saved = account ? readCredentials(account) : null;
  return {
    provider: {
      key: provider.key,
      label: provider.label,
      connected: !!account,
      testedAt: account?.testedAt ?? null,
      lastError: account?.lastError ?? null,
      // Secrets only say that they are saved.
      fields: manages ? provider.fields.map((f) => ({ ...f, saved: !!saved?.[f.key], value: f.secret ? null : (saved?.[f.key] ?? '') })) : [],
    },
    rmdialerCalls: !account && !!integration?.clickToCallKeyEnc,
    voice: {
      record: integration?.voice?.record ?? false,
      announcementText: integration?.voice?.announcementText ?? 'This call may be recorded for quality and training.',
      announcementAudioUrl: integration?.voice?.announcementAudioUrl ?? '',
      requireConsent: integration?.voice?.requireConsent ?? false,
      hours: { enabled: integration?.voice?.hours?.enabled ?? true, start: integration?.voice?.hours?.start ?? '09:00', end: integration?.voice?.hours?.end ?? '21:00' },
    },
    myPhone: me?.mobile ?? null,
    outcomes: outcomesFor(req.workspace!.panel),
    inAudience: shared,
    publicUrlReady: /^https:\/\//.test(env.PUBLIC_API_URL),
  };
}

callingRouter.get('/settings', view, async (req, res) => {
  res.json(await settingsView(req));
});

callingRouter.put('/provider', manage, async (req, res) => {
  const { credentials } = parse(z.object({ credentials: z.record(z.string().max(500)) }), req.body);
  const workspaceId = req.workspace!._id;
  const provider = activeProvider();
  const existing = await CallingAccount.findOne({ workspaceId, provider: provider.key });
  const next = existing ? readCredentials(existing) : {};
  const errors: Record<string, string[]> = {};
  for (const f of provider.fields) {
    const v = credentials[f.key]?.trim();
    // An empty secret box means "keep the saved one".
    if (v) next[f.key] = v;
    if (f.required && !next[f.key]) errors[f.key] = [`Enter the ${f.label}.`];
    if (f.options && next[f.key] && !f.options.some((o) => o.value === next[f.key])) errors[f.key] = ['Choose one of the options.'];
  }
  if (Object.keys(errors).length) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', errors);
  const { message } = await provider.test(next);
  await ensureIntegration(req);
  await CallingAccount.updateOne({ workspaceId, provider: provider.key }, { $set: { credentialsEnc: sealCredentials(next), testedAt: new Date(), lastError: null, updatedBy: req.user!._id }, $setOnInsert: { workspaceId, provider: provider.key } }, { upsert: true });
  await audit(req, { workspaceId, action: 'calling.provider_saved', metadata: { provider: provider.key } });
  res.json({ message, ...(await settingsView(req)) });
});

callingRouter.delete('/provider', manage, async (req, res) => {
  const provider = activeProvider();
  await CallingAccount.deleteOne({ workspaceId: req.workspace!._id, provider: provider.key });
  await audit(req, { workspaceId: req.workspace!._id, action: 'calling.provider_removed', metadata: { provider: provider.key } });
  res.json(await settingsView(req));
});

callingRouter.post('/provider/test', manage, async (req, res) => {
  const active = await activeAccount(req.workspace!._id);
  if (!active) throw conflict('CALLING_NOT_SET_UP', `Save your ${activeProvider().label} keys first.`);
  try {
    const { message } = await active.provider.test(active.credentials);
    await CallingAccount.updateOne({ _id: active.account._id, workspaceId: req.workspace!._id }, { $set: { testedAt: new Date(), lastError: null } });
    res.json({ message });
  } catch (err) {
    await CallingAccount.updateOne({ _id: active.account._id, workspaceId: req.workspace!._id }, { $set: { lastError: (err as Error).message.slice(0, 300) } });
    throw err;
  }
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');
const voiceSchema = z.object({
  record: z.boolean(),
  recordingConfirmed: z.boolean().default(false),
  announcementText: z.string().trim().max(300),
  announcementAudioUrl: z.string().trim().url('Paste the full https:// link of an audio file.').startsWith('https://', 'Use an https:// link.').max(500).or(z.literal('')),
  requireConsent: z.boolean(),
  hours: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }).refine((h) => h.start < h.end, { message: 'The end must be after the start.', path: ['end'] }),
});

callingRouter.put('/rules', manage, async (req, res) => {
  const input = parse(voiceSchema, req.body);
  const integration = await ensureIntegration(req);
  const was = integration.voice;
  if (input.record && !was?.record && !input.recordingConfirmed) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { recordingConfirmed: ['Confirm that your customers are told about recording.'] });
  const { recordingConfirmed: _c, ...rules } = input;
  const confirmed = input.record && !was?.record ? { recordingConfirmedBy: req.user!.name, recordingConfirmedAt: new Date() } : { recordingConfirmedBy: was?.recordingConfirmedBy ?? null, recordingConfirmedAt: was?.recordingConfirmedAt ?? null };
  await RmIntegration.updateOne({ _id: integration._id, workspaceId: req.workspace!._id }, { $set: { voice: { ...rules, ...confirmed } } });
  await audit(req, { workspaceId: req.workspace!._id, action: 'calling.rules_updated', metadata: { record: input.record, requireConsent: input.requireConsent } });
  res.json(await settingsView(req));
});

// ---- callers ----

const phoneOf = (req: Request, raw: string) => {
  const phone = normalizePhone(raw, req.workspace!.country ?? 'IN');
  if (!phone) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { phone: ['Enter a valid phone number.'] });
  return phone;
};

/** The signed-in person's own phone: rung first on every call they make. */
callingRouter.put('/me', view, async (req, res) => {
  const { phone } = parse(z.object({ phone: z.string().trim().min(5).max(30) }), req.body);
  const workspaceId = req.workspace!._id;
  const mobile = phoneOf(req, phone);
  const mine = await RmEmployee.findOne({ workspaceId, userId: req.user!._id });
  if (mine) await RmEmployee.updateOne({ _id: mine._id, workspaceId }, { $set: { mobile, active: true } });
  else await RmEmployee.create({ workspaceId, rmUserId: `zc-${req.user!._id}`, name: req.user!.name, mobile, userId: req.user!._id });
  res.json({ phone: mobile });
});

const callerSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(100), phone: z.string().trim().min(5).max(30), userId: z.string().regex(/^[a-f0-9]{24}$/).nullable().default(null) });

async function callerFields(req: Request, input: z.infer<typeof callerSchema>, except?: Types.ObjectId) {
  const workspaceId = req.workspace!._id;
  if (input.userId) {
    if (!(await WorkspaceMember.exists({ workspaceId, userId: input.userId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { userId: ['That person is not in this workspace.'] });
    if (await RmEmployee.exists({ workspaceId, userId: input.userId, ...(except ? { _id: { $ne: except } } : {}) })) throw conflict('CALLER_EXISTS', 'That login is already linked to another caller.');
  }
  return { name: input.name, mobile: phoneOf(req, input.phone), userId: input.userId ? new Types.ObjectId(input.userId) : null };
}

callingRouter.post('/callers', manage, async (req, res) => {
  const fields = await callerFields(req, parse(callerSchema, req.body));
  const e = await RmEmployee.create({ workspaceId: req.workspace!._id, rmUserId: `zc-${fields.userId ?? new Types.ObjectId()}`, ...fields });
  res.status(201).json({ id: String(e._id), rmUserId: e.rmUserId });
});

callingRouter.put('/callers/:id', manage, async (req, res) => {
  const id = objectId(req.params.id, 'Caller');
  const r = await RmEmployee.updateOne({ _id: id, workspaceId: req.workspace!._id }, { $set: await callerFields(req, parse(callerSchema, req.body), id) });
  if (!r.matchedCount) throw notFound('Caller not found.');
  res.json({ ok: true });
});

callingRouter.delete('/callers/:id', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const e = await RmEmployee.findOne({ _id: objectId(req.params.id, 'Caller'), workspaceId });
  if (!e) throw notFound('Caller not found.');
  if (!e.rmUserId.startsWith('zc-')) throw conflict('CALLER_FROM_RMDIALER', 'This caller comes from RMDialer. Remove them there.');
  await Contact.updateMany({ workspaceId, 'rm.assignedTo.id': e.rmUserId }, { $set: { 'rm.assignedTo': null } });
  await RmEmployee.deleteOne({ _id: e._id, workspaceId });
  res.status(204).end();
});

// ---- leads: CSV import ----

const importSchema = z.object({
  rows: z.array(z.object({ name: z.string().trim().max(200).optional(), phone: z.string().trim().max(40), email: z.string().trim().max(254).optional(), source: z.string().trim().max(60).optional(), status: z.string().trim().max(60).optional(), note: z.string().trim().max(2000).optional() })).min(1, 'The file has no rows.').max(5000, 'Import up to 5,000 leads at a time.'),
  // One caller, everyone in turn, or nobody.
  assign: z.union([z.object({ to: z.string().max(60) }), z.literal('round_robin'), z.null()]).default(null),
});

callingRouter.post('/leads/import', requirePermission('contacts:import'), async (req, res) => {
  const input = parse(importSchema, req.body);
  const workspaceId = req.workspace!._id;
  const callers = await RmEmployee.find({ workspaceId, active: true, ...(input.assign && input.assign !== 'round_robin' ? { rmUserId: input.assign.to } : {}) }).sort({ name: 1 }).lean();
  if (input.assign && !callers.length) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { assign: ['Add a caller first.'] });
  const invalid: { row: number; phone: string }[] = [];
  const rows = new Map<string, (typeof input.rows)[number]>();
  let repeated = 0;
  input.rows.forEach((r, i) => {
    const phone = normalizeImportPhone(r.phone, { international: r.phone.startsWith('+'), country: req.workspace!.country ?? 'IN' });
    if (!phone) invalid.push({ row: i + 1, phone: r.phone });
    else if (rows.has(phone)) repeated++;
    else rows.set(phone, r);
  });
  const known = new Map((await Contact.find({ workspaceId, phoneE164: { $in: [...rows.keys()] } }).select('phoneE164 name email rm').lean()).map((c) => [c.phoneE164, c]));
  const fresh = [...rows.keys()].filter((p) => !known.has(p)).length;
  if (fresh) await assertWithinLimit(workspaceId, 'contacts', await Contact.countDocuments({ workspaceId }), fresh);
  await ensureIntegration(req);
  const inserts: Record<string, unknown>[] = [];
  const updates: Parameters<typeof Contact.bulkWrite>[0] = [];
  let already = 0;
  let turn = 0;
  for (const [phone, r] of rows) {
    const current = known.get(phone);
    if (current?.rm) {
      already++;
      continue;
    }
    const to = input.assign ? callers[turn++ % callers.length]! : null;
    const email = r.email && z.string().email().safeParse(r.email).success ? r.email.toLowerCase() : null;
    const rm = { origin: 'zeta', status: r.status || 'New', source: r.source || 'CSV import', note: r.note || null, assignedTo: to ? { id: to.rmUserId, name: to.name } : null, products: [], extra: {} };
    if (current) updates.push({ updateOne: { filter: { _id: current._id, workspaceId }, update: { $set: { rm, ...(!current.name && r.name ? { name: r.name } : {}), ...(!current.email && email ? { email } : {}) } } } });
    else inserts.push({ workspaceId, phoneE164: phone, name: r.name || null, email, source: 'calling', callingOnly: true, rm });
  }
  if (inserts.length) await Contact.insertMany(inserts, { ordered: false });
  if (updates.length) await Contact.bulkWrite(updates);
  await audit(req, { workspaceId, action: 'calling.leads_imported', metadata: { created: inserts.length, added: updates.length, already, invalid: invalid.length } });
  res.json({ created: inserts.length, added: updates.length, already, repeated, invalid });
});

/** Puts people from Audience on the calling list too (they stay in Audience). */
callingRouter.post('/leads/from-audience', edit, async (req, res) => {
  const { contactIds } = parse(z.object({ contactIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(500) }), req.body);
  await ensureIntegration(req);
  const r = await Contact.updateMany({ workspaceId: req.workspace!._id, _id: { $in: contactIds.map((i) => new Types.ObjectId(i)) }, rm: null }, { $set: { rm: { origin: 'zeta', status: 'New', source: 'Audience', products: [], extra: {} } } });
  res.json({ added: r.modifiedCount });
});

/** Existing calling numbers that were mixed into Audience before the lists were separate. */
callingRouter.post('/separate', manage, async (req, res) => {
  const r = await Contact.updateMany(separable(req.workspace!._id), { $set: { callingOnly: true } });
  await audit(req, { workspaceId: req.workspace!._id, action: 'calling.separated', metadata: { count: r.modifiedCount } });
  res.json({ moved: r.modifiedCount });
});

// ---- after a call ----

const outcomeSchema = z.object({
  outcome: z.enum(OUTCOMES.map((o) => o.key) as [string, ...string[]]),
  note: z.string().trim().max(1000).default(''),
  followUpAt: z.string().datetime({ offset: true }).nullable().default(null),
});

callingRouter.put('/calls/:id/outcome', edit, async (req, res) => {
  const input = parse(outcomeSchema, req.body);
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const call = await RmCall.findOneAndUpdate(
    { _id: objectId(req.params.id, 'Call'), workspaceId, ...(mine ? { 'employee.id': { $in: mine } } : {}) },
    { $set: { outcome: input.outcome, outcomeNote: input.note || null, outcomeAt: new Date(), outcomeBy: req.user!.name } },
  );
  if (!call) throw notFound('Call not found.');
  const contact = call.contactId ? await Contact.findOne({ _id: call.contactId, workspaceId }) : null;
  if (contact) {
    await Contact.updateOne({ _id: contact._id, workspaceId, rm: { $ne: null } }, { $set: { 'rm.lastOutcome': input.outcome, 'rm.lastInteractionAt': new Date(), ...(input.note ? { 'rm.latestRemark': input.note } : {}), ...(input.outcome === 'do_not_call' ? { 'rm.dnd': true } : {}) } });
    const status = OUTCOMES.find((o) => o.key === input.outcome)!.status;
    if (status) await setLeadStatus(workspaceId, contact, status, 'zeta', req.user!.name);
    if (input.followUpAt) {
      await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: new Date(input.followUpAt), note: input.note, assigneeId: req.user!._id, createdBy: req.user!._id, source: 'zeta' });
      await refreshNextFollowup(workspaceId, contact._id);
    }
    const next = await afterCall(req.workspace!, contact, { callId: String(call._id), outcome: input.outcome, planned: !!input.followUpAt, by: req.user!._id });
    return void res.json({ ok: true, next });
  }
  res.json({ ok: true, next: null });
});

/** The call that is ringing right now, for the panel that follows it. */
callingRouter.get('/calls/:id', view, async (req, res) => {
  const mine = await callerScope(req);
  const find = () => RmCall.findOne({ _id: objectId(req.params.id, 'Call'), workspaceId: req.workspace!._id, ...(mine ? { 'employee.id': { $in: mine } } : {}) }).lean();
  let call = await find();
  if (call?.voice?.provider === 'sandbox' && call.voice.state === 'ringing') {
    await reconcileCalls();
    call = await find();
  }
  if (!call) throw notFound('Call not found.');
  res.json({ call: { id: String(call._id), contactId: call.contactId ? String(call.contactId) : null, name: call.contactName ?? call.phoneE164, phone: call.phoneE164, state: call.voice?.state ?? (call.connected ? 'completed' : 'no_answer'), error: call.voice?.error ?? null, duration: call.durationSeconds, hasRecording: !!call.recordingUrl, outcome: call.outcome ?? null, outcomeNote: call.outcomeNote ?? null } });
});

// ---- public: provider callbacks and signed recording links ----

const STEPS: CallbackStep[] = ['connect', 'announce', 'dialed', 'status', 'recording'];

/** Mounted at /api/webhooks before the JSON parser: providers post forms or JSON. */
export const callingWebhookRouter = Router();
callingWebhookRouter.post('/calling/:provider/:callId/:step', express.urlencoded({ extended: false, limit: '200kb' }), express.json({ limit: '200kb' }), async (req, res) => {
  const { provider, callId, step } = req.params as { provider: string; callId: string; step: CallbackStep };
  if (!Types.ObjectId.isValid(callId) || !STEPS.includes(step)) throw notFound();
  const result = await handleCallback(provider, callId, step, String(req.query.s ?? ''), (req.body ?? {}) as Record<string, unknown>, req.get('x-twilio-signature'));
  if (!result) {
    res.status(403).json({ ok: false });
    return;
  }
  if (result.xml) res.type('text/xml').send(result.xml);
  else res.json({ ok: true });
});

export const recordingRouter = Router();
recordingRouter.get('/recordings/:callId', async (req, res) => {
  if (!Types.ObjectId.isValid(req.params.callId)) throw notFound();
  const upstream = await openRecording(req.params.callId, Number(req.query.exp), String(req.query.sig ?? ''), req.get('range'));
  if (!upstream?.body) throw notFound('This recording link has expired. Open it again.');
  res.status(upstream.status);
  for (const h of ['content-length', 'content-range', 'accept-ranges']) if (upstream.headers.get(h)) res.setHeader(h, upstream.headers.get(h)!);
  const type = upstream.headers.get('content-type') ?? '';
  res.setHeader('Content-Type', type.startsWith('audio/') ? type : 'audio/mpeg');
  res.setHeader('Cache-Control', 'private, no-store');
  const body = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
  body.on('error', () => res.destroy());
  res.on('close', () => body.destroy());
  body.pipe(res);
});
