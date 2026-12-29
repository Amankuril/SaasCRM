import type { Request } from 'express';
import type { Types } from 'mongoose';
import { callReport } from '../analytics/details.service.js';
import { leadReport } from '../analytics/leads.js';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Contact, IN_AUDIENCE } from '../contacts/contact.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { canViewAll, visibilityFilter } from '../inbox/conversation.service.js';
import { addDays, localDate, zonedToUtc } from '../reminders/schedule.js';
import { buildMetaCostReport } from '../reports/metaCosts.service.js';
import { can, type Role } from '../roles.js';
import { RmEmployee, RmIntegration } from '../rmdialer/rm.model.js';

const LIST = 6;
/** Cards shown per column of the customer journey. */
const CARDS = 4;

/** New enquiry → in follow-up → booked. A customer is in one column only: the furthest one they reached. */
async function customerJourney(workspaceId: Types.ObjectId, since: Date, mine: Record<string, unknown>) {
  const upcoming = { workspaceId, startAt: { $gte: new Date() }, status: { $in: ['requested' as const, 'scheduled' as const, 'confirmed' as const] } };
  const open = { workspaceId, status: 'open' as const, ...mine };
  const [bookedIds, everyFollowUp] = await Promise.all([Appointment.distinct('contactId', upcoming), FollowUp.distinct('contactId', { workspaceId, status: 'open' })]);
  const enquiries = { workspaceId, ...IN_AUDIENCE, createdAt: { $gte: since }, _id: { $nin: [...bookedIds, ...everyFollowUp] } };
  const following = { ...open, contactId: { $nin: bookedIds } };
  const [fresh, freshCount, followUps, followUpIds, booked] = await Promise.all([
    Contact.find(enquiries).sort({ createdAt: -1 }).limit(CARDS).select('name profileName phoneE164 createdAt').lean(),
    Contact.countDocuments(enquiries),
    // More than shown: one customer can have several follow-ups.
    FollowUp.find(following).sort({ dueAt: 1 }).limit(CARDS * 5).select('contactId dueAt note').lean(),
    FollowUp.distinct('contactId', following),
    Appointment.find(upcoming).sort({ startAt: 1 }).limit(CARDS * 5).select('contactId service startAt status').lean(),
  ]);
  const first = <T extends { contactId: Types.ObjectId }>(rows: T[]) => rows.filter((r, i) => rows.findIndex((x) => String(x.contactId) === String(r.contactId)) === i).slice(0, CARDS);
  return { fresh, freshCount, followUps: first(followUps), followUpCount: followUpIds.length, booked: first(booked), bookedCount: bookedIds.length };
}

/** Spend, calls, lead funnel and the "to do" lists of the dashboard. Whole local days. */
export async function dashboardSummary(req: Request, days: number) {
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const tz = ws.timezone || 'UTC';
  const membership = req.membership!;
  const viewAll = canViewAll(membership);
  const today = localDate(new Date(), tz);
  const from = addDays(today, 1 - days);
  const start = (day: string) => zonedToUtc(day, '00:00', tz);
  const [since, until, todayStart] = [start(from), start(addDays(today, 1)), start(today)];
  // Agents see their own calls only, as in the Calling module.
  const employees = viewAll ? null : (await RmEmployee.find({ workspaceId, userId: req.user!._id }).select('rmUserId').lean()).map((e) => e.rmUserId);
  const mine = viewAll ? {} : { assigneeId: { $in: [null, req.user!._id] } };
  const followUps = { workspaceId, status: 'open' as const, dueAt: { $lt: until }, ...mine };
  const chats = { workspaceId, unreadCount: { $gt: 0 }, status: { $ne: 'resolved' as const }, ...visibilityFilter(membership) };
  const appts = { workspaceId, startAt: { $gte: todayStart, $lt: until }, status: { $nin: ['cancelled' as const, 'no_show' as const] } };

  const [journey, booked, prevBooked, calling, calls, prevCalls, leads, costs, appointments, appointmentCount, unread, unreadCount, due, dueCount] = await Promise.all([
    customerJourney(workspaceId, since, mine),
    Appointment.countDocuments({ workspaceId, createdAt: { $gte: since } }),
    Appointment.countDocuments({ workspaceId, createdAt: { $gte: start(addDays(from, -days)), $lt: since } }),
    can(membership.role as Role, 'calling:view') ? RmIntegration.exists({ workspaceId, status: { $ne: 'setup' } }) : null,
    callReport(workspaceId, tz, since, until, employees),
    callReport(workspaceId, tz, start(addDays(from, -days)), since, employees),
    leadReport(workspaceId, since, until),
    // At least a week, so the chart has a shape when the filter is "today".
    viewAll ? buildMetaCostReport(ws, { from: addDays(today, 1 - Math.max(7, days)), to: today, group: 'daily' }) : null,
    Appointment.find(appts).sort({ startAt: 1 }).limit(LIST).select('contactId service startAt status').lean(),
    Appointment.countDocuments(appts),
    Conversation.find(chats).sort({ lastMessageAt: -1 }).limit(LIST).select('contactId unreadCount lastMessagePreview lastMessageAt').lean(),
    Conversation.countDocuments(chats),
    FollowUp.find(followUps).sort({ dueAt: 1 }).limit(LIST).select('contactId dueAt note').lean(),
    FollowUp.countDocuments(followUps),
  ]);

  const ids: Types.ObjectId[] = [...appointments, ...unread, ...due, ...journey.followUps, ...journey.booked].map((x) => x.contactId);
  const contacts = new Map((await Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164').lean()).map((c) => [String(c._id), c.name || c.profileName || c.phoneE164]));
  const who = (id: Types.ObjectId) => ({ contactId: String(id), name: contacts.get(String(id)) ?? 'Customer' });

  return {
    range: { from, to: today, days },
    booked: { total: booked, prevTotal: prevBooked },
    journey: {
      enquiries: { count: journey.freshCount, items: journey.fresh.map((c) => ({ contactId: String(c._id), name: c.name || c.profileName || c.phoneE164, at: c.createdAt })) },
      followUps: { count: journey.followUpCount, items: journey.followUps.map((f) => ({ ...who(f.contactId), at: f.dueAt, note: f.note })) },
      booked: { count: journey.bookedCount, items: journey.booked.map((a) => ({ ...who(a.contactId), at: a.startAt, service: a.service, status: a.status })) },
    },
    leads,
    calls: calling || calls.total ? { total: calls.total, connected: calls.connected, missed: calls.missed, prevTotal: prevCalls.total } : null,
    /** null: this person may not see money, or no number is connected. */
    spend: costs?.connected
      ? {
          currency: costs.currency,
          costAvailable: costs.costAvailable,
          error: costs.error,
          today: costs.series.at(-1)?.cost ?? 0,
          yesterday: costs.series.at(-2)?.cost ?? 0,
          total: costs.totals.cost,
          series: costs.series,
          byCategory: costs.byCategory,
        }
      : null,
    appointments: { count: appointmentCount, items: appointments.map((a) => ({ id: String(a._id), ...who(a.contactId), service: a.service, startAt: a.startAt, status: a.status })) },
    unread: { count: unreadCount, items: unread.map((c) => ({ id: String(c._id), ...who(c.contactId), unread: c.unreadCount, preview: c.lastMessagePreview, at: c.lastMessageAt })) },
    followUps: { count: dueCount, items: due.map((f) => ({ id: String(f._id), ...who(f.contactId), dueAt: f.dueAt, note: f.note })) },
  };
}
