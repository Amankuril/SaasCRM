import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Contact } from '../contacts/contact.model.js';
import { dayLabel } from '../fees/fees.service.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { each, scansFor, tellCorrected, tellPresent, type Sent } from '../checkin/checkin.service.js';
import { addDays } from '../reminders/schedule.js';
import { Subject } from '../academics/academics.model.js';
import { batchScope, byId, changed, daySchema, idSchema, invalid, loadBatch, today } from './access.js';
import { attendancePct } from './attendance.service.js';
import { XLSX_TYPE, writeXlsx } from '../../lib/sheet.js';
import { checkAbsences } from '../panelAutomations/students.service.js';
import { Attendance, Batch, Enrolment, MARKS, Student, Test, type BatchDoc, type TestDoc } from './education.model.js';

export const attendanceRouter = Router({ mergeParams: true });
export const testRouter = Router({ mergeParams: true });
attendanceRouter.use(requirePermission('attendance:mark'));
testRouter.use(requirePermission('attendance:mark'));


/** Students in the batch on a day, plus anyone already marked then (they may have moved since). */
export async function roster(req: Request, batch: BatchDoc, day: string, marked: Types.ObjectId[]) {
  const workspaceId = req.workspace!._id;
  const ids = await Enrolment.distinct('studentId', { workspaceId, batchId: batch._id, status: 'active', startedOn: { $lte: day } });
  return Student.find({ workspaceId, _id: { $in: [...ids, ...marked] } }).select('name number contactId').sort({ name: 1 }).lean();
}

attendanceRouter.get('/', async (req, res) => {
  const input = parse(z.object({ batchId: idSchema, day: daySchema.optional() }), req.query);
  const batch = await loadBatch(req, input.batchId);
  const day = input.day ?? today(req);
  const saved = await Attendance.findOne({ workspaceId: req.workspace!._id, batchId: batch._id, day }).lean();
  const students = await roster(req, batch, day, (saved?.marks ?? []).map((m) => m.studentId));
  const status = new Map((saved?.marks ?? []).map((m) => [String(m.studentId), m.status]));
  const alerted = new Set((saved?.alerted ?? []).map(String));
  const scans = await scansFor(req.workspace!, batch, day, students.map((s) => s._id));
  res.json({
    day,
    today: today(req),
    taken: saved ? { by: saved.takenBy ?? null, at: saved.updatedAt } : null,
    changes: (saved?.changes ?? []).slice(-50).reverse().map((c) => ({ at: c.at, studentId: String(c.studentId), from: c.from ?? null, to: c.to, by: c.by ?? null })),
    students: students.map((s) => ({ id: String(s._id), name: s.name, number: s.number, status: status.get(String(s._id)) ?? null, alerted: alerted.has(String(s._id)), scan: scans.get(String(s._id)) ?? null })),
  });
});

