import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Subject } from '../academics/academics.model.js';
import { batchScope, byId, changed, daySchema, idSchema, invalid, isTeacher, loadBatch, today } from '../education/access.js';
import { Batch, Course, Student } from '../education/education.model.js';
import { studentsIn } from '../education/notify.service.js';
import { CHAPTER_STATES, Chapter, ChapterProgress, Lecture, LectureView, type LectureDoc } from './learning.model.js';
import { syllabusOf, tellLecture } from './learning.service.js';

export const syllabusRouter = Router({ mergeParams: true });
export const lectureRouter = Router({ mergeParams: true });
syllabusRouter.use(requirePermission('attendance:mark'));
lectureRouter.use(requirePermission('attendance:mark'));
const manage = requirePermission('batches:manage');

// ---- Syllabus ----

/** Every batch with how much of its syllabus is done. */
syllabusRouter.get('/', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const now = today(req);
  const batches = await Batch.find({ ...batchScope(req), workspaceId, status: 'active' }).sort({ name: 1 }).limit(500).lean();
  const [chapters, progress, courses] = await Promise.all([
    Chapter.find({ workspaceId, courseId: { $in: batches.map((b) => b.courseId) } }).select('courseId').lean(),
    ChapterProgress.find({ workspaceId, batchId: { $in: batches.map((b) => b._id) } }).lean(),
    Course.find({ workspaceId, _id: { $in: batches.map((b) => b.courseId) } }).select('name').lean().then(byId),
  ]);
  res.json({
    batches: batches.map((b) => {
      const mine = new Set(chapters.filter((c) => c.courseId.equals(b.courseId)).map((c) => String(c._id)));
      const of = progress.filter((p) => p.batchId.equals(b._id) && mine.has(String(p.chapterId)));
      return { id: String(b._id), name: b.name, course: courses.get(String(b.courseId))?.name ?? '', total: mine.size, done: of.filter((p) => p.state === 'done').length, late: of.filter((p) => p.state !== 'done' && p.dueOn && p.dueOn < now).length };
    }),
  });
});
syllabusRouter.get('/batches/:batchId', async (req, res) => {
  const batch = await loadBatch(req, req.params.batchId);
  res.json({ today: today(req), batch: { id: batch.id as string, name: batch.name, courseId: String(batch.courseId) }, subjects: await syllabusOf(req.workspace!._id, batch) });
});
syllabusRouter.put('/batches/:batchId/chapters/:chapterId', async (req, res) => {
  const input = parse(z.object({ state: z.enum(CHAPTER_STATES).optional(), dueOn: daySchema.nullable().optional(), doneOn: daySchema.optional() }), req.body);
  const batch = await loadBatch(req, req.params.batchId);
  const workspaceId = req.workspace!._id;
  const chapter = await Chapter.findOne({ _id: objectId(req.params.chapterId, 'Chapter'), workspaceId, courseId: batch.courseId });
  if (!chapter) throw notFound('Chapter not found.');
  if (input.doneOn && input.doneOn > today(req)) throw invalid('doneOn', 'This day is still to come.');
  const where = { workspaceId, batchId: batch._id, chapterId: chapter._id };
  const set = { by: req.user!.name, ...(input.dueOn !== undefined ? { dueOn: input.dueOn } : {}), ...(input.state ? { state: input.state, doneOn: input.state === 'done' ? (input.doneOn ?? today(req)) : null } : {}) };
  const write = () => ChapterProgress.updateOne(where, { $set: set }, { upsert: true });
  await write().catch((err: { code?: number }) => {
    if (err.code === 11000) return write();
    throw err;
  });
  changed(req);
  res.json({ ok: true });
});

