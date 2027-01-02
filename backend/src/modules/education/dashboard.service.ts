import type { Request } from 'express';
import { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Wallet } from '../billing/wallet.model.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { FlowExecution } from '../flows/flow.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { visibilityFilter } from '../inbox/conversation.service.js';
import { Message } from '../messages/message.model.js';
import { addDays, daysBetween, zonedToUtc } from '../reminders/schedule.js';
import { RmCall, RmEmployee } from '../rmdialer/rm.model.js';
import { classesBetween } from '../academics/timetable.service.js';
import { seesOwnOnly } from '../roles.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { batchScope, branchLimit, byId, enquiryScope, has, invalid, isTeacher, loadBatch, loadCourse, namesOf, roleOf, studentScope, teacherStudentIds, today } from './access.js';
import { inBranch } from './branch.model.js';
import { Attendance, Batch, Course, Enquiry, Enrolment, Student, Test } from './education.model.js';
import { DEMO_STATUSES, admissionStages } from './enquiry.service.js';

export interface DashboardInput {
  from?: string | undefined;
  to?: string | undefined;
  branchId?: string | undefined;
  batchId?: string | undefined;
  courseId?: string | undefined;
}
export interface Period {
  from: string;
  to: string;
}

const monthOf = (day: string) => day.slice(0, 7);
const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const sum = (rows: { n: number }[]) => rows.reduce((a, r) => a + r.n, 0);
export const pct = (part: number, of: number) => (of ? Math.round((part / of) * 100) : 0);

/** The chosen days, in the institute's own timezone. Days to come are refused: nothing happened then yet. */
export function readPeriod(req: Request, input: DashboardInput): Period {
  const now = today(req);
  const to = input.to ?? input.from ?? now;
  const from = input.from ?? to;
  if (to > now || from > now) throw invalid(to > now ? 'to' : 'from', 'Choose a day up to today.');
  if (from > to) throw invalid('from', 'The first day must be before the last day.');
  if (daysBetween(from, to) > 366) throw invalid('from', 'Choose at most one year.');
  return { from, to };
}

/** Which records count: the person's own reach first, then the chosen branch, course and batch. */
export async function scopes(req: Request, input: DashboardInput) {
  const workspaceId = req.workspace!._id;
  const batch = input.batchId ? await loadBatch(req, input.batchId) : null;
  const courseId = batch?.courseId ?? (input.courseId ? (await loadCourse(req, input.courseId))._id : null);
  const branch = await inBranch(workspaceId, input.branchId);
  const teacher = isTeacher(req);
  const inCourse = batch || courseId ? await Enrolment.distinct('studentId', { workspaceId, ...(batch ? { batchId: batch._id } : { courseId: courseId! }) }) : null;
  const own = teacher ? await teacherStudentIds(req) : null;
  const studentAnd = [branch, ...(inCourse ? [{ _id: { $in: inCourse } }] : []), ...(own ? [{ _id: { $in: own } }] : [])];
  const student = { ...studentScope(req), workspaceId, archivedAt: null, $and: studentAnd };
  const narrowed = teacher || !!input.branchId || !!batch || !!courseId || Object.keys(branchLimit(req)).length > 0;
  const studentIds = narrowed ? await Student.distinct('_id', student) : null;
  const batches = await Batch.find({ ...batchScope(req), workspaceId, $and: [branch, ...(batch ? [{ _id: batch._id }] : courseId ? [{ courseId }] : [])] }).select('name courseId teacherId branchId room slots cover startDate endDate status').lean();
  return {
    workspaceId,
    tz: req.workspace!.timezone,
    student,
    /** Null = every student, so large institutes do not send a list of ids. */
    studentIds,
    batches,
    batchIds: batches.map((b) => b._id),
    enquiry: { ...enquiryScope(req), workspaceId, $and: [{ archivedAt: null }, branch, ...(courseId ? [{ courseId }] : [])] },
    bill: { workspaceId, subjectType: 'student', ...(studentIds ? { subjectId: { $in: studentIds } } : {}) },
    payment: { workspaceId, ...(studentIds ? { subjectId: { $in: studentIds } } : {}) },
  };
}
export type Scope = Awaited<ReturnType<typeof scopes>>;
export const span = (p: Period, tz: string) => ({ $gte: zonedToUtc(p.from, '00:00', tz), $lt: zonedToUtc(addDays(p.to, 1), '00:00', tz) });
const days = (p: Period) => ({ $gte: p.from, $lte: p.to });
/** A payment entered by mistake was never money; a refund was. */
export const collected = { $sum: { $switch: { branches: [{ case: { $eq: ['$type', 'payment'] }, then: '$amount' }, { case: { $eq: ['$mistake', true] }, then: { $multiply: ['$amount', -1] } }], default: 0 } } };
export const refunded = { $sum: { $cond: [{ $and: [{ $eq: ['$type', 'refund'] }, { $ne: ['$mistake', true] }] }, '$amount', 0] } };

