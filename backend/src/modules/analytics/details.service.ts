import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { Order } from '../commerce/commerce.model.js';
import { formatMoney } from '../commerce/money.js';
import { Message } from '../messages/message.model.js';
import { buildMetaCostReport } from '../reports/metaCosts.service.js';
import { RmCall, RmIntegration } from '../rmdialer/rm.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { addDays } from '../reminders/schedule.js';
import { leadReport } from './leads.js';

interface WorkspaceLike {
  _id: Types.ObjectId;
  timezone: string;
}
export interface Period {
  from: string;
  to: string;
  since: Date;
  until: Date;
}

const MISSED = ['missed', 'rejected'];

export async function callReport(workspaceId: Types.ObjectId, timezone: string, since: Date, until: Date, employees: string[] | null = null) {
  const match = { workspaceId, callAt: { $gte: since, $lt: until }, ...(employees ? { 'employee.id': { $in: employees } } : {}) };
  const sums = {
    calls: { $sum: 1 },
    connected: { $sum: { $cond: ['$connected', 1, 0] } },
    missed: { $sum: { $cond: [{ $in: ['$callType', MISSED] }, 1, 0] } },
    talkSeconds: { $sum: '$durationSeconds' },
  };
  interface Sums {
    calls: number;
    connected: number;
    missed: number;
    talkSeconds: number;
  }
  const [daily, agents] = await Promise.all([
    RmCall.aggregate<Sums & { _id: string }>([{ $match: match }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$callAt', timezone } }, ...sums } }]),
    RmCall.aggregate<Sums & { _id: string | null; name: string | null }>([{ $match: match }, { $group: { _id: '$employee.id', name: { $last: '$employee.name' }, ...sums } }, { $sort: { calls: -1 } }]),
  ]);
  const total = (k: keyof Sums) => daily.reduce((n, d) => n + d[k], 0);
  return {
    total: total('calls'),
    connected: total('connected'),
    missed: total('missed'),
    talkSeconds: total('talkSeconds'),
    byDay: new Map(daily.map((d) => [d._id, d])),
    agents: agents.map(({ _id, name, ...s }) => ({ id: _id ?? 'none', name: name || 'Not assigned', ...s })),
  };
}

/** Leads, calls, appointments, failures, replies and template results for the Analytics page. */
export async function buildAnalyticsDetails(ws: WorkspaceLike, p: Period) {
  const workspaceId = ws._id;
  const createdAt = { $gte: p.since, $lt: p.until };
  const [failures, reply, templateRows, leads, calls, hasCalling, appointments, costs, orders] = await Promise.all([
    Message.aggregate<{ _id: { code: string | null; title: string | null }; n: number }>([
      { $match: { workspaceId, direction: 'outbound', status: 'failed', createdAt } },
      { $group: { _id: { code: '$error.code', title: '$error.title' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 10 },
    ]),
    // Customers we wrote to, and those who wrote back after our first message in the period.
    Message.aggregate<{ messaged: number; replied: number }>([
      { $match: { workspaceId, createdAt, status: { $ne: 'failed' } } },
      { $group: { _id: '$contactId', firstOut: { $min: { $cond: [{ $eq: ['$direction', 'outbound'] }, '$createdAt', null] } }, lastIn: { $max: { $cond: [{ $eq: ['$direction', 'inbound'] }, '$createdAt', null] } } } },
      { $match: { firstOut: { $ne: null } } },
      { $group: { _id: null, messaged: { $sum: 1 }, replied: { $sum: { $cond: [{ $gt: ['$lastIn', '$firstOut'] }, 1, 0] } } } },
    ]),
    Message.aggregate<{ _id: Types.ObjectId; sent: number; delivered: number; read: number; failed: number }>([
      { $match: { workspaceId, direction: 'outbound', templateId: { $ne: null }, createdAt } },
      {
        $group: {
          _id: '$templateId',
          sent: { $sum: 1 },
          delivered: { $sum: { $cond: [{ $in: ['$status', ['delivered', 'read']] }, 1, 0] } },
          read: { $sum: { $cond: [{ $eq: ['$status', 'read'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
        },
      },
      { $sort: { sent: -1 } },
      { $limit: 20 },
    ]),
    leadReport(workspaceId, p.since, p.until),
    callReport(workspaceId, ws.timezone, p.since, p.until),
    RmIntegration.exists({ workspaceId, status: { $ne: 'setup' } }),
    Appointment.aggregate<{ _id: { day: string; status: string }; n: number }>([
      { $match: { workspaceId, startAt: { $gte: p.since, $lt: p.until } } },
      { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$startAt', timezone: ws.timezone } }, status: '$status' }, n: { $sum: 1 } } },
    ]),
    buildMetaCostReport(ws, { from: p.from, to: p.to, group: 'daily' }),
    Order.aggregate<{ _id: { day: string; currency: string }; n: number; total: number }>([
      { $match: { workspaceId, createdAt, status: { $ne: 'cancelled' } } },
      { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ws.timezone } }, currency: '$currency' }, n: { $sum: 1 }, total: { $sum: '$total' } } },
    ]),
  ]);

  const templates = await MessageTemplate.find({ workspaceId, _id: { $in: templateRows.map((t) => t._id) } }).select('name language category').lean();
  const templateById = new Map(templates.map((t) => [String(t._id), t]));
  const priced = costs.connected && costs.costAvailable;
  const costOf = (list: { key: string; cost: number }[] | undefined, id: string) => (priced ? (list?.find((x) => x.key === id)?.cost ?? 0) : null);
  const per = (cost: number | null, results: number) => (cost && results ? Math.round((cost / results) * 100) / 100 : null);

  const days: string[] = [];
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) days.push(d);
  const appt = (...statuses: string[]) => appointments.filter((a) => statuses.includes(a._id.status)).reduce((n, a) => n + a.n, 0);
  const { byDay, ...callTotals } = calls;

  return {
    range: { from: p.from, to: p.to, timezone: ws.timezone },
    currency: costs.connected ? costs.currency : null,
    spend: priced ? costs.totals.cost : null,
    failures: failures.map((f) => ({ code: f._id.code, reason: f._id.title ?? 'No reason given', count: f.n })),
    customers: { messaged: reply[0]?.messaged ?? 0, replied: reply[0]?.replied ?? 0 },
    templates: templateRows.map((t) => {
      const id = String(t._id);
      const doc = templateById.get(id);
      const cost = costOf(costs.connected ? costs.byTemplate : undefined, id);
      return { id, name: doc ? `${doc.name} (${doc.language})` : 'Deleted template', category: doc?.category?.toLowerCase() ?? null, sent: t.sent, delivered: t.delivered, read: t.read, failed: t.failed, cost, costPerRead: per(cost, t.read) };
    }),
    campaignCosts: Object.fromEntries(priced && costs.connected ? costs.byCampaign.filter((c) => c.key !== 'none').map((c) => [c.key, c.cost]) : []) as Record<string, number>,
    leads,
    calls: hasCalling || callTotals.total ? { ...callTotals, daily: days.map((day) => ({ day, connected: byDay.get(day)?.connected ?? 0, missed: byDay.get(day)?.missed ?? 0 })) } : null,
    orders: {
      total: orders.reduce((n, o) => n + o.n, 0),
      // One line per currency: amounts in different currencies are never added up.
      sales: [...new Set(orders.map((o) => o._id.currency))].map((c) => formatMoney(orders.filter((o) => o._id.currency === c).reduce((n, o) => n + o.total, 0), c)),
      daily: days.map((day) => ({ day, count: orders.filter((o) => o._id.day === day).reduce((n, o) => n + o.n, 0) })),
    },
    appointments: {
      total: appointments.reduce((n, a) => n + a.n, 0),
      completed: appt('completed'),
      cancelled: appt('cancelled'),
      noShow: appt('no_show'),
      open: appt('requested', 'scheduled', 'confirmed', 'checked_in'),
      daily: days.map((day) => ({ day, count: appointments.filter((a) => a._id.day === day && a._id.status !== 'cancelled').reduce((n, a) => n + a.n, 0) })),
    },
  };
}
export type AnalyticsDetails = Awaited<ReturnType<typeof buildAnalyticsDetails>>;
