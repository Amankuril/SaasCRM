import { Router, type Request, type Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { enqueue } from '../../jobs/queue.js';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { XLSX_TYPE, writeXlsx } from '../../lib/sheet.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Subject } from '../academics/academics.model.js';
import { batchScope, changed, daySchema, idSchema, invalid, today } from '../education/access.js';
import { roster } from '../education/attendance.routes.js';
import { Batch, Test, type TestDoc } from '../education/education.model.js';
import { studentsIn } from '../education/notify.service.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { EXAM_TYPES, Exam, type ExamDoc } from './exam.model.js';
import { admitCardPdf, papersOf, reportCardPdf, resultTable, resultTablePdf, resultsOf, subjectNames, tellResults, tellTimetable, ticketsFor } from './exam.service.js';

/** Mounted at /education/exams. Teachers work on the papers of their own batches; planning and publishing needs batches:manage. */
export const examRouter = Router({ mergeParams: true });
examRouter.use(requirePermission('attendance:mark'));
const manage = requirePermission('batches:manage');

const myBatches = (req: Request, ids?: Types.ObjectId[] | string[]) => Batch.find({ ...batchScope(req), workspaceId: req.workspace!._id, ...(ids ? { _id: { $in: ids } } : {}) });
async function load(req: Request) {
  const exam = await Exam.findOne({ _id: objectId(req.params.examId, 'Exam'), workspaceId: req.workspace!._id });
  const batches = exam ? await myBatches(req, exam.batchIds) : [];
  if (!exam || !batches.length) throw notFound('Exam not found.');
  return { exam, batches };
}
/** To plan or publish, every batch of the exam must be within reach (branches). */
async function loadAll(req: Request) {
  const x = await load(req);
  if (x.batches.length < (await Batch.countDocuments({ workspaceId: req.workspace!._id, _id: { $in: x.exam.batchIds } }))) throw forbidden('This exam is also for batches of another branch.');
  return x;
}
const open = (exam: ExamDoc) => {
  if (exam.status === 'published') throw conflict('RESULT_PUBLISHED', 'The result is published. Take it back first.');
};

async function paperViews(req: Request, papers: TestDoc[], batches: { _id: Types.ObjectId; name: string }[]) {
  const names = await subjectNames(req.workspace!._id, papers.map((p) => p.subjectId));
  const counts = new Map(await Promise.all(batches.map(async (b) => [String(b._id), (await studentsIn(req.workspace!._id, [b._id])).length] as const)));
  return papers.flatMap((p) => {
    const b = batches.find((x) => x._id.equals(p.batchId));
    return b ? [{ id: p.id as string, batch: { id: String(b._id), name: b.name }, subject: { id: String(p.subjectId), name: names.get(String(p.subjectId)) ?? p.name }, day: p.day, start: p.start ?? null, end: p.end ?? null, room: p.room, maxMarks: p.maxMarks, passMarks: p.passMarks ?? null, students: counts.get(String(b._id)) ?? 0, entered: p.results.length, absent: new Set([...p.absent, ...p.results.filter((r) => typeof r.marks !== 'number').map((r) => r.studentId)].map(String)).size }] : [];
  });
}
async function view(req: Request, exam: ExamDoc, batches: { _id: Types.ObjectId; name: string }[]) {
  const papers = await papersOf(exam);
  return {
    id: exam.id as string,
    name: exam.name,
    type: exam.type,
    status: exam.status,
    termId: exam.termId ? String(exam.termId) : null,
    instructions: exam.instructions,
    publishedAt: exam.publishedAt ?? null,
    publishedBy: exam.publishedBy ?? null,
    by: exam.by,
    batches: batches.map((b) => ({ id: String(b._id), name: b.name })),
    from: papers[0]?.day ?? null,
    to: papers.at(-1)?.day ?? null,
    papers: await paperViews(req, papers, batches),
    held: exam.held.length,
  };
}

examRouter.get('/', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const batches = await myBatches(req);
  const exams = await Exam.find({ workspaceId, batchIds: { $in: batches.map((b) => b._id) } }).sort({ createdAt: -1 }).limit(200);
  const papers = await Test.find({ workspaceId, examId: { $in: exams.map((e) => e._id) } }).select('examId batchId day results').lean();
  res.json({
    exams: exams.map((e) => {
      const mine = papers.filter((p) => p.examId?.equals(e._id) && batches.some((b) => b._id.equals(p.batchId)));
      const days = mine.map((p) => p.day).sort();
      return { id: e.id as string, name: e.name, type: e.type, status: e.status, batches: batches.filter((b) => e.batchIds.some((x) => x.equals(b._id))).map((b) => ({ id: b.id as string, name: b.name })), papers: mine.length, marked: mine.filter((p) => p.results.length).length, from: days[0] ?? null, to: days.at(-1) ?? null, publishedAt: e.publishedAt ?? null };
    }),
  });
});

const examSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), type: z.enum(EXAM_TYPES), batchIds: z.array(idSchema).min(1, 'Choose at least one batch.').max(100), termId: idSchema.nullable(), instructions: z.string().trim().max(2000) });
async function checkExam(req: Request, input: Partial<z.infer<typeof examSchema>>) {
  if (input.batchIds && (await myBatches(req, input.batchIds)).filter((b) => b.status === 'active').length !== new Set(input.batchIds).size) throw invalid('batchIds', 'Choose batches from the list.');
  if (input.termId && !instituteOf(req.workspace!).terms.some((t) => t.id === input.termId)) throw invalid('termId', 'Choose a term from the list.');
}
examRouter.post('/', manage, async (req, res) => {
  const input = parse(examSchema.extend({ termId: idSchema.nullable().default(null), instructions: z.string().trim().max(2000).default('') }), req.body);
  await checkExam(req, input);
  const exam = await Exam.create({ ...input, workspaceId: req.workspace!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ exam: await view(req, exam, await myBatches(req, exam.batchIds)) });
});
examRouter.get('/:examId', async (req, res) => {
  const { exam, batches } = await load(req);
  res.json({ exam: await view(req, exam, batches) });
});
examRouter.patch('/:examId', manage, async (req, res) => {
  const input = parse(examSchema.partial(), req.body);
  const { exam } = await loadAll(req);
  open(exam);
  if (input.batchIds) {
    const gone = exam.batchIds.filter((b) => !input.batchIds!.includes(String(b)));
    if (gone.length && (await Test.exists({ workspaceId: exam.workspaceId, examId: exam._id, batchId: { $in: gone } }))) throw invalid('batchIds', 'A batch you took out still has papers in this exam. Remove those first.');
    // A closed batch that is already in the exam may stay.
    await checkExam(req, { batchIds: input.batchIds.filter((b) => !exam.batchIds.some((x) => String(x) === b)) });
  }
  await checkExam(req, { termId: input.termId });
  exam.set(input);
  await exam.save();
  if (input.name) {
    const papers = await papersOf(exam);
    const names = await subjectNames(exam.workspaceId, papers.map((p) => p.subjectId));
    for (const p of papers) await Test.updateOne({ _id: p._id, workspaceId: exam.workspaceId }, { $set: { name: paperName(exam, names.get(String(p.subjectId)) ?? '') } });
  }
  changed(req);
  res.json({ exam: await view(req, exam, await myBatches(req, exam.batchIds)) });
});
examRouter.delete('/:examId', manage, async (req, res) => {
  const { exam } = await loadAll(req);
  open(exam);
  const q = { workspaceId: exam.workspaceId, examId: exam._id };
  if (await Test.exists({ ...q, 'results.0': { $exists: true } })) throw conflict('HAS_MARKS', 'Marks were already entered for this exam, so it stays.');
  await Test.deleteMany(q);
  await Exam.deleteOne({ _id: exam._id, workspaceId: exam.workspaceId });
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.exam_deleted', targetType: 'exam', targetId: exam.id as string, metadata: { name: exam.name } });
  changed(req);
  res.status(204).end();
});

// ---- Papers ----

