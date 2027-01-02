import { Router, type Request } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { toMinor } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { fetchInsights } from '../fbads/fbads.insights.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { addDays, daysBetween, zonedToUtc } from '../reminders/schedule.js';
import { classesBetween } from '../academics/timetable.service.js';
import { seesOwnOnly } from '../roles.js';
import { batchScope, branchLimit, byId, daySchema, enquiryScope, has, invalid, isTeacher, namesOf, roleOf, studentScope, today } from './access.js';
import { lowAttendance } from './attendance.routes.js';
import { serializeBatches } from './batch.routes.js';
import { Attendance, Batch, Enquiry, Enrolment, Student } from './education.model.js';
import { DEMO_STATUSES } from './enquiry.service.js';

export const overviewRouter = Router({ mergeParams: true });
const LIST = 8;
/** Bills and payments of the students this person may reach. Everybody, unless they belong to certain branches. */
const ofBranch = async (req: Request) => (Object.keys(branchLimit(req)).length ? { subjectId: { $in: await Student.distinct('_id', { ...studentScope(req), workspaceId: req.workspace!._id }) } } : {});

/** Classes on today's timetable, and whether attendance is done. */
async function classesToday(req: Request) {
  const workspaceId = req.workspace!._id;
  const day = today(req);
  const all = await Batch.find({ ...batchScope(req), workspaceId, status: 'active', startDate: { $lte: day } }).limit(500);
  // Without holidays and cancelled classes, with extra ones.
  const classes = (await classesBetween(workspaceId, all, day, day)).filter((c) => c.state !== 'cancelled' && c.state !== 'holiday');
  const batches = all.filter((b) => classes.some((c) => c.batchId === String(b._id)));
  const [rows, taken] = await Promise.all([serializeBatches(workspaceId, batches), Attendance.find({ workspaceId, day, batchId: { $in: batches.map((b) => b._id) } }).select('batchId marks').lean()]);
  return classes.map((c) => ({ batchId: c.batchId, name: c.subject ? `${c.batch}: ${c.subject}` : c.batch, course: c.course, teacher: c.teacher || null, room: c.room, start: c.start, end: c.end, students: rows.find((b) => b.id === c.batchId)?.taken ?? 0, absent: taken.find((t) => String(t.batchId) === c.batchId)?.marks.filter((m) => m.status === 'absent').length ?? null }));
}

