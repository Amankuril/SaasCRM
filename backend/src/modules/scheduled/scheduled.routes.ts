import { Router, type Request } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { upcomingReminders } from '../appointments/reminderFlow.service.js';
import { audit } from '../audit/audit.service.js';
import { Campaign } from '../campaigns/campaign.model.js';
import { ALL_STEPS, CollectionSettings, ReminderRun } from '../collections/collections.model.js';
import { GRACE_DAYS, anchorOf, isPaused, quietOf } from '../collections/reminders.service.js';
import { afterQuiet } from '../collections/timing.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { balanceOf, dayIn } from '../fees/fees.service.js';
import { Student } from '../education/education.model.js';
import { Message } from '../messages/message.model.js';
import { LeadRun, PanelAutomation } from '../panelAutomations/panelAutomation.model.js';
import { ReminderRecord, ReminderSetup } from '../reminders/reminder.model.js';
import { addDays, localDate, zonedToUtc } from '../reminders/schedule.js';
import { activeRates, buildMessagePricingReport, rateFor } from '../reports/messagePricing.service.js';
import { can } from '../roles.js';
import { Sequence, SequenceEnrollment } from '../sequences/sequence.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';

/**
 * Mounted at /api/workspaces/:workspaceId/scheduled. One list over every feature that sends by itself:
 * each keeps its own schedule and is only read here, so this list can never send anything twice.
 */
export const scheduledRouter = Router({ mergeParams: true });
scheduledRouter.use(requirePermission('campaigns:manage'));

export const SCHEDULED_KINDS = ['fee', 'date', 'sequence', 'booking', 'broadcast', 'lead'] as const;
type Kind = (typeof SCHEDULED_KINDS)[number];
interface Item {
  id: string;
  kind: Kind;
  /** What is going out. */
  title: string;
  /** To whom. */
  to: string;
  contactId: string | null;
  at: Date;
  /** What the thing belongs to: the bill, reminder, sequence or campaign. */
  parentId: string | null;
}
const EACH = 100;
const DAYS = 14;

/** The fee messages of the next days, worked out the way the reminders themselves do it. */
async function feeItems(ws: WorkspaceDoc, only: Record<string, unknown>, now: Date): Promise<Item[]> {
  const workspaceId = ws._id;
  const s = await CollectionSettings.findOne({ workspaceId, 'reminders.enabled': true });
  if (!s) return [];
  const today = dayIn(ws.timezone, now);
  const steps = (s.reminders?.steps ?? []).flatMap((x) => (x.enabled && x.since && ALL_STEPS.find((d) => d.key === x.key)?.kind === 'message' ? [{ key: x.key, days: x.days, since: x.since }] : []));
  if (!steps.length) return [];
  const offsets = steps.map((x) => x.days);
  const range = { $gte: addDays(today, -GRACE_DAYS - Math.max(...offsets)), $lte: addDays(today, DAYS - Math.min(...offsets)) };
  const bills = await FeeInvoice.find({ ...only, workspaceId, status: { $in: ['open', 'partial'] }, $or: [{ dueDate: range, 'hold.promise': null }, { 'hold.promise': range }] }).sort({ dueDate: 1 }).limit(500);
  const runs = new Set((await ReminderRun.find({ workspaceId, invoiceId: { $in: bills.map((b) => b._id) } }).select('invoiceId anchor step').lean()).map((r) => `${String(r.invoiceId)}:${r.anchor}:${r.step}`));
  return bills.flatMap((b) => {
    const anchor = anchorOf(b);
    if (!balanceOf(b)) return [];
    return steps.flatMap((step): Item[] => {
      const day = addDays(anchor, step.days);
      // A day that was missed (at night, or after downtime) is still sent for a few days.
      if (day < addDays(today, -GRACE_DAYS) || day > addDays(today, DAYS) || day < step.since || isPaused(b, day) || (b.hold?.promise && step.days < 0) || runs.has(`${String(b._id)}:${anchor}:${step.key}`)) return [];
      const at = zonedToUtc(day, quietOf(s).end, ws.timezone);
      return [{ id: `${String(b._id)}:${step.key}`, kind: 'fee', title: b.title, to: b.subjectName, contactId: b.contactId ? String(b.contactId) : null, at: at < now ? afterQuiet(now, ws.timezone, quietOf(s)) : at, parentId: String(b._id) }];
    });
  });
}