const paperName = (exam: Pick<ExamDoc, 'name'>, subject: string) => `${exam.name}: ${subject}`.slice(0, 120);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');
const paperSchema = z.object({ subjectId: idSchema, day: daySchema, start: time, end: time, room: z.string().trim().max(60), maxMarks: z.number().min(1, 'Enter the highest marks.').max(10_000), passMarks: z.number().min(0).max(10_000).nullable() });
async function checkPaper(req: Request, exam: ExamDoc, batchId: Types.ObjectId, p: { day: string; start: string; end: string; maxMarks: number; passMarks: number | null; subjectId: Types.ObjectId | string }, ignore: Types.ObjectId | null) {
  if (p.end <= p.start) throw invalid('end', 'A paper must end after it starts.');
  if (p.passMarks !== null && p.passMarks > p.maxMarks) throw invalid('passMarks', 'This is more than the highest marks.');
  const other = { workspaceId: exam.workspaceId, ...(ignore ? { _id: { $ne: ignore } } : {}) };
  if (await Test.exists({ ...other, examId: exam._id, batchId, subjectId: p.subjectId })) throw invalid('subjectId', 'This batch already has a paper in this subject.');
  const clash = await Test.findOne({ ...other, examId: { $ne: null }, batchId, day: p.day, start: { $lt: p.end }, end: { $gt: p.start } }).select('name start end').lean();
  if (clash) throw new AppError(409, 'TIMETABLE_CLASH', `The batch has "${clash.name}" at that time (${clash.start}–${clash.end}).`, { clashes: [clash.name] });
}
/** The same paper for one or more batches. */
examRouter.post('/:examId/papers', manage, async (req, res) => {
  const { batchIds, ...input } = parse(paperSchema.extend({ batchIds: z.array(idSchema).min(1, 'Choose at least one batch.'), room: z.string().trim().max(60).default(''), passMarks: paperSchema.shape.passMarks.default(null) }), req.body);
  const { exam, batches } = await loadAll(req);
  open(exam);
  const subject = await Subject.findOne({ _id: input.subjectId, workspaceId: exam.workspaceId, active: true }).select('name').lean();
  if (!subject) throw invalid('subjectId', 'Choose a subject from the list.');
  const ids = [...new Set(batchIds)];
  if (ids.some((b) => !exam.batchIds.some((x) => String(x) === b))) throw invalid('batchIds', 'Choose batches of this exam.');
  for (const b of ids) await checkPaper(req, exam, new Types.ObjectId(b), input, null);
  await Test.insertMany(ids.map((b) => ({ ...input, workspaceId: exam.workspaceId, batchId: new Types.ObjectId(b), examId: exam._id, name: paperName(exam, subject.name), by: req.user!.name })));
  changed(req);
  res.status(201).json({ exam: await view(req, exam, batches) });
});
async function loadPaper(req: Request, exam: ExamDoc, batches: { _id: Types.ObjectId }[]) {
  const paper = await Test.findOne({ _id: objectId(req.params.paperId, 'Paper'), workspaceId: exam.workspaceId, examId: exam._id, batchId: { $in: batches.map((b) => b._id) } });
  if (!paper) throw notFound('Paper not found.');
  return paper;
}
examRouter.patch('/:examId/papers/:paperId', manage, async (req, res) => {
  const { subjectId: _, ...input } = parse(paperSchema.partial(), req.body);
  const { exam, batches } = await loadAll(req);
  open(exam);
  const paper = await loadPaper(req, exam, batches);
  paper.set(input);
  await checkPaper(req, exam, paper.batchId, { day: paper.day, start: paper.start ?? '', end: paper.end ?? '', maxMarks: paper.maxMarks, passMarks: paper.passMarks ?? null, subjectId: paper.subjectId! }, paper._id);
  if (paper.results.some((r) => typeof r.marks === 'number' && r.marks > paper.maxMarks)) throw invalid('maxMarks', 'Some students already have more marks than that.');
  await paper.save();
  changed(req);
  res.json({ exam: await view(req, exam, batches) });
});
examRouter.delete('/:examId/papers/:paperId', manage, async (req, res) => {
  const { exam, batches } = await loadAll(req);
  open(exam);
  const paper = await loadPaper(req, exam, batches);
  if (paper.results.length) throw conflict('HAS_MARKS', 'Marks were already entered for this paper.');
  await Test.deleteOne({ _id: paper._id, workspaceId: exam.workspaceId });
  changed(req);
  res.json({ exam: await view(req, exam, batches) });
});
/** Who came to the paper, as noted in the exam hall. Marks are entered under /tests/:paperId/marks. */
examRouter.put('/:examId/papers/:paperId/attendance', async (req, res) => {
  const { absent } = parse(z.object({ absent: z.array(idSchema).max(5000) }), req.body);
  const { exam, batches } = await load(req);
  open(exam);
  const paper = await loadPaper(req, exam, batches);
  if (paper.day > today(req)) throw invalid('absent', 'This paper has not been written yet.');
  const batch = batches.find((b) => b._id.equals(paper.batchId))!;
  const known = new Set((await roster(req, batch, today(req), paper.results.map((r) => r.studentId))).map((s) => String(s._id)));
  if (absent.some((s) => !known.has(s))) throw invalid('absent', 'Someone on this list is not in the batch any more. Reload the page.');
  if (paper.results.some((r) => typeof r.marks === 'number' && absent.includes(String(r.studentId)))) throw invalid('absent', 'Someone you marked as absent already has marks in this paper.');
  paper.absent = absent.map((s) => new Types.ObjectId(s));
  // Entered as "did not write" earlier, and now noted as present: open again.
  paper.set('results', paper.results.filter((r) => typeof r.marks === 'number' || absent.includes(String(r.studentId))));
  await paper.save();
  changed(req);
  res.json({ absent: absent.length });
});