async function nameOfContacts(workspaceId: Types.ObjectId, ids: Types.ObjectId[]) {
  const [contacts, enquiries] = await Promise.all([Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164').lean(), Enquiry.find({ workspaceId, contactId: { $in: ids }, status: 'open' }).select('contactId studentName').lean()]);
  const contactOf = byId(contacts);
  return (id: Types.ObjectId) => {
    const c = contactOf.get(String(id));
    return { contactId: String(id), name: enquiries.find((e) => e.contactId.equals(id))?.studentName || c?.name || c?.profileName || c?.phoneE164 || 'Deleted contact', phone: c?.phoneE164 ?? null };
  };
}

overviewRouter.get('/today', requirePermission('students:view'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const day = today(req);
  const tz = req.workspace!.timezone;
  const [from, until] = [zonedToUtc(day, '00:00', tz), zonedToUtc(addDays(day, 1), '00:00', tz)];
  const manage = has(req, 'students:manage');
  const marks = has(req, 'attendance:mark');

  const mine = seesOwnOnly(roleOf(req)) ? { assigneeId: { $in: [null, req.user!._id] } } : {};
  const billed = await ofBranch(req);
  const dueWhere = { workspaceId, status: 'open' as const, dueAt: { $lt: until }, ...mine };
  const demoWhere = { workspaceId, startAt: { $gte: from, $lt: until }, status: { $in: [...DEMO_STATUSES] } };
  const [classes, low, admissions, fees, seats, ending] = await Promise.all([
    marks || manage ? classesToday(req) : null,
    marks || manage ? lowAttendance(req) : null,
    manage
      ? Promise.all([Enquiry.countDocuments({ ...enquiryScope(req), workspaceId, createdAt: { $gte: from } }), FollowUp.countDocuments(dueWhere), FollowUp.find(dueWhere).sort({ dueAt: 1 }).limit(LIST).lean(), Appointment.countDocuments(demoWhere), Appointment.find(demoWhere).sort({ startAt: 1 }).limit(LIST).select('contactId service startAt status').lean(), Enquiry.countDocuments({ ...enquiryScope(req), workspaceId, status: 'open', ownerId: null })])
      : null,
    has(req, 'fees:view')
      ? FeeInvoice.aggregate<{ total: number; overdue: number; overdueCount: number }>([
          { $match: { ...billed, workspaceId, status: { $in: ['open', 'partial'] }, dueDate: { $lte: day } } },
          { $group: { _id: null, total: { $sum: { $subtract: ['$total', '$paid'] } }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', day] }, { $subtract: ['$total', '$paid'] }, 0] } }, overdueCount: { $sum: { $cond: [{ $lt: ['$dueDate', day] }, 1, 0] } } } },
        ])
      : null,
    manage ? Batch.find({ ...branchLimit(req), workspaceId, status: 'active' }).limit(500).then((b) => serializeBatches(workspaceId, b)) : null,
    manage ? Batch.find({ ...branchLimit(req), workspaceId, status: 'active', endDate: { $ne: null, $lte: addDays(day, 30) } }).sort({ endDate: 1 }).limit(LIST).lean() : null,
  ]);

  let queue = null;
  if (admissions) {
    const [enquiries, dueCount, due, demoCount, demos, unassigned] = admissions;
    const who = await nameOfContacts(workspaceId, [...due, ...demos].map((x) => x.contactId));
    queue = {
      newEnquiries: enquiries,
      unassigned,
      followUpCount: dueCount,
      followUps: due.map((f) => ({ id: String(f._id), ...who(f.contactId), note: f.note, dueAt: f.dueAt, late: f.dueAt < new Date() })),
      demoCount,
      demos: demos.map((a) => ({ id: String(a._id), ...who(a.contactId), service: a.service, startAt: a.startAt, status: a.status })),
    };
  }
  res.json({
    day,
    currency: req.workspace!.currency,
    classes,
    lowAttendance: low ? { count: low.length, students: low.slice(0, LIST) } : null,
    admissions: queue,
    fees: fees ? { due: fees[0]?.total ?? 0, overdue: fees[0]?.overdue ?? 0, overdueCount: fees[0]?.overdueCount ?? 0 } : null,
    fewSeats: seats ? seats.filter((b) => b.seats - b.taken > 0 && b.seats - b.taken <= 3).slice(0, LIST).map((b) => ({ id: b.id, name: b.name, left: b.seats - b.taken })) : null,
    ending: ending ? ending.map((b) => ({ id: String(b._id), name: b.name, endDate: b.endDate! })) : null,
    teacher: isTeacher(req),
  });
});

/** From enquiry to admission, who did it, what came in, and how full the batches are. Whole local days. */
overviewRouter.get('/reports', requirePermission('batches:manage'), async (req, res) => {
  const day = today(req);
  const input = parse(z.object({ from: daySchema.optional(), to: daySchema.optional() }), req.query);
  const to = input.to ?? day;
  const from = input.from ?? addDays(to, -29);
  if (from > to) throw invalid('from', 'The first day must be before the last day.');
  if (daysBetween(from, to) > 366) throw invalid('from', 'Choose at most one year.');
  const workspaceId = req.workspace!._id;
  const tz = req.workspace!.timezone;
  const range = { $gte: zonedToUtc(from, '00:00', tz), $lt: zonedToUtc(addDays(to, 1), '00:00', tz) };
  // A principal reads this report without the money.
  const finance = has(req, 'finance:view');
  const billed = finance ? await ofBranch(req) : {};

  const [rows, followUps, payments, dueRows, batches, added] = await Promise.all([
    // Enquiries made in the period and how far each one got.
    Enquiry.aggregate<{ _id: { source: string; owner: Types.ObjectId | null }; enquiries: number; demos: number; admissions: number; lost: number }>([
      { $match: { ...branchLimit(req), workspaceId, createdAt: range } },
      {
        $lookup: {
          from: Appointment.collection.name,
          let: { contact: '$contactId', since: '$createdAt' },
          pipeline: [{ $match: { workspaceId, status: { $in: [...DEMO_STATUSES] }, $expr: { $and: [{ $eq: ['$contactId', '$$contact'] }, { $gte: ['$createdAt', '$$since'] }] } } }, { $limit: 1 }, { $project: { _id: 1 } }],
          as: 'demo',
        },
      },
      { $group: { _id: { source: '$source', owner: '$ownerId' }, enquiries: { $sum: 1 }, demos: { $sum: { $size: '$demo' } }, admissions: { $sum: { $cond: [{ $eq: ['$status', 'admitted'] }, 1, 0] } }, lost: { $sum: { $cond: [{ $eq: ['$status', 'lost'] }, 1, 0] } } } },
    ]),
    FollowUp.aggregate<{ _id: Types.ObjectId | null; n: number }>([{ $match: { workspaceId, status: 'done', completedAt: range } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
    finance ? FeePayment.aggregate<{ _id: { day: string; type: string; method: string }; n: number }>([{ $match: { ...billed, workspaceId, day: { $gte: from, $lte: to } } }, { $group: { _id: { day: '$day', type: '$type', method: '$method' }, n: { $sum: '$amount' } } }]) : [],
    finance ? FeeInvoice.aggregate<{ _id: null; total: number; overdue: number }>([{ $match: { ...billed, workspaceId, status: { $in: ['open', 'partial'] } } }, { $group: { _id: null, total: { $sum: { $subtract: ['$total', '$paid'] } }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', day] }, { $subtract: ['$total', '$paid'] }, 0] } } } }]) : [],
    Batch.find({ ...branchLimit(req), workspaceId, status: 'active' }).sort({ name: 1 }).limit(500).then((b) => serializeBatches(workspaceId, b)),
    Promise.all([Student.countDocuments({ ...branchLimit(req), workspaceId, joinedOn: { $gte: from, $lte: to } }), Enrolment.countDocuments({ workspaceId, status: 'left', endedOn: { $gte: from, $lte: to } })]),
  ]);

  const sum = <K extends string>(key: (r: (typeof rows)[number]) => K) => {
    const out = new Map<K, { enquiries: number; demos: number; admissions: number; lost: number }>();
    for (const r of rows) {
      const t = out.get(key(r)) ?? { enquiries: 0, demos: 0, admissions: 0, lost: 0 };
      t.enquiries += r.enquiries;
      t.demos += r.demos;
      t.admissions += r.admissions;
      t.lost += r.lost;
      out.set(key(r), t);
    }
    return out;
  };
  const bySource = [...sum((r) => r._id.source)].map(([source, v]) => ({ source, ...v })).sort((a, b) => b.enquiries - a.enquiries);
  const byOwner = sum((r) => String(r._id.owner ?? ''));
  const done = new Map(followUps.map((f) => [String(f._id ?? ''), f.n]));
  const names = await namesOf([...rows.map((r) => r._id.owner), ...followUps.map((f) => f._id)]);
  const staff = [...new Set([...byOwner.keys(), ...done.keys()])]
    .filter((id) => id || byOwner.has(id))
    .map((id) => ({ name: id ? (names.get(id) ?? 'Former member') : 'Nobody yet', followUps: id ? (done.get(id) ?? 0) : 0, ...(byOwner.get(id) ?? { enquiries: 0, demos: 0, admissions: 0, lost: 0 }) }))
    .sort((a, b) => b.admissions - a.admissions || b.enquiries - a.enquiries);

  const signed = (p: (typeof payments)[number]) => (p._id.type === 'refund' ? -p.n : p.n);
  const byMethod: Record<string, number> = {};
  const byDay = new Map<string, number>();
  for (const p of payments) {
    byMethod[p._id.method] = (byMethod[p._id.method] ?? 0) + signed(p);
    byDay.set(p._id.day, (byDay.get(p._id.day) ?? 0) + signed(p));
  }

  // Only from real ad spend: Meta's own number for the period, in the same currency.
  // Instagram ads run in the same ad account.
  const metaAdmissions = bySource.filter((s) => s.source === 'facebook_ad' || s.source === 'instagram_ad').reduce((n, s) => n + s.admissions, 0);
  let ads: { spend: number; admissions: number; cost: number | null } | { unavailable: string };
  try {
    if (!finance) throw new AppError(403, 'FORBIDDEN', 'Only people who see the finances see the ad spend.');
    const i = await fetchInsights(workspaceId, from, to, 'campaign');
    if (i.currency !== req.workspace!.currency) ads = { unavailable: `Your ad account is in ${i.currency} and your business in ${req.workspace!.currency}, so the cost cannot be compared.` };
    else {
      const spend = toMinor(i.totals.spend, i.currency);
      ads = { spend, admissions: metaAdmissions, cost: metaAdmissions ? Math.round(spend / metaAdmissions) : null };
    }
  } catch (err) {
    ads = { unavailable: err instanceof AppError && err.code === 'FB_NOT_CONNECTED' ? 'Connect Facebook Ads to see the cost per admission.' : err instanceof AppError ? err.message : 'The ad spend could not be loaded.' };
  }

  res.json({
    from,
    to,
    currency: req.workspace!.currency,
    totals: { enquiries: bySource.reduce((n, s) => n + s.enquiries, 0), demos: bySource.reduce((n, s) => n + s.demos, 0), admissions: bySource.reduce((n, s) => n + s.admissions, 0), lost: bySource.reduce((n, s) => n + s.lost, 0), newStudents: added[0], left: added[1] },
    bySource,
    staff,
    collection: !finance ? null : { total: [...byDay.values()].reduce((a, b) => a + b, 0), byMethod, days: [...byDay].map(([d, amount]) => ({ day: d, amount })).sort((a, b) => a.day.localeCompare(b.day)), due: dueRows[0]?.total ?? 0, overdue: dueRows[0]?.overdue ?? 0 },
    batches: batches.map((b) => ({ id: b.id, name: b.name, course: b.course.name, taken: b.taken, seats: b.seats })),
    ads,
  });
});
