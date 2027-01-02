import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { XLSX_TYPE, writeXlsx } from '../../lib/sheet.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Subject } from '../academics/academics.model.js';
import { audit } from '../audit/audit.service.js';
import { changed, escapeRe, idSchema, invalid } from '../education/access.js';
import { PrivateFile } from '../panel/panel.model.js';
import { deletePrivateFile, sendPrivateFile, storePrivateFile } from '../panel/privateFile.service.js';
import { OMR_MAX } from './omr.js';
import { MAX_OPTIONS, questionProblem, readQuestions } from './questionFile.js';
import { LEVELS, QUESTION_KINDS, Question, Quiz, type QuestionDoc } from './quiz.model.js';

/** The question bank of the institute. Every teacher uses the same one. */
export const questionRouter = Router({ mergeParams: true });
questionRouter.use(requirePermission('attendance:mark'));

const ws = (req: Request) => req.workspace!._id;
async function views(req: Request, docs: QuestionDoc[]) {
  const names = new Map((await Subject.find({ workspaceId: ws(req), _id: { $in: docs.map((d) => d.subjectId).filter(Boolean) } }).select('name').lean()).map((s) => [String(s._id), s.name]));
  return docs.map((q) => ({ id: q.id as string, kind: q.kind, text: q.text, options: q.options, answer: q.answer, number: q.number ?? null, tolerance: q.tolerance, explanation: q.explanation, imageId: q.imageId ? String(q.imageId) : null, subject: q.subjectId ? { id: String(q.subjectId), name: names.get(String(q.subjectId)) ?? '' } : null, chapter: q.chapter, level: q.level, by: q.by }));
}

