import { Router, type Request } from 'express';
import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { commerceSettings } from '../commerce/catalog.service.js';
import { FeeInvoice, type FeeInvoiceDoc } from '../fees/fees.model.js';
import { balanceOf, dayIn, dayLabel } from '../fees/fees.service.js';
import { Message } from '../messages/message.model.js';
import { addDays, isRealDate } from '../reminders/schedule.js';
import { cancelMandate, requestMandate, retryCharge } from './autopay.service.js';
import { AutopayCharge, CollectionSettings, DEFAULT_STEPS, EXTRA_STEPS, Mandate, ReminderRun, type ChargeDoc, type CollectionSettingsDoc, type MandateDoc, type ReminderRunDoc } from './collections.model.js';
import { MAX_MANDATE, PIN_FREE } from './razorpayRecurring.js';
import { anchorOf, collectionSettings, messageKey, quietOf } from './reminders.service.js';

/** Mounted at /api/workspaces/:workspaceId/fees/collections. */
export const collectionsRouter = Router({ mergeParams: true });

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');
const day = z.string().refine(isRealDate, 'Choose a date.');
const today = (req: Request) => dayIn(req.workspace!.timezone);

// ---- settings ----

async function settingsView(s: CollectionSettingsDoc) {
  const commerce = await commerceSettings(s.workspaceId);
  return {
    reminders: { enabled: !!s.reminders?.enabled, steps: DEFAULT_STEPS.map((d) => ({ key: d.key, kind: d.kind, enabled: true, days: d.days as number, ...pickStep(s, d.key) })), extra: EXTRA_STEPS.map((d) => ({ key: d.key, kind: d.kind, enabled: false, days: d.days as number, ...pickStep(s, d.key) })) },
    quiet: quietOf(s),
    autopay: { enabled: !!s.autopay?.enabled, razorpay: !!(commerce.razorpayKeyId && commerce.razorpaySecretEnc), maxAmount: MAX_MANDATE, pinFree: PIN_FREE },
    approvals: { enabled: !!s.approvals?.enabled },
    receiptFile: { enabled: !!s.receiptFile?.enabled },
    onlinePayment: commerce.online !== 'none',
  };
}
function pickStep(s: CollectionSettingsDoc, key: string) {
  const x = s.reminders?.steps.find((v) => v.key === key);
  return x ? { enabled: x.enabled, days: x.days } : {};
}

collectionsRouter.get('/settings', requirePermission('workspace:update'), async (req, res) => {
  res.json(await settingsView(await collectionSettings(req.workspace!._id)));
});