/** Counts of things that happened in a period. */
export async function counts(req: Request, s: Scope, p: Period, employees: string[] | null) {
  const { workspaceId } = s;
  const at = span(p, s.tz);
  const leads = has(req, 'students:manage');
  const marks = has(req, 'attendance:mark') || leads;
  const [enquiries, admitted, admissions, money, attendance, calls, messages] = await Promise.all([
    leads ? Enquiry.countDocuments({ ...s.enquiry, createdAt: at }) : null,
    leads ? Enquiry.countDocuments({ ...s.enquiry, createdAt: at, status: 'admitted' }) : null,
    leads || has(req, 'finance:view') || marks ? Student.countDocuments({ ...s.student, joinedOn: days(p) }) : null,
    has(req, 'finance:view') ? FeePayment.aggregate<{ collected: number; refunded: number }>([{ $match: { ...s.payment, day: days(p) } }, { $group: { _id: null, collected, refunded } }]) : null,
    marks ? Attendance.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, batchId: { $in: s.batchIds }, day: days(p) } }, { $unwind: '$marks' }, ...(s.studentIds ? [{ $match: { 'marks.studentId': { $in: s.studentIds } } }] : []), { $group: { _id: '$marks.status', n: { $sum: 1 } } }]) : null,
    has(req, 'calling:view') ? RmCall.countDocuments({ workspaceId, callAt: at, ...(employees ? { 'employee.id': { $in: employees } } : {}) }) : null,
    has(req, 'conversations:view_all') ? Message.countDocuments({ workspaceId, direction: 'outbound', createdAt: at }) : null,
  ]);
  const marks_ = (status: string) => attendance?.find((a) => a._id === status)?.n ?? 0;
  // Leave was allowed beforehand, and half a day counts half.
  const marked = attendance ? sum(attendance) - marks_('leave') : 0;
  const absent = marks_('absent');
  const inMoney = money?.[0]?.collected ?? 0;
  const outMoney = money?.[0]?.refunded ?? 0;
  return {
    enquiries,
    admissions,
    /** Of the enquiries of these days, as in the reports: a student added without an enquiry is no conversion. */
    conversion: enquiries === null || admitted === null ? null : pct(admitted, enquiries),
    collected: money ? inMoney : null,
    refunds: money ? outMoney : null,
    net: money ? inMoney - outMoney : null,
    attendance: attendance ? pct(marked - absent - marks_('half_day') / 2, marked) : null,
    marked: attendance ? marked : null,
    absent: attendance ? absent : null,
    calls,
    messages,
  };
}

