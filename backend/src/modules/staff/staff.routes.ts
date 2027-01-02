import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { logger } from '../../lib/logger.js';
import { getMailer } from '../../lib/mailer.js';
import { XLSX_TYPE, writeXlsx } from '../../lib/sheet.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { escapeHtml, ownerEmails } from '../collections/reminders.service.js';
import { localMinutes } from '../collections/timing.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { branchLimit, byId, changed, daySchema, escapeRe, has, idSchema, invalid, moneySchema, staffWith, today } from '../education/access.js';
import { Batch, Course, Enrolment } from '../education/education.model.js';
import { checkBranch } from '../education/institute.routes.js';
import { nextNumber } from '../fees/fees.service.js';
import { FEE_METHODS } from '../fees/fees.model.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, privateBucket, storePrivateFile, toPublicPrivateFile } from '../panel/privateFile.service.js';
import { addDays } from '../reminders/schedule.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { LEAVE_KINDS, STAFF_KINDS, STAFF_MARKS, STAFF_STATUSES, SalaryRecord, StaffAttendance, StaffLeave, StaffNotice, StaffProfile, type LeaveDoc, type SalaryDoc, type StaffDoc } from './staff.model.js';
import { affectedClasses, afterDecision, daysAway, daysOf, endCover, ensureProfile, ensureProfiles, onLeave, rangeLabel, salaryCut, type DaysAway } from './staff.service.js';

/** Mounted at /api/workspaces/:workspaceId/staff (Education only). Everything under /me is about the person who asks. */
export const staffRouter = Router({ mergeParams: true });