const branchOnly = async (req: Request): Promise<Record<string, unknown>> => {
  const own = req.membership!.branchIds ?? [];
  return own.length ? { subjectId: { $in: await Student.distinct('_id', { workspaceId: req.workspace!._id, branchId: { $in: [null, ...own] } }) } } : {};
};

async function upcoming(req: Request, now = new Date()): Promise<Item[]> {
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const setups = await ReminderSetup.find({ workspaceId, status: 'active' }).select('name').lean();
  const live = await Sequence.find({ workspaceId, status: 'active' }).select('name').lean();
  const follow = await PanelAutomation.exists({ workspaceId, 'leads.followUp.enabled': true });
  const [fees, records, enrolments, bookings, campaigns, leads] = await Promise.all([
    can(req.membership!, 'fees:view') ? feeItems(ws, await branchOnly(req), now) : [],
    ReminderRecord.find({ workspaceId, setupId: { $in: setups.map((s) => s._id) }, status: 'active', nextRunAt: { $ne: null } }).sort({ nextRunAt: 1 }).limit(EACH).lean(),
    SequenceEnrollment.find({ workspaceId, sequenceId: { $in: live.map((s) => s._id) }, active: true, test: false, nextRunAt: { $ne: null } }).sort({ nextRunAt: 1 }).limit(EACH).lean(),
    upcomingReminders(workspaceId, now, EACH),
    Campaign.find({ workspaceId, status: 'scheduled', scheduledAt: { $ne: null } }).sort({ scheduledAt: 1 }).limit(EACH).select('name scheduledAt').lean(),
    follow ? LeadRun.find({ workspaceId, status: 'waiting' }).sort({ runAt: 1 }).limit(EACH).lean() : [],
  ]);
  const ids: Types.ObjectId[] = [...enrolments.map((e) => e.contactId), ...bookings.map((b) => b.appointment.contactId), ...leads.map((l) => l.contactId)];
  const names = new Map((await Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164').lean()).map((c) => [String(c._id), c.name || c.profileName || c.phoneE164]));
  const who = (id: unknown) => names.get(String(id)) ?? 'Deleted contact';
  const nameOf = (rows: { _id: unknown; name: string }[], id: unknown) => rows.find((r) => String(r._id) === String(id))?.name ?? '';
  const items: Item[] = [
    ...fees,
    ...records.map((r): Item => ({ id: String(r._id), kind: 'date', title: nameOf(setups, r.setupId), to: r.name || r.phoneE164, contactId: null, at: r.nextRunAt!, parentId: String(r.setupId) })),
    ...enrolments.map((e): Item => ({ id: String(e._id), kind: 'sequence', title: nameOf(live, e.sequenceId), to: who(e.contactId), contactId: String(e.contactId), at: e.nextRunAt!, parentId: String(e.sequenceId) })),
    ...bookings.map((b): Item => ({ id: `${String(b.appointment._id)}:${b.minutes}`, kind: 'booking', title: b.appointment.service, to: who(b.appointment.contactId), contactId: String(b.appointment.contactId), at: b.at, parentId: String(b.appointment._id) })),
    ...campaigns.map((c): Item => ({ id: String(c._id), kind: 'broadcast', title: c.name, to: '', contactId: null, at: c.scheduledAt!, parentId: String(c._id) })),
    ...leads.map((l): Item => ({ id: String(l._id), kind: 'lead', title: '', to: who(l.contactId), contactId: String(l.contactId), at: l.runAt, parentId: null })),
  ];
  return items.sort((a, b) => a.at.getTime() - b.at.getTime());
}

scheduledRouter.get('/', async (req, res) => {
  const { kind } = parse(z.object({ kind: z.enum(SCHEDULED_KINDS).optional() }), req.query);
  const ws = req.workspace!;
  const all = await upcoming(req);
  const counts = Object.fromEntries(SCHEDULED_KINDS.map((k) => [k, all.filter((i) => i.kind === k).length]));
  const today = localDate(new Date(), ws.timezone);
  const from = `${today.slice(0, 7)}-01`;
  const month = await buildMessagePricingReport(ws, { from, to: today, direction: 'outgoing', type: 'all', category: 'all', source: 'all', group: 'monthly' });
  const failed = await Message.countDocuments({ workspaceId: ws._id, direction: 'outbound', sentBy: null, status: 'failed', createdAt: { $gte: zonedToUtc(from, '00:00', ws.timezone) } });
  res.json({
    items: all.filter((i) => !kind || i.kind === kind).slice(0, 200),
    counts,
    total: all.length,
    days: DAYS,
    /** Charged messages without a known rate are counted apart: the cost shown is then too low. */
    month: { sent: month.totals.outgoing, charged: month.totals.billable, cost: month.totals.estCost, unpriced: month.totals.unpricedBillable, failed },
  });
});

/** Messages nobody pressed a button for: to whom, when, what became of them and what they cost. */
scheduledRouter.get('/log', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['all', 'failed', 'delivered']).default('all'), page: z.coerce.number().int().min(1).max(1000).default(1) }), req.query);
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const SIZE = 50;
  const filter = { workspaceId, direction: 'outbound', sentBy: null, ...(q.status === 'failed' ? { status: 'failed' } : q.status === 'delivered' ? { status: { $in: ['delivered', 'read'] } } : {}) };
  const [rows, rates] = await Promise.all([Message.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * SIZE).limit(SIZE + 1).select('contactId type content status error source pricing createdAt').lean(), activeRates()]);
  const shown = rows.slice(0, SIZE);
  const contactIds = [...new Map(shown.map((m) => [String(m.contactId), m.contactId])).values()];
  const oldest = shown.at(-1)?.createdAt;
  const [contacts, answers] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: contactIds } }).select('name profileName phoneE164').lean(),
    oldest ? Message.find({ workspaceId, contactId: { $in: contactIds }, direction: 'inbound', createdAt: { $gt: oldest } }).sort({ createdAt: 1 }).limit(5000).select('contactId createdAt').lean() : [],
  ]);
  const markup = 1 + (ws.pricingMarkupPct ?? 0) / 100;
  res.json({
    more: rows.length > SIZE,
    messages: shown.map((m) => {
      const c = contacts.find((x) => x._id.equals(m.contactId));
      const content = m.content as { text?: string; preview?: string; template?: { name?: string } };
      const rate = m.pricing?.billable ? rateFor(rates, m.pricing.market ?? null, m.pricing.category ?? null, localDate(m.createdAt, ws.timezone)) : null;
      return {
        id: String(m._id),
        to: c?.name || c?.profileName || c?.phoneE164 || 'Deleted contact',
        contactId: c ? String(c._id) : null,
        text: String(content.preview ?? content.text ?? content.template?.name ?? '').slice(0, 160),
        source: m.source ?? null,
        status: m.status,
        error: m.status === 'failed' ? ((m.error as { message?: string; title?: string } | null)?.message ?? (m.error as { title?: string } | null)?.title ?? null) : null,
        category: m.pricing?.category ?? null,
        /** Null: WhatsApp has not said yet. 0: free. */
        cost: m.pricing?.billable === false ? 0 : rate === null ? null : Math.round(rate * markup * 100) / 100,
        replied: answers.some((a) => a.contactId.equals(m.contactId) && a.createdAt > m.createdAt && a.createdAt.getTime() - m.createdAt.getTime() < 72 * 3_600_000),
        at: m.createdAt,
      };
    }),
  });
});

/** No more follow-ups for one lead. The other kinds are stopped where they live. */
scheduledRouter.post('/leads/:id/stop', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const run = await LeadRun.findOneAndUpdate({ _id: objectId(req.params.id, 'Follow-up'), workspaceId, status: { $ne: 'done' } }, { $set: { status: 'done', stopReason: `Stopped by ${req.user!.name}` } });
  if (!run) throw notFound('This follow-up is not planned any more.');
  await audit(req, { workspaceId, action: 'panel.lead_follow_up_stopped', targetType: 'contact', targetId: String(run.contactId) });
  res.json({ ok: true });
});