const settingsSchema = z.object({
  reminders: z
    .object({ enabled: z.boolean(), steps: z.array(z.object({ key: z.enum(['before', 'due', 'after', 'call', 'owner']), enabled: z.boolean(), days: z.number().int().min(-30).max(90) })).length(DEFAULT_STEPS.length), extra: z.array(z.object({ key: z.enum(['early', 'late']), enabled: z.boolean(), days: z.number().int().min(-30).max(90) })).max(EXTRA_STEPS.length).optional() })
    .superRefine((v, ctx) => {
      const days = new Map(v.steps.map((s) => [s.key, s.days]));
      const bad = (message: string) => ctx.addIssue({ code: 'custom', path: ['steps'], message });
      if (days.size !== DEFAULT_STEPS.length) bad('Send every step once.');
      else if (days.get('due') !== 0) bad('The due day step is always on the due day.');
      else if (!(days.get('before')! < 0)) bad('The first reminder must be before the due date.');
      else if (!(days.get('after')! > 0 && days.get('after')! < days.get('call')! && days.get('call')! < days.get('owner')!)) bad('After the due date, each step must be on a later day than the one before.');
      const extra = new Map(v.extra?.map((s) => [s.key, s.days]));
      if (extra.has('early') && !(extra.get('early')! < days.get('before')!)) bad('The early reminder must be before the first one.');
      if (extra.has('late') && !(extra.get('late')! > days.get('after')!)) bad('The second late reminder must be after the first one.');
    })
    .optional(),
  quiet: z.object({ start: time, end: time }).optional(),
  autopay: z.object({ enabled: z.boolean() }).optional(),
  approvals: z.object({ enabled: z.boolean() }).optional(),
  receiptFile: z.object({ enabled: z.boolean() }).optional(),
});
collectionsRouter.patch('/settings', requirePermission('workspace:update'), async (req, res) => {
  const body = parse(settingsSchema, req.body);
  const workspaceId = req.workspace!._id;
  const before = await collectionSettings(workspaceId);
  const set: Record<string, unknown> = {};
  if (body.reminders) {
    const wasOn = !!before.reminders?.enabled;
    set['reminders.enabled'] = body.reminders.enabled;
    // A screen that does not know the extra steps leaves them as they are.
    const extra = body.reminders.extra ?? EXTRA_STEPS.flatMap((d) => (before.reminders?.steps.some((x) => x.key === d.key) ? [{ key: d.key, enabled: false, days: d.days as number, ...pickStep(before, d.key) }] : []));
    set['reminders.steps'] = [...body.reminders.steps, ...extra].map((s) => {
      const old = before.reminders?.steps.find((x) => x.key === s.key);
      // Switched on or moved: it starts with the bills whose turn is today, not with old ones.
      const same = wasOn && old?.enabled && old.days === s.days && old.since;
      return { ...s, since: body.reminders!.enabled && s.enabled ? (same || today(req)) : null };
    });
  }
  if (body.quiet) set.quiet = body.quiet;
  if (body.autopay) set['autopay.enabled'] = body.autopay.enabled;
  if (body.approvals) set['approvals.enabled'] = body.approvals.enabled;
  if (body.receiptFile) set['receiptFile.enabled'] = body.receiptFile.enabled;
  const s = (await CollectionSettings.findOneAndUpdate({ workspaceId }, { $set: set }, { new: true }))!;
  await audit(req, { workspaceId, action: 'collections.settings_updated', metadata: body });
  res.json(await settingsView(s));
});

// ---- one bill ----

async function load(req: Request): Promise<FeeInvoiceDoc> {
  const invoice = await FeeInvoice.findOne({ _id: objectId(req.params.id, 'Bill'), workspaceId: req.workspace!._id });
  if (!invoice) throw notFound('Bill not found.');
  return invoice;
}

const publicMandate = (m: MandateDoc) => ({ id: m.id as string, subjectId: String(m.subjectId), subjectName: m.subjectName, status: m.status, maxAmount: m.maxAmount, expireAt: m.expireAt, linkUrl: m.status === 'link_sent' ? (m.linkUrl ?? null) : null, linkExpireAt: m.linkExpireAt ?? null, error: m.error ?? null, approvedAt: m.approvedAt ?? null, history: m.history.map((h) => ({ at: h.at, text: h.text, by: h.by ?? null })) });
const publicCharge = (c: ChargeDoc) => ({ id: c.id as string, invoiceId: String(c.invoiceId), amount: c.amount, currency: c.currency, status: c.status, debitAfter: c.debitAfter ?? null, reason: c.reason, fallback: c.fallback, fallbackReason: c.fallbackReason, attempt: c.attempt, at: c.updatedAt });

/** What became of the steps. A message that WhatsApp could not deliver is shown as not sent. */
async function publicRuns(req: Request, runs: ReminderRunDoc[]) {
  const sent = runs.filter((r) => r.kind === 'message' && r.status === 'done');
  const messages = await Message.find({ workspaceId: req.workspace!._id, idempotencyKey: { $in: sent.map(messageKey) } }).select('idempotencyKey status').lean();
  return runs.map((r) => {
    const delivery = messages.find((m) => m.idempotencyKey === messageKey(r))?.status ?? null;
    const undelivered = delivery === 'failed';
    return { id: r.id as string, invoiceId: String(r.invoiceId), subjectName: r.subjectName, title: r.title, step: r.step, kind: r.kind, status: undelivered ? 'failed' : r.status, delivery, reason: undelivered ? 'WhatsApp could not deliver it. The chat shows why.' : r.reason, at: r.createdAt };
  });
}

