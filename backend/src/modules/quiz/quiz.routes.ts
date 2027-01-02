import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { XLSX_TYPE, writeXlsx } from '../../lib/sheet.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Subject } from '../academics/academics.model.js';
import { audit } from '../audit/audit.service.js';
import { batchScope, byId, changed, idSchema, invalid, isTeacher } from '../education/access.js';
import { Batch, Student, Test } from '../education/education.model.js';
import { panelSettings } from '../panel/panel.messages.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, sendPrivateFile, storePrivateFile } from '../panel/privateFile.service.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { OMR_MAX, omrLayout, omrPdf } from './omr.js';
import { MAX_OPTIONS } from './questionFile.js';
import { Attempt, PAPER, Question, Quiz, type QuizDoc } from './quiz.model.js';
import { closeLate, deleteQuiz, dropFiles, inPortal, judge, maxOf, papersOf, peopleOf, rescore, reviewed, rowsOf, scoreOf, syncTests, tellMarks, tellQuiz, type Answers, type Givens, type Item } from './quiz.service.js';

/** Online tests and OMR tests. */
export const quizRouter = Router({ mergeParams: true });
quizRouter.use(requirePermission('attendance:mark'));

const ws = (req: Request) => req.workspace!._id;
const LETTERS = 'ABCDEF';
const reachable = (req: Request, ids: (Types.ObjectId | string)[]) => Batch.find({ ...batchScope(req), workspaceId: ws(req), _id: { $in: ids } }).select('name status').lean();
async function load(req: Request, change = false): Promise<QuizDoc> {
  const quiz = await Quiz.findOne({ _id: objectId(req.params.quizId, 'Test'), workspaceId: ws(req) });
  const near = quiz ? await reachable(req, quiz.batchIds) : [];
  if (!quiz || !near.length) throw notFound('Test not found.');
  if (change && isTeacher(req) && near.length < quiz.batchIds.length && !quiz.userId.equals(req.user!._id)) throw forbidden('This was made for other batches too. Ask the person who made it.');
  return quiz;
}
const stateOf = (q: QuizDoc, now = Date.now()) => (q.resultsAt ? 'results' : !q.publishedAt ? 'draft' : !inPortal(q) ? 'open' : now < q.opensAt.getTime() ? 'planned' : now < q.closesAt.getTime() ? 'open' : 'closed');
/** Are the WhatsApp messages about tests switched on? The screens must not promise one that will not go out. */
async function messagesOn(req: Request) {
  const { off } = await panelSettings(ws(req));
  return { link: !off.includes('quiz_new'), marks: !off.includes('test_marks') };
}
async function views(req: Request, docs: QuizDoc[]) {
  const workspaceId = ws(req);
  const [batches, subjects, done] = await Promise.all([
    Batch.find({ workspaceId, _id: { $in: docs.flatMap((d) => d.batchIds) } }).select('name').lean(),
    Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId).filter(Boolean) } }).select('name').lean(),
    Attempt.aggregate<{ _id: Types.ObjectId; n: number; toMark: number }>([{ $match: { workspaceId, quizId: { $in: docs.map((d) => d._id) } } }, { $group: { _id: '$quizId', n: { $sum: 1 }, toMark: { $sum: '$toMark' } } }]),
  ]);
  const [batchOf, subjectOf] = [byId(batches), byId(subjects)];
  return docs.map((d) => ({ id: d.id as string, name: d.name, mode: d.mode, onPhone: !!d.onPhone, portal: inPortal(d), autoResult: !!d.autoResult, state: stateOf(d), batches: d.batchIds.flatMap((b) => (batchOf.has(String(b)) ? [{ id: String(b), name: batchOf.get(String(b))!.name }] : [])), subject: d.subjectId ? { id: String(d.subjectId), name: subjectOf.get(String(d.subjectId))?.name ?? '' } : null, instructions: d.instructions, opensAt: d.opensAt, closesAt: d.closesAt, minutes: d.minutes, shuffle: d.shuffle, show: d.show, questions: d.items.length, maxMarks: maxOf(d.items), publishedAt: d.publishedAt ?? null, resultsAt: d.resultsAt ?? null, by: d.by, taken: done.find((x) => x._id.equals(d._id))?.n ?? 0, toMark: done.find((x) => x._id.equals(d._id))?.toMark ?? 0 }));
}
const itemView = (i: Item) => ({ id: String(i._id), questionId: i.questionId ? String(i.questionId) : null, kind: i.kind, text: i.text, options: i.options, answer: i.answer, number: i.number ?? null, tolerance: i.tolerance, explanation: i.explanation, imageId: i.imageId ? String(i.imageId) : null, marks: i.marks, negative: i.negative, bonus: i.bonus });
const one = async (req: Request, quiz: QuizDoc) => (await views(req, [quiz]))[0];
const full = async (req: Request, quiz: QuizDoc) => ({ quiz: await one(req, quiz), items: quiz.items.map(itemView), papers: await papersOf(quiz), messages: await messagesOn(req) });

