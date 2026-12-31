import { createHash, randomBytes } from 'node:crypto';
import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { decryptSecret } from '../../lib/crypto.js';
import { conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { isEmergency } from '../ai/guard.js';
import { Appointment } from '../appointments/appointment.model.js';
import { localTime } from '../appointments/slots.js';
import { whenLabel } from '../appointments/clinic.service.js';
import { getEntitlements } from '../billing/billing.service.js';
import { withinHours } from '../calling/call.service.js';
import { autopayCollects, collectionSettings, isPaused } from '../collections/reminders.service.js';
import { currencyDigits } from '../commerce/money.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { dayIn, dayLabel } from '../fees/fees.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { RmCall } from '../rmdialer/rm.model.js';
import { Counter, Task } from '../tasks/task.model.js';
import { listColumns } from '../tasks/task.routes.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { AiCall, AiCallAccount, AiCallConsent, AiCallCounter, AiCallRun, KIND_LABEL, PROMOTIONAL, type AiCallAccountDoc, type AiCallDoc, type CallKind, type CallOutcome } from './aicalls.model.js';
import { FINAL, VoiceError, voice, type Execution } from './bolna.js';
import { callVariables, checklistDone, isBusinessSeries, scriptProblem, type CallFacts } from './script.js';
import { queueDueCalls } from './aicalls.triggers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Dials to one phone in 24 hours, whatever they are about. */
const PER_PERSON = 3;
/** A list this long counts as bulk calling. */
export const BULK = 10;
const DEFAULT_MAX_SECONDS = 5 * 60;

export const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;
const changed = (workspaceId: Types.ObjectId) => publish(String(workspaceId), { type: 'panel.changed' });

// ---- account ----

export async function accountOf(workspace: WorkspaceDoc): Promise<AiCallAccountDoc> {
  const found = await AiCallAccount.findOne({ workspaceId: workspace._id });
  if (found) return found;
  const unit = 10 ** currencyDigits(workspace.currency);
  // Planning numbers of the client: about ₹8 a minute, ₹92 a dollar. The owner corrects them.
  const inr = workspace.currency === 'INR';
  try {
    return await AiCallAccount.create({ workspaceId: workspace._id, webhookToken: randomBytes(24).toString('base64url'), usdRate: inr ? 92 : 1, minuteRate: Math.round((inr ? 8 : 0.08) * unit) });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    return (await AiCallAccount.findOne({ workspaceId: workspace._id }))!;
  }
}

export async function keyOf(workspaceId: Types.ObjectId): Promise<string | null> {
  const a = await AiCallAccount.findOne({ workspaceId }).select('+apiKeyEnc').lean();
  return a?.apiKeyEnc ? decryptSecret(a.apiKeyEnc) : null;
}

export const webhookUrl = (token: string): string => `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/webhooks/ai-calls/${token}`;
export const hashToken = (t: string): string => createHash('sha256').update(t).digest('hex');

/** What still stands between this account and a live call. */
export function setupProblem(a: AiCallAccountDoc): string | null {
  if (!a.apiKeyLast4 || !a.agentId) return 'Connect your Bolna account first.';
  if (!a.scriptAt) return 'Put the script on your Bolna agent first.';
  if (!checklistDone(a.checklist)) return 'Confirm the checklist first.';
  if (!(a.monthlyCap > 0)) return 'Choose the most you want to spend in a month first.';
  return null;
}

/** Stops calling until the owner looks at it. */
async function pause(workspaceId: Types.ObjectId, reason: string): Promise<void> {
  await AiCallAccount.updateOne({ workspaceId }, { $set: { enabled: false, pausedReason: reason, lastError: reason } });
  changed(workspaceId);
}

export const maxSeconds = (a: AiCallAccountDoc): number => a.agentMaxSeconds || DEFAULT_MAX_SECONDS;
/** Bolna bills every started half minute. */
export const costOf = (a: AiCallAccountDoc, seconds: number): number => Math.ceil((Math.ceil(seconds / 30) / 2) * a.minuteRate);
export const fromCents = (a: AiCallAccountDoc, cents: number, currency: string): number => Math.ceil(Number(((cents / 100) * a.usdRate * 10 ** currencyDigits(currency)).toFixed(4)));

// ---- consent ----

export type ConsentState = 'given' | 'refused' | 'unknown';

/** A "no" anywhere wins: on the lead in Calling, or given to the AI. */
export async function consentStates(workspaceId: Types.ObjectId, contacts: Pick<ContactDoc, '_id' | 'rm'>[]): Promise<Map<string, ConsentState>> {
  const own = new Map((await AiCallConsent.find({ workspaceId, contactId: { $in: contacts.map((c) => c._id) } }).lean()).map((c) => [String(c.contactId), c.given]));
  return new Map(
    contacts.map((c) => {
      const mine = own.get(String(c._id));
      const state: ConsentState = mine === false || c.rm?.callConsent === 'refused' ? 'refused' : mine || c.rm?.callConsent === 'granted' ? 'given' : 'unknown';
      return [String(c._id), state];
    }),
  );
}

export async function recordConsent(workspaceId: Types.ObjectId, contactIds: Types.ObjectId[], given: boolean, how: string, by: string | null): Promise<void> {
  if (!contactIds.length) return;
  const at = new Date();
  await AiCallConsent.bulkWrite(contactIds.map((contactId) => ({ updateOne: { filter: { workspaceId, contactId }, update: { $set: { given, how, by, at }, $setOnInsert: { workspaceId, contactId } }, upsert: true } })), { ordered: false });
}

/** Why this person may never be called, whatever the time. Null = may be called. */
export function personProblem(c: Pick<ContactDoc, 'blocked' | 'consent' | 'rm'> | null, consent: ConsentState | undefined): string | null {
  if (!c) return 'The contact was deleted.';
  if (c.blocked) return 'Blocked';
  if (c.consent?.status === 'opted_out') return 'Opted out of messages';
  if (c.rm?.dnd) return 'Marked "Do not call"';
  if (consent === 'refused') return 'Said no to calls';
  if (consent !== 'given') return 'Has not agreed to be called';
  return null;
}

// ---- time ----

export function hoursOpen(a: AiCallAccountDoc, tz: string, now: Date): boolean {
  const weekday = new Date(`${dayIn(tz, now)}T12:00:00Z`).getUTCDay();
  return a.hours.days.includes(weekday) && withinHours({ enabled: true, start: a.hours.start, end: a.hours.end }, tz, now);
}

/** The next moment calls are allowed, after `now`. */
export function nextOpening(a: AiCallAccountDoc, tz: string, now: Date): Date {
  for (let d = 0; d <= 8; d++) {
    const day = dayIn(tz, new Date(now.getTime() + d * DAY));
    const at = localTime(day, a.hours.start, tz);
    if (at > now && a.hours.days.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) return at;
  }
  return new Date(now.getTime() + DAY);
}

// ---- making calls ----

export interface NewCall {
  contact: Pick<ContactDoc, '_id' | 'phoneE164' | 'name' | 'profileName'>;
  kind: CallKind;
  triggerKey: string;
  nextAt?: Date;
  expiresAt: Date;
  runId?: Types.ObjectId | null;
  refId?: Types.ObjectId | null;
  refAt?: Date | null;
  by?: string | null;
}

const rowOf = (workspaceId: Types.ObjectId, n: NewCall) => ({ workspaceId, contactId: n.contact._id, phone: n.contact.phoneE164, name: n.contact.name || n.contact.profileName || null, kind: n.kind, triggerKey: n.triggerKey, ref: randomBytes(12).toString('hex'), nextAt: n.nextAt ?? new Date(), expiresAt: n.expiresAt, runId: n.runId ?? null, refId: n.refId ?? null, refAt: n.refAt ?? null, by: n.by ?? null });

/** Plans a call. The same trigger key is planned once; the second time the first call comes back. */
export async function queueCall(workspaceId: Types.ObjectId, n: NewCall): Promise<{ call: AiCallDoc; created: boolean }> {
  try {
    return { call: await AiCall.create(rowOf(workspaceId, n)), created: true };
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    return { call: (await AiCall.findOne({ workspaceId, triggerKey: n.triggerKey }))!, created: false };
  }
}
export async function queueCalls(workspaceId: Types.ObjectId, list: NewCall[]): Promise<void> {
  if (list.length) await AiCall.insertMany(list.map((n) => rowOf(workspaceId, n)), { ordered: false }).catch((err) => (isDuplicate(err) ? undefined : Promise.reject(err as Error)));
}

type Verdict = { go: true; contact: ContactDoc; facts: CallFacts; name: string } | { go: false; skip: true; reason: string } | { go: false; skip: false; reason: string; until: Date };

/** Everything that must be true right before the phone rings. Nothing here is taken from when the call was planned. */
async function check(workspace: WorkspaceDoc, account: AiCallAccountDoc, call: AiCallDoc, now: Date): Promise<Verdict> {
  const workspaceId = workspace._id;
  const skip = (reason: string): Verdict => ({ go: false, skip: true, reason });
  const wait = (reason: string, until: Date): Verdict => ({ go: false, skip: false, reason, until });

  if (call.expiresAt <= now) return skip('It is too late for this call.');
  const plan = await getEntitlements(workspaceId);
  if (!plan.access) return skip('Your subscription is not active.');
  if (!plan.features.aiCalls) return skip(`AI calls are not in the ${plan.plan.name} plan.`);
  const contact = await Contact.findOne({ _id: call.contactId, workspaceId });
  const problem = personProblem(contact, contact ? (await consentStates(workspaceId, [contact])).get(String(contact._id)) : undefined);
  if (problem) return skip(problem);
  if (contact!.phoneE164 !== call.phone) return skip('The phone number changed.');

  let facts: CallFacts = {};
  let name = contact!.name || contact!.profileName || '';
  if (call.kind === 'appointment') {
    const a = call.refId ? await Appointment.findOne({ _id: call.refId, workspaceId }).lean() : null;
    if (!a || !['scheduled', 'confirmed'].includes(a.status)) return skip('The appointment is no longer planned.');
    if (call.refAt && a.startAt.getTime() !== call.refAt.getTime()) return skip('The appointment was moved.');
    if (a.startAt <= now) return skip('The appointment has started.');
    if (a.reply === 'confirmed') return skip('They already confirmed.');
    facts = { when: whenLabel(a.startAt, workspace.timezone) };
  }
  if (call.kind === 'new_lead' && !call.by && (await RmCall.exists({ workspaceId, contactId: contact!._id, connected: true, via: { $ne: 'ai_agent' }, callAt: { $gte: call.createdAt } }))) return skip('Your team already spoke to them.');
  if (call.kind === 'fee_due') {
    const i = call.refId ? await FeeInvoice.findOne({ _id: call.refId, workspaceId }) : null;
    if (!i || !['open', 'partial'].includes(i.status) || i.total - i.paid <= 0) return skip('It is already paid or cancelled.');
    if (String(i.contactId) !== String(contact!._id)) return skip('The bill now belongs to another number.');
    // The same reasons that hold back the WhatsApp reminders.
    const today = dayIn(workspace.timezone, now);
    if (isPaused(i, today)) return skip('Reminders are paused for this bill.');
    if (i.hold?.promise && i.hold.promise > today) return skip(`They promised to pay by ${dayLabel(i.hold.promise)}.`);
    if (await autopayCollects(workspaceId, i, !!(await collectionSettings(workspaceId)).autopay?.enabled)) return skip('AutoPay collects this bill.');
    facts = { amount: i.total - i.paid, title: i.title, date: dayLabel(i.dueDate) };
    name ||= i.subjectName;
  }
  if (call.runId) {
    const run = await AiCallRun.findOne({ _id: call.runId, workspaceId }).select('status contactIds').lean();
    if (run?.status !== 'running') return skip('This list was stopped.');
    if (workspace.country === 'IN' && run.contactIds.length > BULK && !isBusinessSeries(numberFor(account, call.kind as CallKind))) return skip('Bulk calls in India need a 140 or 1600 series number.');
  }

  if (!hoursOpen(account, workspace.timezone, now)) return wait('Waiting for your calling hours', nextOpening(account, workspace.timezone, now));
  const recent = await AiCall.aggregate<{ n: number }>([{ $match: { workspaceId, phone: call.phone, 'attempts.at': { $gt: new Date(now.getTime() - DAY) } } }, { $unwind: '$attempts' }, { $match: { 'attempts.at': { $gt: new Date(now.getTime() - DAY) } } }, { $count: 'n' }]);
  if ((recent[0]?.n ?? 0) >= PER_PERSON) return wait(`Called ${PER_PERSON} times in the last 24 hours`, new Date(now.getTime() + 6 * HOUR));
  return { go: true, contact: contact!, facts, name };
}

export const numberFor = (a: AiCallAccountDoc, kind: CallKind): string => (PROMOTIONAL.includes(kind) ? a.promoNumber : a.serviceNumber) ?? '';

const monthKey = (tz: string, now: Date) => `month:${dayIn(tz, now).slice(0, 7)}`;
const dayKey = (tz: string, now: Date) => `day:${dayIn(tz, now)}`;
async function counter(workspaceId: Types.ObjectId, key: string) {
  await AiCallCounter.updateOne({ workspaceId, key }, { $setOnInsert: { workspaceId, key } }, { upsert: true }).catch((err) => (isDuplicate(err) ? undefined : Promise.reject(err as Error)));
}
/** One of today's calls. False = none left. */
export async function takeDay(workspaceId: Types.ObjectId, key: string, limit: number): Promise<boolean> {
  await counter(workspaceId, key);
  return !!(await AiCallCounter.updateOne({ workspaceId, key, calls: { $lt: limit } }, { $inc: { calls: 1 } })).modifiedCount;
}
/** Holds back the most this call can cost. False = the cap would be passed. */
export async function holdMoney(workspaceId: Types.ObjectId, key: string, amount: number, cap: number): Promise<boolean> {
  await counter(workspaceId, key);
  return !!(await AiCallCounter.updateOne({ workspaceId, key, $expr: { $lte: [{ $add: ['$held', '$spent', amount] }, cap] } }, { $inc: { held: amount } })).modifiedCount;
}
export async function spending(workspace: WorkspaceDoc, now = new Date()) {
  const rows = await AiCallCounter.find({ workspaceId: workspace._id, key: { $in: [monthKey(workspace.timezone, now), dayKey(workspace.timezone, now)] } }).lean();
  const month = rows.find((r) => r.key.startsWith('month:'));
  return { spent: month?.spent ?? 0, held: month?.held ?? 0, callsToday: rows.find((r) => r.key.startsWith('day:'))?.calls ?? 0 };
}

/** Claims one planned call, checks it and hands it to Bolna. Returns false when calling must stop for now. */
export async function placeCall(workspace: WorkspaceDoc, account: AiCallAccountDoc, key: string, callId: Types.ObjectId, now = new Date()): Promise<boolean> {
  const workspaceId = workspace._id;
  let call: AiCallDoc | null;
  try {
    call = await AiCall.findOneAndUpdate({ _id: callId, workspaceId, status: 'queued', nextAt: { $lte: now } }, { $set: { status: 'placing', live: true, claimedAt: now, stopRequested: false, reason: null } }, { new: true });
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    await AiCall.updateOne({ _id: callId, workspaceId, status: 'queued' }, { $set: { reason: 'Another call to this number is going on', nextAt: new Date(now.getTime() + 10 * MIN) } });
    return true;
  }
  if (!call) return true;
  const mine = { _id: call._id, workspaceId, status: 'placing' as const, claimedAt: now };
  const release = async (set: Record<string, unknown>) => {
    await AiCall.updateOne(mine, [{ $set: { ...set, status: { $cond: ['$stopRequested', 'stopped', set.status] }, held: 0, heldKey: null } }, { $unset: 'live' }]);
    changed(workspaceId);
  };

  const day = dayKey(workspace.timezone, now);
  const month = monthKey(workspace.timezone, now);
  const amount = costOf(account, maxSeconds(account));
  let dayTaken = false;
  let moneyHeld = false;
  const giveBack = async () => {
    if (dayTaken) await AiCallCounter.updateOne({ workspaceId, key: day }, { $inc: { calls: -1 } });
    if (moneyHeld) await AiCallCounter.updateOne({ workspaceId, key: month }, { $inc: { held: -amount } });
    dayTaken = moneyHeld = false;
  };
  let sent = false;
  try {
    const v = await check(workspace, account, call, now);
    if (!v.go) {
      await release(v.skip ? { status: 'skipped', reason: v.reason, endedAt: now } : { status: 'queued', reason: v.reason, nextAt: v.until });
      return true;
    }
    dayTaken = await takeDay(workspaceId, day, account.dailyLimit);
    if (!dayTaken) {
      await release({ status: 'queued', reason: `Your limit of ${account.dailyLimit} calls a day is reached`, nextAt: nextOpening(account, workspace.timezone, now) });
      return false;
    }
    moneyHeld = await holdMoney(workspaceId, month, amount, account.monthlyCap);
    if (!moneyHeld) {
      await giveBack();
      await release({ status: 'queued', reason: 'Your spending cap for this month is reached', nextAt: new Date(now.getTime() + HOUR) });
      return false;
    }
    // The stop button and the owner's switch are read last.
    const still = await AiCall.findOneAndUpdate({ ...mine, stopRequested: false }, { $set: { held: amount, heldKey: month } });
    if (!still || !(await AiCallAccount.exists({ workspaceId, enabled: true }))) {
      await giveBack();
      await release({ status: 'stopped', reason: 'Stopped before the call', endedAt: now });
      return false;
    }
    sent = true;
    const executionId = await voice().call(key, { agentId: account.agentId!, to: call.phone, from: numberFor(account, call.kind as CallKind), variables: callVariables(workspace, account, call, v.name, v.facts) });
    await started(call, executionId, now);
    const after = await AiCall.findOne({ _id: call._id, workspaceId }).select('stopRequested').lean();
    if (after?.stopRequested) await stopAtBolna(key, call._id, workspaceId, executionId);
    changed(workspaceId);
    return true;
  } catch (err) {
    const kind = err instanceof VoiceError ? err.kind : 'unknown';
    const message = err instanceof VoiceError ? err.message : 'The call could not be made.';
    if (!(err instanceof VoiceError)) logger.error({ err, callId: String(call._id) }, 'AI call failed');
    if (sent && kind === 'unknown') {
      // Bolna may have made the call: it is never made again. The webhook or the clean-up decides.
      await AiCall.updateOne(mine, { $set: { reason: 'Waiting for Bolna to confirm this call' } });
      return false;
    }
    await giveBack();
    if (kind === 'auth') {
      await release({ status: 'queued', reason: message });
      await pause(workspaceId, `${message} Check your key.`);
      return false;
    }
    if (kind === 'rejected') await release({ status: 'failed', reason: message, endedAt: now });
    else await release({ status: 'queued', reason: message, nextAt: new Date(now.getTime() + 5 * MIN) });
    return kind === 'rejected';
  }
}

const started = (call: AiCallDoc, executionId: string, at: Date) => AiCall.updateOne({ _id: call._id, workspaceId: call.workspaceId, status: 'placing' }, { $set: { status: 'calling', executionId, reason: null }, $push: { attempts: { at, executionId } } });

/** Places what is due in one workspace. Also run right after someone presses "Call now". */
export async function placeDue(workspace: WorkspaceDoc, now = new Date()): Promise<void> {
  const workspaceId = workspace._id;
  const account = await AiCallAccount.findOne({ workspaceId });
  if (!account?.enabled || workspace.status === 'suspended') return;
  const due = await AiCall.find({ workspaceId, status: 'queued', nextAt: { $lte: now } }).sort({ nextAt: 1 }).limit(20).select('_id').lean();
  if (!due.length) return;
  const problem = setupProblem(account);
  const key = await keyOf(workspaceId);
  if (problem || !key) return void (await pause(workspaceId, problem ?? 'Connect your Bolna account first.'));
  let free: number;
  try {
    // Someone may have edited the agent at Bolna since: the disclosure and the rules must still be there.
    const [agent, me] = await Promise.all([voice().agent(key, account.agentId!), voice().account(key)]);
    const wrong = scriptProblem(agent);
    if (wrong) {
      await AiCallAccount.updateOne({ workspaceId }, { $set: { scriptAt: null } });
      return void (await pause(workspaceId, wrong));
    }
    if (me.wallet !== null && me.wallet <= 0) return void (await pause(workspaceId, 'Your Bolna wallet is empty. Add money at Bolna, then turn AI calls on again.'));
    account.agentMaxSeconds = agent.maxSeconds;
    await AiCallAccount.updateOne({ workspaceId }, { $set: { agentMaxSeconds: agent.maxSeconds, lastError: null } });
    free = me.free;
  } catch (err) {
    const message = err instanceof VoiceError ? err.message : 'Bolna could not be checked.';
    if (err instanceof VoiceError && (err.kind === 'auth' || err.kind === 'rejected')) await pause(workspaceId, message);
    else await AiCallAccount.updateOne({ workspaceId }, { $set: { lastError: message } });
    return;
  }
  for (const c of due.slice(0, free)) if (!(await placeCall(workspace, account, key, c._id, now))) return;
}

// ---- results ----

function outcomeOf(call: AiCallDoc, x: Execution): CallOutcome {
  if (call.appointmentId) return 'booked';
  // Only what the person said, never the agent's own lines.
  const said = x.transcript.split(/\n(?=\w+:)/).filter((l) => /^user:/i.test(l)).join('\n');
  if (call.toolOutcome === 'emergency' || isEmergency(said)) return 'emergency';
  if (call.toolOutcome === 'do_not_call' || /\b(do not|don'?t|stop|never) call(ing)?\b|remove my number|\b(call|phone) (mat|na) kar|कॉल मत|फोन मत|फ़ोन मत/i.test(said)) return 'do_not_call';
  if (call.toolOutcome) return call.toolOutcome as CallOutcome;
  if (/\b(talk|speak|connect)( me)? (to|with) (a |an |the |some)?(real |human|person|someone|staff|manager|doctor|teacher|counsell?or|agent)|\binsaan se\b|इंसान से/i.test(said)) return 'wants_person';
  return x.voicemail ? 'voicemail' : 'talked';
}

/** Writes the end of one attempt. The execution is always read from Bolna first, and counts once. */
export async function finishAttempt(workspace: WorkspaceDoc, account: AiCallAccountDoc, call: AiCallDoc, x: Execution, now = new Date()): Promise<void> {
  const workspaceId = workspace._id;
  const reached = x.status === 'completed' && x.seconds > 0 && !x.voicemail;
  const cost = fromCents(account, x.cents, workspace.currency);
  const tries = call.attempts.length;
  const stopped = call.stopRequested || x.status === 'stopped' || x.status === 'canceled';
  const fresh = (await AiCall.findOne({ _id: call._id, workspaceId }))!;
  const outcome: CallOutcome | null = stopped && !reached ? null : reached ? outcomeOf(fresh, x) : x.voicemail ? 'voicemail' : ['no-answer', 'busy'].includes(x.status) || (x.status === 'completed' && !x.seconds) ? 'no_answer' : null;
  const lowBalance = x.status === 'balance-low';
  const again = !reached && !stopped && (lowBalance || tries <= account.retries);
  const status = reached ? 'done' : stopped ? 'stopped' : again ? 'queued' : outcome ? 'done' : 'failed';
  const reason = reached || (outcome && !again) ? null : again ? (outcome ? 'Not answered. Will try again.' : `${x.error ?? 'The call failed'}. Will try again.`) : stopped ? 'Stopped' : (x.error ?? 'The call failed.');
  const claimed = await AiCall.findOneAndUpdate(
    { _id: call._id, workspaceId, status: 'calling', executionId: x.id },
    {
      $set: {
        status,
        outcome,
        reason,
        executionId: again ? null : x.id,
        held: 0,
        ...(again ? { nextAt: new Date(now.getTime() + account.retryMinutes * MIN) } : { endedAt: now }),
        ...(reached || x.voicemail ? { transcript: x.transcript.slice(0, 50_000), summary: x.summary.slice(0, 5_000), hasRecording: x.recording } : {}),
        'attempts.$[a].result': x.voicemail ? 'voicemail' : x.status,
        'attempts.$[a].seconds': x.seconds,
        'attempts.$[a].cost': cost,
      },
      $inc: { seconds: x.seconds, cost },
      $unset: { live: 1 },
    },
    { new: true, arrayFilters: [{ 'a.executionId': x.id }] },
  );
  // Already written by another webhook or the clean-up.
  if (!claimed) return;
  await settle(workspaceId, call, cost);
  // The opening line said nothing about recording, but Bolna records: say it from now on.
  if (x.recording && !account.recorded) await AiCallAccount.updateOne({ workspaceId }, { $set: { recorded: true } });
  if (lowBalance) await pause(workspaceId, 'Your Bolna wallet is empty. Add money at Bolna, then turn AI calls on again.');
  await RmCall.updateOne(
    { workspaceId, rmCallId: `ai-${call._id}-${tries}` },
    {
      $setOnInsert: {
        workspaceId,
        rmCallId: `ai-${call._id}-${tries}`,
        contactId: call.contactId,
        phoneE164: call.phone,
        contactName: call.name,
        callType: 'outgoing',
        callAt: call.attempts.at(-1)!.at,
        durationSeconds: x.seconds,
        connected: reached,
        channel: 'bolna',
        via: 'ai_agent',
        lineLabel: `AI assistant, ${KIND_LABEL[call.kind as CallKind].toLowerCase()}`,
        outcome,
        // Calling rules (missed call, no answer) are for people's calls.
        automatedAt: now,
      },
    },
    { upsert: true },
  ).catch((err) => logger.warn({ err }, 'Could not add an AI call to the call log'));
  changed(workspaceId);
  if (!again) await followUp(workspace, account, claimed);
}

/** Turns the money held back into what the call really cost. */
async function settle(workspaceId: Types.ObjectId, call: AiCallDoc, cost: number): Promise<void> {
  if (call.heldKey) await AiCallCounter.updateOne({ workspaceId, key: call.heldKey }, { $inc: { held: -call.held, spent: cost } });
}

export async function addTask(workspaceId: Types.ObjectId, call: AiCallDoc, title: string, priority: 'medium' | 'high' | 'urgent', description: string): Promise<void> {
  // One task per call, also when two results arrive together.
  const taskId = new Types.ObjectId();
  if (!(await AiCall.updateOne({ _id: call._id, workspaceId, taskId: null }, { $set: { taskId } })).modifiedCount) return;
  const column = (await listColumns(workspaceId))[0];
  const contact = await Contact.findOne({ _id: call.contactId, workspaceId }).select('ownerId').lean();
  const { seq } = await Counter.findOneAndUpdate({ workspaceId, name: 'task' }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  await Task.create({ _id: taskId, workspaceId, number: seq, title: title.slice(0, 200), description, status: column!.key, priority, contactId: call.contactId, assigneeId: contact?.ownerId ?? null, dueAt: new Date() });
  publish(String(workspaceId), { type: 'tasks.changed' });
}

const TASKS: Partial<Record<CallOutcome, [string, 'medium' | 'high' | 'urgent']>> = {
  emergency: ['Call now, possible emergency', 'urgent'],
  wants_person: ['Asked for a person on an AI call', 'high'],
  callback: ['Asked to be called back', 'high'],
  interested: ['Interested on an AI call', 'high'],
  talked: ['Check the AI call and follow up', 'medium'],
  no_answer: ['Did not answer the AI call', 'medium'],
  voicemail: ['Did not answer the AI call', 'medium'],
};

/** What happens after the last attempt. Every step can run again without doing its work twice. */
async function followUp(workspace: WorkspaceDoc, account: AiCallAccountDoc, call: AiCallDoc): Promise<void> {
  const workspaceId = workspace._id;
  const outcome = call.outcome as CallOutcome | null;
  if (outcome === 'do_not_call') {
    await recordConsent(workspaceId, [call.contactId], false, 'Said so on an AI call', 'AI assistant');
    await Contact.updateOne({ _id: call.contactId, workspaceId, rm: { $ne: null } }, { $set: { 'rm.dnd': true } });
    await AiCall.updateMany({ workspaceId, contactId: call.contactId, status: 'queued' }, { $set: { status: 'skipped', reason: 'Asked not to be called', endedAt: new Date() } });
  }
  const who = call.name || call.phone;
  const task = outcome ? TASKS[outcome] : undefined;
  const failed = call.status === 'failed';
  // An emergency or a request for a person always reaches the team.
  if (((task || failed) && account.followUpTask) || outcome === 'emergency' || outcome === 'wants_person') {
    const [title, priority] = task ?? ['The AI call failed', 'medium' as const];
    await addTask(workspaceId, call, `${title}: ${who}`, priority, `${KIND_LABEL[call.kind as CallKind]}. ${call.attempts.length} ${call.attempts.length === 1 ? 'try' : 'tries'}.${call.toolNote ? ` ${call.toolNote}` : ''}${failed && call.reason ? ` ${call.reason}` : ''} See AI calls for details.`);
  }
  if (account.whatsappSummary && outcome && ['booked', 'interested', 'callback', 'wants_person', 'talked'].includes(outcome)) {
    const contact = await Contact.findOne({ _id: call.contactId, workspaceId });
    const appt = call.appointmentId ? await Appointment.findOne({ _id: call.appointmentId, workspaceId }).select('startAt status').lean() : null;
    const next = appt ? `${appt.status === 'requested' ? 'You asked for' : 'Your appointment is on'} ${whenLabel(appt.startAt, workspace.timezone)}.` : outcome === 'talked' ? 'Reply here if you have a question.' : 'Our team will contact you soon.';
    const r = await sendPanelMessage(workspace, contact, 'ai_call', { name: contact?.name || contact?.profileName || 'there', business: workspace.name, next }, `ai-call:${call._id}`);
    await AiCall.updateOne({ _id: call._id, workspaceId }, { $set: { whatsapp: r.sent ? 'Sent' : `Not sent: ${r.reason}` } });
  }
  await AiCall.updateOne({ _id: call._id, workspaceId }, { $set: { followedUp: true } });
}

/** Bolna said something about a call. The message itself is not trusted: the call is read from Bolna with the business's own key. */
export async function processAiCallResult(data: { workspaceId: string; executionId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  let call = await AiCall.findOne({ workspaceId, executionId: data.executionId, status: 'calling' });
  if (!call && !(await AiCall.exists({ workspaceId, status: 'placing' }))) return;
  const [workspace, account, key] = await Promise.all([Workspace.findById(workspaceId), AiCallAccount.findOne({ workspaceId }), keyOf(workspaceId)]);
  if (!workspace || !account || !key) return;
  const x = await voice().execution(key, data.executionId);
  if (x.id !== data.executionId) return;
  if (!call && x.ref) {
    // The answer to our request was lost, but the call exists.
    const lost = await AiCall.findOne({ workspaceId, ref: x.ref, status: 'placing', executionId: null });
    if (lost) await started(lost, x.id, lost.claimedAt ?? new Date());
    call = lost && (await AiCall.findOne({ _id: lost._id, workspaceId, executionId: x.id, status: 'calling' }));
  }
  if (!call) return;
  const digits = (p: string) => p.replace(/\D/g, '').slice(-10);
  if (x.phone && digits(x.phone) !== digits(call.phone)) return void logger.warn({ callId: String(call._id) }, 'AI call result is for another number');
  // Bolna moved it to another time on its own: take it back, so that our checks run again.
  if (x.status === 'rescheduled' || x.status === 'scheduled') {
    if (await voice().stop(key, x.id)) await requeue(workspaceId, call);
    return;
  }
  if (FINAL.includes(x.status)) await finishAttempt(workspace, account, call, x);
}

async function requeue(workspaceId: Types.ObjectId, call: AiCallDoc): Promise<void> {
  const r = await AiCall.updateOne({ _id: call._id, workspaceId, status: 'calling', executionId: call.executionId }, { $set: { status: call.stopRequested ? 'stopped' : 'queued', executionId: null, held: 0, heldKey: null, nextAt: new Date(Date.now() + 10 * MIN), reason: 'Bolna moved this call to another time' }, $pull: { attempts: { executionId: call.executionId } }, $unset: { live: 1 } });
  if (r.modifiedCount) await settle(workspaceId, call, 0);
}

// ---- stop ----

async function stopAtBolna(key: string, callId: Types.ObjectId, workspaceId: Types.ObjectId, executionId: string): Promise<boolean> {
  const ok = await voice().stop(key, executionId).catch(() => false);
  if (!ok) return false;
  const call = await AiCall.findOneAndUpdate({ _id: callId, workspaceId, status: 'calling', executionId }, { $set: { status: 'stopped', reason: 'Stopped before it rang', held: 0, endedAt: new Date() }, $unset: { live: 1 } });
  if (call) await settle(workspaceId, call, 0);
  return true;
}

/** Stops everything that has not started ringing. Bolna cannot end a conversation that is going on. */
export async function stopCalls(workspaceId: Types.ObjectId, filter: { runId?: Types.ObjectId; _id?: Types.ObjectId } = {}): Promise<{ stopped: number; talking: number }> {
  const now = new Date();
  const queued = await AiCall.updateMany({ ...filter, workspaceId, status: 'queued' }, { $set: { status: 'stopped', reason: 'Stopped by you', endedAt: now } });
  await AiCall.updateMany({ ...filter, workspaceId, status: { $in: ['placing', 'calling'] } }, { $set: { stopRequested: true } });
  const live = await AiCall.find({ ...filter, workspaceId, status: 'calling' }).select('executionId').lean();
  const key = live.length ? await keyOf(workspaceId) : null;
  const results = key ? await Promise.all(live.map((c) => stopAtBolna(key, c._id, workspaceId, c.executionId!))) : live.map(() => false);
  changed(workspaceId);
  const stoppedLive = results.filter(Boolean).length;
  return { stopped: queued.modifiedCount + stoppedLive, talking: live.length - stoppedLive };
}

// ---- the minute tick ----

/** Results that never arrived, and calls nobody can say anything about any more. */
async function reconcile(now: Date): Promise<void> {
  const open = await AiCall.find({ status: 'calling', claimedAt: { $lt: new Date(now.getTime() - 3 * MIN) } }).setOptions({ skipTenantScope: true }).sort({ updatedAt: 1 }).limit(50);
  for (const call of open) {
    const { workspaceId } = call;
    try {
      if (now.getTime() - (call.claimedAt?.getTime() ?? 0) > 12 * HOUR) {
        const r = await AiCall.updateOne({ _id: call._id, workspaceId, status: 'calling' }, { $set: { status: 'failed', reason: 'Bolna never reported the result of this call.', endedAt: now, held: 0 }, $unset: { live: 1 } });
        // The cost is not known: count the most it can have been.
        if (r.modifiedCount) await settle(workspaceId, call, call.held);
        continue;
      }
      await AiCall.updateOne({ _id: call._id, workspaceId }, { $set: { updatedAt: now } });
      await processAiCallResult({ workspaceId: String(workspaceId), executionId: call.executionId! });
    } catch (err) {
      logger.warn({ err, callId: String(call._id) }, 'Could not check an AI call');
    }
  }
  // Not confirmed within half an hour: never dialled again, because it may have rung.
  const lost = await AiCall.find({ status: 'placing', claimedAt: { $lt: new Date(now.getTime() - 30 * MIN) } }).setOptions({ skipTenantScope: true }).limit(100);
  for (const call of lost) {
    const r = await AiCall.updateOne({ _id: call._id, workspaceId: call.workspaceId, status: 'placing' }, { $set: { status: 'failed', reason: 'We could not confirm whether this call was made. It is not tried again.', endedAt: now, held: 0 }, $unset: { live: 1 } });
    if (r.modifiedCount) await settle(call.workspaceId, call, call.held);
  }
  // A restart between the result and its follow-up.
  const half = await AiCall.find({ status: { $in: ['done', 'failed'] }, followedUp: false, executionId: { $ne: null }, endedAt: { $lt: new Date(now.getTime() - 2 * MIN), $gt: new Date(now.getTime() - DAY) } }).setOptions({ skipTenantScope: true }).limit(50);
  for (const call of half) {
    const [workspace, account] = await Promise.all([Workspace.findById(call.workspaceId), AiCallAccount.findOne({ workspaceId: call.workspaceId })]);
    if (workspace && account) await followUp(workspace, account, call).catch((err) => logger.warn({ err }, 'AI call follow-up failed'));
  }
}

export async function aiCallsTick(now = new Date()): Promise<void> {
  await reconcile(now);
  const on = await AiCallAccount.find({ enabled: true }).setOptions({ skipTenantScope: true });
  for (const account of on) {
    try {
      const workspace = await Workspace.findById(account.workspaceId);
      if (!workspace || workspace.status === 'suspended') continue;
      await queueDueCalls(workspace, account, now);
      await placeDue(workspace, now);
    } catch (err) {
      logger.error({ err, workspaceId: String(account.workspaceId) }, 'AI calls tick failed');
    }
  }
}

/** Turns calling on. Everything the owner must do first is checked here, not only on the screen. */
export async function turnOn(account: AiCallAccountDoc): Promise<void> {
  const problem = setupProblem(account);
  if (problem) throw conflict('AI_CALLS_NOT_READY', problem);
  await AiCallAccount.updateOne({ workspaceId: account.workspaceId }, { $set: { enabled: true, pausedReason: null, lastError: null } });
}