const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');
const clock = (req: Request) => {
  const m = localMinutes(new Date(), req.workspace!.timezone);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

const serialize = (req: Request, s: StaffDoc) => ({
  id: s.id as string,
  userId: s.userId ? String(s.userId) : null,
  number: s.number,
  employeeId: s.employeeId || `EMP-${String(s.number).padStart(3, '0')}`,
  name: s.name,
  kind: s.kind,
  status: s.status,
  phone: s.phone ?? null,
  email: s.email,
  designation: s.designation,
  department: s.department,
  subjects: [...s.subjects],
  qualification: s.qualification,
  experience: s.experience,
  address: s.address,
  emergencyName: s.emergencyName,
  emergencyPhone: s.emergencyPhone ?? null,
  branchId: s.branchId ? String(s.branchId) : null,
  joinedOn: s.joinedOn ?? null,
  leftOn: s.leftOn ?? null,
  photoId: s.photoId ? String(s.photoId) : null,
  ...(has(req, 'salary:manage') ? { salary: s.salary } : {}),
});
const leaveView = (l: LeaveDoc, staff?: { name: string } | null, substitute?: string | null) => ({ id: l.id as string, staffId: String(l.staffId), name: staff?.name ?? null, from: l.from, to: l.to, days: l.halfDay ? 0.5 : daysOf(l.from, l.to).length, halfDay: l.halfDay, kind: l.kind, reason: l.reason, status: l.status, decidedBy: l.decidedBy ?? null, decidedAt: l.decidedAt ?? null, note: l.note, substitute: l.substituteId ? { id: String(l.substituteId), name: substitute ?? 'Team member' } : null, createdAt: l.createdAt });

// ---- my own page ----

const mine = (req: Request) => ensureProfile(req.workspace!._id, req.membership!);

staffRouter.get('/me', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const me = await mine(req);
  const day = today(req);
  const [attendance, leaves, notices] = await Promise.all([
    StaffAttendance.find({ workspaceId, staffId: me._id, day: { $gte: `${day.slice(0, 7)}-01` } }).sort({ day: -1 }).lean(),
    StaffLeave.find({ workspaceId, staffId: me._id }).sort({ from: -1 }).limit(50),
    StaffNotice.find({ workspaceId, for: { $in: ['all', me.kind] } }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  const { salary: _salary, ...profile } = serialize(req, me) as ReturnType<typeof serialize> & { salary?: number };
  res.json({
    profile,
    today: day,
    attendance: attendance.map((a) => ({ day: a.day, status: a.status, in: a.in ?? null, out: a.out ?? null })),
    leaves: leaves.map((l) => leaveView(l)),
    notices: notices.map((n) => ({ id: String(n._id), title: n.title, text: n.text, by: n.by ?? null, at: n.createdAt })),
  });
});

/** Check in, then check out. Late is for the office to say: it knows who starts when. */
staffRouter.post('/me/check', async (req, res) => {
  const { what } = parse(z.object({ what: z.enum(['in', 'out']) }), req.body);
  const workspaceId = req.workspace!._id;
  const me = await mine(req);
  if (me.status !== 'active') throw forbidden('Your profile is not active.');
  const where = { workspaceId, staffId: me._id, day: today(req) };
  const now = clock(req);
  if (what === 'in') {
    const made = await StaffAttendance.findOneAndUpdate(where, { $setOnInsert: { ...where, status: 'present', in: now, by: req.user!.name } }, { upsert: true, new: false }).catch((err: { code?: number }) => {
      if (err.code !== 11000) throw err;
      return true;
    });
    if (made) throw conflict('ALREADY_MARKED', 'Your attendance for today is already marked.');
  } else {
    const r = await StaffAttendance.updateOne({ ...where, in: { $ne: null }, out: null }, { $set: { out: now } });
    if (!r.modifiedCount) throw conflict('NOT_CHECKED_IN', 'Check in first. If you already checked out, ask the office to correct it.');
  }
  changed(req);
  res.json({ at: now });
});

const leaveSchema = z
  .object({ from: daySchema, to: daySchema, halfDay: z.boolean().default(false), kind: z.enum(LEAVE_KINDS).default('casual'), reason: z.string().trim().min(3, 'Write a short reason.').max(500) })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'The last day cannot be before the first.' })
  .refine((v) => !v.halfDay || v.from === v.to, { path: ['halfDay'], message: 'Half a day is for one day only.' })
  .refine((v) => daysOf(v.from, v.to).length <= 180, { path: ['to'], message: 'At most 180 days at once.' });
async function apply(req: Request, staff: StaffDoc, input: z.infer<typeof leaveSchema>): Promise<LeaveDoc> {
  const workspaceId = req.workspace!._id;
  if (await StaffLeave.exists({ workspaceId, staffId: staff._id, status: { $in: ['pending', 'approved'] }, from: { $lte: input.to }, to: { $gte: input.from } })) throw invalid('from', 'There is already leave on some of these days.');
  return StaffLeave.create({ ...input, workspaceId, staffId: staff._id });
}
staffRouter.post('/me/leaves', async (req, res) => {
  const me = await mine(req);
  const leave = await apply(req, me, parse(leaveSchema, req.body));
  changed(req);
  const text = `${me.name} asks for leave: ${rangeLabel(leave)}.\nReason: ${leave.reason}\n\nAnswer it under Staff, Leave.`;
  for (const to of await ownerEmails(req.workspace!._id)) await getMailer().send({ to, subject: `${req.workspace!.name}: leave request from ${me.name}`, text, html: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>` }).catch((err: unknown) => logger.warn({ err }, 'Leave request email failed'));
  res.status(201).json({ leave: leaveView(leave) });
});
/** Taken back before it starts, also when it was approved. */
staffRouter.post('/me/leaves/:leaveId/cancel', async (req, res) => {
  const me = await mine(req);
  const leave = await StaffLeave.findOneAndUpdate({ _id: objectId(req.params.leaveId, 'Leave'), workspaceId: req.workspace!._id, staffId: me._id, status: { $in: ['pending', 'approved'] }, from: { $gte: today(req) } }, { $set: { status: 'cancelled' } }, { new: true });
  if (!leave) throw conflict('LEAVE_CLOSED', 'This leave can no longer be cancelled.');
  await endCover(req.workspace!._id, leave);
  changed(req);
  res.json({ leave: leaveView(leave) });
});

// ---- notices ----

staffRouter.post('/notices', requirePermission('staff:manage'), async (req, res) => {
  const input = parse(z.object({ title: z.string().trim().min(1, 'Enter a title.').max(120), text: z.string().trim().max(2000).default(''), for: z.enum(['all', ...STAFF_KINDS]).default('all') }), req.body);
  const n = await StaffNotice.create({ ...input, workspaceId: req.workspace!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ id: n.id as string });
});
staffRouter.get('/notices', requirePermission('staff:view'), async (req, res) => {
  const rows = await StaffNotice.find({ workspaceId: req.workspace!._id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ notices: rows.map((n) => ({ id: String(n._id), title: n.title, text: n.text, for: n.for, by: n.by ?? null, at: n.createdAt })) });
});
staffRouter.delete('/notices/:noticeId', requirePermission('staff:manage'), async (req, res) => {
  const r = await StaffNotice.deleteOne({ _id: objectId(req.params.noticeId, 'Notice'), workspaceId: req.workspace!._id });
  if (!r.deletedCount) throw notFound('Notice not found.');
  changed(req);
  res.status(204).end();
});

// ---- attendance of the team ----

const inScope = (req: Request) => ({ ...branchLimit(req), workspaceId: req.workspace!._id });
/** People to mark on a day: those who had joined and had not left. */
const workingOn = (req: Request, from: string, to = from) => StaffProfile.find({ ...inScope(req), status: { $ne: 'inactive' }, $and: [{ $or: [{ joinedOn: null }, { joinedOn: { $lte: to } }] }, { $or: [{ status: 'active' }, { leftOn: { $gte: from } }] }] }).sort({ name: 1 });

staffRouter.get('/attendance', requirePermission('staff:view'), async (req, res) => {
  const { day: asked } = parse(z.object({ day: daySchema.optional() }), req.query);
  const day = asked ?? today(req);
  const workspaceId = req.workspace!._id;
  await ensureProfiles(workspaceId);
  const people = await workingOn(req, day);
  const [marks, leave] = await Promise.all([StaffAttendance.find({ workspaceId, day }).lean(), onLeave(workspaceId, day, day)]);
  res.json({
    day,
    today: today(req),
    staff: people.map((p) => {
      const m = marks.find((x) => x.staffId.equals(p._id));
      const l = leave.find((x) => x.staffId.equals(p._id));
      return { id: p.id as string, name: p.name, kind: p.kind, designation: p.designation, status: m?.status ?? null, in: m?.in ?? null, out: m?.out ?? null, note: m?.note ?? '', onLeave: l ? (l.halfDay ? 'half' : 'full') : null };
    }),
  });
});
staffRouter.put('/attendance', requirePermission('staff:manage'), async (req, res) => {
  const input = parse(z.object({ day: daySchema, marks: z.array(z.object({ staffId: idSchema, status: z.enum(STAFF_MARKS), in: time.nullable().default(null), out: time.nullable().default(null), note: z.string().trim().max(300).default('') }).refine((m) => !m.in || !m.out || m.out >= m.in, 'The time out cannot be before the time in.')).min(1, 'There is nobody to mark.').max(2000) }), req.body);
  if (input.day > today(req)) throw invalid('day', 'Attendance cannot be marked for a future day.');
  const workspaceId = req.workspace!._id;
  const known = new Set((await workingOn(req, input.day)).map((p) => p.id as string));
  if (input.marks.some((m) => !known.has(m.staffId))) throw invalid('marks', 'Someone on this list does not work here on that day. Reload the page.');
  await StaffAttendance.bulkWrite(input.marks.map(({ staffId, ...m }) => ({ updateOne: { filter: { workspaceId, staffId: new Types.ObjectId(staffId), day: input.day }, update: { $set: { ...m, by: req.user!.name } }, upsert: true } })));
  await audit(req, { workspaceId, action: 'staff.attendance_marked', metadata: { day: input.day, people: input.marks.length } });
  changed(req);
  res.json({ saved: input.marks.length });
});

async function monthOf(req: Request, month: string) {
  const workspaceId = req.workspace!._id;
  const [from, to] = [`${month}-01`, `${month}-31`];
  const people = await workingOn(req, from, to);
  const marks = await StaffAttendance.find({ workspaceId, day: { $gte: from, $lte: to } }).sort({ day: 1 }).lean();
  return people.map((p) => {
    const own = marks.filter((m) => m.staffId.equals(p._id));
    const n = (s: string) => own.filter((m) => m.status === s).length;
    return { id: p.id as string, name: p.name, kind: p.kind, marks: own.map((m) => ({ day: m.day, status: m.status, in: m.in ?? null, out: m.out ?? null })), present: n('present'), late: n('late'), halfDays: n('half_day'), absent: n('absent'), leave: n('leave') };
  });
}
staffRouter.get('/attendance/month', requirePermission('staff:view'), async (req, res) => {
  const { month } = parse(z.object({ month: monthSchema }), req.query);
  res.json({ month, staff: await monthOf(req, month) });
});
staffRouter.get('/attendance/month.xlsx', requirePermission('staff:view'), async (req, res) => {
  const { month } = parse(z.object({ month: monthSchema }), req.query);
  const rows = await monthOf(req, month);
  const file = writeXlsx([{ name: 'Staff attendance', rows: [['Name', 'Present', 'Late', 'Half days', 'Absent', 'Leave'], ...rows.map((r) => [r.name, r.present, r.late, r.halfDays, r.absent, r.leave])] }]);
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="staff-attendance-${month}.xlsx"` }).send(file);
});

// ---- leave ----

staffRouter.get('/leaves', requirePermission('staff:view'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const people = byId(await StaffProfile.find(inScope(req)).select('name userId').lean());
  const ids = [...people.values()].map((p) => p._id);
  const [rows, pending] = await Promise.all([StaffLeave.find({ workspaceId, staffId: { $in: ids }, ...(status ? { status } : {}) }).sort({ createdAt: -1 }).limit(300), StaffLeave.countDocuments({ workspaceId, staffId: { $in: ids }, status: 'pending' })]);
  const nameOf = new Map([...people.values()].map((p) => [String(p.userId), p.name]));
  res.json({ pending, leaves: rows.map((l) => leaveView(l, people.get(String(l.staffId)), l.substituteId ? nameOf.get(String(l.substituteId)) : null)) });
});
async function loadLeave(req: Request): Promise<{ leave: LeaveDoc; staff: StaffDoc }> {
  const leave = await StaffLeave.findOne({ _id: objectId(req.params.leaveId, 'Leave'), workspaceId: req.workspace!._id });
  const staff = leave && (await StaffProfile.findOne({ ...inScope(req), _id: leave.staffId }));
  if (!leave || !staff) throw notFound('Leave not found.');
  return { leave, staff };
}
/** The classes it touches and who could take them. */
staffRouter.get('/leaves/:leaveId', requirePermission('staff:manage'), async (req, res) => {
  const { leave, staff } = await loadLeave(req);
  const workspaceId = req.workspace!._id;
  const affected = await affectedClasses(workspaceId, leave, staff.userId);
  const teachers = (await staffWith(workspaceId, 'attendance:mark')).filter((t) => t.role === 'teacher' && t.id !== String(staff.userId));
  const away = new Set((await onLeave(workspaceId, leave.from, leave.to)).map((l) => String(l.staffId)));
  const busy = new Set((await StaffProfile.find({ workspaceId, _id: { $in: [...away] } }).select('userId').lean()).map((p) => String(p.userId)));
  res.json({ leave: leaveView(leave, staff), classes: affected.map((a) => ({ batchId: a.batch.id as string, name: a.batch.name, days: a.days })), substitutes: teachers.map((t) => ({ id: t.id, name: t.name, away: busy.has(t.id) })) });
});
staffRouter.post('/leaves/:leaveId/decide', requirePermission('staff:manage'), async (req, res) => {
  const input = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(300).default(''), substituteId: idSchema.nullable().default(null), tell: z.boolean().default(false) }), req.body);
  const { leave, staff } = await loadLeave(req);
  const workspaceId = req.workspace!._id;
  // Nobody signs their own leave, except an owner: there is no one above them.
  if (staff.userId?.equals(req.user!._id) && req.membership!.role !== 'owner') throw forbidden('Somebody else has to decide about your own leave.');
  if (input.substituteId && (!(await staffWith(workspaceId, 'attendance:mark')).some((t) => t.id === input.substituteId) || input.substituteId === String(staff.userId))) throw invalid('substituteId', 'Choose another teacher from your team.');
  const next = await StaffLeave.findOneAndUpdate({ _id: leave._id, workspaceId, status: 'pending' }, { $set: { status: input.approve ? 'approved' : 'rejected', note: input.note, substituteId: input.approve ? input.substituteId : null, decidedBy: req.user!.name, decidedAt: new Date() } }, { new: true });
  if (!next) throw conflict('LEAVE_CLOSED', 'This request was already answered.');
  const told = await afterDecision(req.workspace!, staff, next, input.tell);
  await audit(req, { workspaceId, action: `staff.leave_${next.status}`, targetType: 'staff', targetId: staff.id as string, metadata: { from: next.from, to: next.to } });
  changed(req);
  res.json({ leave: leaveView(next, staff), ...told });
});