quizRouter.get('/', async (req, res) => {
  const { batchId } = parse(z.object({ batchId: idSchema.optional() }), req.query);
  const near = await Batch.distinct('_id', { ...batchScope(req), workspaceId: ws(req), ...(batchId ? { _id: new Types.ObjectId(batchId) } : {}) });
  const docs = await Quiz.find({ workspaceId: ws(req), batchIds: { $in: near } }).sort({ opensAt: -1, _id: -1 }).limit(200);
  res.json({ quizzes: await views(req, docs), messages: await messagesOn(req) });
});
const fields = z.object({
  name: z.string().trim().min(1, 'Enter a name.').max(120),
  mode: z.enum(['online', 'omr']),
  batchIds: z.array(idSchema).min(1, 'Choose at least one batch.').max(50),
  subjectId: idSchema.nullable(),
  instructions: z.string().trim().max(3000),
  opensAt: z.coerce.date(),
  closesAt: z.coerce.date(),
  minutes: z.number().int().min(1, 'Enter the minutes.').max(600),
  shuffle: z.boolean(),
  show: z.enum(['now', 'later']),
  onPhone: z.boolean(),
  autoResult: z.boolean(),
});
async function checkFields(req: Request, f: Partial<z.infer<typeof fields>>, was?: QuizDoc) {
  if (f.batchIds && (await reachable(req, f.batchIds)).filter((b) => b.status === 'active' || was?.batchIds.some((x) => x.equals(b._id))).length !== new Set(f.batchIds).size) throw invalid('batchIds', 'Choose batches from the list.');
  if (f.subjectId && !(await Subject.exists({ _id: f.subjectId, workspaceId: ws(req) }))) throw invalid('subjectId', 'Choose a subject from the list.');
  const [opens, closes] = [f.opensAt ?? was?.opensAt, f.closesAt ?? was?.closesAt];
  if (opens && closes && closes.getTime() - opens.getTime() < 60_000) throw invalid('closesAt', 'The test must close after it opens.');
}
quizRouter.post('/', async (req, res) => {
  const input = parse(fields.extend({ mode: fields.shape.mode.default('online'), subjectId: idSchema.nullable().default(null), instructions: fields.shape.instructions.default(''), shuffle: z.boolean().default(true), show: fields.shape.show.default('later'), onPhone: z.boolean().default(false), autoResult: z.boolean().default(false) }), req.body);
  await checkFields(req, input);
  const quiz = await Quiz.create({ ...input, workspaceId: ws(req), userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json(await full(req, quiz));
});
quizRouter.get('/:quizId', async (req, res) => {
  res.json(await full(req, await load(req)));
});
const LATER = ['name', 'instructions', 'closesAt', 'show', 'autoResult'];
/** After it is published only the words, the closing time and the way of the result change: nobody's running test gets other rules. */
quizRouter.patch('/:quizId', async (req, res) => {
  const input = parse(fields.partial(), req.body);
  const quiz = await load(req, true);
  if (quiz.publishedAt && Object.keys(input).some((k) => !LATER.includes(k))) throw conflict('QUIZ_PUBLISHED', 'The test is published. Only its name, instructions and closing time can change now.');
  if (quiz.resultsAt && input.closesAt) throw conflict('RESULTS_OUT', 'The result is published. Take it back first.');
  await checkFields(req, input, quiz);
  quiz.set(input);
  await quiz.save();
  if (quiz.resultsAt) await syncTests(req.workspace!, quiz);
  changed(req);
  res.json(await full(req, quiz));
});
quizRouter.delete('/:quizId', async (req, res) => {
  const quiz = await load(req, true);
  await deleteQuiz(quiz);
  await audit(req, { workspaceId: ws(req), action: 'education.quiz_deleted', targetType: 'quiz', targetId: quiz.id as string, metadata: { name: quiz.name } });
  changed(req);
  res.status(204).end();
});

const places = z.array(z.number().int().min(0).max(MAX_OPTIONS - 1)).max(MAX_OPTIONS);
const points = { marks: z.number().positive('Enter the marks.').max(1000), negative: z.number().min(0).max(1000) };
const itemSchema = z.union([
  /** From the bank. */
  z.object({ questionId: idSchema, ...points }).strict(),
  /** In the test already. */
  z.object({ id: idSchema, ...points }).strict(),
  /** Only the key, for questions that exist on paper. */
  z.object({ options: z.number().int().min(2).max(MAX_OPTIONS), answer: places.min(1, 'Choose the right option.'), ...points }).strict(),
]);
/** The whole list of questions, in order. */
quizRouter.put('/:quizId/items', async (req, res) => {
  const { items } = parse(z.object({ items: z.array(itemSchema).max(OMR_MAX, `At most ${OMR_MAX} questions.`) }), req.body);
  const quiz = await load(req, true);
  if (quiz.publishedAt) throw conflict('QUIZ_PUBLISHED', 'The test is published. Take it back first, or correct the answer of one question.');
  const bank = byId(await Question.find({ workspaceId: ws(req), archivedAt: null, _id: { $in: items.flatMap((i) => ('questionId' in i ? [i.questionId] : [])) } }).lean());
  const next = items.map((i) => {
    const p = { marks: i.marks, negative: i.negative };
    if ('id' in i) {
      const old = quiz.items.find((x) => String(x._id) === i.id);
      if (!old) throw invalid('items', 'This list is out of date. Reload the page.');
      return { ...itemView(old), _id: old._id, ...p };
    }
    if ('questionId' in i) {
      const q = bank.get(i.questionId);
      if (!q) throw invalid('items', 'One of these questions is not in the bank any more.');
      return { questionId: q._id, kind: q.kind, text: q.text, options: q.options, answer: q.answer, number: q.number, tolerance: q.tolerance, explanation: q.explanation, imageId: q.imageId, ...p };
    }
    if (quiz.mode !== 'omr') throw invalid('items', 'An online test needs the questions, not only the key.');
    if (i.answer.some((a) => a >= i.options)) throw invalid('items', 'Choose the right option.');
    return { kind: i.answer.length > 1 ? 'multiple' : 'single', text: '', options: [...LETTERS].slice(0, i.options), answer: i.answer, ...p };
  });
  quiz.set('items', next.map((i) => (i.kind === 'written' ? { ...i, negative: 0 } : i)));
  await quiz.save();
  changed(req);
  res.json(await full(req, quiz));
});
/** A wrong key or a wrong question, also after the test: the marks are worked out again for everybody. */
quizRouter.patch('/:quizId/items/:itemId', async (req, res) => {
  const input = parse(z.object({ answer: places.min(1, 'Choose the right option.').optional(), number: z.number().finite().optional(), tolerance: z.number().min(0).optional(), bonus: z.boolean().optional() }), req.body);
  const quiz = await load(req, true);
  const item = quiz.items.find((i) => String(i._id) === req.params.itemId);
  if (!item) throw notFound('Question not found.');
  if (input.answer && item.kind === 'number') throw invalid('answer', 'This question has a number as answer.');
  if (input.answer && item.kind === 'written') throw invalid('answer', 'You give the marks for this answer yourself.');
  if (input.answer?.some((a) => a >= item.options.length)) throw invalid('answer', 'Choose the right option.');
  if (input.answer) {
    item.answer = [...new Set(input.answer)].sort();
    if (item.answer.length > 1) item.kind = 'multiple';
  }
  if (input.number !== undefined && item.kind === 'number') item.number = input.number;
  if (input.tolerance !== undefined) item.tolerance = input.tolerance;
  if (input.bonus !== undefined) item.bonus = input.bonus;
  await quiz.save();
  await rescore(quiz);
  if (quiz.resultsAt) await syncTests(req.workspace!, quiz);
  if (quiz.publishedAt) await audit(req, { workspaceId: ws(req), action: 'education.quiz_key_changed', targetType: 'quiz', targetId: quiz.id as string, metadata: { name: quiz.name, question: quiz.items.indexOf(item) + 1 } });
  changed(req);
  res.json(await full(req, quiz));
});

quizRouter.post('/:quizId/publish', async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const quiz = await load(req, true);
  if (!quiz.items.length) throw conflict('QUIZ_EMPTY', 'Add questions first.');
  if (inPortal(quiz)) {
    if (!instituteOf(req.workspace!).portal) throw conflict('PORTAL_CLOSED', 'Students take the test in the parent portal, and it is switched off. Switch it on under Settings > Institute.');
    if (quiz.closesAt.getTime() <= Date.now()) throw conflict('QUIZ_OVER', 'The closing time is over. Choose a later one.');
  }
  if (quiz.mode === 'omr') {
    const n = quiz.items.findIndex((i) => i.kind === 'number' || i.kind === 'written');
    if (n >= 0) throw conflict('NUMBER_QUESTION', `Question ${n + 1} is answered with ${quiz.items[n]!.kind === 'number' ? 'a number' : 'text'}. An OMR sheet can only hold options.`);
  }
  quiz.publishedAt ??= new Date();
  await quiz.save();
  changed(req);
  res.json({ ...(await full(req, quiz)), told: tell && inPortal(quiz) ? await tellQuiz(req.workspace!, quiz) : null });
});

// ---- The question paper as a file ----

const MAX_PAPERS = 10;
/** Students see it next to the questions or the circles. */
quizRouter.post('/:quizId/paper', express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
  const quiz = await load(req, true);
  if ((await papersOf(quiz)).length >= MAX_PAPERS) throw conflict('TOO_MANY_FILES', `At most ${MAX_PAPERS} files.`);
  const mimeType = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  await storePrivateFile({ workspaceId: ws(req), userId: req.user!._id, scope: 'academic', ownerId: quiz._id, label: PAPER, name: uploadFileName(req.headers['x-file-name'], mimeType), mimeType, data: req.body });
  changed(req);
  res.status(201).json({ papers: await papersOf(quiz) });
});
quizRouter.get('/:quizId/paper/:fileId', async (req, res) => {
  const quiz = await load(req);
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: ws(req), ownerId: quiz._id, scope: 'academic' });
  if (!file) throw notFound('File not found.');
  sendPrivateFile(res, file);
});
quizRouter.delete('/:quizId/paper/:fileId', async (req, res) => {
  const quiz = await load(req, true);
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: ws(req), ownerId: quiz._id, scope: 'academic' });
  if (!file) throw notFound('File not found.');
  await deletePrivateFile(file);
  changed(req);
  res.status(204).end();
});
quizRouter.post('/:quizId/unpublish', async (req, res) => {
  const quiz = await load(req, true);
  if (await Attempt.exists({ workspaceId: ws(req), quizId: quiz._id })) throw conflict('QUIZ_TAKEN', 'Students have taken this test already.');
  quiz.publishedAt = null;
  await quiz.save();
  changed(req);
  res.json(await full(req, quiz));
});