collectionsRouter.get('/bills/:id', requirePermission('fees:view'), async (req, res) => {
  const invoice = await load(req);
  const workspaceId = req.workspace!._id;
  const [s, runs, mandate, charges] = await Promise.all([
    collectionSettings(workspaceId),
    ReminderRun.find({ workspaceId, invoiceId: invoice._id }).sort({ createdAt: -1 }).limit(20),
    Mandate.findOne({ workspaceId, subjectId: invoice.subjectId, status: { $ne: 'creating' } }).sort({ createdAt: -1 }),
    AutopayCharge.find({ workspaceId, invoiceId: invoice._id }).sort({ createdAt: -1 }).limit(10),
  ]);
  res.json({ remindersOn: !!s.reminders?.enabled, autopayOn: !!s.autopay?.enabled, limits: { maxAmount: MAX_MANDATE, pinFree: PIN_FREE }, runs: await publicRuns(req, runs), mandate: mandate ? publicMandate(mandate) : null, charges: charges.map(publicCharge) });
});

const holdSchema = z.object({ paused: z.boolean().default(false), until: day.nullable().default(null), promise: day.nullable().default(null), note: z.string().trim().max(300).default('') });
collectionsRouter.put('/bills/:id/hold', requirePermission('fees:link'), async (req, res) => {
  const body = parse(
    holdSchema.superRefine((v, ctx) => {
      if (v.promise && v.promise < today(req)) ctx.addIssue({ code: 'custom', path: ['promise'], message: 'Choose today or a later day.' });
      if (v.paused && v.until && v.until <= today(req)) ctx.addIssue({ code: 'custom', path: ['until'], message: 'Choose a later day.' });
    }),
    req.body,
  );
  const invoice = await load(req);
  const by = req.user!.name;
  const text = [body.paused && `Automatic reminders paused${body.until ? ` until ${dayLabel(body.until)}` : ''}`, body.promise && `Promised to pay on ${dayLabel(body.promise)}`].filter(Boolean).join('. ') || 'Automatic reminders resumed';
  const hold = body.paused || body.promise ? { paused: body.paused, until: body.paused ? body.until : null, promise: body.promise, note: body.note, by, at: new Date() } : null;
  await FeeInvoice.updateOne({ _id: invoice._id, workspaceId: req.workspace!._id }, { $set: { hold }, $push: { history: { at: new Date(), text: body.note && hold ? `${text}. ${body.note}` : text, by } } });
  await audit(req, { workspaceId: req.workspace!._id, action: 'collections.hold_changed', targetType: 'fee_invoice', targetId: invoice.id as string, metadata: { paused: body.paused, until: body.until, promise: body.promise } });
  res.json({ hold });
});

// ---- UPI AutoPay ----

collectionsRouter.post('/bills/:id/autopay', requirePermission('fees:manage'), async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().email('Enter an email address.').max(254), maxAmount: z.number().int().min(100, 'Enter an amount.'), months: z.number().int().min(1).max(36).default(12), send: z.boolean().default(true) }), req.body);
  const { mandate, result } = await requestMandate(req.workspace!, await load(req), body, req.user!.name);
  await audit(req, { workspaceId: req.workspace!._id, action: 'collections.autopay_requested', targetType: 'fee_mandate', targetId: mandate.id as string, metadata: { maxAmount: body.maxAmount, months: body.months } });
  res.status(201).json({ mandate: publicMandate(mandate), message: result });
});
collectionsRouter.post('/bills/:id/autopay/retry', requirePermission('fees:manage'), async (req, res) => {
  const invoice = await load(req);
  await retryCharge(req.workspace!, invoice);
  await audit(req, { workspaceId: req.workspace!._id, action: 'collections.autopay_retried', targetType: 'fee_invoice', targetId: invoice.id as string });
  res.json({ ok: true });
});
collectionsRouter.post('/mandates/:id/cancel', requirePermission('fees:manage'), async (req, res) => {
  const m = await Mandate.findOne({ _id: objectId(req.params.id, 'AutoPay'), workspaceId: req.workspace!._id });
  if (!m) throw notFound('AutoPay not found.');
  const mandate = await cancelMandate(req.workspace!._id, m._id, req.user!.name);
  await audit(req, { workspaceId: req.workspace!._id, action: 'collections.autopay_cancelled', targetType: 'fee_mandate', targetId: m.id as string });
  res.json({ mandate: publicMandate(mandate) });
});

