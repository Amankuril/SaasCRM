import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import express, { Router, type Request } from 'express';
import { Types, type FilterQuery } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { enqueue } from '../../jobs/queue.js';
import { encryptSecret } from '../../lib/crypto.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { bookSlot } from '../appointments/booking.service.js';
import { whenLabel } from '../appointments/clinic.service.js';
import { freeSlots } from '../appointments/slots.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature, getEntitlements } from '../billing/billing.service.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { ContactList } from '../contacts/contactList.model.js';
import { Enquiry } from '../education/education.model.js';
import { resetDomainInterest } from '../events/domainEvents.js';
import { dayIn } from '../fees/fees.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { can, seesOwnOnly, type Role } from '../roles.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { AiCall, AiCallAccount, AiCallRun, CALL_KINDS, CALL_STATUSES, KIND_LABEL, type AiCallAccountDoc, type AiCallDoc, type AiCallRunDoc, type CallKind } from './aicalls.model.js';
import { VoiceError, voice } from './bolna.js';
import { BULK, accountOf, addTask, consentStates, costOf, hashToken, hoursOpen, keyOf, maxSeconds, numberFor, personProblem, placeDue, queueCall, queueCalls, recordConsent, setupProblem, spending, stopCalls, turnOn, webhookUrl } from './aicalls.service.js';
import { AGENT_PROMPT, CHECKLIST, DEFAULT_TASKS, WELCOME, isBusinessSeries, opening, scriptProblem } from './script.js';

/** Mounted at /api/workspaces/:workspaceId/ai-calls. */
export const aiCallsRouter = Router({ mergeParams: true });
const view = requirePermission('calling:view');
/** Calls cost the business money: managers and up. */
const call = requirePermission('campaigns:manage');
const manage = requirePermission('calling:manage');
const owner = requirePermission('provider:manage');

const DAY = 86_400_000;
const roleOf = (req: Request) => req.membership!.role as Role;

/** Bolna's own words, as an answer to the person who pressed the button. */
async function ask<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof VoiceError) throw new AppError(err.kind === 'unknown' || err.kind === 'rate' ? 502 : 400, 'BOLNA_ERROR', err.message);
    throw err;
  }
}

async function settingsView(req: Request) {
  const ws = req.workspace!;
  const [a, plan] = await Promise.all([accountOf(ws), getEntitlements(ws._id)]);
  const used = await spending(ws);
  const manages = can(req.membership!, 'calling:manage');
  const panel = ws.panel ?? 'general';
  return {
    included: plan.features.aiCalls && plan.access,
    planName: plan.plan.name,
    enabled: a.enabled,
    problem: setupProblem(a),
    pausedReason: a.pausedReason ?? null,
    lastError: a.lastError ?? null,
    openNow: hoursOpen(a, ws.timezone, new Date()),
    currency: ws.currency,
    timezone: ws.timezone,
    ...used,
    monthlyCap: a.monthlyCap,
    dailyLimit: a.dailyLimit,
    hours: a.hours,
    ...(manages
      ? {
          account: { connected: !!a.apiKeyLast4, last4: a.apiKeyLast4 ?? null, agentId: a.agentId ?? '', agentName: a.agentName ?? null, scriptAt: a.scriptAt ?? null, testedAt: a.testedAt ?? null, serviceNumber: a.serviceNumber, promoNumber: a.promoNumber, maxSeconds: a.agentMaxSeconds ?? null },
          checklist: CHECKLIST.map((c) => ({ ...c, done: (a.checklist as Record<string, { by: string; at: string }> | null)?.[c.key] ?? null })),
          rules: { language: a.language, recorded: a.recorded, notes: Object.fromEntries(CALL_KINDS.map((k) => [k, String((a.notes as Record<string, string> | null)?.[k] ?? '')])), minuteRate: a.minuteRate, usdRate: a.usdRate, retries: a.retries, retryMinutes: a.retryMinutes, followUpTask: a.followUpTask, whatsappSummary: a.whatsappSummary, triggers: a.triggers },
          script: { opening: opening(a.language, a.recorded, 'Asha', ws.name), prompt: AGENT_PROMPT, tasks: CALL_KINDS.map((k) => ({ kind: k, label: KIND_LABEL[k], text: DEFAULT_TASKS[k][panel] })) },
          tools: { hasKey: !!a.toolTokenHash, booking: a.toolBooking },
          publicUrlReady: /^https:\/\//.test(env.PUBLIC_API_URL),
          bulkSize: BULK,
        }
      : {}),
  };
}

aiCallsRouter.get('/settings', view, async (req, res) => {
  res.json(await settingsView(req));
});

// ---- Bolna account ----