// ---- Results ----

/** Only the students of the batches this person may see. Places are of the whole test. */
async function mine(req: Request, quiz: QuizDoc) {
  const near = new Set((await reachable(req, quiz.batchIds)).map((b) => String(b._id)));
  return (await rowsOf(quiz)).filter((r) => near.has(r.batchId));
}
const finished = async (req: Request, quiz: QuizDoc) => new Map((await Attempt.find({ workspaceId: ws(req), quizId: quiz._id, submittedAt: { $ne: null } }).select('studentId answers given').lean()).map((a) => [String(a.studentId), { answers: a.answers as Answers, given: (a.given ?? {}) as Givens }]));
quizRouter.get('/:quizId/results', async (req, res) => {
  const quiz = await load(req);
  const rows = await mine(req, quiz);
  const tried = [...(await finished(req, quiz)).values()];
  const scores = rows.flatMap((r) => (r.score === null ? [] : [r.score]));
  res.json({
    quiz: await one(req, quiz),
    rows,
    average: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
    best: scores.length ? Math.max(...scores) : null,
    items: quiz.items.map((i) => {
      const all = tried.map((a) => judge(i, a.answers[String(i._id)], a.given[String(i._id)]));
      const n = (s: string) => all.filter((x) => x === s).length;
      return { ...itemView(i), right: n('right'), wrong: n('wrong'), blank: n('blank'), part: n('part'), open: n('open'), chosen: i.options.map((_, o) => tried.filter((a) => a.answers[String(i._id)]?.c?.includes(o)).length) };
    }),
  });
});
const lettersOf = (c: number[] | undefined) => (c ?? []).map((x) => LETTERS[x]).join('');
quizRouter.get('/:quizId/results.xlsx', async (req, res) => {
  const quiz = await load(req);
  const rows = await mine(req, quiz);
  const tried = await finished(req, quiz);
  const max = maxOf(quiz.items);
  const head = ['Rank', 'No.', 'Student', 'Batch', 'Rank in batch', 'Marks', 'Out of', 'Right', 'Wrong', 'Blank', ...quiz.items.map((_, n) => `Q${n + 1}`)];
  const key = ['', '', 'Right answers', '', '', '', '', '', '', '', ...quiz.items.map((i) => (i.kind === 'number' ? (i.number ?? '') : i.kind === 'written' ? `Written, ${i.marks}` : lettersOf(i.answer)))];
  const body = rows.map((r) => {
    const { answers: a = {}, given = {} } = tried.get(r.studentId) ?? {};
    return [r.rank ?? '', r.number, r.name, r.batch, r.batchRank ?? '', r.state === 'done' ? r.score : r.state === 'running' ? 'Writing' : 'Absent', max, ...(r.state === 'done' ? [r.correct, r.wrong, r.blank] : ['', '', '']), ...quiz.items.map((i) => (i.kind === 'number' ? (a[String(i._id)]?.n ?? '') : i.kind === 'written' ? (given[String(i._id)]?.m ?? (judge(i, a[String(i._id)]) === 'open' ? 'Not marked' : '')) : lettersOf(a[String(i._id)]?.c)))];
  });
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="test-result.xlsx"' }).send(writeXlsx([{ name: 'Result', rows: [head, key, ...body] }]));
});
async function loadAttempt(req: Request, quiz: QuizDoc) {
  const a = await Attempt.findOne({ workspaceId: ws(req), quizId: quiz._id, studentId: objectId(req.params.studentId, 'Student') });
  if (!a || !(await reachable(req, [a.batchId])).length) throw notFound('This student has not taken the test.');
  return a;
}
quizRouter.get('/:quizId/students/:studentId', async (req, res) => {
  const quiz = await load(req);
  await closeLate(quiz);
  const a = await loadAttempt(req, quiz);
  const s = await Student.findOne({ _id: a.studentId, workspaceId: ws(req) }).select('name number').lean();
  const given = (a.given ?? {}) as Givens;
  res.json({ student: { id: String(a.studentId), name: s?.name ?? '', number: s?.number ?? 0 }, score: a.score ?? null, maxMarks: maxOf(quiz.items), via: a.via, toMark: a.toMark, items: quiz.items.map((i) => ({ ...reviewed(i, (a.answers as Answers)[String(i._id)], given[String(i._id)]), marked: String(i._id) in given })) });
});
/** A photo or PDF the student handed in as an answer. */
quizRouter.get('/:quizId/students/:studentId/files/:fileId', async (req, res) => {
  const a = await loadAttempt(req, await load(req));
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: ws(req), ownerId: a._id, scope: 'homework' });
  if (!file) throw notFound('File not found.');
  sendPrivateFile(res, file);
});
/** Marks for written answers. Null takes them back. */
quizRouter.put('/:quizId/students/:studentId/marks', async (req, res) => {
  const { marks } = parse(z.object({ marks: z.record(idSchema, z.object({ marks: z.number().min(0).nullable(), note: z.string().trim().max(1000).default('') })) }), req.body);
  const quiz = await load(req);
  await closeLate(quiz);
  const a = await loadAttempt(req, quiz);
  if (!a.submittedAt) throw conflict('QUIZ_RUNNING', 'Somebody is still writing. Wait until their time is over.');
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [id, m] of Object.entries(marks)) {
    const item = quiz.items.find((i) => String(i._id) === id);
    if (item?.kind !== 'written') throw invalid('marks', 'Only written answers get marks here.');
    if (m.marks !== null && m.marks > item.marks) throw invalid('marks', `Question ${quiz.items.indexOf(item) + 1} has at most ${item.marks} marks.`);
    if (m.marks === null) {
      if (quiz.resultsAt) throw conflict('RESULTS_OUT', 'The result is published. Take it back first.');
      unset[`given.${id}`] = 1;
    } else set[`given.${id}`] = { m: m.marks, note: m.note };
  }
  await Attempt.updateOne({ _id: a._id, workspaceId: ws(req) }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  await rescore(quiz, a.studentId);
  if (quiz.resultsAt) await syncTests(req.workspace!, quiz);
  changed(req);
  const now = await loadAttempt(req, quiz);
  res.json({ score: now.score ?? null, toMark: now.toMark });
});
/** Lets a student take it again, for example after the phone died. */
quizRouter.delete('/:quizId/students/:studentId', async (req, res) => {
  const quiz = await load(req, true);
  const a = await loadAttempt(req, quiz);
  if (quiz.resultsAt) throw conflict('RESULTS_OUT', 'The result is published. Take it back first.');
  await dropFiles(ws(req), [a._id]);
  await Attempt.deleteOne({ _id: a._id, workspaceId: ws(req) });
  await audit(req, { workspaceId: ws(req), action: 'education.quiz_attempt_deleted', targetType: 'quiz', targetId: quiz.id as string, metadata: { studentId: String(a.studentId), score: a.score ?? null } });
  changed(req);
  res.status(204).end();
});
/** Ranks and answers are shown, and the marks stand with the class tests. `tell` sends them to the parents. */
quizRouter.post('/:quizId/results/publish', async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const quiz = await load(req, true);
  const rows = await rowsOf(quiz);
  if (!rows.some((r) => r.state === 'done')) throw conflict('NO_RESULTS', 'Nobody has finished this test yet.');
  // Answers shown while others still write would give them away.
  if (inPortal(quiz) && quiz.closesAt.getTime() > Date.now()) throw conflict('QUIZ_RUNNING', 'The test is still open. Close it first.');
  if (rows.some((r) => r.state === 'running')) throw conflict('QUIZ_RUNNING', 'Somebody is still writing. Wait until their time is over.');
  const open = rows.reduce((n, r) => n + r.toMark, 0);
  if (open) throw conflict('NOT_MARKED', open === 1 ? 'One written answer has no marks yet.' : `${open} written answers have no marks yet.`);
  quiz.resultsAt ??= new Date();
  await quiz.save();
  await syncTests(req.workspace!, quiz);
  const told = tell ? await tellMarks(req.workspace!, quiz) : null;
  changed(req);
  res.json({ quiz: await one(req, quiz), told });
});
quizRouter.post('/:quizId/results/hide', async (req, res) => {
  const quiz = await load(req, true);
  quiz.resultsAt = null;
  // Taken back by a person: it must not come out again by itself.
  quiz.autoResult = false;
  await quiz.save();
  await Test.deleteMany({ workspaceId: ws(req), quizId: quiz._id });
  changed(req);
  res.json({ quiz: await one(req, quiz) });
});