// ---- recovery ----

/** What still has to come in and what was done about it. Totals by age are in /fees/summary. */
collectionsRouter.get('/recovery', requirePermission('fees:view'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const now = today(req);
  const open = { workspaceId, status: { $in: ['open', 'partial'] } };
  const since = new Date(Date.now() - 30 * 86_400_000);
  const recent = { workspaceId, createdAt: { $gte: since } };
  const [dueToday, held, runs, counts, failed, underWay, mandates] = await Promise.all([
    FeeInvoice.find({ ...open, $or: [{ dueDate: now, 'hold.promise': null }, { 'hold.promise': now }] }).sort({ subjectName: 1 }).limit(100),
    FeeInvoice.find({ ...open, $or: [{ 'hold.promise': { $ne: null } }, { 'hold.paused': true }] }).sort({ 'hold.promise': 1, dueDate: 1 }).limit(100),
    ReminderRun.find(recent).sort({ createdAt: -1 }).limit(100),
    ReminderRun.aggregate<{ _id: { kind: string; status: string }; n: number }>([{ $match: recent }, { $group: { _id: { kind: '$kind', status: '$status' }, n: { $sum: 1 } } }]),
    AutopayCharge.find({ ...recent, status: 'failed' }).sort({ createdAt: -1 }).limit(100),
    AutopayCharge.countDocuments({ workspaceId, status: { $in: ['planned', 'notified', 'debiting'] } }),
    Mandate.countDocuments({ workspaceId, status: 'approved' }),
  ]);
  // Messages WhatsApp could not deliver count as not sent, all of the last 30 days.
  const doneIds = (await ReminderRun.find({ ...recent, kind: 'message', status: 'done' }).select('_id').lean()).map(messageKey);
  const undelivered = doneIds.length ? await Message.countDocuments({ workspaceId, idempotencyKey: { $in: doneIds }, status: 'failed' }) : 0;
  const count = (kind: string, ...status: string[]) => counts.filter((c) => c._id.kind === kind && status.includes(c._id.status)).reduce((n, c) => n + c.n, 0);
  const bills = new Map((await FeeInvoice.find({ workspaceId, _id: { $in: failed.map((c) => c.invoiceId) } })).map((i) => [String(i._id), i]));
  const row = (i: FeeInvoiceDoc) => ({ id: i.id as string, number: i.number, subjectName: i.subjectName, title: i.title, balance: balanceOf(i), currency: i.currency, dueDate: i.dueDate, payOn: anchorOf(i) });
  res.json({
    currency: req.workspace!.currency,
    dueToday: dueToday.filter((i) => balanceOf(i) > 0).map(row),
    held: held.map((i) => ({ ...row(i), paused: !!i.hold?.paused && (!i.hold.until || i.hold.until > now), until: i.hold?.until ?? null, promise: i.hold?.promise ?? null, broken: !!i.hold?.promise && i.hold.promise < now, note: i.hold?.note ?? '' })),
    reminders: { sent: count('message', 'done') - undelivered, notSent: count('message', 'skipped', 'failed') + undelivered, calls: count('task', 'done'), alerts: count('alert', 'done'), runs: await publicRuns(req, runs) },
    autopay: { approved: mandates, underWay, failed: failed.flatMap((c) => (bills.has(String(c.invoiceId)) ? [{ ...publicCharge(c), bill: row(bills.get(String(c.invoiceId))!) }] : [])) },
    days: { from: addDays(now, -29), to: now },
  });
});