const nameSchema = z.string().trim().min(1, 'Enter a name.').max(160);
/** Chapters belong to the course: every batch of it follows the same list. */
syllabusRouter.post('/chapters', manage, async (req, res) => {
  const input = parse(z.object({ courseId: idSchema, subjectId: idSchema.nullable().default(null), names: z.array(nameSchema).min(1, 'Write at least one chapter.').max(200) }), req.body);
  const workspaceId = req.workspace!._id;
  if (!(await Course.exists({ _id: input.courseId, workspaceId }))) throw invalid('courseId', 'Choose a course from the list.');
  if (input.subjectId && !(await Subject.exists({ _id: input.subjectId, workspaceId }))) throw invalid('subjectId', 'Choose a subject from the list.');
  const where = { workspaceId, courseId: new Types.ObjectId(input.courseId), subjectId: input.subjectId ? new Types.ObjectId(input.subjectId) : null };
  const have = await Chapter.find(where).select('name pos').lean();
  const known = new Set(have.map((c) => c.name.toLowerCase()));
  // A list pasted twice adds nothing twice.
  const names = input.names.filter((n) => !known.has(n.toLowerCase()) && known.add(n.toLowerCase()));
  if (have.length + names.length > 500) throw conflict('TOO_MANY', 'At most 500 chapters for one subject.');
  const last = have.reduce((a, c) => Math.max(a, c.pos), 0);
  await Chapter.insertMany(names.map((name, i) => ({ ...where, name, pos: last + i + 1 })));
  changed(req);
  res.status(201).json({ added: names.length, skipped: input.names.length - names.length });
});
syllabusRouter.patch('/chapters/:chapterId', manage, async (req, res) => {
  const input = parse(z.object({ name: nameSchema.optional(), move: z.enum(['up', 'down']).optional() }), req.body);
  const workspaceId = req.workspace!._id;
  const c = await Chapter.findOne({ _id: objectId(req.params.chapterId, 'Chapter'), workspaceId });
  if (!c) throw notFound('Chapter not found.');
  if (input.move) {
    const near = await Chapter.findOne({ workspaceId, courseId: c.courseId, subjectId: c.subjectId ?? null, pos: input.move === 'up' ? { $lt: c.pos } : { $gt: c.pos } }).sort({ pos: input.move === 'up' ? -1 : 1 });
    if (near) {
      [c.pos, near.pos] = [near.pos, c.pos];
      await near.save();
    }
  }
  if (input.name) c.name = input.name;
  await c.save();
  changed(req);
  res.json({ ok: true });
});
syllabusRouter.delete('/chapters/:chapterId', manage, async (req, res) => {
  const where = { _id: objectId(req.params.chapterId, 'Chapter'), workspaceId: req.workspace!._id };
  if (!(await Chapter.deleteOne(where)).deletedCount) throw notFound('Chapter not found.');
  await ChapterProgress.deleteMany({ workspaceId: req.workspace!._id, chapterId: where._id });
  changed(req);
  res.status(204).end();
});

// ---- Live and recorded classes ----