// ---- OMR sheets ----

const layoutOf = (quiz: QuizDoc) => {
  if (quiz.mode !== 'omr' || !quiz.publishedAt) throw conflict('NO_SHEET', 'Publish the OMR test first. Its questions cannot change after the sheets are printed.');
  return omrLayout(quiz.id as string, quiz.items.map((i) => ({ id: String(i._id), multiple: i.kind === 'multiple', options: i.options.length })));
};
async function roll(req: Request, quiz: QuizDoc) {
  const near = new Map((await reachable(req, quiz.batchIds)).map((b) => [String(b._id), b.name]));
  const batchOf = new Map([...(await peopleOf(quiz))].filter(([, b]) => near.has(String(b))));
  const students = await Student.find({ workspaceId: ws(req), _id: { $in: [...batchOf.keys()] } }).select('name number').lean();
  return students
    .map((s) => {
      const batchId = batchOf.get(String(s._id))!;
      return { id: String(s._id), name: s.name, number: s.number, batchId, batch: near.get(String(batchId)) ?? '' };
    })
    .sort((a, b) => a.batch.localeCompare(b.batch) || a.name.localeCompare(b.name));
}
quizRouter.get('/:quizId/omr', async (req, res) => {
  const quiz = await load(req);
  const layout = layoutOf(quiz);
  const done = new Set((await Attempt.distinct('studentId', { workspaceId: ws(req), quizId: quiz._id })).map(String));
  res.json({ layout, students: (await roll(req, quiz)).map(({ id, name, number, batch }) => ({ id, name, number, batch, done: done.has(id) })) });
});
/** One sheet for each student with the name and number filled in, or `blank` empty ones. */
quizRouter.get('/:quizId/omr.pdf', async (req, res) => {
  const { blank } = parse(z.object({ blank: z.coerce.number().int().min(1).max(200).optional() }), req.query);
  const quiz = await load(req);
  const layout = layoutOf(quiz);
  const people = blank ? Array.from({ length: blank }, () => null) : await roll(req, quiz);
  if (!people.length) throw conflict('NO_STUDENTS', 'There are no students in these batches. Print empty sheets instead.');
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="omr-sheets.pdf"', 'Cache-Control': 'private, no-store' }).send(omrPdf(req.workspace!.name, quiz, layout, people));
});
/** What the camera read and a person checked. The photo itself never comes here. */
quizRouter.post('/:quizId/omr', async (req, res) => {
  const { studentId, answers, replace } = parse(z.object({ studentId: idSchema, answers: z.record(idSchema, places), replace: z.boolean().default(false) }), req.body);
  const quiz = await load(req);
  layoutOf(quiz);
  if (quiz.resultsAt) throw conflict('RESULTS_OUT', 'The result is published. Take it back first.');
  const person = (await roll(req, quiz)).find((s) => s.id === studentId);
  if (!person) throw invalid('studentId', 'This student is not in the batches of this test.');
  const clean: Answers = {};
  for (const i of quiz.items) {
    const c = [...new Set(answers[String(i._id)] ?? [])].filter((x) => x < i.options.length).sort();
    if (c.length) clean[String(i._id)] = { c };
  }
  const where = { workspaceId: ws(req), quizId: quiz._id, studentId: new Types.ObjectId(studentId) };
  if (!replace && (await Attempt.exists(where))) throw conflict('SHEET_EXISTS', `A sheet of ${person.name} is saved already.`);
  const now = new Date();
  const a = (await Attempt.findOneAndUpdate(where, { $set: { batchId: person.batchId, via: 'omr', answers: clean, given: {}, startedAt: now, endsAt: now, submittedAt: now, ...scoreOf(quiz.items, clean) } }, { upsert: true, new: true }))!;
  changed(req);
  res.status(201).json({ student: { id: person.id, name: person.name }, score: a.score, maxMarks: maxOf(quiz.items), correct: a.correct, wrong: a.wrong, blank: a.blank });
});