// ---- Timetable, admit cards, results ----

examRouter.post('/:examId/schedule', manage, async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const { exam, batches } = await loadAll(req);
  open(exam);
  if (!(await Test.exists({ workspaceId: exam.workspaceId, examId: exam._id }))) throw conflict('NO_PAPERS', 'Add the papers first.');
  exam.status = 'scheduled';
  await exam.save();
  changed(req);
  res.json({ exam: await view(req, exam, batches), told: tell ? await tellTimetable(req.workspace!, exam) : null });
});
examRouter.post('/:examId/unschedule', manage, async (req, res) => {
  const { exam, batches } = await loadAll(req);
  open(exam);
  exam.status = 'draft';
  await exam.save();
  changed(req);
  res.json({ exam: await view(req, exam, batches) });
});

const pdf = (res: Response, name: string, data: Buffer) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(data);
const pickSchema = z.object({ batchId: idSchema.optional(), studentId: idSchema.optional() });
const MAX_PAGES = 500;
examRouter.get('/:examId/admit-cards.pdf', async (req, res) => {
  const { batchId, studentId } = parse(pickSchema, req.query);
  const { exam, batches } = await load(req);
  const people = await ticketsFor(req.workspace!, exam, batches.filter((b) => !batchId || String(b._id) === batchId).map((b) => b._id), studentId ? new Types.ObjectId(studentId) : null);
  if (!people.length) throw conflict('NOTHING_TO_PRINT', 'There are no papers or students to print.');
  if (people.length > MAX_PAGES) throw conflict('TOO_MANY_PAGES', 'Choose one batch: there are too many students for one file.');
  pdf(res, 'admit-cards.pdf', admitCardPdf(req.workspace!, exam, people));
});
const mine = async (req: Request) => {
  const { batchId, studentId } = parse(pickSchema, req.query);
  const { exam, batches } = await load(req);
  const rows = await resultsOf(req.workspace!, exam, batches.filter((b) => !batchId || String(b._id) === batchId).map((b) => b._id));
  return { exam, rows: studentId ? rows.filter((r) => r.studentId === studentId) : rows };
};
examRouter.get('/:examId/results', async (req, res) => {
  const { exam, rows } = await mine(req);
  const done = rows.filter((r) => r.complete);
  const subjects = [...new Set(rows.flatMap((r) => r.papers.map((p) => p.subject)))];
  const avg = (n: number[]) => (n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 10) / 10 : null);
  res.json({
    status: exam.status,
    rows: rows.map(({ contactId: _, ...r }) => r),
    summary: {
      students: rows.length,
      complete: done.length,
      passed: done.filter((r) => r.passed).length,
      average: avg(done.flatMap((r) => (r.percent === null ? [] : [r.percent]))),
      subjects: subjects.map((name) => {
        const list = rows.flatMap((r) => r.papers.filter((p) => p.subject === name && p.state === 'marks'));
        return { name, written: list.length, average: avg(list.map((p) => (p.marks! / p.max) * 100)), highest: list.length ? Math.max(...list.map((p) => p.marks!)) : null, passed: list.filter((p) => p.passed).length };
      }),
    },
  });
});