// ---- salaries ----

const salaryView = (r: SalaryDoc, name: string, away: DaysAway | undefined) => {
  const cut = r.status === 'paid' ? { days: r.cutDays, amount: r.cut } : salaryCut(r, away);
  return { id: r.id as string, staffId: String(r.staffId), name, month: r.month, base: r.base, extra: r.extra, deduction: r.deduction, cutLeave: r.cutLeave, cutAbsent: r.cutAbsent, cutDays: cut.days, cut: cut.amount, unpaidDays: away?.unpaid ?? 0, absentDays: away?.absent ?? 0, net: Math.max(0, r.base + r.extra - r.deduction - cut.amount), note: r.note, status: r.status, paidOn: r.paidOn ?? null, method: r.method ?? null, by: r.by ?? null };
};
const awayOf = async (r: SalaryDoc) => (await daysAway(r.workspaceId, r.month, [r.staffId])).get(String(r.staffId));
staffRouter.get('/salaries', requirePermission('salary:manage'), async (req, res) => {
  const { month } = parse(z.object({ month: monthSchema }), req.query);
  const workspaceId = req.workspace!._id;
  await ensureProfiles(workspaceId);
  const people = await StaffProfile.find(inScope(req)).sort({ name: 1 });
  const rows = await SalaryRecord.find({ workspaceId, month, staffId: { $in: people.map((p) => p._id) } });
  const nameOf = new Map(people.map((p) => [p.id as string, p.name]));
  const have = new Set(rows.map((r) => String(r.staffId)));
  const away = await daysAway(workspaceId, month, rows.map((r) => r.staffId));
  const list = rows.map((r) => salaryView(r, nameOf.get(String(r.staffId)) ?? '', away.get(String(r.staffId)))).sort((a, b) => a.name.localeCompare(b.name));
  const sum = (f: (r: (typeof list)[number]) => number) => list.reduce((n, r) => n + f(r), 0);
  res.json({ month, currency: req.workspace!.currency, salaries: list, totals: { net: sum((r) => r.net), paid: sum((r) => (r.status === 'paid' ? r.net : 0)) }, /** With a salary on their profile and no record for this month yet. */ missing: people.filter((p) => p.status === 'active' && p.salary > 0 && !have.has(p.id as string)).length, withoutSalary: people.filter((p) => p.status === 'active' && !p.salary).map((p) => p.name) });
});
/** One record for everybody with a salary who has none for this month. Pressing it again adds only who is new. */
staffRouter.post('/salaries/prepare', requirePermission('salary:manage'), async (req, res) => {
  const { month } = parse(z.object({ month: monthSchema }), req.body);
  const workspaceId = req.workspace!._id;
  if (month > addDays(today(req), 31).slice(0, 7)) throw invalid('month', 'This month is too far ahead.');
  const people = await StaffProfile.find({ ...inScope(req), status: 'active', salary: { $gt: 0 } }).select('salary').lean();
  const r = people.length ? await SalaryRecord.bulkWrite(people.map((p) => ({ updateOne: { filter: { workspaceId, staffId: p._id, month }, update: { $setOnInsert: { base: p.salary, extra: 0, deduction: 0, note: '', status: 'due', by: req.user!.name } }, upsert: true } })), { ordered: false }) : null;
  await audit(req, { workspaceId, action: 'staff.salaries_prepared', metadata: { month, added: r?.upsertedCount ?? 0 } });
  res.status(201).json({ added: r?.upsertedCount ?? 0 });
});
async function loadSalary(req: Request): Promise<{ record: SalaryDoc; staff: StaffDoc }> {
  const record = await SalaryRecord.findOne({ _id: objectId(req.params.salaryId, 'Salary'), workspaceId: req.workspace!._id });
  const staff = record && (await StaffProfile.findOne({ ...inScope(req), _id: record.staffId }));
  if (!record || !staff) throw notFound('Salary not found.');
  return { record, staff };
}
staffRouter.patch('/salaries/:salaryId', requirePermission('salary:manage'), async (req, res) => {
  const input = parse(z.object({ base: moneySchema, extra: moneySchema, deduction: moneySchema, note: z.string().trim().max(300), cutLeave: z.boolean(), cutAbsent: z.boolean() }).partial(), req.body);
  const { record, staff } = await loadSalary(req);
  const away = await awayOf(record);
  const [base, extra, deduction] = [input.base ?? record.base, input.extra ?? record.extra, input.deduction ?? record.deduction];
  const cut = salaryCut({ base, month: record.month, cutLeave: input.cutLeave ?? record.cutLeave, cutAbsent: input.cutAbsent ?? record.cutAbsent }, away);
  if (deduction > base + extra - cut.amount) throw invalid('deduction', 'The deduction is more than the salary.');
  const next = await SalaryRecord.findOneAndUpdate({ _id: record._id, workspaceId: record.workspaceId, status: 'due' }, { $set: input }, { new: true });
  if (!next) throw conflict('SALARY_PAID', 'This salary is already paid. Reopen it first.');
  await audit(req, { workspaceId: record.workspaceId, action: 'staff.salary_changed', targetType: 'staff', targetId: staff.id as string, metadata: { month: record.month } });
  res.json({ salary: salaryView(next, staff.name, away) });
});
staffRouter.post('/salaries/:salaryId/pay', requirePermission('salary:manage'), async (req, res) => {
  const input = parse(z.object({ paid: z.boolean(), on: daySchema.optional(), method: z.enum(FEE_METHODS).default('bank') }), req.body);
  const { record, staff } = await loadSalary(req);
  const away = await awayOf(record);
  const cut = salaryCut(record, away);
  const next = await SalaryRecord.findOneAndUpdate({ _id: record._id, workspaceId: record.workspaceId, status: input.paid ? 'due' : 'paid' }, { $set: input.paid ? { status: 'paid', cutDays: cut.days, cut: cut.amount, paidOn: input.on ?? today(req), method: input.method, by: req.user!.name } : { status: 'due', paidOn: null, method: null, by: req.user!.name } }, { new: true });
  if (!next) throw conflict('SALARY_CHANGED', 'Somebody else changed this salary. Reload the page.');
  await audit(req, { workspaceId: record.workspaceId, action: input.paid ? 'staff.salary_paid' : 'staff.salary_reopened', targetType: 'staff', targetId: staff.id as string, metadata: { month: record.month } });
  res.json({ salary: salaryView(next, staff.name, away) });
});