/** What was true at the end of a day. */
export async function statusOn(req: Request, s: Scope, day: string) {
  const { workspaceId } = s;
  const now = today(req);
  const people = has(req, 'members:read');
  const [total, activeIds, suspended, members, pending, pipeline] = await Promise.all([
    Student.countDocuments({ ...s.student, joinedOn: { $lte: day } }),
    Enrolment.distinct('studentId', { workspaceId, startedOn: { $lte: day }, $or: [{ endedOn: null }, { endedOn: { $gt: day } }], ...(s.studentIds ? { studentId: { $in: s.studentIds } } : {}) }),
    day === now ? Student.countDocuments({ ...s.student, status: 'suspended' }) : 0,
    people ? WorkspaceMember.find({ workspaceId, joinedAt: { $lt: zonedToUtc(addDays(day, 1), '00:00', s.tz) } }).select('role').lean() : null,
    has(req, 'finance:view') ? pendingOn(s, day, now) : null,
    has(req, 'students:manage') ? Enquiry.countDocuments({ ...s.enquiry, createdAt: { $lt: zonedToUtc(addDays(day, 1), '00:00', s.tz) }, $or: [{ closedAt: null }, { closedAt: { $gte: zonedToUtc(addDays(day, 1), '00:00', s.tz) } }] }) : null,
  ]);
  const teachers = members?.filter((m) => m.role === 'teacher').length ?? null;
  return { students: total, active: Math.max(0, activeIds.length - suspended), teachers, staff: members ? members.length - teachers! : null, pendingFees: pending?.total ?? null, overdueFees: pending?.overdue ?? null, overdueCount: pending?.overdueCount ?? null, dueSoon: pending?.soon ?? null, pendingAdmissions: pipeline };
}

/** Unpaid money at the end of a day: bills that existed then, minus what was paid until then. */
async function pendingOn(s: Scope, day: string, now: string) {
  const end = zonedToUtc(addDays(day, 1), '00:00', s.tz);
  const left =
    day === now
      ? [{ $match: { ...s.bill, status: { $in: ['open', 'partial'] } } }, { $project: { dueDate: 1, left: { $subtract: ['$total', '$paid'] } } }]
      : [
          { $match: { ...s.bill, createdAt: { $lt: end }, status: { $nin: ['cancelled', 'refunded'] } } },
          { $lookup: { from: FeePayment.collection.name, let: { bill: '$_id' }, pipeline: [{ $match: { workspaceId: s.workspaceId, day: { $lte: day }, $expr: { $eq: ['$invoiceId', '$$bill'] } } }, { $group: { _id: null, n: collected } }], as: 'paidThen' } },
          { $project: { dueDate: 1, left: { $subtract: ['$total', { $ifNull: [{ $first: '$paidThen.n' }, 0] }] } } },
          { $match: { left: { $gt: 0 } } },
        ];
  const late = { $lt: ['$dueDate', day] };
  const soon = { $and: [{ $gte: ['$dueDate', day] }, { $lte: ['$dueDate', addDays(day, 7)] }] };
  const [r] = await FeeInvoice.aggregate<{ total: number; overdue: number; overdueCount: number; soon: number }>([...left, { $group: { _id: null, total: { $sum: '$left' }, overdue: { $sum: { $cond: [late, '$left', 0] } }, overdueCount: { $sum: { $cond: [late, 1, 0] } }, soon: { $sum: { $cond: [soon, '$left', 0] } } } }]);
  return { total: r?.total ?? 0, overdue: r?.overdue ?? 0, overdueCount: r?.overdueCount ?? 0, soon: r?.soon ?? 0 };
}

/** One line per day, or per month for long periods; days without anything are zero, not missing. */
export async function series(req: Request, s: Scope, p: Period, unit: 'day' | 'month') {
  const leads = has(req, 'students:manage');
  const at = span(p, s.tz);
  const dayKey = (field: string) => (unit === 'day' ? field : { $substrCP: [field, 0, 7] });
  const [enquiries, admissions, money] = await Promise.all([
    leads ? Enquiry.aggregate<{ _id: string; n: number }>([{ $match: { ...s.enquiry, createdAt: at } }, { $group: { _id: { $dateToString: { date: '$createdAt', format: unit === 'day' ? '%Y-%m-%d' : '%Y-%m', timezone: s.tz } }, n: { $sum: 1 } } }]) : null,
    Student.aggregate<{ _id: string; n: number }>([{ $match: { ...s.student, joinedOn: days(p) } }, { $group: { _id: dayKey('$joinedOn'), n: { $sum: 1 } } }]),
    has(req, 'finance:view') ? FeePayment.aggregate<{ _id: string; n: number; back: number }>([{ $match: { ...s.payment, day: days(p) } }, { $group: { _id: dayKey('$day'), n: collected, back: refunded } }]) : null,
  ]);
  const keys: string[] = [];
  if (unit === 'day') for (let d = p.from; d <= p.to; d = addDays(d, 1)) keys.push(d);
  else for (let m = monthOf(p.from); m <= monthOf(p.to); m = addMonths(m, 1)) keys.push(m);
  const of = (rows: { _id: string; n: number }[] | null, k: string) => (rows ? (rows.find((r) => r._id === k)?.n ?? 0) : null);
  return keys.map((key) => ({ key, enquiries: of(enquiries, key), admissions: of(admissions, key), collected: of(money, key), refunds: money ? (money.find((m) => m._id === key)?.back ?? 0) : null }));
}

