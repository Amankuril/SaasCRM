import type { Request } from 'express';
import { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { classesBetween } from '../academics/timetable.service.js';
import { Homework } from '../academics/academics.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Campaign, CampaignRecipient } from '../campaigns/campaign.model.js';
import { toMinor } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { fetchInsights } from '../fbads/fbads.insights.js';
import { FbLead } from '../fbads/fbleads.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { dayLabel } from '../fees/fees.service.js';
import { googleAdsClient } from '../googleads/googleads.client.js';
import { GoogleAdsLead } from '../googleads/googleads.model.js';
import { withAds } from '../googleads/googleads.service.js';
import { Message } from '../messages/message.model.js';
import { daysBetween } from '../reminders/schedule.js';
import { RmCall } from '../rmdialer/rm.model.js';
import { can, seesOwnOnly, type Permission } from '../roles.js';
import { StaffAttendance, StaffProfile } from '../staff/staff.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { byId, has, namesOf, roleOf, today } from './access.js';
import { LOW_ATTENDANCE } from './attendance.routes.js';
import { inBranch } from './branch.model.js';
import { counsellorWork } from './counselling.service.js';
import { admissionsPart, collected, counts, pct as whole, refunded, scopes, series, span, statusOn, type DashboardInput, type Period, type Scope } from './dashboard.service.js';
import { Attendance, Course, Enquiry, Enrolment, Student, Test } from './education.model.js';
import { DEMO_STATUSES } from './enquiry.service.js';
import { subjectNames } from '../exams/exam.service.js';

/** No share of nothing: an empty group shows a dash, not 0%. */
const pct = (part: number, of: number): number | null => (of ? whole(part, of) : null);

export type ValueType = 'text' | 'number' | 'money' | 'pct' | 'day' | 'time' | 'minutes';
export interface Column {
  key: string;
  label: string;
  type: ValueType;
}
export type Row = Record<string, string | number | null>;
export interface Table {
  key: string;
  title: string;
  /** How the numbers are counted, in one sentence. */
  note?: string;
  /** Drawn above the table: one measure by one name. */
  chart?: { kind: 'bar' | 'line'; x: string; y: string[] };
  columns: Column[];
  rows: Row[];
}
export interface Report {
  tiles: { key: string; label: string; value: number | null; type: ValueType }[];
  tables: Table[];
}
export const REPORT_KINDS = ['admission', 'student', 'finance', 'teacher', 'communication', 'counselling', 'marketing'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** Whole-institute numbers: nobody who works on their own list gets these. */
const NEEDS: Record<ReportKind, Permission[]> = {
  admission: ['students:manage', 'batches:manage'],
  student: ['batches:manage', 'students:manage'],
  finance: ['finance:view'],
  teacher: ['batches:manage'],
  communication: ['conversations:view_all'],
  counselling: ['students:manage'],
  marketing: ['ads:view'],
};
export const mayRead = (req: Request, kind: ReportKind) => NEEDS[kind].some((p) => has(req, p)) && !(seesOwnOnly(roleOf(req)) && kind !== 'counselling');

const c = (key: string, label: string, type: ValueType = 'number'): Column => ({ key, label, type });
const t = (key: string, label: string): Column => c(key, label, 'text');
const TOP = 500;
const monthName = (key: string) => new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}-01T00:00:00Z`));
const label = (key: string) => (key.length === 7 ? monthName(key) : dayLabel(key));
const SOURCES: Record<string, string> = { whatsapp: 'WhatsApp', facebook_ad: 'Facebook ads', instagram_ad: 'Instagram ads', google_ad: 'Google ads', website: 'Website', walk_in: 'Walk-in', call: 'Call', referral: 'Referral', justdial: 'Justdial', manual: 'Entered by hand', import: 'Upload', other: 'Other' };
const METHODS: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer', online: 'Online', cheque: 'Cheque' };
const unitOf = (p: Period) => (daysBetween(p.from, p.to) > 92 ? ('month' as const) : ('day' as const));
const inPeriod = (p: Period) => ({ $gte: p.from, $lte: p.to });

async function admission(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const at = span(p, s.tz);
  const leads = has(req, 'students:manage');
  // A principal plans classes but does not work on enquiries: admissions only.
  const [n, rows, part, byCourse, lost] = await Promise.all([
    counts(req, s, p, null),
    series(req, s, p, unitOf(p)),
    admissionsPart(req, s, p),
    leads ? Enquiry.aggregate<{ _id: Types.ObjectId | null; n: number; admitted: number; lost: number }>([{ $match: { ...s.enquiry, createdAt: at } }, { $group: { _id: '$courseId', n: { $sum: 1 }, admitted: { $sum: { $cond: [{ $eq: ['$status', 'admitted'] }, 1, 0] } }, lost: { $sum: { $cond: [{ $eq: ['$status', 'lost'] }, 1, 0] } } } }, { $sort: { n: -1 } }]) : [],
    leads ? Enquiry.find({ ...s.enquiry, status: 'lost', closedAt: at }).sort({ closedAt: -1 }).limit(TOP).select('contactId studentName lostReason closedAt source ownerId').lean() : [],
  ]);
  const [courses, contacts, owners] = await Promise.all([Course.find({ workspaceId, _id: { $in: byCourse.map((r) => r._id) } }).select('name').lean().then(byId), Contact.find({ workspaceId, _id: { $in: lost.map((l) => l.contactId) } }).select('name profileName phoneE164').lean().then(byId), namesOf(lost.map((l) => l.ownerId))]);
  const reasons = new Map<string, number>();
  for (const l of lost) reasons.set(l.lostReason || 'No reason given', (reasons.get(l.lostReason || 'No reason given') ?? 0) + 1);
  const cohort = 'Enquiries made in this period and what became of them until today.';
  const tables: Table[] = [
    { key: 'trend', title: unitOf(p) === 'day' ? 'By day' : 'By month', chart: { kind: 'line', x: 'when', y: leads ? ['enquiries', 'admissions'] : ['admissions'] }, columns: [t('when', 'Date'), ...(leads ? [c('enquiries', 'Enquiries')] : []), c('admissions', 'Admissions')], rows: rows.map((r) => ({ when: label(r.key), enquiries: r.enquiries, admissions: r.admissions })) },
  ];
  if (part) {
    tables.push(
      { key: 'source', title: 'By source', note: cohort, chart: { kind: 'bar', x: 'source', y: ['enquiries'] }, columns: [t('source', 'Source'), c('enquiries', 'Enquiries'), c('admitted', 'Admitted'), c('conversion', 'Conversion', 'pct')], rows: part.sources.map((r) => ({ source: SOURCES[r.source] ?? r.source, enquiries: r.enquiries, admitted: r.admitted, conversion: pct(r.admitted, r.enquiries) })) },
      { key: 'course', title: 'By course', note: cohort, columns: [t('course', 'Course'), c('enquiries', 'Enquiries'), c('admitted', 'Admitted'), c('lost', 'Lost'), c('conversion', 'Conversion', 'pct')], rows: byCourse.map((r) => ({ course: r._id ? (courses.get(String(r._id))?.name ?? 'Deleted course') : 'No course', enquiries: r.n, admitted: r.admitted, lost: r.lost, conversion: pct(r.admitted, r.n) })) },
      { key: 'counsellor', title: 'By counsellor', note: cohort, columns: [t('name', 'Counsellor'), c('enquiries', 'Enquiries'), c('admitted', 'Admitted'), c('conversion', 'Conversion', 'pct'), c('open', 'Open now'), c('overdue', 'Follow-ups late')], rows: (part.counsellors ?? []).map((r) => ({ name: r.name, enquiries: r.enquiries, admitted: r.admitted, conversion: r.conversion, open: r.open, overdue: r.overdue })) },
      { key: 'reasons', title: 'Why enquiries were lost', columns: [t('reason', 'Reason'), c('count', 'Enquiries')], rows: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) },
      { key: 'lost', title: 'Lost enquiries', columns: [t('name', 'Name'), c('closedOn', 'Lost on', 'day'), t('source', 'Source'), t('owner', 'Counsellor'), t('reason', 'Reason')], rows: lost.map((l) => { const x = contacts.get(String(l.contactId)); return { name: l.studentName || x?.name || x?.profileName || x?.phoneE164 || 'Deleted contact', closedOn: l.closedAt ? localDay(l.closedAt, s.tz) : null, source: SOURCES[l.source] ?? l.source, owner: l.ownerId ? (owners.get(String(l.ownerId)) ?? 'Former member') : 'Nobody', reason: l.lostReason }; }) },
    );
  }
  return {
    tiles: [...(leads ? [{ key: 'enquiries', label: 'Enquiries', value: n.enquiries, type: 'number' as const }] : []), { key: 'admissions', label: 'Admissions', value: n.admissions, type: 'number' }, ...(leads ? [{ key: 'conversion', label: 'Conversion', value: part ? pct(part.sources.reduce((a, r) => a + r.admitted, 0), part.sources.reduce((a, r) => a + r.enquiries, 0)) : null, type: 'pct' as const }, { key: 'lost', label: 'Lost', value: await Enquiry.countDocuments({ ...s.enquiry, status: 'lost', closedAt: at }), type: 'number' as const }] : [])],
    tables,
  };
}
const localDay = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** Attendance and marks by batch. Leave was allowed beforehand, and half a day counts half. */
async function classNumbers(s: Scope, p: Period) {
  const workspaceId = s.workspaceId;
  const match = { workspaceId, batchId: { $in: s.batchIds }, day: inPeriod(p) };
  const [attendance, tests] = await Promise.all([
    Attendance.aggregate<{ _id: Types.ObjectId; days: Types.ObjectId[]; marked: number; missed: number }>([{ $match: match }, { $unwind: '$marks' }, { $group: { _id: '$batchId', days: { $addToSet: '$_id' }, marked: { $sum: { $cond: [{ $eq: ['$marks.status', 'leave'] }, 0, 1] } }, missed: { $sum: { $switch: { branches: [{ case: { $eq: ['$marks.status', 'absent'] }, then: 1 }, { case: { $eq: ['$marks.status', 'half_day'] }, then: 0.5 }], default: 0 } } } } }]),
    Test.find(match).select('batchId subjectId maxMarks results name').lean(),
  ]);
  const scores = tests.map((x) => ({ batchId: String(x.batchId), subjectId: x.subjectId ? String(x.subjectId) : null, list: x.results.flatMap((r) => (typeof r.marks === 'number' ? [(r.marks / x.maxMarks) * 100] : [])) }));
  const mean = (v: number[]) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
  return {
    tests,
    scores,
    mean,
    attendance: (batchId: unknown) => {
      const a = attendance.find((x) => String(x._id) === String(batchId));
      return { days: a?.days.length ?? 0, pct: a && a.marked ? pct(a.marked - a.missed, a.marked) : null };
    },
  };
}

async function student(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const ids = s.studentIds ? { studentId: { $in: s.studentIds } } : {};
  const [now, n, numbers, sizes, left, byStatus, low] = await Promise.all([
    statusOn(req, s, p.to),
    counts(req, s, p, null),
    classNumbers(s, p),
    Enrolment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, batchId: { $in: s.batchIds }, status: 'active' } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]),
    Enrolment.find({ workspaceId, status: 'left', endedOn: inPeriod(p), ...ids }).sort({ endedOn: -1 }).limit(TOP).select('studentId batchId courseId endedOn endReason').lean(),
    Student.aggregate<{ _id: string; n: number }>([{ $match: s.student }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Attendance.aggregate<{ _id: Types.ObjectId; marked: number; missed: number }>([{ $match: { workspaceId, batchId: { $in: s.batchIds }, day: inPeriod(p) } }, { $unwind: '$marks' }, { $match: { 'marks.status': { $ne: 'leave' }, ...(s.studentIds ? { 'marks.studentId': { $in: s.studentIds } } : {}) } }, { $group: { _id: '$marks.studentId', marked: { $sum: 1 }, missed: { $sum: { $switch: { branches: [{ case: { $eq: ['$marks.status', 'absent'] }, then: 1 }, { case: { $eq: ['$marks.status', 'half_day'] }, then: 0.5 }], default: 0 } } } } }]),
  ]);
  const few = low.map((l) => ({ id: l._id, pct: whole(l.marked - l.missed, l.marked), marked: l.marked })).filter((l) => l.pct < LOW_ATTENDANCE).sort((a, b) => a.pct - b.pct).slice(0, TOP);
  const [people, courses] = await Promise.all([Student.find({ workspaceId, _id: { $in: [...left.map((l) => l.studentId), ...few.map((f) => f.id)] } }).select('name number status').lean().then(byId), Course.find({ workspaceId, _id: { $in: [...s.batches.map((b) => b.courseId), ...left.map((l) => l.courseId)] } }).select('name').lean().then(byId)]);
  const batchOf = byId(s.batches);
  const names = await subjectNames(workspaceId, numbers.tests.map((x) => x.subjectId));
  const bySubject = new Map<string, number[]>();
  for (const x of numbers.scores) if (x.subjectId) bySubject.set(x.subjectId, [...(bySubject.get(x.subjectId) ?? []), ...x.list]);
  const STATUS: Record<string, string> = { active: 'Active', completed: 'Completed', left: 'Left', suspended: 'Suspended', transferred: 'Transferred', dropout: 'Dropped out' };
  return {
    tiles: [
      { key: 'active', label: 'Active students', value: now.active, type: 'number' },
      { key: 'joined', label: 'Joined', value: n.admissions, type: 'number' },
      { key: 'left', label: 'Left', value: await Enrolment.countDocuments({ workspaceId, status: 'left', endedOn: inPeriod(p), ...ids }), type: 'number' },
      { key: 'attendance', label: 'Attendance', value: n.marked ? n.attendance : null, type: 'pct' },
    ],
    tables: [
      { key: 'batches', title: 'By batch', note: 'Average marks count class tests and exam papers of this period.', chart: { kind: 'bar', x: 'batch', y: ['students'] }, columns: [t('batch', 'Batch'), t('course', 'Course'), c('students', 'Students'), c('attendance', 'Attendance', 'pct'), c('marks', 'Average marks', 'pct')], rows: s.batches.filter((b) => b.status === 'active').map((b) => ({ batch: b.name, course: courses.get(String(b.courseId))?.name ?? '', students: sizes.find((x) => x._id.equals(b._id))?.n ?? 0, attendance: numbers.attendance(b._id).pct, marks: numbers.mean(numbers.scores.filter((x) => x.batchId === String(b._id)).flatMap((x) => x.list)) })).sort((a, b) => b.students - a.students) },
      { key: 'subjects', title: 'Marks by subject', columns: [t('subject', 'Subject'), c('marks', 'Average marks', 'pct'), c('count', 'Marks entered')], rows: [...bySubject].map(([id, v]) => ({ subject: names.get(id) ?? 'Subject', marks: numbers.mean(v), count: v.length })).sort((a, b) => (b.marks ?? 0) - (a.marks ?? 0)) },
      { key: 'status', title: 'Students by status', columns: [t('status', 'Status'), c('count', 'Students')], rows: byStatus.map((x) => ({ status: STATUS[x._id] ?? x._id, count: x.n })).sort((a, b) => b.count - a.count) },
      { key: 'low', title: `Attendance below ${LOW_ATTENDANCE}%`, columns: [t('name', 'Student'), c('number', 'Admission no.'), c('attendance', 'Attendance', 'pct'), c('days', 'Classes marked')], rows: few.flatMap((f) => { const x = people.get(String(f.id)); return x?.status === 'active' ? [{ name: x.name, number: x.number, attendance: f.pct, days: f.marked }] : []; }) },
      { key: 'left', title: 'Students who left a course', columns: [t('name', 'Student'), c('number', 'Admission no.'), t('course', 'Course'), t('batch', 'Batch'), c('on', 'Left on', 'day'), t('reason', 'Reason')], rows: left.map((l) => ({ name: people.get(String(l.studentId))?.name ?? 'Deleted student', number: people.get(String(l.studentId))?.number ?? null, course: courses.get(String(l.courseId))?.name ?? '', batch: batchOf.get(String(l.batchId))?.name ?? '', on: l.endedOn ?? null, reason: l.endReason ?? '' })) },
    ],
  };
}

async function finance(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const match = { ...s.payment, day: inPeriod(p) };
  const now = today(req);
  const open = { ...s.bill, status: { $in: ['open' as const, 'partial' as const] } };
  const [status, n, rows, methods, late, people, refunds] = await Promise.all([
    statusOn(req, s, p.to),
    counts(req, s, p, null),
    series(req, s, p, unitOf(p)),
    FeePayment.aggregate<{ _id: string; in: number; back: number }>([{ $match: match }, { $group: { _id: '$method', in: collected, back: refunded } }, { $sort: { in: -1 } }]),
    FeeInvoice.find({ ...open, dueDate: { $lt: now } }).sort({ dueDate: 1 }).limit(TOP).select('number title subjectId subjectName dueDate total paid').lean(),
    FeePayment.aggregate<{ _id: Types.ObjectId; in: number; back: number }>([{ $match: match }, { $group: { _id: '$subjectId', in: collected, back: refunded } }]),
    FeePayment.find({ ...match, type: 'refund', mistake: { $ne: true } }).sort({ day: -1 }).limit(TOP).select('subjectId amount method day note').lean(),
  ]);
  const [enrolled, names] = await Promise.all([Enrolment.find({ workspaceId, studentId: { $in: people.map((x) => x._id) } }).sort({ startedOn: 1 }).select('studentId courseId').lean(), Student.find({ workspaceId, _id: { $in: refunds.map((r) => r.subjectId) } }).select('name').lean().then(byId)]);
  // The latest course of the student.
  const courseOf = new Map(enrolled.map((e) => [String(e.studentId), String(e.courseId)]));
  const courses = byId(await Course.find({ workspaceId, _id: { $in: [...new Set(courseOf.values())] } }).select('name').lean());
  const byCourse = new Map<string, { in: number; back: number }>();
  for (const x of people) {
    const k = courses.get(courseOf.get(String(x._id)) ?? '')?.name ?? 'No course';
    const o = byCourse.get(k) ?? { in: 0, back: 0 };
    byCourse.set(k, { in: o.in + x.in, back: o.back + x.back });
  }
  const money = [c('in', 'Collected', 'money'), c('back', 'Refunded', 'money'), c('net', 'Left', 'money')];
  return {
    tiles: [
      { key: 'collected', label: 'Collected', value: n.collected, type: 'money' },
      { key: 'refunds', label: 'Refunded', value: n.refunds, type: 'money' },
      { key: 'net', label: 'Left after refunds', value: n.net, type: 'money' },
      { key: 'pending', label: 'Pending', value: status.pendingFees, type: 'money' },
      { key: 'overdue', label: 'Overdue', value: status.overdueFees, type: 'money' },
    ],
    tables: [
      { key: 'trend', title: unitOf(p) === 'day' ? 'By day' : 'By month', chart: { kind: 'line', x: 'when', y: ['in'] }, columns: [t('when', 'Date'), ...money], rows: rows.map((r) => ({ when: label(r.key), in: r.collected, back: r.refunds, net: (r.collected ?? 0) - (r.refunds ?? 0) })) },
      { key: 'methods', title: 'By payment mode', chart: { kind: 'bar', x: 'method', y: ['in'] }, columns: [t('method', 'Paid by'), ...money], rows: methods.map((m) => ({ method: METHODS[m._id] ?? m._id, in: m.in, back: m.back, net: m.in - m.back })) },
      { key: 'courses', title: 'By course', note: 'A student counts under their latest course.', columns: [t('course', 'Course'), ...money], rows: [...byCourse].map(([course, v]) => ({ course, in: v.in, back: v.back, net: v.in - v.back })).sort((a, b) => b.in - a.in) },
      { key: 'overdue', title: 'Overdue bills', note: 'As of today.', columns: [t('name', 'Student'), c('number', 'Bill no.'), t('title', 'For'), c('due', 'Due date', 'day'), c('days', 'Days late'), c('left', 'Left to pay', 'money')], rows: late.map((i) => ({ name: i.subjectName, number: i.number, title: i.title, due: i.dueDate, days: daysBetween(i.dueDate, now), left: i.total - i.paid })) },
      { key: 'refunds', title: 'Refunds', columns: [t('name', 'Student'), c('day', 'Date', 'day'), c('amount', 'Amount', 'money'), t('method', 'Paid by'), t('note', 'Note')], rows: refunds.map((r) => ({ name: names.get(String(r.subjectId))?.name ?? 'Deleted student', day: r.day, amount: r.amount, method: METHODS[r.method] ?? r.method, note: r.note })) },
    ],
  };
}

async function teacher(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const until = p.to;
  const running = s.batches.filter((b) => b.startDate <= until && (!b.endDate || b.endDate >= p.from));
  const teacherIds = [...new Set(running.flatMap((b) => [b.teacherId, ...b.slots.map((x) => x.teacherId)]).filter(Boolean).map(String))];
  const [classes, numbers, taken, profiles, names, enrolled, homework] = await Promise.all([
    classesBetween(workspaceId, running as unknown as Parameters<typeof classesBetween>[1], p.from, until),
    classNumbers(s, p),
    Attendance.find({ workspaceId, batchId: { $in: s.batchIds }, day: inPeriod(p) }).select('batchId day').lean(),
    StaffProfile.find({ workspaceId, userId: { $in: teacherIds } }).select('userId').lean(),
    namesOf(teacherIds.map((i) => new Types.ObjectId(i))),
    Enrolment.find({ workspaceId, status: 'active', batchId: { $in: running.map((b) => b._id) } }).select('studentId batchId').lean(),
    Homework.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, batchIds: { $in: s.batchIds }, publishedAt: span(p, s.tz) } }, { $group: { _id: '$userId', n: { $sum: 1 } } }]),
  ]);
  const marks = await StaffAttendance.aggregate<{ _id: Types.ObjectId; marked: number; missed: number; leave: number }>([{ $match: { workspaceId, staffId: { $in: profiles.map((x) => x._id) }, day: inPeriod(p) } }, { $group: { _id: '$staffId', marked: { $sum: { $cond: [{ $eq: ['$status', 'leave'] }, 0, 1] } }, leave: { $sum: { $cond: [{ $eq: ['$status', 'leave'] }, 1, 0] } }, missed: { $sum: { $switch: { branches: [{ case: { $eq: ['$status', 'absent'] }, then: 1 }, { case: { $eq: ['$status', 'half_day'] }, then: 0.5 }], default: 0 } } } } }]);
  const done = new Set(taken.map((a) => `${String(a.batchId)}:${a.day}`));
  const subjects = await subjectNames(workspaceId, [...numbers.tests.map((x) => x.subjectId), ...running.flatMap((b) => b.slots.map((x) => x.subjectId))]);
  /** Who teaches a subject in a batch: the teacher of its classes, or else the teacher of the batch. */
  const teacherOf = (batchId: string, subjectId: string | null) => {
    const b = running.find((x) => String(x._id) === batchId);
    return String((subjectId ? b?.slots.find((x) => String(x.subjectId) === subjectId)?.teacherId : null) ?? b?.teacherId ?? '');
  };
  const given = classes.filter((x) => x.state !== 'cancelled' && x.state !== 'holiday');
  const people = new Set([...teacherIds, ...given.map((x) => x.teacherId).filter((x): x is string => !!x)]);
  const rows = [...people].map((id): Row => {
    const mine = given.filter((x) => x.teacherId === id);
    const batches = new Set([...mine.map((x) => x.batchId), ...running.filter((b) => String(b.teacherId) === id).map((b) => String(b._id))]);
    const days = [...new Set(mine.map((x) => `${x.batchId}:${x.day}`))];
    const profile = profiles.find((x) => String(x.userId) === id);
    const own = marks.find((m) => profile && m._id.equals(profile._id));
    const minutes = mine.reduce((m, x) => m + toMinutes(x.end) - toMinutes(x.start), 0);
    return {
      name: mine.find((x) => x.teacher)?.teacher ?? names.get(id) ?? 'Former member',
      batches: batches.size,
      students: new Set(enrolled.filter((e) => batches.has(String(e.batchId))).map((e) => String(e.studentId))).size,
      classes: mine.length,
      hours: Math.round(minutes / 6) / 10,
      marked: days.length ? pct(days.filter((d) => done.has(d)).length, days.length) : null,
      attendance: own && own.marked ? pct(own.marked - own.missed, own.marked) : null,
      leave: own?.leave ?? 0,
      homework: homework.find((h) => String(h._id) === id)?.n ?? 0,
      marks: numbers.mean(numbers.scores.filter((x) => teacherOf(x.batchId, x.subjectId) === id).flatMap((x) => x.list)),
    };
  });
  const groups = new Map<string, number[]>();
  for (const x of numbers.scores) {
    const k = `${x.batchId}|${x.subjectId ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), ...x.list]);
  }
  const shown = [...new Map([...groups.keys()].map((k) => [teacherOf(k.split('|')[0]!, k.split('|')[1] || null), 1])).keys()].filter(Boolean);
  const more = await namesOf(shown.map((i) => new Types.ObjectId(i)));
  const batchOf = byId(s.batches);
  rows.sort((a, b) => Number(b.classes) - Number(a.classes) || String(a.name).localeCompare(String(b.name)));
  return {
    tiles: [
      { key: 'teachers', label: 'Teachers', value: rows.length, type: 'number' },
      { key: 'classes', label: 'Classes planned', value: given.length, type: 'number' },
      { key: 'cancelled', label: 'Classes cancelled', value: classes.filter((x) => x.state === 'cancelled').length, type: 'number' },
    ],
    tables: [
      { key: 'teachers', title: 'By teacher', note: 'Classes are those of the timetable, with changes, leave cover and holidays. Attendance taken is the share of class days on which the teacher\'s batch was marked.', chart: { kind: 'bar', x: 'name', y: ['classes'] }, columns: [t('name', 'Teacher'), c('batches', 'Batches'), c('students', 'Students'), c('classes', 'Classes'), c('hours', 'Hours'), c('marked', 'Attendance taken', 'pct'), c('attendance', 'Own attendance', 'pct'), c('leave', 'Days on leave'), c('homework', 'Homework given'), c('marks', 'Average marks', 'pct')], rows },
      { key: 'results', title: 'By batch and subject', columns: [t('batch', 'Batch'), t('subject', 'Subject'), t('teacher', 'Teacher'), c('marks', 'Average marks', 'pct'), c('count', 'Marks entered')], rows: [...groups].filter(([, v]) => v.length).map(([k, v]) => { const [b, x] = k.split('|') as [string, string]; return { batch: batchOf.get(b)?.name ?? '', subject: x ? (subjects.get(x) ?? '') : 'Class tests', teacher: more.get(teacherOf(b, x || null)) ?? '', marks: numbers.mean(v), count: v.length }; }).sort((a, b) => a.batch.localeCompare(b.batch) || a.subject.localeCompare(b.subject)) },
    ],
  };
}
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