// ---- directory ----

const phone = z.string().trim().max(30);
const profileSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(120),
  employeeId: z.string().trim().max(30),
  kind: z.enum(STAFF_KINDS),
  status: z.enum(STAFF_STATUSES),
  phone,
  email: z.string().trim().email('Enter a valid email address.').max(254).or(z.literal('')),
  designation: z.string().trim().max(80),
  department: z.string().trim().max(80),
  subjects: z.array(z.string().trim().min(1).max(60)).max(20),
  qualification: z.string().trim().max(160),
  experience: z.string().trim().max(80),
  address: z.string().trim().max(500),
  emergencyName: z.string().trim().max(120),
  emergencyPhone: phone,
  branchId: idSchema.nullable(),
  joinedOn: daySchema.nullable(),
  leftOn: daySchema.nullable(),
  salary: moneySchema,
});
async function clean(req: Request, input: Partial<z.infer<typeof profileSchema>>, self: Types.ObjectId | null): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...input };
  for (const key of ['phone', 'emergencyPhone'] as const) {
    if (input[key] === undefined) continue;
    const n = input[key] ? normalizePhone(input[key]!, req.workspace!.country) : null;
    if (input[key] && !n) throw invalid(key, 'Enter a valid phone number.');
    out[key] = n;
  }
  if (input.salary !== undefined && !has(req, 'salary:manage')) throw forbidden('You cannot see or change salaries.');
  if (input.branchId) await checkBranch(req, input.branchId);
  if (input.employeeId && (await StaffProfile.exists({ workspaceId: req.workspace!._id, employeeId: input.employeeId, ...(self ? { _id: { $ne: self } } : {}) }))) throw invalid('employeeId', 'Somebody else has this employee ID.');
  return out;
}