export async function admissionsPart(req: Request, s: Scope, p: Period) {
  if (!has(req, 'students:manage')) return null;
  const { workspaceId } = s;
  const at = span(p, s.tz);
  const all = !seesOwnOnly(roleOf(req));
  const [sources, stages, open, owners, load, late] = await Promise.all([
    Enquiry.aggregate<{ _id: string; n: number; admitted: number }>([{ $match: { ...s.enquiry, createdAt: at } }, { $group: { _id: '$source', n: { $sum: 1 }, admitted: { $sum: { $cond: [{ $eq: ['$status', 'admitted'] }, 1, 0] } } } }, { $sort: { n: -1 } }]),
    admissionStages(workspaceId),
    Enquiry.aggregate<{ _id: string; n: number }>([{ $match: { ...s.enquiry, $or: [{ status: 'open' }, { closedAt: at }] } }, { $group: { _id: '$stage', n: { $sum: 1 } } }]),
    all ? Enquiry.aggregate<{ _id: Types.ObjectId | null; n: number; admitted: number }>([{ $match: { ...s.enquiry, createdAt: at } }, { $group: { _id: '$ownerId', n: { $sum: 1 }, admitted: { $sum: { $cond: [{ $eq: ['$status', 'admitted'] }, 1, 0] } } } }]) : [],
    all ? Enquiry.aggregate<{ _id: Types.ObjectId | null; n: number }>([{ $match: { ...s.enquiry, status: 'open' } }, { $group: { _id: '$ownerId', n: { $sum: 1 } } }]) : [],
    all ? FollowUp.aggregate<{ _id: Types.ObjectId | null; n: number }>([{ $match: { workspaceId, status: 'open', dueAt: { $lt: new Date() } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]) : [],
  ]);
  const names = await namesOf([...owners, ...load].map((o) => o._id));
  const people = [...new Set([...owners, ...load].map((o) => String(o._id ?? '')))];
  const first = stages[0]?.key;
  const known = new Set(stages.map((x) => x.key));
  return {
    sources: sources.map((r) => ({ source: r._id, enquiries: r.n, admitted: r.admitted })),
    pipeline: stages.map((x) => ({ key: x.key, name: x.name, color: x.color, count: open.filter((o) => o._id === x.key || (x.key === first && !known.has(o._id))).reduce((n, o) => n + o.n, 0) })),
    counsellors: all
      ? people
          .map((id) => {
            const of = <T extends { _id: Types.ObjectId | null }>(rows: T[]) => rows.find((r) => String(r._id ?? '') === id);
            const enquiries = of(owners)?.n ?? 0;
            const admitted = of(owners)?.admitted ?? 0;
            return { id: id || null, name: id ? (names.get(id) ?? 'Former member') : 'Nobody yet', enquiries, admitted, conversion: pct(admitted, enquiries), open: of(load)?.n ?? 0, overdue: id ? (of(late)?.n ?? 0) : 0 };
          })
          .sort((a, b) => b.admitted - a.admitted || b.enquiries - a.enquiries || b.open - a.open)
          .slice(0, 20)
      : null,
  };
}

/** Timetable, demo classes and tests of the last day of the period. */
async function dayPlan(req: Request, s: Scope, day: string) {
  const { workspaceId, tz } = s;
  const classes = await held(s, day);
  const running = s.batches.filter((b) => classes.some((c) => c.batchId === String(b._id)));
  const at = span({ from: day, to: day }, tz);
  const [taken, sizes, demos, tests] = await Promise.all([
    Attendance.find({ workspaceId, day, batchId: { $in: running.map((b) => b._id) } }).select('batchId marks').lean(),
    Enrolment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, status: 'active', batchId: { $in: running.map((b) => b._id) } } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]),
    has(req, 'students:manage') ? Appointment.find({ workspaceId, startAt: at, status: { $in: [...DEMO_STATUSES] } }).sort({ startAt: 1 }).limit(8).select('contactId service startAt status').lean() : [],
    has(req, 'attendance:mark') ? Test.find({ workspaceId, batchId: { $in: s.batchIds }, day: { $gte: day, $lte: addDays(day, 14) } }).sort({ day: 1 }).limit(6).select('name day batchId examId').lean() : [],
  ]);
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: demos.map((d) => d.contactId) } }).select('name profileName phoneE164').lean());
  const batchOf = byId(s.batches);
  return {
    day,
    classes: classes
      .map((c) => {
        const t = taken.find((a) => String(a.batchId) === c.batchId);
        return { batchId: c.batchId, name: c.subject ? `${c.batch}: ${c.subject}` : c.batch, course: c.course, teacher: c.teacher || null, room: c.room, start: c.start, end: c.end, students: sizes.find((n) => String(n._id) === c.batchId)?.n ?? 0, marked: !!t, absent: t ? t.marks.filter((m) => m.status === 'absent').length : null };
      })
      .slice(0, 60),
    demos: demos.map((d) => {
      const c = contacts.get(String(d.contactId));
      return { id: String(d._id), name: c?.name || c?.profileName || c?.phoneE164 || 'Deleted contact', service: d.service, startAt: d.startAt, status: d.status };
    }),
    tests: tests.map((t) => ({ id: String(t._id), examId: t.examId ? String(t.examId) : null, name: t.name, day: t.day, batch: batchOf.get(String(t.batchId))?.name ?? '' })),
  };
}