examRouter.get('/:examId/report-cards.pdf', async (req, res) => {
  const { exam, rows } = await mine(req);
  if (!rows.length) throw conflict('NOTHING_TO_PRINT', 'There are no results to print.');
  if (rows.length > MAX_PAGES) throw conflict('TOO_MANY_PAGES', 'Choose one batch: there are too many students for one file.');
  pdf(res, 'report-cards.pdf', reportCardPdf(req.workspace!, exam, rows));
});
examRouter.get('/:examId/result-table', async (req, res) => {
  const { format } = parse(z.object({ format: z.enum(['pdf', 'xlsx']) }).passthrough(), req.query);
  const { exam, rows } = await mine(req);
  if (format === 'pdf') return void pdf(res, 'result.pdf', resultTablePdf(req.workspace!, exam, rows));
  const t = resultTable(rows);
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="result.xlsx"' }).send(writeXlsx([{ name: 'Result', rows: [t.columns, ...t.rows] }]));
});

const setLocked = (exam: ExamDoc, locked: boolean) => Test.updateMany({ workspaceId: exam.workspaceId, examId: exam._id }, { $set: { locked, held: exam.held.map((h) => h.studentId) } });
/** Families see the result from now on; with `tell` they get one message each. Marks are fixed until it is taken back. */
examRouter.post('/:examId/publish', manage, async (req, res) => {
  const { tell, allowMissing } = parse(z.object({ tell: z.boolean().default(false), allowMissing: z.boolean().default(false) }), req.body);
  const { exam, batches } = await loadAll(req);
  const ws = req.workspace!;
  if (exam.status !== 'published') {
    const rows = await resultsOf(ws, exam);
    if (!rows.some((r) => r.percent !== null)) throw conflict('NO_MARKS', 'Enter the marks first.');
    const missing = rows.filter((r) => !r.complete).length;
    if (missing && !allowMissing) throw new AppError(409, 'MARKS_MISSING', `Marks are missing for ${missing} ${missing === 1 ? 'student' : 'students'}.`, { missing });
    const { grades, passPercent } = instituteOf(ws);
    exam.set({ status: 'published', publishedAt: new Date(), publishedBy: req.user!.name, grades, passPercent });
    await setLocked(exam, true);
    await exam.save();
    await audit(req, { workspaceId: ws._id, action: 'education.result_published', targetType: 'exam', targetId: exam.id as string, metadata: { name: exam.name, missing } });
  }
  const told = tell ? await tellResults(ws, exam) : null;
  if (told?.sent) await enqueue('exam.cards', { workspaceId: ws.id as string, examId: exam.id as string });
  changed(req);
  res.json({ exam: await view(req, exam, batches), told });
});
examRouter.post('/:examId/unpublish', manage, async (req, res) => {
  const { exam, batches } = await loadAll(req);
  if (exam.status !== 'published') throw conflict('NOT_PUBLISHED', 'The result is not published.');
  exam.set({ status: 'scheduled', publishedAt: null, publishedBy: null, grades: [], passPercent: null });
  await exam.save();
  await setLocked(exam, false);
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.result_unpublished', targetType: 'exam', targetId: exam.id as string, metadata: { name: exam.name } });
  changed(req);
  res.json({ exam: await view(req, exam, batches) });
});
/** Holds one student's result back, or lets it go. With `tell` the family hears the released result. */
examRouter.put('/:examId/hold/:studentId', manage, async (req, res) => {
  const { hold, reason, tell } = parse(z.object({ hold: z.boolean(), reason: z.string().trim().max(200).default(''), tell: z.boolean().default(false) }), req.body);
  const { exam } = await loadAll(req);
  const studentId = objectId(req.params.studentId, 'Student');
  const row = (await resultsOf(req.workspace!, exam)).find((r) => r.studentId === String(studentId));
  if (!row) throw notFound('Student not found.');
  const rest = exam.held.filter((h) => !h.studentId.equals(studentId)).map((h) => ({ studentId: h.studentId, reason: h.reason, by: h.by }));
  exam.set('held', hold ? [...rest, { studentId, reason, by: req.user!.name }] : rest);
  await exam.save();
  await Test.updateMany({ workspaceId: exam.workspaceId, examId: exam._id }, { $set: { held: exam.held.map((h) => h.studentId) } });
  await audit(req, { workspaceId: req.workspace!._id, action: hold ? 'education.result_held' : 'education.result_released', targetType: 'student', targetId: String(studentId), metadata: { exam: exam.name, reason } });
  const told = !hold && tell && exam.status === 'published' ? await tellResults(req.workspace!, exam, String(studentId)) : null;
  changed(req);
  res.json({ held: hold, told });
});