staffRouter.get('/', requirePermission('staff:view'), async (req, res) => {
  const { view, q } = parse(z.object({ view: z.enum(['all', 'teaching', 'non_teaching', 'active', 'inactive', 'new', 'resigned']).default('active'), q: z.string().trim().max(100).default('') }), req.query);
  const workspaceId = req.workspace!._id;
  await ensureProfiles(workspaceId);
  const month = addDays(today(req), -30);
  const views: Record<string, Record<string, unknown>> = { all: {}, teaching: { kind: 'teaching', status: 'active' }, non_teaching: { kind: 'non_teaching', status: 'active' }, active: { status: 'active' }, inactive: { status: 'inactive' }, new: { status: 'active', joinedOn: { $gte: month } }, resigned: { status: 'resigned' } };
  const scope = inScope(req);
  const re = { $regex: escapeRe(q), $options: 'i' };
  const [people, ...counts] = await Promise.all([StaffProfile.find({ ...scope, ...views[view], ...(q ? { $or: [{ name: re }, { designation: re }, { department: re }, { employeeId: re }, { subjects: re }] } : {}) }).sort({ name: 1 }).limit(1000), ...Object.values(views).map((v) => StaffProfile.countDocuments({ ...scope, ...v }))]);
  const batches = await Batch.find({ workspaceId, status: 'active', teacherId: { $in: people.map((p) => p.userId).filter(Boolean) } }).select('teacherId name').lean();
  res.json({ staff: people.map((p) => ({ ...serialize(req, p), batches: batches.filter((b) => p.userId && b.teacherId?.equals(p.userId)).map((b) => b.name) })), counts: Object.fromEntries(Object.keys(views).map((k, i) => [k, counts[i]])) });
});