export interface FeedItem {
  kind: 'enquiry' | 'admission' | 'payment' | 'refund' | 'attendance' | 'member' | 'message';
  at: Date;
  text: string;
  to: string | null;
}
const FEED = 12;
/** What happened, newest first. Only what this person may see on the page it comes from. */
async function feed(req: Request, s: Scope, p: Period): Promise<FeedItem[]> {
  const { workspaceId } = s;
  const at = span(p, s.tz);
  const leads = has(req, 'students:manage');
  const [enquiries, students, payments, attendance, members, messages] = await Promise.all([
    leads ? Enquiry.find({ ...s.enquiry, createdAt: at }).sort({ createdAt: -1 }).limit(FEED).select('studentName contactId source createdAt').lean() : [],
    Student.find({ ...s.student, createdAt: at }).sort({ createdAt: -1 }).limit(FEED).select('name number createdAt').lean(),
    has(req, 'finance:view') ? FeePayment.find({ ...s.payment, day: days(p), mistake: { $ne: true } }).sort({ createdAt: -1 }).limit(FEED).select('type amount method receipt subjectId createdAt').lean() : [],
    has(req, 'attendance:mark') ? Attendance.find({ workspaceId, batchId: { $in: s.batchIds }, updatedAt: at }).sort({ updatedAt: -1 }).limit(FEED).select('batchId day marks takenBy updatedAt').lean() : [],
    has(req, 'members:read') ? WorkspaceMember.find({ workspaceId, joinedAt: at }).sort({ joinedAt: -1 }).limit(5).select('userId role joinedAt').lean() : [],
    has(req, 'conversations:view_all') ? Message.find({ workspaceId, direction: 'outbound', createdAt: at, status: { $in: ['delivered', 'read'] } }).sort({ createdAt: -1 }).limit(4).select('contactId createdAt').lean() : [],
  ]);
  const [contacts, payers, people] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: [...enquiries, ...messages].map((x) => x.contactId) } }).select('name profileName phoneE164').lean(),
    Student.find({ workspaceId, _id: { $in: payments.map((x) => x.subjectId) } }).select('name').lean(),
    namesOf(members.map((m) => m.userId)),
  ]);
  const [contactOf, payerOf, batchOf] = [byId(contacts), byId(payers), byId(s.batches)];
  const who = (id: unknown) => {
    const c = contactOf.get(String(id));
    return c?.name || c?.profileName || c?.phoneE164 || 'Someone';
  };
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: req.workspace!.currency, maximumFractionDigits: 2, minimumFractionDigits: 0 });
  return [
    ...enquiries.map((e): FeedItem => ({ kind: 'enquiry', at: e.createdAt, text: `New enquiry: ${e.studentName || who(e.contactId)} (${e.source.replace('_', ' ')})`, to: `education/admissions?id=${String(e._id)}` })),
    ...students.map((x): FeedItem => ({ kind: 'admission', at: x.createdAt, text: `Admission confirmed: ${x.name}, no. ${x.number}`, to: `education/students/${String(x._id)}` })),
    ...payments.map((x): FeedItem => ({ kind: x.type === 'refund' ? 'refund' : 'payment', at: x.createdAt, text: `${x.type === 'refund' ? 'Refund' : 'Fee received'}: ${money.format(x.amount / 100)} ${x.type === 'refund' ? 'to' : 'from'} ${payerOf.get(String(x.subjectId))?.name ?? 'a student'} (${x.method})`, to: payerOf.has(String(x.subjectId)) ? `education/students/${String(x.subjectId)}` : null })),
    ...attendance.map((a): FeedItem => ({ kind: 'attendance', at: a.updatedAt, text: `Attendance marked: ${batchOf.get(String(a.batchId))?.name ?? 'Batch'}, ${a.marks.filter((m) => m.status !== 'absent' && m.status !== 'leave').length} of ${a.marks.length} present`, to: `education/attendance?batch=${String(a.batchId)}` })),
    ...members.map((m): FeedItem => ({ kind: 'member', at: m.joinedAt ?? new Date(), text: `${people.get(String(m.userId)) ?? 'Someone'} joined the team (${m.role.replace('_', ' ')})`, to: null })),
    ...messages.map((m): FeedItem => ({ kind: 'message', at: m.createdAt, text: `WhatsApp message delivered to ${who(m.contactId)}`, to: null })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, FEED);
}