async function communication(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const at = span(p, s.tz);
  const unit = unitOf(p);
  const date = (field: string) => ({ $dateToString: { date: field, format: unit === 'day' ? '%Y-%m-%d' : '%Y-%m', timezone: s.tz } });
  const sumIf = (...of: string[]) => ({ $sum: { $cond: [{ $in: ['$status', of] }, 1, 0] } });
  const SENT = ['submitted', 'sent', 'delivered', 'read'];
  const totals = { all: { $sum: 1 }, sent: sumIf(...SENT), delivered: sumIf('delivered', 'read'), read: sumIf('read'), failed: sumIf('failed') };
  type Sums = { all: number; sent: number; delivered: number; read: number; failed: number };
  const out = { workspaceId, direction: 'outbound' as const, createdAt: at };
  const [rows, inbound, asked, answered, templates, sources, errors, campaigns, calls] = await Promise.all([
    Message.aggregate<Sums & { _id: string }>([{ $match: out }, { $group: { _id: date('$createdAt'), ...totals } }, { $sort: { _id: 1 } }]),
    Message.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, direction: 'inbound', createdAt: at } }, { $group: { _id: date('$createdAt'), n: { $sum: 1 } } }]),
    Message.distinct('contactId', { ...out, status: { $in: SENT as never[] } }),
    Message.distinct('contactId', { workspaceId, direction: 'inbound', createdAt: at }),
    Message.aggregate<Sums & { _id: Types.ObjectId }>([{ $match: { ...out, templateId: { $ne: null } } }, { $group: { _id: '$templateId', ...totals } }, { $sort: { all: -1 } }, { $limit: 50 }]),
    Message.aggregate<Sums & { _id: string | null }>([{ $match: out }, { $group: { _id: '$source', ...totals } }, { $sort: { all: -1 } }]),
    Message.aggregate<{ _id: string | null; n: number }>([{ $match: { ...out, status: 'failed' } }, { $group: { _id: '$error.title', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 20 }]),
    Campaign.find({ workspaceId, launchedAt: at }).sort({ launchedAt: -1 }).limit(100).select('name launchedAt').lean(),
    RmCall.aggregate<{ _id: string | null; n: number; connected: number; talk: number }>([{ $match: { workspaceId, callAt: at } }, { $group: { _id: '$outcome', n: { $sum: 1 }, connected: { $sum: { $cond: ['$connected', 1, 0] } }, talk: { $sum: '$durationSeconds' } } }, { $sort: { n: -1 } }]),
  ]);
  const [named, people] = await Promise.all([MessageTemplate.find({ workspaceId, _id: { $in: templates.map((x) => x._id) } }).select('name').lean().then(byId), CampaignRecipient.aggregate<Sums & { _id: Types.ObjectId; replied: number }>([{ $match: { workspaceId, campaignId: { $in: campaigns.map((x) => x._id) }, status: { $ne: 'skipped' } } }, { $group: { _id: '$campaignId', ...totals, replied: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$repliedAt', null] }, null] }, 1, 0] } } } }])]);
  const sum = (k: keyof Sums) => rows.reduce((n, r) => n + r[k], 0);
  const replied = new Set(answered.map(String));
  const cols = [c('all', 'Messages'), c('delivered', 'Delivered'), c('read', 'Read'), c('failed', 'Failed'), c('rate', 'Delivery rate', 'pct')];
  const line = (r: Sums) => ({ all: r.all, delivered: r.delivered, read: r.read, failed: r.failed, rate: pct(r.delivered, r.all) });
  const SOURCE: Record<string, string> = { inbox: 'Inbox', broadcast: 'Broadcasts', sequence: 'Sequences', chatbot: 'Flows and AI', api: 'API and apps', fb_lead: 'New leads', reminder: 'Reminders' };
  const OUTCOME: Record<string, string> = { interested: 'Interested', callback: 'Call back later', not_interested: 'Not interested', no_answer: 'No answer', wrong_number: 'Wrong number', demo_required: 'Demo required', fees_issue: 'Fees issue', admission_confirmed: 'Admission confirmed', converted: 'Converted', do_not_call: 'Asked not to be called' };
  return {
    tiles: [
      { key: 'sent', label: 'WhatsApp messages', value: sum('all'), type: 'number' },
      { key: 'delivered', label: 'Delivered', value: pct(sum('delivered'), sum('all')), type: 'pct' },
      { key: 'read', label: 'Read', value: pct(sum('read'), sum('all')), type: 'pct' },
      { key: 'failed', label: 'Failed', value: sum('failed'), type: 'number' },
      { key: 'replied', label: 'People who replied', value: pct(asked.filter((i) => replied.has(String(i))).length, asked.length), type: 'pct' },
      { key: 'calls', label: 'Calls', value: calls.reduce((n, x) => n + x.n, 0), type: 'number' },
    ],
    tables: [
      { key: 'trend', title: unit === 'day' ? 'By day' : 'By month', chart: { kind: 'line', x: 'when', y: ['all', 'inbound'] }, columns: [t('when', 'Date'), ...cols, c('inbound', 'Received')], rows: [...new Set([...rows.map((r) => r._id), ...inbound.map((r) => r._id)])].sort().map((k) => ({ when: label(k), ...line(rows.find((r) => r._id === k) ?? { all: 0, sent: 0, delivered: 0, read: 0, failed: 0 }), inbound: inbound.find((r) => r._id === k)?.n ?? 0 })) },
      { key: 'parts', title: 'By part of the app', columns: [t('source', 'Sent from'), ...cols], rows: sources.map((r) => ({ source: SOURCE[r._id ?? ''] ?? 'Automatic', ...line(r) })) },
      { key: 'templates', title: 'By template', columns: [t('name', 'Template'), ...cols], rows: templates.map((r) => ({ name: named.get(String(r._id))?.name ?? 'Deleted template', ...line(r) })) },
      { key: 'campaigns', title: 'Broadcasts', columns: [t('name', 'Broadcast'), c('on', 'Sent on', 'day'), ...cols, c('replied', 'Replied')], rows: campaigns.map((x) => { const r = people.find((y) => y._id.equals(x._id)); return { name: x.name, on: x.launchedAt ? localDay(x.launchedAt, s.tz) : null, ...line(r ?? { all: 0, sent: 0, delivered: 0, read: 0, failed: 0 }), replied: r?.replied ?? 0 }; }) },
      { key: 'errors', title: 'Why messages failed', columns: [t('reason', 'Reason'), c('count', 'Messages')], rows: errors.map((e) => ({ reason: e._id ?? 'Unknown', count: e.n })) },
      { key: 'calls', title: 'Calls by result', columns: [t('outcome', 'Result'), c('calls', 'Calls'), c('connected', 'Connected'), c('minutes', 'Minutes talked')], rows: calls.map((x) => ({ outcome: x._id ? (OUTCOME[x._id] ?? x._id) : 'No result noted', calls: x.n, connected: x.connected, minutes: Math.round(x.talk / 60) })) },
    ],
  };
}

async function counselling(req: Request, s: Scope, p: Period, input: DashboardInput): Promise<Report> {
  const rows = await counsellorWork(req, p, await inBranch(s.workspaceId, input.branchId));
  const sum = (f: (r: (typeof rows)[number]) => number | null) => rows.reduce((n, r) => n + (f(r) ?? 0), 0);
  const money = has(req, 'finance:view');
  return {
    tiles: [
      { key: 'calls', label: 'Calls', value: sum((r) => r.calls), type: 'number' },
      { key: 'connected', label: 'Connected', value: sum((r) => r.connected), type: 'number' },
      { key: 'followups', label: 'Follow-ups done', value: sum((r) => r.followUps) ? pct(sum((r) => r.followUpsDone), sum((r) => r.followUps)) : null, type: 'pct' },
      { key: 'admissions', label: 'Admissions', value: sum((r) => r.admissions), type: 'number' },
    ],
    tables: [
      { key: 'people', title: 'By counsellor', note: 'Calls and follow-ups happened in this period. Demos, admissions and fees are of the enquiries made in it, until today.', chart: { kind: 'bar', x: 'name', y: ['calls'] }, columns: [c('rank', 'Rank'), t('name', 'Counsellor'), c('enquiries', 'Enquiries'), c('calls', 'Calls'), c('callsPerDay', 'Calls a day'), c('connected', 'Connected'), c('averageMinutes', 'Average minutes'), c('responseMinutes', 'First call after', 'minutes'), c('followUpRate', 'Follow-ups done', 'pct'), c('demos', 'Demos'), c('admissions', 'Admissions'), c('conversion', 'Conversion', 'pct'), ...(money ? [c('revenue', 'Fees received', 'money')] : [])], rows: rows.map(({ id: _id, averageSeconds, ...r }) => ({ ...r, averageMinutes: Math.round(averageSeconds / 6) / 10 })) },
    ],
  };
}

/** Spend by campaign of Meta and Google, in the institute's currency. What cannot be read is said, never guessed. */
async function adSpend(workspaceId: Types.ObjectId, currency: string, p: Period) {
  const notes: string[] = [];
  const rows: { key: string; name: string; platform: string; spend: number }[] = [];
  const say = (platform: string, err: unknown, off: string[]) => {
    if (!(err instanceof AppError) || !off.some((x) => err.code.includes(x))) notes.push(`${platform}: ${err instanceof AppError ? err.message : 'the spend could not be loaded.'}`);
  };
  await Promise.all([
    fetchInsights(workspaceId, p.from, p.to, 'campaign')
      .then((i) => {
        if (i.currency !== currency) notes.push(`Meta: the ad account is in ${i.currency}, so its spend is left out.`);
        else for (const r of i.rows) rows.push({ key: `meta:${r.id}`, name: r.name, platform: 'Meta', spend: toMinor(r.spend, currency) });
      })
      .catch((err: unknown) => say('Meta', err, ['NOT_CONNECTED', 'NO_AD_ACCOUNT', 'NOT_CONFIGURED'])),
    withAds(workspaceId, async (login, conn) => ({ currency: conn.currency, list: await googleAdsClient().campaigns(login, p.from, p.to) }))
      .then((g) => {
        if (g.currency && g.currency !== currency) notes.push(`Google: the ad account is in ${g.currency}, so its spend is left out.`);
        else for (const r of g.list) rows.push({ key: `google:${r.id}`, name: r.name, platform: 'Google', spend: toMinor(r.spend, currency) });
      })
      .catch((err: unknown) => say('Google', err, ['NOT_CONNECTED', 'NO_ACCOUNT', 'NOT_CONFIGURED'])),
  ]);
  return { rows, notes };
}

/** The whole way in one table: campaign, lead, counsellor, call, demo, admission, fees. */
async function marketing(req: Request, s: Scope, p: Period): Promise<Report> {
  const workspaceId = s.workspaceId;
  const at = span(p, s.tz);
  const money = can(req.membership!, 'finance:view');
  const currency = req.workspace!.currency;
  const enquiries = await Enquiry.find({ ...s.enquiry, createdAt: at }).sort({ createdAt: -1 }).limit(20_000).select('contactId source ownerId status studentId createdAt referredBy').lean();
  const ids = [...new Map(enquiries.map((e) => [String(e.contactId), e.contactId])).values()];
  const [contacts, fb, google, calls, demos, paid, spend] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: ids } }).select('attribution').lean().then(byId),
    FbLead.find({ workspaceId, contactId: { $in: ids } }).sort({ createdAt: 1 }).select('contactId campaignId campaignName createdAt').lean(),
    GoogleAdsLead.find({ workspaceId, contactId: { $in: ids } }).sort({ submittedAt: 1 }).select('contactId campaignId campaignName').lean(),
    RmCall.aggregate<{ _id: Types.ObjectId; last: Date; connected: number }>([{ $match: { workspaceId, contactId: { $in: ids }, callAt: { $gte: at.$gte } } }, { $group: { _id: '$contactId', last: { $max: '$callAt' }, connected: { $sum: { $cond: ['$connected', 1, 0] } } } }]),
    Appointment.find({ workspaceId, contactId: { $in: ids }, status: { $in: [...DEMO_STATUSES] }, createdAt: { $gte: at.$gte } }).select('contactId createdAt').lean(),
    money ? FeePayment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectId: { $in: enquiries.map((e) => e.studentId).filter((x): x is Types.ObjectId => !!x) } } }, { $group: { _id: '$subjectId', n: { $sum: { $cond: [{ $eq: ['$type', 'payment'] }, '$amount', { $multiply: ['$amount', -1] }] } } } }]) : [],
    adSpend(workspaceId, currency, p),
  ]);
  const fbOf = new Map(fb.map((x) => [String(x.contactId), x]));
  const googleOf = new Map(google.map((x) => [String(x.contactId), x]));
  const callOf = new Map(calls.map((x) => [String(x._id), x]));
  const demoOf = new Map<string, Date>();
  for (const d of demos) if (!demoOf.has(String(d.contactId)) || d.createdAt > demoOf.get(String(d.contactId))!) demoOf.set(String(d.contactId), d.createdAt);
  const paidOf = new Map(paid.map((x) => [String(x._id), x.n]));
  interface Sum {
    name: string;
    platform: string;
    leads: number;
    assigned: number;
    called: number;
    connected: number;
    demos: number;
    admissions: number;
    lost: number;
    revenue: number;
  }
  const byCampaign = new Map<string, Sum>();
  const bySource = new Map<string, Sum>();
  const counted = new Set<string>();
  const add = (map: Map<string, Sum>, key: string, name: string, platform: string, e: (typeof enquiries)[number], fees: number) => {
    const o = map.get(key) ?? { name, platform, leads: 0, assigned: 0, called: 0, connected: 0, demos: 0, admissions: 0, lost: 0, revenue: 0 };
    const k = String(e.contactId);
    const call = callOf.get(k);
    o.leads++;
    if (e.ownerId) o.assigned++;
    if (call && call.last >= e.createdAt) o.called++;
    if (call && call.last >= e.createdAt && call.connected) o.connected++;
    if (demoOf.has(k) && demoOf.get(k)! >= e.createdAt) o.demos++;
    if (e.status === 'admitted') o.admissions++;
    if (e.status === 'lost') o.lost++;
    o.revenue += fees;
    map.set(key, o);
  };
  for (const e of enquiries) {
    const k = String(e.contactId);
    // Brothers and sisters are two enquiries; one student's fees count once.
    const fees = e.studentId && !counted.has(String(e.studentId)) ? (paidOf.get(String(e.studentId)) ?? 0) : 0;
    if (e.studentId) counted.add(String(e.studentId));
    add(bySource, e.source, SOURCES[e.source] ?? e.source, '', e, fees);
    const meta = ['facebook_ad', 'instagram_ad'].includes(e.source);
    const [f, g, a] = [fbOf.get(k), googleOf.get(k), contacts.get(k)?.attribution];
    if (meta && f?.campaignId) add(byCampaign, `meta:${f.campaignId}`, f.campaignName || 'Meta campaign', 'Meta', e, fees);
    else if (meta && (a?.campaignName || a?.adTitle)) add(byCampaign, `ad:${a.campaignName ?? a.adTitle}`, String(a.campaignName ?? a.adTitle), 'Meta', e, fees);
    else if (e.source === 'google_ad' && g?.campaignId) add(byCampaign, `google:${g.campaignId}`, g.campaignName || 'Google campaign', 'Google', e, fees);
    else if (a?.source === 'broadcast' && a.campaignName) add(byCampaign, `wa:${String(a.campaignId ?? a.campaignName)}`, a.campaignName, 'WhatsApp broadcast', e, fees);
  }
  for (const r of spend.rows) if (!byCampaign.has(r.key) && r.spend > 0) byCampaign.set(r.key, { name: r.name, platform: r.platform, leads: 0, assigned: 0, called: 0, connected: 0, demos: 0, admissions: 0, lost: 0, revenue: 0 });
  const spendOf = new Map(spend.rows.map((r) => [r.key, r.spend]));
  const total = spend.rows.reduce((n, r) => n + r.spend, 0);
  const steps = [c('leads', 'Enquiries'), c('assigned', 'With counsellor'), c('called', 'Called'), c('connected', 'Talked'), c('demos', 'Demos'), c('admissions', 'Admissions'), c('conversion', 'Conversion', 'pct')];
  const line = (x: Sum): Row => ({ name: x.name, platform: x.platform, leads: x.leads, assigned: x.assigned, called: x.called, connected: x.connected, demos: x.demos, admissions: x.admissions, conversion: pct(x.admissions, x.leads), revenue: x.revenue });
  const all = [...bySource.values()];
  const sum = (k: 'leads' | 'assigned' | 'called' | 'connected' | 'demos' | 'admissions' | 'revenue') => all.reduce((n, x) => n + x[k], 0);
  const paidAds = [...byCampaign].filter(([k]) => /^(meta|ad|google):/.test(k)).map(([, v]) => v);
  const adRevenue = paidAds.reduce((n, x) => n + x.revenue, 0);
  const adAdmissions = paidAds.reduce((n, x) => n + x.admissions, 0);
  const roi = (revenue: number, cost: number | undefined) => (cost ? Math.round(((revenue - cost) / cost) * 100) : null);
  const referred = enquiries.filter((e) => e.source === 'referral' || e.referredBy);
  return {
    tiles: [
      { key: 'leads', label: 'Enquiries', value: sum('leads'), type: 'number' },
      { key: 'admissions', label: 'Admissions', value: sum('admissions'), type: 'number' },
      ...(spend.rows.length ? [{ key: 'spend', label: 'Ad spend', value: total, type: 'money' as const }, { key: 'cost', label: 'Cost of an admission from ads', value: adAdmissions ? Math.round(total / adAdmissions) : null, type: 'money' as const }] : []),
      ...(money ? [{ key: 'revenue', label: 'Fees received from them', value: sum('revenue'), type: 'money' as const }] : []),
      ...(money && total ? [{ key: 'roi', label: 'Return on ad spend', value: roi(adRevenue, total), type: 'pct' as const }] : []),
    ],
    tables: [
      { key: 'journey', title: 'From enquiry to fees', note: 'Enquiries made in this period and how far they have come until today.', chart: { kind: 'bar', x: 'step', y: ['count'] }, columns: [t('step', 'Step'), c('count', 'Enquiries'), c('share', 'Of all', 'pct')], rows: ([['Enquiries', 'leads'], ['With a counsellor', 'assigned'], ['Called', 'called'], ['Talked', 'connected'], ['Demo booked', 'demos'], ['Admitted', 'admissions']] as const).map(([step, k]) => ({ step, count: sum(k), share: pct(sum(k), sum('leads')) })) },
      { key: 'campaigns', title: 'By campaign', note: [`Return = (fees received - spend) / spend.`, ...spend.notes].join(' '), columns: [t('name', 'Campaign'), t('platform', 'Where'), ...steps, c('spend', 'Spend', 'money'), c('cost', 'Cost per admission', 'money'), ...(money ? [c('revenue', 'Fees received', 'money'), c('roi', 'Return', 'pct')] : [])], rows: [...byCampaign].map(([k, x]): Row => { const cost = spendOf.get(k); return { ...line(x), spend: cost ?? null, cost: cost && x.admissions ? Math.round(cost / x.admissions) : null, roi: roi(x.revenue, cost) }; }).sort((a, b) => Number(b.admissions) - Number(a.admissions) || Number(b.leads) - Number(a.leads)) },
      { key: 'sources', title: 'By source', columns: [t('name', 'Source'), ...steps, ...(money ? [c('revenue', 'Fees received', 'money')] : [])], rows: all.map(line).sort((a, b) => Number(b.leads) - Number(a.leads)) },
      { key: 'referrals', title: 'Referrals', columns: [t('what', ''), c('count', 'Enquiries')], rows: [{ what: 'Enquiries by referral', count: referred.length }, { what: 'Admitted by referral', count: referred.filter((e) => e.status === 'admitted').length }] },
    ],
  };
}

export async function buildReport(req: Request, kind: ReportKind, p: Period, input: DashboardInput): Promise<Report> {
  const s = await scopes(req, input);
  return { admission, student, finance, teacher, communication, counselling: (r: Request, x: Scope, y: Period) => counselling(r, x, y, input), marketing }[kind](req, s, p);
}