/** Somebody on record who does not log in. People who log in are invited under Team, and appear here by themselves. */
staffRouter.post('/', requirePermission('staff:manage'), async (req, res) => {
  const input = parse(profileSchema.partial().extend({ name: profileSchema.shape.name }), req.body);
  const workspaceId = req.workspace!._id;
  const data = await clean(req, input, null);
  const s = await StaffProfile.create({ ...data, workspaceId, number: await nextNumber(workspaceId, 'staff') });
  await audit(req, { workspaceId, action: 'staff.added', targetType: 'staff', targetId: s.id as string, metadata: { name: s.name } });
  changed(req);
  res.status(201).json({ staff: serialize(req, s) });
});

async function load(req: Request): Promise<StaffDoc> {
  const s = await StaffProfile.findOne({ ...inScope(req), _id: objectId(req.params.staffId, 'Staff member') });
  if (!s) throw notFound('Staff member not found.');
  return s;
}
staffRouter.get('/:staffId', requirePermission('staff:view'), async (req, res) => {
  const s = await load(req);
  const workspaceId = req.workspace!._id;
  const manage = has(req, 'staff:manage');
  const from = addDays(today(req), -90);
  const [batches, marks, leaves, files, member] = await Promise.all([
    s.userId ? Batch.find({ workspaceId, teacherId: s.userId }).sort({ status: 1, name: 1 }).lean() : [],
    StaffAttendance.find({ workspaceId, staffId: s._id, day: { $gte: from } }).sort({ day: -1 }).lean(),
    StaffLeave.find({ workspaceId, staffId: s._id }).sort({ from: -1 }).limit(50),
    manage ? PrivateFile.find({ workspaceId, scope: 'staff', ownerId: s._id }).sort({ createdAt: -1 }) : [],
    s.userId ? WorkspaceMember.findOne({ workspaceId, userId: s.userId }).select('role').lean() : null,
  ]);
  const courses = byId(await Course.find({ workspaceId, _id: { $in: batches.map((b) => b.courseId) } }).select('name').lean());
  const sizes = await Enrolment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, status: 'active', batchId: { $in: batches.map((b) => b._id) } } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]);
  res.json({
    staff: serialize(req, s),
    role: member?.role ?? null,
    batches: batches.map((b) => ({ id: String(b._id), name: b.name, course: courses.get(String(b.courseId))?.name ?? '', status: b.status, room: b.room, slots: b.slots.map((x) => ({ day: x.day, start: x.start, end: x.end })), students: sizes.find((x) => x._id.equals(b._id))?.n ?? 0 })),
    attendance: marks.map((m) => ({ day: m.day, status: m.status, in: m.in ?? null, out: m.out ?? null })),
    leaves: leaves.map((l) => leaveView(l, s)),
    reviews: manage ? [...s.reviews].reverse().map((r) => ({ id: String(r._id), at: r.at, period: r.period, rating: r.rating, text: r.text, by: r.by ?? null })) : [],
    files: files.filter((f) => !s.photoId?.equals(f._id)).map(toPublicPrivateFile),
  });
});
staffRouter.patch('/:staffId', requirePermission('staff:view'), async (req, res) => {
  const input = parse(profileSchema.partial(), req.body);
  // An accountant changes the salary and nothing else.
  if (!has(req, 'staff:manage') && Object.keys(input).some((k) => k !== 'salary')) throw forbidden();
  const s = await load(req);
  s.set(await clean(req, input, s._id));
  if (s.status === 'resigned' && !s.leftOn) s.leftOn = today(req);
  if (s.status !== 'resigned') s.leftOn = null;
  if (s.leftOn && s.joinedOn && s.leftOn < s.joinedOn) throw invalid('leftOn', 'The last day cannot be before the first.');
  await s.save();
  await audit(req, { workspaceId: s.workspaceId, action: 'staff.updated', targetType: 'staff', targetId: s.id as string, metadata: { changed: Object.keys(input) } });
  changed(req);
  res.json({ staff: serialize(req, s) });
});
/** Leave entered by the office, for somebody who does not log in or called in. */
staffRouter.post('/:staffId/leaves', requirePermission('staff:manage'), async (req, res) => {
  const leave = await apply(req, await load(req), parse(leaveSchema, req.body));
  changed(req);
  res.status(201).json({ leave: leaveView(leave) });
});
staffRouter.post('/:staffId/reviews', requirePermission('staff:manage'), async (req, res) => {
  const input = parse(z.object({ period: z.string().trim().max(60).default(''), rating: z.number().int().min(1, 'Choose 1 to 5.').max(5), text: z.string().trim().max(2000).default('') }), req.body);
  const s = await load(req);
  if (s.userId?.equals(req.user!._id)) throw forbidden('You cannot review yourself.');
  if (s.reviews.length >= 200) throw badRequest('TOO_MANY', 'There are too many reviews.');
  await StaffProfile.updateOne({ _id: s._id, workspaceId: s.workspaceId }, { $push: { reviews: { ...input, at: new Date(), by: req.user!.name } } });
  await audit(req, { workspaceId: s.workspaceId, action: 'staff.reviewed', targetType: 'staff', targetId: s.id as string });
  res.status(201).json({ ok: true });
});

