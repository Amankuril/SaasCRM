import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { ClinicService, Doctor } from '../appointments/clinic.model.js';
import { localTime } from '../appointments/slots.js';
import { FollowUp } from '../audience/followUp.model.js';
import { toMinor } from '../commerce/money.js';
import { Contact, IN_AUDIENCE } from '../contacts/contact.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { dayIn } from '../fees/fees.service.js';
import { RmCall } from '../rmdialer/rm.model.js';
import { allowed, careTeam, doctorScope } from './access.js';
import { sourceLabel } from './leads.routes.js';
import { daySchema } from './patients.routes.js';
import { Visit } from './practice.model.js';
import { doctorNames } from './practice.service.js';

export const overviewRouter = Router({ mergeParams: true });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Doctors and services for the forms. Prices only for people who handle bills. */
overviewRouter.get('/setup', requirePermission('patients:view'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const scope = await doctorScope(req);
  const [doctors, services] = await Promise.all([Doctor.find({ workspaceId, active: true, ...(scope ? { _id: { $in: scope } } : {}) }).sort({ name: 1 }).lean(), ClinicService.find({ workspaceId, active: true }).sort({ name: 1 }).lean()]);
  const prices = allowed(req, 'fees:view');
  res.json({
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name, specialty: d.specialty })),
    services: services.map((s) => ({ id: String(s._id), name: s.name, durationMinutes: s.durationMinutes, doctorIds: s.doctorIds.map(String), ...(prices ? { price: s.price == null ? null : toMinor(s.price, req.workspace!.currency) } : {}) })),
  });
});

/** Payments less refunds between two days. */
async function collected(workspaceId: Types.ObjectId, from: string, to: string) {
  const rows = await FeePayment.aggregate<{ _id: { method: string; type: string; mistake: boolean }; n: number }>([{ $match: { workspaceId, day: { $gte: from, $lte: to } } }, { $group: { _id: { method: '$method', type: '$type', mistake: { $eq: ['$mistake', true] } }, n: { $sum: '$amount' } } }]);
  const byMethod = new Map<string, number>();
  for (const r of rows) byMethod.set(r._id.method, (byMethod.get(r._id.method) ?? 0) + (r._id.type === 'refund' ? -r.n : r.n));
  return { total: [...byMethod.values()].reduce((a, b) => a + b, 0), refunded: rows.filter((r) => r._id.type === 'refund' && !r._id.mistake).reduce((a, r) => a + r.n, 0), byMethod: [...byMethod].map(([method, amount]) => ({ method, amount })) };
}

/** Today's numbers. Everyone gets only what their role works with. */
overviewRouter.get('/today', requirePermission('patients:view'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const tz = req.workspace!.timezone;
  const day = dayIn(tz);
  const start = localTime(day, '00:00', tz);
  const end = localTime(addDays(day, 1), '00:00', tz);
  const scope = await doctorScope(req);
  const who = scope ? { doctorId: { $in: scope } } : {};
  const front = allowed(req, 'patients:manage');
  const money = allowed(req, 'fees:view');
  const care = front || !!scope;
  const today = { $gte: start, $lt: end };
  const visits = (status: string) => Visit.countDocuments({ workspaceId, day, status, ...who });
  const [appointments, waiting, done, requests, newLeads, followUps, missedCalls, recall, takings, unpaid] = await Promise.all([
    care ? Appointment.countDocuments({ workspaceId, startAt: today, status: { $ne: 'cancelled' }, ...who }) : 0,
    care ? visits('waiting') : 0,
    care ? visits('done') : 0,
    front ? Appointment.countDocuments({ workspaceId, status: 'requested', startAt: { $gte: start } }) : 0,
    front ? Contact.countDocuments({ workspaceId, ...IN_AUDIENCE, createdAt: today }) : 0,
    front ? FollowUp.countDocuments({ workspaceId, status: 'open', dueAt: { $lt: end } }) : 0,
    front ? RmCall.countDocuments({ workspaceId, callAt: today, callType: { $in: ['missed', 'rejected'] } }) : 0,
    front ? Visit.countDocuments({ workspaceId, recallClosed: false, nextVisit: { $ne: null, $lte: day } }) : 0,
    money ? collected(workspaceId, day, day) : null,
    money ? FeeInvoice.aggregate<{ n: number; amount: number }>([{ $match: { workspaceId, status: { $in: ['open', 'partial'] } } }, { $group: { _id: null, n: { $sum: 1 }, amount: { $sum: { $max: [0, { $subtract: ['$total', '$paid'] }] } } } }]) : null,
  ]);
  res.json({
    day,
    linked: !scope || scope.length > 0,
    ...(care ? { care: { appointments, waiting, done } } : {}),
    ...(front ? { front: { requests, newLeads, followUps, missedCalls, recall } } : {}),
    ...(money ? { money: { collected: takings!.total, unpaidCount: unpaid![0]?.n ?? 0, unpaidAmount: unpaid![0]?.amount ?? 0 } } : {}),
  });
});