const uuid = z.string().trim().regex(/^[\w-]{8,64}$/, 'Paste the agent ID from Bolna.');
const phoneField = (req: Request, raw: string, field: string) => {
  if (!raw) return '';
  const p = normalizePhone(raw, req.workspace!.country ?? 'IN') ?? (isBusinessSeries(raw) || isBusinessSeries(`91${raw}`) ? `+91${raw.replace(/\D/g, '').slice(-10)}` : null);
  if (!p) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: ['Enter a valid phone number.'] });
  return p;
};

/** Saves the key and the agent once Bolna accepts them. */
aiCallsRouter.put('/account', manage, async (req, res) => {
  const input = parse(z.object({ apiKey: z.string().trim().min(8).max(300).optional().or(z.literal('')), agentId: uuid, serviceNumber: z.string().trim().max(20).default(''), promoNumber: z.string().trim().max(20).default('') }), req.body);
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const a = await accountOf(ws);
  const key = input.apiKey || (await keyOf(ws._id));
  if (!key) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { apiKey: ['Paste your Bolna API key.'] });
  const serviceNumber = phoneField(req, input.serviceNumber, 'serviceNumber');
  const promoNumber = phoneField(req, input.promoNumber, 'promoNumber');
  await ask(voice().account(key));
  const agent = await ask(voice().agent(key, input.agentId));
  const ready = !scriptProblem(agent) && a.agentId === input.agentId;
  await AiCallAccount.updateOne(
    { _id: a._id, workspaceId: ws._id },
    { $set: { ...(input.apiKey ? { apiKeyEnc: encryptSecret(input.apiKey), apiKeyLast4: input.apiKey.slice(-4) } : {}), agentId: input.agentId, agentName: agent.name, agentMaxSeconds: agent.maxSeconds, serviceNumber, promoNumber, testedAt: new Date(), lastError: null, ...(ready ? {} : { scriptAt: null, enabled: false }) } },
  );
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.account_saved', metadata: { agentId: input.agentId, keyChanged: !!input.apiKey } });
  res.json(await settingsView(req));
});

aiCallsRouter.post('/account/test', manage, async (req, res) => {
  const ws = req.workspace!;
  const a = await accountOf(ws);
  const key = await keyOf(ws._id);
  if (!key || !a.agentId) throw conflict('NOT_CONNECTED', 'Connect your Bolna account first.');
  const [me, agent] = await ask(Promise.all([voice().account(key), voice().agent(key, a.agentId)]));
  const wrong = scriptProblem(agent);
  await AiCallAccount.updateOne({ _id: a._id, workspaceId: ws._id }, { $set: { testedAt: new Date(), agentName: agent.name, agentMaxSeconds: agent.maxSeconds, lastError: null, ...(wrong ? { scriptAt: null, enabled: false } : { scriptAt: a.scriptAt ?? new Date() }) } });
  const wallet = me.wallet !== null && me.wallet <= 0 ? ' Your Bolna wallet is empty.' : '';
  res.json({ ok: !wrong, message: `Connected to ${agent.name || 'your agent'}.${wallet}${wrong ? ` ${wrong}` : ' The script is in place.'}`, settings: await settingsView(req) });
});

aiCallsRouter.delete('/account', manage, async (req, res) => {
  const ws = req.workspace!;
  await stopCalls(ws._id);
  await AiCallAccount.updateOne({ workspaceId: ws._id }, { $set: { enabled: false, apiKeyEnc: null, apiKeyLast4: null, agentId: null, agentName: null, scriptAt: null, toolTokenHash: null } });
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.account_removed' });
  res.json(await settingsView(req));
});

/** Replaces the agent's prompt and first words at Bolna with ours. */
aiCallsRouter.post('/account/script', manage, async (req, res) => {
  parse(z.object({ replace: z.literal(true) }), req.body);
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const a = await accountOf(ws);
  const key = await keyOf(ws._id);
  if (!key || !a.agentId) throw conflict('NOT_CONNECTED', 'Connect your Bolna account first.');
  // Whole hours only: the end is rounded down so that nothing rings late.
  const startHour = Math.min(23, Math.ceil(Number(a.hours.start.slice(0, 2)) + Number(a.hours.start.slice(3)) / 60));
  const endHour = Number(a.hours.end.slice(0, 2));
  await ask(voice().setUp(key, a.agentId, { welcome: WELCOME, prompt: AGENT_PROMPT, webhookUrl: webhookUrl(a.webhookToken), ...(endHour > startHour ? { startHour, endHour } : { startHour: 9, endHour: 21 }) }));
  const agent = await ask(voice().agent(key, a.agentId));
  const wrong = scriptProblem(agent);
  await AiCallAccount.updateOne({ _id: a._id, workspaceId: ws._id }, { $set: { scriptAt: wrong ? null : new Date(), agentMaxSeconds: agent.maxSeconds, lastError: wrong } });
  if (wrong) throw conflict('SCRIPT_NOT_SAVED', wrong);
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.script_saved', metadata: { agentId: a.agentId } });
  res.json(await settingsView(req));
});

// ---- rules ----