const saveSchema = z.object({ batchId: idSchema, day: daySchema, marks: z.array(z.object({ studentId: idSchema, status: z.enum(MARKS) })).min(1, 'There are no students to mark.').max(5000), alert: z.boolean().default(true) });
/** One record per batch and day. Saving again corrects it; a parent is never told twice about the same day. */
attendanceRouter.put('/', async (req, res) => {
  const input = parse(saveSchema, req.body);
  const workspace = req.workspace!;
  const workspaceId = workspace._id;
  const now = today(req);
  if (input.day > now) throw invalid('day', 'Attendance cannot be marked for a future day.');
  const batch = await loadBatch(req, input.batchId);
  const where = { workspaceId, batchId: batch._id, day: input.day };
  const before = await Attendance.findOne(where).select('marks alerted corrected').lean();
  const students = byId(await roster(req, batch, input.day, (before?.marks ?? []).map((m) => m.studentId)));
  const marks = [...new Map(input.marks.map((m) => [m.studentId, m])).values()];
  if (marks.some((m) => !students.has(m.studentId))) throw invalid('marks', 'Someone on this list is not in the batch any more. Reload the page.');
  const was = new Map((before?.marks ?? []).map((m) => [String(m.studentId), m.status as string]));
  const changes = before ? marks.filter((m) => was.get(m.studentId) !== m.status).map((m) => ({ at: new Date(), studentId: new Types.ObjectId(m.studentId), from: was.get(m.studentId) ?? null, to: m.status, by: req.user!.name })) : [];
  const write = () => Attendance.findOneAndUpdate(where, { $set: { marks: marks.map((m) => ({ studentId: new Types.ObjectId(m.studentId), status: m.status })), takenBy: req.user!.name }, ...(changes.length ? { $push: { changes: { $each: changes, $slice: -500 } } } : {}) }, { upsert: true, new: true });
  const saved = (await write().catch((err: { code?: number }) => {
    if (err.code === 11000) return write();
    throw err;
  }))!;

  const absent = marks.filter((m) => m.status === 'absent');
  // Old days are corrections: a parent hears about them only when somebody asks for it (POST /alert).
  const messages = input.alert && input.day === now ? await tellAbsent(req, batch, input.day, saved._id, absent.map((m) => students.get(m.studentId)!)) : [];
  let corrections: Sent[] = [];
  if (input.alert) {
    // A parent who was told "absent" by mistake hears it, whatever day it was about. Once.
    const wrong = marks.filter((m) => m.status !== 'absent' && (before?.alerted ?? []).some((a) => String(a) === m.studentId));
    corrections = await tellCorrected(workspace, batch._id, input.day, saved._id, wrong.map((m) => ({ ...students.get(m.studentId)!, status: m.status })));
    if (input.day === now) await tellPresent(workspace, batch, input.day, marks.filter((m) => m.status === 'present' || m.status === 'late').map((m) => students.get(m.studentId)!));
  }
  if (input.day === now && absent.length) await checkAbsences(workspace, absent.map((m) => new Types.ObjectId(m.studentId)), input.day);
  changed(req);
  res.json({ present: marks.filter((m) => m.status !== 'absent' && m.status !== 'leave').length, absent: absent.length, leave: marks.filter((m) => m.status === 'leave').length, messages, corrections, alertsSkipped: input.alert && input.day !== now && absent.length > 0 });
});
/** Tells the parents of these absent students, each once for a day. */
async function tellAbsent(req: Request, batch: BatchDoc, day: string, attendanceId: Types.ObjectId, students: { _id: Types.ObjectId; name: string; contactId: Types.ObjectId }[]): Promise<Sent[]> {
  const workspace = req.workspace!;
  const workspaceId = workspace._id;
  const messages: Sent[] = [];
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: students.map((s) => s.contactId) } }));
  await each(students, async (student) => {
    // Claimed before sending, so two saves at once send one message.
    const claimed = await Attendance.updateOne({ _id: attendanceId, workspaceId, alerted: { $ne: student._id } }, { $push: { alerted: student._id } });
    if (!claimed.modifiedCount) return;
    const studentId = String(student._id);
    const r = await sendPanelMessage(workspace, contacts.get(String(student.contactId)) ?? null, 'absent', { student: student.name, batch: batch.name, date: dayLabel(day), business: workspace.name }, `edu-absent:${String(batch._id)}:${day}:${studentId}`);
    if (!r.sent) await Attendance.updateOne({ _id: attendanceId, workspaceId }, { $pull: { alerted: student._id } });
    messages.push({ ...r, studentId, name: student.name });
  });
  return messages;
}
export const ALERT_DAYS = 7;
/** After attendance was saved without telling anybody, or when a message did not go out: tells the parents now. */
attendanceRouter.post('/alert', async (req, res) => {
  const input = parse(z.object({ batchId: idSchema, day: daySchema }), req.body);
  if (input.day < addDays(today(req), -ALERT_DAYS)) throw invalid('day', `Parents can be told up to ${ALERT_DAYS} days later.`);
  const batch = await loadBatch(req, input.batchId);
  const workspaceId = req.workspace!._id;
  const saved = await Attendance.findOne({ workspaceId, batchId: batch._id, day: input.day }).lean();
  if (!saved) throw conflict('NOT_MARKED', 'Save the attendance first.');
  const due = saved.marks.filter((m) => m.status === 'absent' && !saved.alerted.some((a) => a.equals(m.studentId))).map((m) => m.studentId);
  const messages = await tellAbsent(req, batch, input.day, saved._id, await Student.find({ workspaceId, _id: { $in: due } }).select('name contactId').sort({ name: 1 }).lean());
  changed(req);
  res.json({ messages });
});