/** Open work, as of now whatever the period is. */
async function actions(req: Request, s: Scope, p: Period, overdue: { count: number; amount: number } | null) {
  const { workspaceId } = s;
  const leads = has(req, 'students:manage');
  const now = new Date();
  const mine = seesOwnOnly(roleOf(req)) ? { assigneeId: { $in: [null, req.user!._id] } } : {};
  const [notContacted, unassigned, followUps, review, failed, marked] = await Promise.all([
    leads ? Enquiry.countDocuments({ ...s.enquiry, status: 'open', stage: 'new', createdAt: { $lt: new Date(now.getTime() - 24 * 3600_000) } }) : 0,
    leads ? Enquiry.countDocuments({ ...s.enquiry, status: 'open', ownerId: null }) : 0,
    leads ? FollowUp.countDocuments({ workspaceId, status: 'open', dueAt: { $lt: now }, ...mine }) : 0,
    has(req, 'admissions:approve') ? Enquiry.countDocuments({ ...s.enquiry, status: 'open', 'application.status': 'review' }) : 0,
    has(req, 'conversations:view_all') ? Message.countDocuments({ workspaceId, direction: 'outbound', status: 'failed', createdAt: span(p, s.tz) }) : 0,
    has(req, 'attendance:mark') ? classesToMark(req, s) : 0,
  ]);
  return [
    { key: 'attendance', count: marked, to: 'education/attendance' },
    { key: 'not_contacted', count: notContacted, to: 'education/admissions?list=not_contacted' },
    { key: 'unassigned', count: unassigned, to: 'education/admissions?owner=none' },
    { key: 'follow_ups', count: followUps, to: 'education/admissions?list=follow_up' },
    { key: 'applications', count: review, to: 'education/admissions?list=applications' },
    { key: 'fees_overdue', count: overdue?.count ?? 0, amount: overdue?.amount ?? 0, to: 'fees?status=overdue' },
    { key: 'failed_messages', count: failed, to: 'reports/message-pricing' },
  ].filter((a) => a.count > 0);
}
/** The classes that really take place on a day: no holidays, no cancelled ones, with extra classes. */
const held = async (s: Scope, day: string) => (await classesBetween(s.workspaceId, s.batches.filter((b) => b.status === 'active'), day, day)).filter((c) => c.state !== 'cancelled' && c.state !== 'holiday');
/** Classes that are over today and have no attendance. */
async function classesToMark(req: Request, s: Scope) {
  const day = today(req);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: s.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  const ended = new Set((await held(s, day)).filter((c) => c.end <= clock).map((c) => c.batchId));
  const over = s.batches.filter((b) => ended.has(String(b._id)));
  if (!over.length) return 0;
  const [done, filled] = await Promise.all([Attendance.distinct('batchId', { workspaceId: s.workspaceId, day, batchId: { $in: over.map((b) => b._id) } }), Enrolment.distinct('batchId', { workspaceId: s.workspaceId, status: 'active', batchId: { $in: over.map((b) => b._id) } })]);
  return over.filter((b) => filled.some((f) => f?.equals(b._id)) && !done.some((d) => d.equals(b._id))).length;
}

