import express, { type Request, type Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { limit } from '../../lib/ipLimit.js';
import { objectId, parse } from '../../lib/validate.js';
import { publish } from '../../realtime/bus.js';
import { Subject } from '../academics/academics.model.js';
import { batchesOf } from '../academics/timetable.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, sendPrivateFile, storePrivateFile } from '../panel/privateFile.service.js';
import { Attempt, Quiz, type AttemptDoc, type QuizDoc } from './quiz.model.js';
import { asked, closeLate, inPortal, maxOf, orderFor, papersOf, reviewed, rowsOf, running, scoreOf, visible, type AnswerFile, type Answers, type Givens } from './quiz.service.js';

interface Person {
  workspaceId: Types.ObjectId;
  student: { _id: Types.ObjectId };
}
const answerSchema = z.object({ c: z.array(z.number().int().min(0).max(5)).max(6).optional(), n: z.number().finite().nullable().optional(), t: z.string().max(20_000).optional() });
/** Photos or PDFs for one written answer. */
const MAX_FILES = 5;

/** Tests in the family's portal, under `one` (the path of a student). `child` checks who is asking. */
export function quizPortal(router: Router, one: string, child: (req: Request) => Promise<Person>): void {
  /** A whole class may sit behind one address, so the limit is for each student. */
  const calm = (req: Request) => limit(req, `portal-quiz:${String(req.params.studentId)}`, 900);
  /** Tests of the student's batches, and those taken in a batch before. */
  const mine = async (p: Person) => {
    const [batches, taken] = await Promise.all([batchesOf(p.workspaceId, p.student._id), Attempt.distinct('quizId', { workspaceId: p.workspaceId, studentId: p.student._id })]);
    return { workspaceId: p.workspaceId, $or: [{ batchIds: { $in: batches.map((b) => b._id) } }, { _id: { $in: taken } }], publishedAt: { $ne: null } };
  };
  async function open(req: Request) {
    const p = await child(req);
    const quiz = await Quiz.findOne({ ...(await mine(p)), workspaceId: p.workspaceId, _id: objectId(req.params.quizId, 'Test') });
    if (!quiz) throw notFound('Test not found.');
    await closeLate(quiz, p.student._id);
    return { ...p, quiz, attempt: await Attempt.findOne({ workspaceId: p.workspaceId, quizId: quiz._id, studentId: p.student._id }) };
  }
  const paper = async (quiz: QuizDoc, a: AttemptDoc) => ({ now: new Date(), endsAt: a.endsAt, name: quiz.name, mode: quiz.mode, papers: await papersOf(quiz), answers: a.answers as Answers, questions: orderFor(quiz, String(a.studentId)).map(asked) });

  router.get(`${one}/quizzes`, async (req, res) => {
    const p = await child(req);
    const { workspaceId } = p;
    const docs = await Quiz.find({ ...(await mine(p)), workspaceId, opensAt: { $gte: new Date(Date.now() - 365 * 86_400_000) } }).sort({ opensAt: -1 }).limit(100);
    for (const q of docs) await closeLate(q, p.student._id);
    const [attempts, subjects] = await Promise.all([Attempt.find({ workspaceId, studentId: p.student._id, quizId: { $in: docs.map((d) => d._id) } }).select('-answers -given'), Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId).filter(Boolean) } }).select('name').lean()]);
    const now = Date.now();
    res.json({
      now: new Date(),
      quizzes: docs.flatMap((q) => {
        const a = attempts.find((x) => x.quizId.equals(q._id));
        const see = visible(q, now);
        // A paper test is of interest once there is a result.
        if (!inPortal(q) && !(a && see.score)) return [];
        const marked = !a?.toMark;
        const state = a ? (running(a, now) ? 'running' : 'done') : now < q.opensAt.getTime() ? 'planned' : now < q.closesAt.getTime() ? 'open' : 'missed';
        return [{ id: q.id as string, name: q.name, mode: q.mode, subject: subjects.find((s) => q.subjectId?.equals(s._id))?.name ?? '', instructions: q.instructions, opensAt: q.opensAt, closesAt: q.closesAt, minutes: q.minutes, questions: q.items.length, maxMarks: maxOf(q.items), negative: q.items.some((i) => i.negative > 0), state, written: q.items.some((i) => i.kind === 'written'), score: state === 'done' && see.score && marked ? (a?.score ?? null) : null, answers: state === 'done' && see.answers && marked }];
      }),
    });
  });

  /** Starts the clock, or goes on with the test that runs. */
  router.post(`${one}/quizzes/:quizId/start`, async (req, res) => {
    calm(req);
    const { workspaceId, student, quiz, attempt } = await open(req);
    if (attempt) {
      if (!running(attempt)) throw conflict('QUIZ_DONE', 'This test was handed in already.');
      res.json(await paper(quiz, attempt));
      return;
    }
    const now = Date.now();
    if (!inPortal(quiz)) throw notFound('Test not found.');
    if (now < quiz.opensAt.getTime()) throw conflict('QUIZ_NOT_OPEN', 'This test has not started yet.');
    if (now >= quiz.closesAt.getTime()) throw conflict('QUIZ_CLOSED', 'This test is over.');
    const batches = await batchesOf(workspaceId, student._id);
    const batchId = quiz.batchIds.find((b) => batches.some((x) => x._id.equals(b)))!;
    const where = { workspaceId, quizId: quiz._id, studentId: student._id };
    const set = { batchId, startedAt: new Date(now), endsAt: new Date(Math.min(now + quiz.minutes * 60_000, quiz.closesAt.getTime())), answers: {} };
    const write = () => Attempt.findOneAndUpdate(where, { $setOnInsert: set }, { upsert: true, new: true });
    const a = (await write().catch((err: { code?: number }) => {
      // Two taps at once: the other one made it.
      if (err.code === 11000) return write();
      throw err;
    }))!;
    publish(String(workspaceId), { type: 'panel.changed' });
    res.status(201).json(await paper(quiz, a));
  });

  const bodySchema = z.object({ answers: z.record(z.string().regex(/^[a-f0-9]{24}$/), answerSchema).default({}), left: z.number().int().min(0).max(1000).default(0) });
  /** Saves what changed. Only the questions that are sent: a second phone does not wipe the first one's answers. */
  async function save(req: Request) {
    const { answers, left } = parse(bodySchema, req.body);
    const o = await open(req);
    if (!o.attempt) throw conflict('QUIZ_NOT_OPEN', 'This test has not started yet.');
    if (!running(o.attempt)) throw conflict('QUIZ_DONE', 'The time is over. Your answers were handed in.');
    const set: Record<string, unknown> = {};
    for (const i of o.quiz.items) {
      const a = answers[String(i._id)];
      if (!a) continue;
      if (i.kind === 'written') {
        // Files have their own way in, so a text never wipes them.
        if (a.t !== undefined) set[`answers.${String(i._id)}.t`] = a.t;
        continue;
      }
      const c = [...new Set(a.c ?? [])].filter((x) => x < i.options.length).sort();
      set[`answers.${String(i._id)}`] = i.kind === 'number' ? { n: a.n ?? null } : { c: i.kind === 'single' ? c.slice(0, 1) : c };
    }
    const where = { _id: o.attempt._id, workspaceId: o.workspaceId, submittedAt: null };
    const a = await Attempt.findOneAndUpdate(where, { ...(Object.keys(set).length ? { $set: set } : {}), $inc: { left } }, { new: true });
    if (!a) throw conflict('QUIZ_DONE', 'This test was handed in already.');
    return { ...o, attempt: a };
  }
  router.put(`${one}/quizzes/:quizId/answers`, async (req, res) => {
    calm(req);
    const { attempt } = await save(req);
    res.json({ now: new Date(), endsAt: attempt.endsAt });
  });
  router.post(`${one}/quizzes/:quizId/submit`, async (req, res) => {
    calm(req);
    const { workspaceId, quiz, attempt } = await save(req);
    const score = scoreOf(quiz.items, attempt.answers as Answers, (attempt.given ?? {}) as Givens);
    await Attempt.updateOne({ _id: attempt._id, workspaceId, submittedAt: null }, { $set: { submittedAt: new Date(), ...score } });
    publish(String(workspaceId), { type: 'panel.changed' });
    res.json({ done: true, score: visible(quiz).score && !score.toMark ? score.score : null, maxMarks: maxOf(quiz.items) });
  });

  /** Photos or a PDF of a written answer, while the clock runs. */
  async function writing(req: Request) {
    const o = await open(req);
    const item = o.quiz.items.find((i) => String(i._id) === req.params.itemId && i.kind === 'written');
    if (!item) throw notFound('Question not found.');
    if (!o.attempt) throw conflict('QUIZ_NOT_OPEN', 'This test has not started yet.');
    if (!running(o.attempt)) throw conflict('QUIZ_DONE', 'The time is over. Your answers were handed in.');
    return { ...o, attempt: o.attempt, at: `answers.${String(item._id)}.f`, where: { _id: o.attempt._id, workspaceId: o.workspaceId, submittedAt: null } };
  }
  router.post(`${one}/quizzes/:quizId/items/:itemId/files`, express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
    calm(req);
    const { workspaceId, attempt, at, where } = await writing(req);
    const mimeType = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
    const file = await storePrivateFile({ workspaceId, userId: null, scope: 'homework', ownerId: attempt._id, label: String(req.params.itemId), name: uploadFileName(req.headers['x-file-name'], 'answer'), mimeType, data: req.body });
    const entry: AnswerFile = { id: file.id as string, name: file.name, type: file.mimeType };
    // Counted in the same step, so two uploads at once cannot pass the limit.
    const r = await Attempt.updateOne({ ...where, [`${at}.${MAX_FILES - 1}`]: { $exists: false } }, { $push: { [at]: entry } });
    if (!r.modifiedCount) {
      await deletePrivateFile(file);
      if (await Attempt.exists(where)) throw conflict('TOO_MANY_FILES', `At most ${MAX_FILES} files.`);
      throw conflict('QUIZ_DONE', 'This test was handed in already.');
    }
    res.status(201).json({ file: entry });
  });
  router.delete(`${one}/quizzes/:quizId/items/:itemId/files/:fileId`, async (req, res) => {
    calm(req);
    const { workspaceId, attempt, at, where } = await writing(req);
    const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId, ownerId: attempt._id, scope: 'homework', label: String(req.params.itemId) });
    if (!file) throw notFound('File not found.');
    const r = await Attempt.updateOne(where, { $pull: { [at]: { id: file.id as string } } });
    if (!r.modifiedCount) throw conflict('QUIZ_DONE', 'This test was handed in already.');
    await deletePrivateFile(file);
    res.status(204).end();
  });
  /** The question paper, or a file of the own answer: only for those who started the test. */
  router.get(`${one}/quizzes/:quizId/files/:fileId`, async (req, res) => {
    const { workspaceId, quiz, attempt } = await open(req);
    const file = attempt ? await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId, $or: [{ ownerId: quiz._id, scope: 'academic' }, { ownerId: attempt._id, scope: 'homework' }] }) : null;
    if (!file) throw notFound('File not found.');
    sendPrivateFile(res, file);
  });
  /** The marks, and the right answers as soon as they may be seen. */
  router.get(`${one}/quizzes/:quizId/result`, async (req, res) => {
    const { quiz, attempt, student } = await open(req);
    const see = visible(quiz);
    if (!attempt?.submittedAt || !see.score || attempt.toMark) throw conflict('NO_RESULT_YET', 'The result is not out yet.');
    const rows = see.rank ? await rowsOf(quiz) : [];
    const me = rows.find((r) => r.studentId === String(student._id));
    const given = (attempt.given ?? {}) as Givens;
    res.json({ name: quiz.name, papers: see.answers ? await papersOf(quiz) : [], score: attempt.score ?? 0, maxMarks: maxOf(quiz.items), correct: attempt.correct, wrong: attempt.wrong, blank: attempt.blank, rank: me?.rank ?? null, of: rows.filter((r) => r.rank).length, items: see.answers ? quiz.items.map((i) => reviewed(i, (attempt.answers as Answers)[String(i._id)], given[String(i._id)])) : null });
  });
  /** A picture of a question: only for those who started the test. */
  router.get(`${one}/quizzes/:quizId/image/:fileId`, async (req, res) => {
    const { workspaceId, quiz, attempt } = await open(req);
    const fileId = objectId(req.params.fileId, 'File');
    const file = attempt && quiz.items.some((i) => i.imageId?.equals(fileId)) ? await PrivateFile.findOne({ _id: fileId, workspaceId, scope: 'academic' }) : null;
    if (!file) throw notFound('File not found.');
    sendPrivateFile(res, file);
  });
}