const filterSchema = z.object({ q: z.string().trim().max(100).optional(), subjectId: idSchema.optional(), chapter: z.string().trim().max(120).optional(), level: z.enum(LEVELS).optional(), kind: z.enum(QUESTION_KINDS).optional(), /** Only what an OMR sheet can hold. */ options: z.literal('1').optional() });
const filterOf = (req: Request, f: z.infer<typeof filterSchema>) => ({ workspaceId: ws(req), archivedAt: null, ...(f.q ? { text: new RegExp(escapeRe(f.q), 'i') } : {}), ...(f.subjectId ? { subjectId: new Types.ObjectId(f.subjectId) } : {}), ...(f.chapter ? { chapter: f.chapter } : {}), ...(f.level ? { level: f.level } : {}), ...(f.kind ? { kind: f.kind } : f.options ? { kind: { $nin: ['number' as const, 'written' as const] } } : {}) });
const PAGE = 50;
questionRouter.get('/', async (req, res) => {
  const { page, ...f } = parse(filterSchema.extend({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  const where = filterOf(req, f);
  const [docs, total, chapters] = await Promise.all([
    Question.find(where).sort({ _id: -1 }).skip((page - 1) * PAGE).limit(PAGE),
    Question.countDocuments(where),
    Question.distinct('chapter', { workspaceId: ws(req), archivedAt: null, ...(f.subjectId ? { subjectId: f.subjectId } : {}) }),
  ]);
  res.json({ questions: await views(req, docs), total, page, pages: Math.max(1, Math.ceil(total / PAGE)), chapters: (chapters as string[]).filter(Boolean).sort() });
});
/** Some by chance, for a test. */
questionRouter.post('/pick', async (req, res) => {
  const { count, not, ...f } = parse(filterSchema.extend({ count: z.number().int().min(1, 'How many?').max(OMR_MAX), not: z.array(idSchema).max(1000).default([]) }), req.body);
  const found = await Question.aggregate<{ _id: Types.ObjectId }>([{ $match: { ...filterOf(req, f), _id: { $nin: not.map((i) => new Types.ObjectId(i)) } } }, { $sample: { size: count } }, { $project: { _id: 1 } }]);
  res.json({ questions: await views(req, await Question.find({ workspaceId: ws(req), _id: { $in: found.map((x) => x._id) } })) });
});

const questionSchema = z.object({
  kind: z.enum(QUESTION_KINDS).default('single'),
  text: z.string().trim().max(5000).default(''),
  options: z.array(z.string().trim().max(1000)).max(MAX_OPTIONS).default([]),
  answer: z.array(z.number().int().min(0).max(MAX_OPTIONS - 1)).max(MAX_OPTIONS).default([]),
  number: z.number().finite().nullable().default(null),
  tolerance: z.number().min(0).default(0),
  explanation: z.string().trim().max(5000).default(''),
  subjectId: idSchema.nullable().default(null),
  chapter: z.string().trim().max(120).default(''),
  level: z.enum(LEVELS).default('medium'),
});
async function readQuestion(req: Request) {
  const input = parse(questionSchema, req.body);
  const q = input.kind === 'written' ? { ...input, options: [], answer: [], number: null, tolerance: 0 } : input.kind === 'number' ? { ...input, options: [], answer: [] } : { ...input, number: null, tolerance: 0, answer: [...new Set(input.answer)].sort() };
  const problem = questionProblem(q);
  if (problem) throw invalid(problem.field, problem.message);
  if (q.subjectId && !(await Subject.exists({ _id: q.subjectId, workspaceId: ws(req) }))) throw invalid('subjectId', 'Choose a subject from the list.');
  return q;
}
const answer = async (req: Request, q: QuestionDoc) => ({ question: (await views(req, [q]))[0] });
questionRouter.post('/', async (req, res) => {
  const q = await Question.create({ ...(await readQuestion(req)), workspaceId: ws(req), userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json(await answer(req, q));
});

/** A file with a heading row, or typed questions in Word. With `check` nothing is saved. */
questionRouter.post('/import', express.raw({ type: () => true, limit: '11mb' }), async (req, res) => {
  const { subjectId, chapter, check } = parse(z.object({ subjectId: idSchema.optional(), chapter: z.string().trim().max(120).optional(), check: z.literal('1').optional() }), req.query);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('INVALID_FILE', 'Choose a file.');
  const { questions, problems } = readQuestions(req.body, uploadFileName(req.headers['x-file-name'], 'upload'));
  const workspaceId = ws(req);
  const subjects = await Subject.find({ workspaceId }).select('name').lean();
  const subjectOf = (name: string) => subjects.find((s) => s.name.toLowerCase() === name.toLowerCase())?._id ?? null;
  if (subjectId && !subjects.some((s) => String(s._id) === subjectId)) throw invalid('subjectId', 'Choose a subject from the list.');
  // The same words are added once, also when a file is uploaded twice.
  const known = new Set((await Question.find({ workspaceId, archivedAt: null, text: { $in: questions.map((q) => q.text) } }).select('text').lean()).map((q) => q.text));
  const fresh = questions.filter((q) => !known.has(q.text) && known.add(q.text));
  const unknown = [...new Set(fresh.filter((q) => q.subject && !subjectOf(q.subject)).map((q) => q.subject))];
  if (!check && fresh.length) {
    await Question.insertMany(fresh.map(({ at: _, subject, ...q }) => ({ ...q, chapter: q.chapter || (chapter ?? ''), subjectId: subjectOf(subject) ?? subjectId ?? null, workspaceId, userId: req.user!._id, by: req.user!.name })));
    await audit(req, { workspaceId, action: 'education.questions_imported', targetType: 'question', metadata: { count: fresh.length } });
    changed(req);
  }
  res.status(check ? 200 : 201).json({ added: fresh.length, same: questions.length - fresh.length, problems: problems.slice(0, 200), unknownSubjects: unknown.slice(0, 20), preview: fresh.slice(0, 5).map((q) => ({ text: q.text, options: q.options, answer: q.answer, number: q.number })) });
});
const SAMPLE = [
  ['Question', 'A', 'B', 'C', 'D', 'Answer', 'Subject', 'Chapter', 'Level', 'Explanation'],
  ['Which of these is a vector?', 'Mass', 'Speed', 'Force', 'Time', 'C', 'Physics', 'Vectors', 'easy', 'Force has a direction.'],
  ['Which of these are units of energy?', 'Joule', 'Watt', 'Calorie', 'Newton', 'A, C', 'Physics', 'Work and energy', 'medium', ''],
  ['A body moves 20 m in 4 s. What is its speed in m/s?', '', '', '', '', '5', 'Physics', 'Motion', 'easy', 'No options: the student types a number.'],
];
questionRouter.get('/sample.xlsx', (_req, res) => {
  const file = writeXlsx([{ name: 'Questions', widths: [50, 16, 16, 16, 16, 10, 16, 18, 10, 40], rows: SAMPLE }]);
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': 'attachment; filename="questions-sample.xlsx"' }).send(file);
});
questionRouter.get('/image/:fileId', async (req, res) => {
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: ws(req), scope: 'academic', label: 'question' });
  if (!file) throw notFound('File not found.');
  sendPrivateFile(res, file);
});

async function load(req: Request) {
  const q = await Question.findOne({ _id: objectId(req.params.questionId, 'Question'), workspaceId: ws(req), archivedAt: null });
  if (!q) throw notFound('Question not found.');
  return q;
}
questionRouter.put('/:questionId', async (req, res) => {
  const q = await load(req);
  q.set(await readQuestion(req));
  await q.save();
  changed(req);
  res.json(await answer(req, q));
});
questionRouter.delete('/:questionId', async (req, res) => {
  const q = await load(req);
  q.archivedAt = new Date();
  await q.save();
  changed(req);
  res.status(204).end();
});
/** The old picture goes, unless a test still shows it. */
async function dropImage(req: Request, q: QuestionDoc) {
  if (!q.imageId || (await Quiz.exists({ workspaceId: ws(req), 'items.imageId': q.imageId }))) return;
  const file = await PrivateFile.findOne({ _id: q.imageId, workspaceId: ws(req) });
  if (file) await deletePrivateFile(file);
}
questionRouter.post('/:questionId/image', express.raw({ type: ['image/jpeg', 'image/png'], limit: '11mb' }), async (req, res) => {
  const q = await load(req);
  const mimeType = (req.headers['content-type'] ?? '').split(';')[0]!;
  if (!mimeType.startsWith('image/')) throw badRequest('INVALID_FILE', 'Choose a JPG or PNG picture.');
  const file = await storePrivateFile({ workspaceId: ws(req), userId: req.user!._id, scope: 'academic', ownerId: q._id, label: 'question', name: uploadFileName(req.headers['x-file-name'], mimeType), mimeType, data: req.body });
  await dropImage(req, q);
  q.imageId = file._id;
  await q.save();
  changed(req);
  res.status(201).json(await answer(req, q));
});
questionRouter.delete('/:questionId/image', async (req, res) => {
  const q = await load(req);
  await dropImage(req, q);
  q.imageId = null;
  await q.save();
  changed(req);
  res.json(await answer(req, q));
});