/** A month of one batch: every marked day, every student. */
async function monthOf(req: Request) {
  const input = parse(z.object({ batchId: idSchema, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.') }), req.query);
  const batch = await loadBatch(req, input.batchId);
  const workspaceId = req.workspace!._id;
  const days = await Attendance.find({ workspaceId, batchId: batch._id, day: { $gte: `${input.month}-01`, $lte: `${input.month}-31` } }).sort({ day: 1 }).select('day marks').lean();
  const marked = [...new Set(days.flatMap((d) => d.marks.map((m) => String(m.studentId))))].map((x) => new Types.ObjectId(x));
  const students = await roster(req, batch, `${input.month}-31`, marked);
  return {
    month: input.month,
    batch: { id: batch.id as string, name: batch.name },
    days: days.map((d) => d.day),
    students: students.map((s) => {
      const marks = days.map((d) => (d.marks.find((m) => m.studentId.equals(s._id))?.status ?? null) as (typeof MARKS)[number] | null);
      const n = (...of: string[]) => marks.filter((m) => m && of.includes(m)).length;
      const counted = n('present', 'late', 'half_day', 'absent');
      return { id: String(s._id), name: s.name, number: s.number, marks, present: n('present', 'late'), halfDays: n('half_day'), late: n('late'), absent: n('absent'), leave: n('leave'), percent: counted ? Math.round(((n('present', 'late') + n('half_day') / 2) / counted) * 100) : null };
    }),
  };
}
attendanceRouter.get('/month', async (req, res) => {
  res.json(await monthOf(req));
});
const SHORT: Record<(typeof MARKS)[number], string> = { present: 'P', absent: 'A', late: 'L', half_day: 'H', leave: 'LV' };
attendanceRouter.get('/month.xlsx', async (req, res) => {
  const m = await monthOf(req);
  const file = writeXlsx([{ name: 'Attendance', rows: [['No.', 'Student', ...m.days.map((d) => d.slice(8)), 'Present', 'Late', 'Half days', 'Absent', 'Leave', '%'], ...m.students.map((s) => [s.number, s.name, ...s.marks.map((x) => (x ? SHORT[x] : '')), s.present, s.late, s.halfDays, s.absent, s.leave, s.percent ?? ''])] }]);
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="attendance-${m.month}.xlsx"` }).send(file);
});

export const LOW_ATTENDANCE = 75;
/** Active students under 75% in the last 30 days, once at least 3 classes were marked. */
export async function lowAttendance(req: Request) {
  const workspaceId = req.workspace!._id;
  const batches = await Batch.find({ ...batchScope(req), workspaceId, status: 'active' }).select('name').lean();
  const enrolments = await Enrolment.find({ workspaceId, status: 'active', batchId: { $in: batches.map((b) => b._id) } }).select('studentId batchId').lean();
  const pct = await attendancePct(workspaceId, enrolments.map((e) => e.studentId), { batchId: { $in: batches.map((b) => b._id) }, from: addDays(today(req), -30) }, 3);
  const low = enrolments.filter((e, i) => (pct.get(String(e.studentId)) ?? 100) < LOW_ATTENDANCE && enrolments.findIndex((x) => x.studentId.equals(e.studentId)) === i);
  const [students, batchOf] = [byId(await Student.find({ workspaceId, _id: { $in: low.map((e) => e.studentId) } }).select('name number').lean()), byId(batches)];
  return low
    .flatMap((e) => {
      const s = students.get(String(e.studentId));
      return s ? [{ id: String(s._id), name: s.name, number: s.number, batch: batchOf.get(String(e.batchId))?.name ?? '', attendance: pct.get(String(s._id))! }] : [];
    })
    .sort((a, b) => a.attendance - b.attendance);
}
attendanceRouter.get('/low', async (req, res) => {
  res.json({ below: LOW_ATTENDANCE, students: await lowAttendance(req) });
});

// ---- Tests ----

async function loadTest(req: Request): Promise<{ test: TestDoc; batch: BatchDoc }> {
  const test = await Test.findOne({ _id: objectId(req.params.testId, 'Test'), workspaceId: req.workspace!._id });
  if (!test) throw notFound('Test not found.');
  return { test, batch: await loadBatch(req, String(test.batchId)) };
}
const summary = (t: TestDoc, batchName: string) => {
  const scored = t.results.flatMap((r) => (r.marks === null || r.marks === undefined ? [] : [r.marks]));
  return { id: t.id as string, name: t.name, subjectId: t.subjectId ? String(t.subjectId) : null, examId: t.examId ? String(t.examId) : null, quizId: t.quizId ? String(t.quizId) : null, locked: t.locked, day: t.day, maxMarks: t.maxMarks, batch: { id: String(t.batchId), name: batchName }, entered: t.results.length, scored: scored.length, average: scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null, sent: t.sent.length };
};
async function testView(req: Request, test: TestDoc, batch: BatchDoc) {
  const students = await roster(req, batch, today(req), test.results.map((r) => r.studentId));
  const result = new Map(test.results.map((r) => [String(r.studentId), r]));
  const sent = new Set(test.sent.map(String));
  return { test: summary(test, batch.name), students: students.map((s) => ({ id: String(s._id), name: s.name, number: s.number, marks: result.get(String(s._id))?.marks ?? null, absent: test.absent.some((a) => a.equals(s._id)), entered: result.has(String(s._id)), sent: sent.has(String(s._id)) })) };
}

testRouter.get('/', async (req, res) => {
  const { batchId, own } = parse(z.object({ batchId: idSchema.optional(), /** 1: without the papers of exams, which have their own page. */ own: z.literal('1').optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const batches = batchId ? [await loadBatch(req, batchId)] : await Batch.find({ ...batchScope(req), workspaceId });
  const names = byId(batches);
  const tests = await Test.find({ workspaceId, batchId: { $in: batches.map((b) => b._id) }, ...(own ? { examId: null } : {}) }).sort({ day: -1, _id: -1 }).limit(200);
  res.json({ tests: tests.map((t) => summary(t, names.get(String(t.batchId))!.name)) });
});
const testSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), day: daySchema, maxMarks: z.number().min(1, 'Enter the highest marks.').max(10_000), subjectId: idSchema.nullable().optional() });
testRouter.post('/', async (req, res) => {
  const { batchId, ...input } = parse(testSchema.extend({ batchId: idSchema }), req.body);
  const batch = await loadBatch(req, batchId);
  if (input.subjectId && !(await Subject.exists({ _id: input.subjectId, workspaceId: req.workspace!._id }))) throw invalid('subjectId', 'Choose a subject from the list.');
  const test = await Test.create({ ...input, workspaceId: req.workspace!._id, batchId: batch._id, by: req.user!.name });
  changed(req);
  res.status(201).json(await testView(req, test, batch));
});
testRouter.get('/:testId', async (req, res) => {
  const { test, batch } = await loadTest(req);
  res.json(await testView(req, test, batch));
});
testRouter.put('/:testId/marks', async (req, res) => {
  // marks null = did not take the test.
  const { results } = parse(z.object({ results: z.array(z.object({ studentId: idSchema, marks: z.number().min(0).max(10_000).nullable() })).max(5000) }), req.body);
  const absentNow = new Set(results.filter((r) => r.marks === null).map((r) => r.studentId));
  const { test, batch } = await loadTest(req);
  if (test.quizId) throw conflict('ONLINE_TEST', 'These marks come from an online or OMR test. Change them there.');
  if (test.locked) throw conflict('RESULT_PUBLISHED', 'The result is published. Take it back first, then change the marks.');
  if (results.some((r) => r.marks !== null && r.marks > test.maxMarks)) throw invalid('results', `Marks cannot be more than ${test.maxMarks}.`);
  const allowed = new Set((await roster(req, batch, today(req), test.results.map((r) => r.studentId))).map((s) => String(s._id)));
  if (results.some((r) => !allowed.has(r.studentId))) throw invalid('results', 'Someone on this list is not in the batch any more. Reload the page.');
  const old = new Map(test.results.map((r) => [String(r.studentId), r.marks ?? null]));
  const next = new Map(results.map((r) => [r.studentId, r.marks]));
  test.sent = test.sent.filter((s) => next.has(String(s)) && next.get(String(s)) === old.get(String(s)));
  test.set('results', [...next].map(([studentId, marks]) => ({ studentId, marks })));
  // Marks for someone noted as absent on the day: they were there after all.
  test.absent = test.absent.filter((a) => !next.has(String(a)) || absentNow.has(String(a)));
  await test.save();
  changed(req);
  res.json(await testView(req, test, batch));
});
/** Sends each parent their child's marks, once. */
testRouter.post('/:testId/send', async (req, res) => {
  const { test, batch } = await loadTest(req);
  if (test.examId) throw conflict('EXAM_PAPER', 'This is a paper of an exam. Parents get its marks when the exam result is published.');
  if (test.quizId) throw conflict('ONLINE_TEST', 'These marks come from an online or OMR test. Send them there.');
  const workspace = req.workspace!;
  const workspaceId = workspace._id;
  const due = test.results.filter((r) => typeof r.marks === 'number' && !test.sent.some((s) => s.equals(r.studentId)));
  const students = byId(await Student.find({ workspaceId, _id: { $in: due.map((r) => r.studentId) } }).select('name contactId').lean());
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: [...students.values()].map((s) => s.contactId) } }));
  const messages: Sent[] = [];
  await each(due, async (r) => {
    const student = students.get(String(r.studentId));
    if (!student) return;
    const claimed = await Test.updateOne({ _id: test._id, workspaceId, sent: { $ne: r.studentId } }, { $push: { sent: r.studentId } });
    if (!claimed.modifiedCount) return;
    const sent = await sendPanelMessage(workspace, contacts.get(String(student.contactId)) ?? null, 'test_marks', { student: student.name, marks: `${r.marks} out of ${test.maxMarks}`, test: test.name, batch: batch.name, business: workspace.name }, `edu-test:${String(test._id)}:${String(r.studentId)}:${r.marks}`);
    if (!sent.sent) await Test.updateOne({ _id: test._id, workspaceId }, { $pull: { sent: r.studentId } });
    messages.push({ ...sent, studentId: String(r.studentId), name: student.name });
  });
  changed(req);
  res.json({ messages });
});
testRouter.delete('/:testId', async (req, res) => {
  const { test } = await loadTest(req);
  if (test.examId) throw conflict('EXAM_PAPER', 'This is a paper of an exam. Remove it in the timetable of the exam.');
  if (test.quizId) throw conflict('ONLINE_TEST', 'These marks come from an online or OMR test. Take its result back there.');
  await Test.deleteOne({ _id: test._id, workspaceId: req.workspace!._id });
  changed(req);
  res.status(204).end();
});