/** Commercial calls are only allowed between 9 and 21. */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 10:00.').refine((t) => t >= '09:00' && t <= '21:00', 'Calls are only allowed between 09:00 and 21:00.');
const rulesSchema = z
  .object({
    language: z.enum(['hinglish', 'hindi', 'english']),
    recorded: z.boolean(),
    notes: z.object(Object.fromEntries(CALL_KINDS.map((k) => [k, z.string().trim().max(1000)])) as Record<CallKind, z.ZodString>).partial(),
    hours: z.object({ start: hhmm, end: hhmm, days: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day.').max(7) }).refine((h) => h.start < h.end, { message: 'The end must be after the start.', path: ['end'] }),
    dailyLimit: z.number().int().min(1).max(2000),
    monthlyCap: z.number().int().min(100, 'Enter an amount.').max(1_000_000_000),
    minuteRate: z.number().int().min(1, 'Enter an amount.').max(1_000_000),
    usdRate: z.number().min(0.01, 'Enter the rate.').max(100_000),
    retries: z.number().int().min(0).max(2),
    retryMinutes: z.number().int().min(15).max(1440),
    followUpTask: z.boolean(),
    whatsappSummary: z.boolean(),
    triggers: z.object({
      newLead: z.object({ enabled: z.boolean(), delayMinutes: z.number().int().min(0).max(1440), formConsent: z.boolean() }),
      appointment: z.object({ enabled: z.boolean(), hoursBefore: z.number().int().min(2).max(72) }),
      feeDue: z.object({ enabled: z.boolean(), daysAfter: z.number().int().min(0).max(30) }),
    }),
  })
  .partial();

aiCallsRouter.put('/rules', manage, async (req, res) => {
  const input = parse(rulesSchema, req.body);
  const ws = req.workspace!;
  const a = await accountOf(ws);
  const set: Record<string, unknown> = { ...input };
  if (input.notes) set.notes = { ...(a.notes as Record<string, string>), ...input.notes };
  // Bills that were due before this moment are not called.
  if (input.triggers?.feeDue.enabled && !a.triggers.feeDue.enabled) set['since.feeDue'] = dayIn(ws.timezone);
  await AiCallAccount.updateOne({ _id: a._id, workspaceId: ws._id }, { $set: set });
  resetDomainInterest(ws._id);
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.rules_updated', metadata: { changed: Object.keys(input), ...(input.triggers ? { triggers: input.triggers } : {}), ...(input.monthlyCap ? { monthlyCap: input.monthlyCap } : {}) } });
  res.json(await settingsView(req));
});

aiCallsRouter.put('/checklist', owner, async (req, res) => {
  const { key, done } = parse(z.object({ key: z.enum(CHECKLIST.map((c) => c.key) as [string, ...string[]]), done: z.boolean() }), req.body);
  const ws = req.workspace!;
  const a = await accountOf(ws);
  await AiCallAccount.updateOne({ _id: a._id, workspaceId: ws._id }, done ? { $set: { [`checklist.${key}`]: { by: req.user!.name, at: new Date() } } } : { $unset: { [`checklist.${key}`]: 1 }, $set: { enabled: false } });
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.checklist', metadata: { item: key, confirmed: done } });
  res.json(await settingsView(req));
});

aiCallsRouter.post('/on', owner, async (req, res) => {
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  await turnOn(await accountOf(ws));
  resetDomainInterest(ws._id);
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.turned_on' });
  res.json(await settingsView(req));
});

/** The stop button. Anyone who may start calls may stop them. */
aiCallsRouter.post('/off', call, async (req, res) => {
  const ws = req.workspace!;
  await AiCallAccount.updateOne({ workspaceId: ws._id }, { $set: { enabled: false, pausedReason: null } });
  await AiCallRun.updateMany({ workspaceId: ws._id, status: 'running' }, { $set: { status: 'stopped', stoppedAt: new Date() } });
  const result = await stopCalls(ws._id);
  resetDomainInterest(ws._id);
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.turned_off', metadata: result });
  res.json({ ...result, settings: await settingsView(req) });
});

// ---- tools the agent uses during a call ----

const toolSpecs = (token: string, booking: boolean) => {
  const url = (name: string) => `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/webhooks/ai-call-tools/${name}`;
  const spec = (name: string, description: string, said: string, properties: Record<string, { type: string; description: string }>) => ({
    name,
    description,
    pre_call_message: said,
    parameters: { type: 'object', properties, required: Object.keys(properties) },
    key: 'custom_task',
    value: { method: 'POST', url: url(name), param: Object.fromEntries(Object.keys(properties).map((k) => [k, `%(${k})s`])), api_token: `Bearer ${token}`, headers: { 'Content-Type': 'application/json' } },
  });
  const ref = { zc_ref: { type: 'string', description: 'The call reference from the prompt.' } };
  return [
    ...(booking
      ? [
          spec('get_slots', 'Use when the person wants an appointment, a visit or a demo class. Returns free times for a day.', 'One moment, I am checking the free times.', { ...ref, day: { type: 'string', description: 'The day the person wants, as YYYY-MM-DD.' } }),
          spec('book_slot', 'Use only after the person agreed to one of the free times from get_slots.', 'One moment, I am booking it.', { ...ref, start_at: { type: 'string', description: 'The start_at value of the chosen time, copied exactly.' } }),
        ]
      : []),
    spec('call_result', 'Use before the call ends, once, to say how it went.', '', { ...ref, result: { type: 'string', description: 'One of: interested, callback, wants_person, emergency, not_interested, do_not_call.' }, note: { type: 'string', description: 'One short sentence for the team. No illness, medicine or treatment.' } }),
  ];
};

/** A new key for the agent's tools. It is shown once; the old one stops working. */
aiCallsRouter.post('/tools', manage, async (req, res) => {
  const { booking } = parse(z.object({ booking: z.boolean() }), req.body);
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const a = await accountOf(ws);
  const token = `zct_${randomBytes(32).toString('base64url')}`;
  await AiCallAccount.updateOne({ _id: a._id, workspaceId: ws._id }, { $set: { toolTokenHash: hashToken(token), toolBooking: booking } });
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.tool_key_created', metadata: { booking } });
  res.status(201).json({ functions: toolSpecs(token, booking), settings: await settingsView(req) });
});

aiCallsRouter.delete('/tools', manage, async (req, res) => {
  await AiCallAccount.updateOne({ workspaceId: req.workspace!._id }, { $set: { toolTokenHash: null, toolBooking: false } });
  res.json(await settingsView(req));
});

// ---- calls ----

const toCall = (c: AiCallDoc) => ({
  id: String(c._id),
  contactId: String(c.contactId),
  name: c.name || c.phone,
  phone: c.phone,
  kind: c.kind,
  kindLabel: KIND_LABEL[c.kind as CallKind],
  status: c.status,
  outcome: c.outcome ?? null,
  reason: c.reason ?? null,
  tries: c.attempts.length,
  seconds: c.seconds,
  cost: c.cost,
  nextAt: c.status === 'queued' ? c.nextAt : null,
  at: c.attempts.at(-1)?.at ?? c.createdAt,
  hasRecording: c.hasRecording,
  appointmentId: c.appointmentId ? String(c.appointmentId) : null,
  taskId: c.taskId ? String(c.taskId) : null,
  whatsapp: c.whatsapp ?? null,
  runId: c.runId ? String(c.runId) : null,
});

/** People who work through their own list see the calls to their own contacts. */
async function scope(req: Request): Promise<FilterQuery<AiCallDoc>> {
  const workspaceId = req.workspace!._id;
  if (!seesOwnOnly(roleOf(req))) return { workspaceId };
  return { workspaceId, contactId: { $in: await Contact.distinct('_id', { workspaceId, ownerId: req.user!._id }) } };
}

aiCallsRouter.get('/calls', view, async (req, res) => {
  const q = parse(z.object({ show: z.enum(['all', 'waiting', 'answered', 'not_called']).default('all'), runId: z.string().regex(/^[a-f0-9]{24}$/).optional(), contactId: z.string().regex(/^[a-f0-9]{24}$/).optional(), before: z.string().datetime({ offset: true }).optional() }), req.query);
  const statuses = { all: CALL_STATUSES, waiting: ['queued', 'placing', 'calling'], answered: ['done'], not_called: ['skipped', 'failed', 'stopped'] }[q.show];
  const filter: FilterQuery<AiCallDoc> = { $and: [await scope(req), { status: { $in: statuses } }, ...(q.runId ? [{ runId: new Types.ObjectId(q.runId) }] : []), ...(q.contactId ? [{ contactId: new Types.ObjectId(q.contactId) }] : []), ...(q.before ? [{ createdAt: { $lt: new Date(q.before) } }] : [])], workspaceId: req.workspace!._id };
  const rows = await AiCall.find(filter).sort({ createdAt: -1 }).limit(51);
  res.json({ calls: rows.slice(0, 50).map(toCall), more: rows.length > 50 ? rows[49]!.createdAt : null });
});

aiCallsRouter.get('/calls/:id', view, async (req, res) => {
  const mine = await scope(req);
  const full = can(req.membership!, 'calling:manage');
  const c = await AiCall.findOne({ $and: [mine], workspaceId: req.workspace!._id, _id: objectId(req.params.id, 'Call') }).select('+transcript +summary');
  if (!c) throw notFound('Call not found.');
  if (full && c.transcript) await audit(req, { workspaceId: req.workspace!._id, action: 'ai_calls.transcript_opened', targetType: 'ai_call', targetId: c.id as string });
  // What people say on the phone can be private (a clinic): owners and admins only.
  res.json({ call: { ...toCall(c), attempts: c.attempts.map((a) => ({ at: a.at, result: a.result, seconds: a.seconds, cost: a.cost })), note: c.toolNote, ...(full ? { transcript: c.transcript, summary: c.summary, recording: c.hasRecording ? recordingLink(c.id as string) : null } : {}) } });
});

const NEW_EXPIRY: Record<CallKind, number> = { new_lead: 2 * DAY, re_engage: 7 * DAY, fee_due: 3 * DAY, appointment: 3 * DAY };

/** Calls one person. The answer says whether it is ringing, waiting or not allowed, and why. */
aiCallsRouter.post('/calls', call, async (req, res) => {
  const input = parse(z.object({ contactId: z.string().regex(/^[a-f0-9]{24}$/), kind: z.enum(CALL_KINDS), requestId: z.string().min(8).max(64), consentHow: z.string().trim().max(200).default('') }), req.body);
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const a = await accountOf(ws);
  if (!a.enabled) throw conflict('AI_CALLS_OFF', a.pausedReason ?? setupProblem(a) ?? 'Turn AI calls on first.');
  const contact = await Contact.findOne({ _id: input.contactId, workspaceId: ws._id });
  if (!contact) throw notFound('Contact not found.');
  let state = (await consentStates(ws._id, [contact])).get(contact.id as string);
  if (state === 'unknown' && input.consentHow) {
    await recordConsent(ws._id, [contact._id], true, input.consentHow, req.user!.name);
    state = 'given';
  }
  const problem = personProblem(contact, state);
  if (problem) throw conflict('NOT_ALLOWED', `This person was not called: ${problem.toLowerCase()}.`);
  let about: { refId?: Types.ObjectId; refAt?: Date } = {};
  if (input.kind === 'fee_due') {
    const i = await FeeInvoice.findOne({ workspaceId: ws._id, contactId: contact._id, status: { $in: ['open', 'partial'] } }).sort({ dueDate: 1 }).select('_id').lean();
    if (!i) throw conflict('NOTHING_DUE', 'Nothing is due for this person.');
    about = { refId: i._id };
  }
  if (input.kind === 'appointment') {
    const ap = await Appointment.findOne({ workspaceId: ws._id, contactId: contact._id, status: { $in: ['scheduled', 'confirmed'] }, startAt: { $gt: new Date() } }).sort({ startAt: 1 }).select('startAt').lean();
    if (!ap) throw conflict('NO_APPOINTMENT', 'This person has no upcoming appointment.');
    about = { refId: ap._id, refAt: ap.startAt };
  }
  const { call: planned, created } = await queueCall(ws._id, { contact, kind: input.kind, triggerKey: `person:${contact._id}:${input.requestId}`, expiresAt: new Date(Date.now() + NEW_EXPIRY[input.kind]), by: req.user!.name, ...about });
  if (created) {
    await audit(req, { workspaceId: ws._id, action: 'ai_calls.person_called', targetType: 'contact', targetId: contact.id as string, metadata: { kind: input.kind } });
    await placeDue(ws);
  }
  res.status(created ? 201 : 200).json({ call: toCall((await AiCall.findOne({ _id: planned._id, workspaceId: ws._id }))!) });
});

aiCallsRouter.post('/calls/:id/stop', call, async (req, res) => {
  const ws = req.workspace!;
  const c = await AiCall.findOne({ _id: objectId(req.params.id, 'Call'), workspaceId: ws._id });
  if (!c) throw notFound('Call not found.');
  const r = await stopCalls(ws._id, { _id: c._id });
  res.json({ ...r, call: toCall((await AiCall.findOne({ _id: c._id, workspaceId: ws._id }))!) });
});

aiCallsRouter.post('/consent', requirePermission('contacts:manage'), async (req, res) => {
  const { contactId, given, how } = parse(z.object({ contactId: z.string().regex(/^[a-f0-9]{24}$/), given: z.boolean(), how: z.string().trim().max(200).default('') }).refine((v) => !v.given || v.how, { message: 'Write how they agreed.', path: ['how'] }), req.body);
  const workspaceId = req.workspace!._id;
  const contact = await Contact.findOne({ _id: contactId, workspaceId, ...(seesOwnOnly(roleOf(req)) ? { ownerId: { $in: [null, req.user!._id] } } : {}) }).select('_id rm').lean();
  if (!contact) throw notFound('Contact not found.');
  await recordConsent(workspaceId, [contact._id], given, how, req.user!.name);
  await audit(req, { workspaceId, action: 'ai_calls.consent', targetType: 'contact', targetId: contactId, metadata: { given } });
  res.json({ consent: (await consentStates(workspaceId, [contact as unknown as ContactDoc])).get(contactId) });
});

// ---- lists ----

const MAX_RUN = 1000;
const listSchema = z
  .object({
    name: z.string().trim().max(120).default(''),
    kind: z.enum(['new_lead', 're_engage']),
    contactIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(MAX_RUN).optional(),
    listId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
    /** Nobody has written, and they were added, at least this many days ago. */
    quietDays: z.number().int().min(7).max(1000).optional(),
    consentHow: z.string().trim().max(200).default(''),
  })
  .refine((v) => [v.contactIds?.length, v.listId, v.quietDays].filter(Boolean).length === 1, { message: 'Choose who to call.', path: ['contactIds'] });

async function chosen(req: Request, input: z.infer<typeof listSchema>) {
  const workspaceId = req.workspace!._id;
  if (input.contactIds?.length) return Contact.find({ workspaceId, _id: { $in: input.contactIds } });
  if (input.listId) {
    if (!(await ContactList.exists({ _id: input.listId, workspaceId }))) throw notFound('List not found.');
    return Contact.find({ workspaceId, lists: new Types.ObjectId(input.listId) }).sort({ _id: 1 }).limit(MAX_RUN + 1);
  }
  const before = new Date(Date.now() - input.quietDays! * DAY);
  // Education knows which enquiries are still open or lost; admitted students are left out.
  const ids = req.workspace!.panel === 'education' ? await Enquiry.distinct('contactId', { workspaceId, status: { $in: ['open', 'lost'] }, createdAt: { $lt: before } }) : null;
  return Contact.find({ workspaceId, createdAt: { $lt: before }, $or: [{ lastInboundAt: null }, { lastInboundAt: { $lt: before } }], lifecycleStage: { $nin: ['won', 'customer', 'converted'] }, ...(ids ? { _id: { $in: ids } } : {}) }).sort({ _id: 1 }).limit(MAX_RUN + 1);
}

async function describe(ws: NonNullable<Request['workspace']>, a: AiCallAccountDoc, run: AiCallRunDoc) {
  const contacts = await Contact.find({ workspaceId: ws._id, _id: { $in: run.contactIds } });
  const states = await consentStates(ws._id, contacts);
  const skipped = new Map<string, number>();
  let callable = 0;
  for (const c of contacts) {
    const state = states.get(c.id as string);
    const problem = personProblem(c, state === 'unknown' && run.consentHow ? 'given' : state);
    if (problem) skipped.set(problem, (skipped.get(problem) ?? 0) + 1);
    else callable += 1;
  }
  const series = ws.country === 'IN' && run.contactIds.length > BULK && !isBusinessSeries(numberFor(a, run.kind as CallKind)) ? `Lists of more than ${BULK} people in India need a 140 or 1600 series number. Add it in the setup.` : null;
  const { spent, held } = await spending(ws);
  return {
    total: run.contactIds.length,
    callable,
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    /** Two minutes a call, answered at the first try; and the longest calls with every retry. */
    estimate: { likely: callable * costOf(a, 120), most: callable * (1 + a.retries) * costOf(a, maxSeconds(a)) },
    left: Math.max(0, a.monthlyCap - spent - held),
    days: Math.ceil(callable / a.dailyLimit),
    problem: !a.enabled ? (a.pausedReason ?? setupProblem(a) ?? 'Turn AI calls on first.') : (series ?? (callable ? null : 'Nobody on this list can be called.')),
  };
}

aiCallsRouter.post('/runs', call, async (req, res) => {
  const input = parse(listSchema, req.body);
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const contacts = await chosen(req, input);
  if (!contacts.length) throw conflict('NOBODY', 'Nobody matches this choice.');
  if (contacts.length > MAX_RUN) throw conflict('TOO_MANY', `Choose at most ${MAX_RUN} people at a time.`);
  // Previews nobody started.
  await AiCallRun.deleteMany({ workspaceId: ws._id, status: 'preview', createdAt: { $lt: new Date(Date.now() - DAY) } });
  const run = await AiCallRun.create({ workspaceId: ws._id, kind: input.kind, name: input.name || KIND_LABEL[input.kind], contactIds: contacts.map((c) => c._id), consentHow: input.consentHow, by: req.user!.name });
  res.status(201).json({ id: run.id as string, preview: await describe(ws, await accountOf(ws), run) });
});

aiCallsRouter.post('/runs/:id/start', call, async (req, res) => {
  const ws = req.workspace!;
  await assertFeature(ws._id, 'aiCalls');
  const _id = objectId(req.params.id, 'List');
  const [run, a] = await Promise.all([AiCallRun.findOne({ _id, workspaceId: ws._id }), accountOf(ws)]);
  if (!run) throw notFound('List not found.');
  if (run.status !== 'preview') throw conflict('ALREADY_STARTED', 'This list was already started.');
  const { problem } = await describe(ws, a, run);
  if (problem) throw conflict('NOT_READY', problem);
  const started = await AiCallRun.findOneAndUpdate({ _id, workspaceId: ws._id, status: 'preview' }, { $set: { status: 'running', startedAt: new Date() } }, { new: true });
  if (!started) throw conflict('ALREADY_STARTED', 'This list was already started.');
  const contacts = await Contact.find({ workspaceId: ws._id, _id: { $in: run.contactIds } });
  if (run.consentHow) {
    const states = await consentStates(ws._id, contacts);
    await recordConsent(ws._id, contacts.filter((c) => states.get(c.id as string) === 'unknown').map((c) => c._id), true, run.consentHow, req.user!.name);
  }
  // Everyone gets a line, also those who may not be called: the check before the call writes why.
  await queueCalls(ws._id, contacts.map((contact) => ({ contact, kind: run.kind as CallKind, triggerKey: `list:${run._id}:${contact._id}`, runId: run._id, expiresAt: new Date(Date.now() + NEW_EXPIRY.re_engage), by: req.user!.name })));
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.list_started', targetType: 'ai_call_run', targetId: run.id as string, metadata: { people: contacts.length, consent: run.consentHow } });
  await placeDue(ws);
  res.json({ ok: true });
});

aiCallsRouter.post('/runs/:id/stop', call, async (req, res) => {
  const ws = req.workspace!;
  const _id = objectId(req.params.id, 'List');
  const run = await AiCallRun.findOneAndUpdate({ _id, workspaceId: ws._id, status: 'running' }, { $set: { status: 'stopped', stoppedAt: new Date() } });
  if (!run) throw notFound('This list is not running.');
  const r = await stopCalls(ws._id, { runId: _id });
  await audit(req, { workspaceId: ws._id, action: 'ai_calls.list_stopped', targetType: 'ai_call_run', targetId: String(_id), metadata: r });
  res.json(r);
});

aiCallsRouter.get('/runs', call, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const runs = await AiCallRun.find({ workspaceId, status: { $ne: 'preview' } }).sort({ createdAt: -1 }).limit(30).lean();
  const counts = await AiCall.aggregate<{ _id: { run: Types.ObjectId; status: string }; n: number; cost: number }>([{ $match: { workspaceId, runId: { $in: runs.map((r) => r._id) } } }, { $group: { _id: { run: '$runId', status: '$status' }, n: { $sum: 1 }, cost: { $sum: '$cost' } } }]);
  res.json({
    runs: runs.map((r) => {
      const mine = counts.filter((c) => String(c._id.run) === String(r._id));
      const n = (...s: string[]) => mine.filter((c) => s.includes(c._id.status)).reduce((x, c) => x + c.n, 0);
      const waiting = n('queued', 'placing', 'calling');
      return { id: String(r._id), name: r.name, kind: r.kind, status: r.status === 'running' && !waiting ? 'finished' : r.status, by: r.by ?? null, startedAt: r.startedAt, total: r.contactIds.length, waiting, done: n('done'), notCalled: n('skipped', 'failed', 'stopped'), cost: mine.reduce((x, c) => x + c.cost, 0) };
    }),
  });
});

// ---- recordings: played through our server, so the Bolna key never reaches the browser ----

const sign = (id: string, exp: number) => createHmac('sha256', env.JWT_ACCESS_SECRET).update(`ai-call-recording:${id}:${exp}`).digest('base64url');
function recordingLink(id: string): string {
  const exp = Date.now() + 10 * 60_000;
  return `/api/ai-calls/recordings/${id}?exp=${exp}&sig=${sign(id, exp)}`;
}

export const aiCallRecordingRouter = Router();
aiCallRecordingRouter.get('/recordings/:id', async (req, res) => {
  const { id } = req.params;
  const exp = Number(req.query.exp);
  const [a, b] = [Buffer.from(String(req.query.sig ?? '')), Buffer.from(sign(id, exp))];
  if (!Types.ObjectId.isValid(id) || !(exp > Date.now()) || a.length !== b.length || !timingSafeEqual(a, b)) throw notFound('This recording link has expired. Open it again.');
  const c = await AiCall.findOne({ _id: id, hasRecording: true }).setOptions({ skipTenantScope: true }).select('workspaceId executionId').lean();
  const key = c?.executionId ? await keyOf(c.workspaceId) : null;
  const upstream = key ? await voice().recording(key, c!.executionId!, req.get('range')).catch(() => null) : null;
  if (!upstream?.ok || !upstream.body) throw new AppError(502, 'RECORDING_UNAVAILABLE', 'Bolna did not give the recording. Try again in a minute.');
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

// ---- public: Bolna's webhook and the agent's tools ----

export const aiCallsWebhookRouter = Router();
const json = express.json({ limit: '1mb' });

/**
 * Bolna does not sign webhooks. The address holds a secret of the workspace, and the body is
 * only used to know which call to read back from Bolna.
 */
aiCallsWebhookRouter.post('/ai-calls/:token', json, async (req, res) => {
  const account = await AiCallAccount.findOne({ webhookToken: String(req.params.token) }).setOptions({ skipTenantScope: true }).select('workspaceId').lean();
  if (!account) throw notFound();
  const executionId = String((req.body as { id?: unknown } | undefined)?.id ?? '');
  if (/^[\w-]{8,80}$/.test(executionId)) await enqueue('aicalls.result', { workspaceId: String(account.workspaceId), executionId });
  res.json({ ok: true });
});

const TOOL_RESULTS = ['interested', 'callback', 'wants_person', 'emergency', 'not_interested', 'do_not_call'] as const;

/** Bolna sends the key of the workspace as the Authorization header, as set in the function. The call must be going on right now. */
aiCallsWebhookRouter.post('/ai-call-tools/:tool', json, async (req, res) => {
  const token = /^Bearer (zct_[\w-]{20,})$/.exec(req.get('authorization') ?? '')?.[1];
  const account = token ? await AiCallAccount.findOne({ toolTokenHash: hashToken(token) }).setOptions({ skipTenantScope: true }) : null;
  if (!account) {
    res.status(401).json({ error: 'Not allowed.' });
    return;
  }
  const { workspaceId } = account;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const c = await AiCall.findOne({ workspaceId, ref: String(body.zc_ref ?? ''), status: { $in: ['placing', 'calling'] } });
  const ws = c && (await Workspace.findById(workspaceId));
  if (!c || !ws) {
    res.json({ error: 'This call reference is not known. Say that a person from the team will call back.' });
    return;
  }
  const tool = req.params.tool;
  if (tool === 'call_result') {
    const result = TOOL_RESULTS.find((r) => r === String(body.result ?? '').trim());
    if (!result) return void res.json({ error: `result must be one of: ${TOOL_RESULTS.join(', ')}.` });
    await AiCall.updateOne({ _id: c._id, workspaceId }, { $set: { toolOutcome: result, toolNote: String(body.note ?? '').slice(0, 500) } });
    // Not after the call: someone should ring now.
    if (result === 'emergency') await addTask(workspaceId, c, `Call now, possible emergency: ${c.name || c.phone}`, 'urgent', 'Said during an AI call.');
    return void res.json({ ok: true });
  }
  if (!account.toolBooking || (tool !== 'get_slots' && tool !== 'book_slot')) return void res.status(404).json({ error: 'Booking is not switched on. Say that the team will call to fix a time.' });
  if (tool === 'get_slots') {
    const today = dayIn(ws.timezone);
    const wanted = /^\d{4}-\d{2}-\d{2}$/.test(String(body.day ?? '')) && String(body.day) >= today ? String(body.day) : today;
    // The wanted day, or the next days when it is full.
    for (let i = 0; i < 7; i++) {
      const day = dayIn('UTC', new Date(Date.parse(`${wanted}T00:00:00Z`) + i * DAY));
      const slots = await freeSlots(workspaceId, ws.timezone, { date: day, durationMinutes: 30 });
      if (slots.length) {
        const step = Math.max(1, Math.floor(slots.length / 6));
        return void res.json({ slots: slots.filter((_, n) => n % step === 0).slice(0, 6).map((s) => ({ start_at: s.startAt, say: whenLabel(new Date(s.startAt), ws.timezone) })) });
      }
    }
    return void res.json({ slots: [], say: 'There is no free time in the next days. The team will call to fix a time.' });
  }
  const startAt = new Date(String(body.start_at ?? ''));
  if (Number.isNaN(startAt.getTime())) return void res.json({ error: 'start_at must be copied from get_slots.' });
  // One booking per call, also when the agent asks twice.
  const claimed = await AiCall.findOneAndUpdate({ _id: c._id, workspaceId, appointmentId: null, $or: [{ bookingAt: null }, { bookingAt: { $lt: new Date(Date.now() - 60_000) } }] }, { $set: { bookingAt: new Date() } });
  if (!claimed) return void res.json(c.appointmentId ? { ok: true, say: 'It is already booked.' } : { error: 'The booking is being made. Wait a moment.' });
  try {
    const appt = await bookSlot(ws, { startAt, serviceId: null, doctorId: null, durationMinutes: 30, contactId: c.contactId, service: ws.panel === 'education' ? 'Demo class' : ws.panel === 'clinic' ? 'Visit' : 'Appointment', source: 'calling' }, 'AI assistant');
    await AiCall.updateOne({ _id: c._id, workspaceId }, { $set: { appointmentId: appt._id } });
    const at = whenLabel(appt.startAt, ws.timezone);
    res.json({ ok: true, say: appt.status === 'requested' ? `The request for ${at} is noted. The team will confirm it.` : `Booked for ${at}.` });
  } catch (err) {
    await AiCall.updateOne({ _id: c._id, workspaceId }, { $set: { bookingAt: null } });
    if (!(err instanceof AppError)) logger.error({ err }, 'Booking from an AI call failed');
    res.json({ error: err instanceof AppError && err.code === 'SLOT_TAKEN' ? 'That time was just taken. Offer another one.' : 'It could not be booked. Say that the team will call to fix a time.' });
  }
});