overviewRouter.get('/reports', careTeam, requirePermission('batches:manage'), async (req, res) => {
  const tz = req.workspace!.timezone;
  const workspaceId = req.workspace!._id;
  const q = parse(z.object({ from: daySchema.optional(), to: daySchema.optional() }), req.query);
  const to = q.to ?? dayIn(tz);
  const from = q.from ?? addDays(to, -29);
  if (from > to) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { from: ['The start is after the end.'] });
  if (from < addDays(to, -366)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { from: ['Choose at most one year.'] });
  const day = { $gte: from, $lte: to };
  const startAt = { $gte: localTime(from, '00:00', tz), $lt: localTime(addDays(to, 1), '00:00', tz) };
  const [bySource, visits, booked, money, names] = await Promise.all([
    Visit.aggregate<{ _id: { source?: string; via?: string }; n: number }>([
      { $match: { workspaceId, day, status: { $ne: 'left' } } },
      { $group: { _id: '$contactId', n: { $sum: 1 } } },
      { $lookup: { from: Contact.collection.name, let: { id: '$_id' }, pipeline: [{ $match: { workspaceId, $expr: { $eq: ['$_id', '$$id'] } } }, { $project: { source: 1, 'attribution.source': 1 } }], as: 'c' } },
      { $group: { _id: { source: { $first: '$c.source' }, via: { $first: '$c.attribution.source' } }, n: { $sum: '$n' } } },
    ]),
    Visit.aggregate<{ _id: Types.ObjectId | null; visits: number; seen: number; walkIns: number; wait: number | null }>([
      { $match: { workspaceId, day } },
      { $group: { _id: '$doctorId', visits: { $sum: 1 }, seen: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } }, walkIns: { $sum: { $cond: [{ $eq: ['$appointmentId', null] }, 1, 0] } }, wait: { $avg: { $cond: [{ $ne: ['$startedAt', null] }, { $subtract: ['$startedAt', '$arrivedAt'] }, null] } } } },
    ]),
    Appointment.aggregate<{ _id: { doctorId: Types.ObjectId | null; status: string }; n: number }>([{ $match: { workspaceId, startAt } }, { $group: { _id: { doctorId: '$doctorId', status: '$status' }, n: { $sum: 1 } } }]),
    allowed(req, 'fees:view') ? collected(workspaceId, from, to) : null,
    doctorNames(workspaceId),
  ]);
  const sources = new Map<string, number>();
  for (const s of bySource) {
    const label = sourceLabel({ source: s._id.source ?? null, attribution: { source: s._id.via ?? null } });
    sources.set(label, (sources.get(label) ?? 0) + s.n);
  }
  const count = (status: string, id?: string) => booked.filter((b) => b._id.status === status && (id === undefined || String(b._id.doctorId) === id)).reduce((a, b) => a + b.n, 0);
  const ids = [...new Set([...visits.map((v) => String(v._id)), ...booked.map((b) => String(b._id.doctorId))])];
  res.json({
    from,
    to,
    visits: visits.reduce((a, v) => a + v.visits, 0),
    walkIns: visits.reduce((a, v) => a + v.walkIns, 0),
    appointments: booked.reduce((a, b) => a + b.n, 0),
    noShows: count('no_show'),
    cancelled: count('cancelled'),
    bySource: [...sources].map(([source, n]) => ({ source, visits: n })).sort((a, b) => b.visits - a.visits),
    byDoctor: ids
      .map((id) => {
        const v = visits.find((x) => String(x._id) === id);
        return { id, doctor: id === 'null' || id === 'undefined' ? 'No doctor chosen' : (names.get(id) ?? 'Removed doctor'), visits: v?.visits ?? 0, seen: v?.seen ?? 0, noShows: count('no_show', id), waitMinutes: v?.wait != null ? Math.round(v.wait / 60_000) : null };
      })
      .sort((a, b) => b.visits - a.visits),
    collection: money,
  });
});