const reach = (req: Request): Promise<Types.ObjectId[]> => Batch.distinct('_id', { ...batchScope(req), workspaceId: req.workspace!._id });
async function views(req: Request, docs: LectureDoc[]) {
  const workspaceId = req.workspace!._id;
  const [batches, subjects, seen] = await Promise.all([
    Batch.find({ workspaceId, _id: { $in: docs.flatMap((d) => d.batchIds) } }).select('name').lean().then(byId),
    Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId) } }).select('name').lean().then(byId),
    LectureView.find({ workspaceId, lectureId: { $in: docs.map((d) => d._id) } }).select('lectureId joinedAt watchedAt').lean(),
  ]);
  return docs.map((d) => {
    const mine = seen.filter((v) => v.lectureId.equals(d._id));
    return { id: d.id as string, title: d.title, subject: d.subjectId ? { id: String(d.subjectId), name: subjects.get(String(d.subjectId))?.name ?? '' } : null, chapter: d.chapter, note: d.note, batches: d.batchIds.flatMap((b) => (batches.has(String(b)) ? [{ id: String(b), name: batches.get(String(b))!.name }] : [])), startsAt: d.startsAt ?? null, minutes: d.minutes, joinUrl: d.joinUrl, videoUrl: d.videoUrl, by: d.by, joined: mine.filter((v) => v.joinedAt).length, watched: mine.filter((v) => v.watchedAt).length };
  });
}
async function load(req: Request) {
  const doc = await Lecture.findOne({ _id: objectId(req.params.lectureId, 'Class'), workspaceId: req.workspace!._id, batchIds: { $in: await reach(req) } });
  if (!doc) throw notFound('Class not found.');
  return doc;
}
/** Changing it needs every batch it is for, or to be the one who made it. */
async function loadOwn(req: Request) {
  const doc = await load(req);
  const near = await reach(req);
  if (isTeacher(req) && !doc.userId.equals(req.user!._id) && doc.batchIds.some((b) => !near.some((n) => n.equals(b)))) throw forbidden('This was made for other batches too. Ask the person who made it.');
  return doc;
}
lectureRouter.get('/', async (req, res) => {
  const { batchId, subjectId } = parse(z.object({ batchId: idSchema.optional(), subjectId: idSchema.optional() }), req.query);
  const near = batchId ? [(await loadBatch(req, batchId))._id] : await reach(req);
  const docs = await Lecture.find({ workspaceId: req.workspace!._id, batchIds: { $in: near }, ...(subjectId ? { subjectId } : {}) }).sort({ startsAt: -1, _id: -1 }).limit(300);
  res.json({ now: new Date(), lectures: await views(req, docs) });
});
const link = z.string().trim().max(1000).refine((u) => !u || /^https:\/\/[^\s]+$/i.test(u), 'Enter a link that starts with https://.');
const fields = z.object({ title: z.string().trim().min(1, 'Enter a title.').max(160), subjectId: idSchema.nullable(), chapter: z.string().trim().max(160), note: z.string().trim().max(2000), batchIds: z.array(idSchema).min(1, 'Choose at least one batch.').max(100), startsAt: z.coerce.date().nullable(), minutes: z.number().int().min(5, 'At least 5 minutes.').max(600), joinUrl: link, videoUrl: link });
async function check(req: Request, f: { batchIds?: string[] | undefined; subjectId?: string | null | undefined }, whole: { startsAt?: Date | null | undefined; joinUrl: string; videoUrl: string }) {
  const workspaceId = req.workspace!._id;
  if (f.batchIds && (await Batch.countDocuments({ ...batchScope(req), workspaceId, _id: { $in: f.batchIds }, status: 'active' })) !== new Set(f.batchIds).size) throw invalid('batchIds', 'Choose batches from the list.');
  if (f.subjectId && !(await Subject.exists({ _id: f.subjectId, workspaceId }))) throw invalid('subjectId', 'Choose a subject from the list.');
  if (whole.startsAt && !whole.joinUrl && !whole.videoUrl) throw invalid('joinUrl', 'Enter the link of the meeting.');
  if (!whole.startsAt && !whole.videoUrl) throw invalid('videoUrl', 'Enter the link of the recording.');
}
lectureRouter.post('/', async (req, res) => {
  const input = parse(fields.extend({ subjectId: idSchema.nullable().default(null), chapter: fields.shape.chapter.default(''), note: fields.shape.note.default(''), startsAt: z.coerce.date().nullable().default(null), minutes: fields.shape.minutes.default(60), joinUrl: link.default(''), videoUrl: link.default('') }), req.body);
  await check(req, input, input);
  const doc = await Lecture.create({ ...input, workspaceId: req.workspace!._id, userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ lecture: (await views(req, [doc]))[0] });
});
lectureRouter.get('/:lectureId', async (req, res) => {
  const doc = await load(req);
  const workspaceId = req.workspace!._id;
  const near = (await reach(req)).filter((b) => doc.batchIds.some((x) => x.equals(b)));
  const [ids, seen] = await Promise.all([studentsIn(workspaceId, near), LectureView.find({ workspaceId, lectureId: doc._id }).lean()]);
  const students = await Student.find({ workspaceId, _id: { $in: ids }, status: 'active' }).select('name number').sort({ name: 1 }).lean();
  res.json({
    lecture: (await views(req, [doc]))[0],
    students: students.map((s) => {
      const v = seen.find((x) => x.studentId.equals(s._id));
      return { id: String(s._id), name: s.name, number: s.number, joinedAt: v?.joinedAt ?? null, watchedAt: v?.watchedAt ?? null };
    }),
  });
});
lectureRouter.patch('/:lectureId', async (req, res) => {
  const input = parse(fields.partial(), req.body);
  const doc = await loadOwn(req);
  await check(req, input, { startsAt: input.startsAt === undefined ? doc.startsAt : input.startsAt, joinUrl: input.joinUrl ?? doc.joinUrl, videoUrl: input.videoUrl ?? doc.videoUrl });
  doc.set(input);
  await doc.save();
  changed(req);
  res.json({ lecture: (await views(req, [doc]))[0] });
});
lectureRouter.delete('/:lectureId', async (req, res) => {
  const doc = await loadOwn(req);
  await LectureView.deleteMany({ workspaceId: req.workspace!._id, lectureId: doc._id });
  await Lecture.deleteOne({ _id: doc._id, workspaceId: req.workspace!._id });
  changed(req);
  res.status(204).end();
});
/** Tells the families about the live class, or that the recording is there. Each once; a new time counts as new. */
lectureRouter.post('/:lectureId/tell', async (req, res) => {
  const { about } = parse(z.object({ about: z.enum(['live', 'recording']) }), req.body);
  const doc = await loadOwn(req);
  if (about === 'recording' && !doc.videoUrl) throw badRequest('NO_RECORDING', 'Add the link of the recording first.');
  if (about === 'live' && (!doc.startsAt || doc.startsAt.getTime() + doc.minutes * 60_000 < Date.now())) throw badRequest('CLASS_OVER', 'This live class is over.');
  const { sent, failed, reason } = await tellLecture(req.workspace!, doc, about);
  res.json({ told: { sent, failed, reason } });
});