async function whatsapp(req: Request, p: Period, tz: string) {
  if (!has(req, 'conversations:view_all')) return null;
  const workspaceId = req.workspace!._id;
  const [unread, sent, flows, wallet] = await Promise.all([
    Conversation.countDocuments({ workspaceId, unreadCount: { $gt: 0 }, status: { $ne: 'resolved' }, ...visibilityFilter(req.membership!) }),
    Message.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, direction: 'outbound', createdAt: span(p, tz) } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    FlowExecution.countDocuments({ workspaceId, status: { $in: ['running', 'waiting'] } }),
    has(req, 'billing:manage') ? Wallet.findOne({ workspaceId }).select('balance').lean() : null,
  ]);
  const total = sum(sent);
  const delivered = sent.filter((x) => x._id === 'delivered' || x._id === 'read').reduce((n, x) => n + x.n, 0);
  return { unread, sent: total, delivered: pct(delivered, total), failed: sent.find((x) => x._id === 'failed')?.n ?? 0, flows, balance: has(req, 'billing:manage') ? (wallet?.balance ?? 0) : null };
}

export async function dashboard(req: Request, input: DashboardInput) {
  const p = readPeriod(req, input);
  const length = daysBetween(p.from, p.to) + 1;
  const prev = { from: addDays(p.from, -length), to: addDays(p.from, -1) };
  const s = await scopes(req, input);
  const employees = has(req, 'conversations:view_all') ? null : (await RmEmployee.find({ workspaceId: s.workspaceId, userId: req.user!._id }).select('rmUserId').lean()).map((e) => e.rmUserId);
  const lastMonth = monthOf(p.to);
  const year = { from: `${addMonths(lastMonth, -11)}-01`, to: p.to };
  const [now, before, status, chart, monthly, admissions, plan, feedItems, strip] = await Promise.all([
    counts(req, s, p, employees),
    counts(req, s, prev, employees),
    statusOn(req, s, p.to),
    // One day alone is a dot, not a chart: the week that leads to it gives it a shape.
    series(req, s, length < 7 ? { from: addDays(p.to, -6), to: p.to } : p, length > 92 ? 'month' : 'day'),
    series(req, s, year, 'month'),
    admissionsPart(req, s, p),
    dayPlan(req, s, p.to),
    feed(req, s, p),
    whatsapp(req, p, s.tz),
  ]);
  const keys = Object.keys(now) as (keyof typeof now)[];
  return {
    range: { ...p, days: length, today: today(req), previous: prev },
    currency: req.workspace!.currency,
    status,
    period: Object.fromEntries(keys.filter((k) => now[k] !== null).map((k) => [k, { now: now[k], before: before[k] }])),
    chart: { unit: length > 92 ? ('month' as const) : ('day' as const), rows: chart },
    monthly,
    admissions,
    plan,
    feed: feedItems,
    actions: await actions(req, s, p, status.overdueCount === null ? null : { count: status.overdueCount, amount: status.overdueFees ?? 0 }),
    whatsapp: strip,
    layout: { order: [...(req.membership!.dashboard?.order ?? [])], hidden: [...(req.membership!.dashboard?.hidden ?? [])] },
  };
}