// ---- photo and documents ----

staffRouter.post('/:staffId/files', requirePermission('staff:manage'), express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
  const s = await load(req);
  const photo = req.query.photo === '1';
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (photo && mimeType === 'application/pdf') throw badRequest('INVALID_FILE', 'Upload a JPG or PNG photo.');
  const file = await storePrivateFile({ workspaceId: s.workspaceId, userId: req.user!._id, scope: 'staff', ownerId: s._id, label: photo ? 'Photo' : String(req.query.label ?? '').trim().slice(0, 100), name: uploadFileName(req.headers['x-file-name'], photo ? 'photo' : 'document'), mimeType, data: req.body });
  if (photo) {
    const old = s.photoId ? await PrivateFile.findOne({ _id: s.photoId, workspaceId: s.workspaceId }) : null;
    await StaffProfile.updateOne({ _id: s._id, workspaceId: s.workspaceId }, { $set: { photoId: file._id } });
    if (old) await deletePrivateFile(old);
  }
  await audit(req, { workspaceId: s.workspaceId, action: 'staff.file_added', targetType: 'staff', targetId: s.id as string, metadata: { name: file.name } });
  changed(req);
  res.status(201).json({ file: toPublicPrivateFile(file) });
});
const loadFile = async (req: Request, s: StaffDoc) => {
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: s.workspaceId, scope: 'staff', ownerId: s._id });
  if (!file) throw notFound('File not found.');
  return file;
};
staffRouter.get('/:staffId/files/:fileId', requirePermission('staff:view'), async (req, res) => {
  const s = await load(req);
  const file = await loadFile(req, s);
  // The photo is for everybody in the office, papers only for those who manage the team.
  if (!s.photoId?.equals(file._id) && !has(req, 'staff:manage')) throw forbidden();
  res.set({ 'Content-Type': file.mimeType, 'Content-Length': String(file.size), 'Content-Disposition': `inline; filename="${encodeURIComponent(file.name)}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  privateBucket().openDownloadStream(file.gridId).once('error', () => res.destroy()).pipe(res);
});
staffRouter.delete('/:staffId/files/:fileId', requirePermission('staff:manage'), async (req, res) => {
  const s = await load(req);
  const file = await loadFile(req, s);
  if (s.photoId?.equals(file._id)) await StaffProfile.updateOne({ _id: s._id, workspaceId: s.workspaceId }, { $set: { photoId: null } });
  await deletePrivateFile(file);
  await audit(req, { workspaceId: s.workspaceId, action: 'staff.file_deleted', targetType: 'staff', targetId: s.id as string, metadata: { name: file.name } });
  changed(req);
  res.status(204).end();
});
