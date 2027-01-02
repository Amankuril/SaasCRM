import express, { Router, type Request, type Response } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { batchScope, byId, changed, daySchema, has, idSchema, invalid, isTeacher, loadBatch, loadStudent, roomName, staffWith, today } from '../education/access.js';
import { DAYS } from '../education/batch.routes.js';
import { Batch, Course, Enrolment, Student, Test } from '../education/education.model.js';
import { studentsIn, tellBatch } from '../education/notify.service.js';
import { dayLabel } from '../fees/fees.service.js';
import { uploadFileName } from '../../lib/fileName.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, sendPrivateFile, storePrivateFile, toPublicPrivateFile } from '../panel/privateFile.service.js';
import { addDays } from '../reminders/schedule.js';
import { Chapter, Lecture } from '../learning/learning.model.js';
import { StaffProfile } from '../staff/staff.model.js';
import { onLeave } from '../staff/staff.service.js';
import { Homework, MATERIAL_KINDS, Material, MaterialOpen, Remark, Subject, Submission, TimetableChange, type ChangeDoc, type HomeworkDoc, type MaterialDoc } from './academics.model.js';
import { pendingOf, remindPending, tellNew } from './academics.service.js';
import { classesBetween, weekdayOf, type ClassView } from './timetable.service.js';

export const subjectRouter = Router({ mergeParams: true });
export const materialRouter = Router({ mergeParams: true });
export const homeworkRouter = Router({ mergeParams: true });
export const timetableRouter = Router({ mergeParams: true });
export const remarkRouter = Router({ mergeParams: true });
materialRouter.use(requirePermission('attendance:mark'));
homeworkRouter.use(requirePermission('attendance:mark'));
remarkRouter.use(requirePermission('attendance:mark'));

const raw = express.raw({ type: PRIVATE_TYPES, limit: '11mb' });

// ---- Subjects ----

subjectRouter.get('/', requirePermission('students:view'), async (req, res) => {
  const subjects = await Subject.find({ workspaceId: req.workspace!._id }).sort({ name: 1 }).limit(500);
  res.json({ subjects: subjects.map((s) => ({ id: s.id as string, name: s.name, code: s.code, courseIds: s.courseIds.map(String), active: s.active })) });
});
const subjectSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), code: z.string().trim().max(20).default(''), courseIds: z.array(idSchema).max(200).default([]), active: z.boolean().default(true) });
const sameName = (err: { code?: number }) => {
  if (err.code === 11000) throw invalid('name', 'This subject already exists.');
  throw err;
};
async function knownCourses(req: Request, ids: string[] | undefined) {
  if (ids?.length && (await Course.countDocuments({ workspaceId: req.workspace!._id, _id: { $in: ids } })) !== new Set(ids).size) throw invalid('courseIds', 'Choose courses from the list.');
}
subjectRouter.post('/', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(subjectSchema, req.body);
  await knownCourses(req, input.courseIds);
  const s = await Subject.create({ ...input, workspaceId: req.workspace!._id }).catch(sameName);
  changed(req);
  res.status(201).json({ id: String((s as { _id: unknown })._id) });
});
subjectRouter.patch('/:subjectId', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(subjectSchema.partial(), req.body);
  // Defaults of missing fields must not wipe what is there.
  const set = Object.fromEntries(Object.entries(input).filter(([k]) => k in (req.body as object)));
  await knownCourses(req, input.courseIds);
  const s = await Subject.findOneAndUpdate({ _id: objectId(req.params.subjectId, 'Subject'), workspaceId: req.workspace!._id }, { $set: set }).catch(sameName);
  if (!s) throw notFound('Subject not found.');
  changed(req);
  res.json({ ok: true });
});
subjectRouter.delete('/:subjectId', requirePermission('batches:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const subjectId = objectId(req.params.subjectId, 'Subject');
  const used = await Promise.all([Batch.exists({ workspaceId, 'slots.subjectId': subjectId }), Test.exists({ workspaceId, subjectId }), Homework.exists({ workspaceId, subjectId }), Material.exists({ workspaceId, subjectId }), TimetableChange.exists({ workspaceId, subjectId }), Chapter.exists({ workspaceId, subjectId }), Lecture.exists({ workspaceId, subjectId })]);
  if (used.some(Boolean)) throw conflict('SUBJECT_IN_USE', 'This subject is used in a timetable, homework, material or test. Switch it off instead.');
  if (!(await Subject.deleteOne({ _id: subjectId, workspaceId })).deletedCount) throw notFound('Subject not found.');
  changed(req);
  res.status(204).end();
});

// ---- Shared by material and homework ----

/** Batches this person may reach, out of these. */
const reachable = (req: Request, ids: Types.ObjectId[] | string[]) => Batch.find({ ...batchScope(req), workspaceId: req.workspace!._id, _id: { $in: ids } }).select('name status').lean();
async function checkTarget(req: Request, input: { batchIds?: string[] | undefined; subjectId?: string | null | undefined }) {
  if (input.batchIds && (await reachable(req, input.batchIds)).filter((b) => b.status === 'active').length !== new Set(input.batchIds).size) throw invalid('batchIds', 'Choose batches from the list.');
  if (input.subjectId && !(await Subject.exists({ _id: input.subjectId, workspaceId: req.workspace!._id }))) throw invalid('subjectId', 'Choose a subject from the list.');
}
/** Changing it needs every batch it is for, or to be the one who made it. */
function mayChange(req: Request, doc: { batchIds: Types.ObjectId[]; userId: Types.ObjectId }, inReach: number) {
  if (isTeacher(req) && inReach < doc.batchIds.length && !doc.userId.equals(req.user!._id)) throw forbidden('This was made for other batches too. Ask the person who made it.');
}
const httpUrl = z.string().trim().max(1000).refine((u) => !u || /^https?:\/\/[^\s]+$/i.test(u), 'Enter a link that starts with https://.');
const batchIdsSchema = z.array(idSchema).min(1, 'Choose at least one batch.').max(100);
const names = (rows: { _id: unknown; name: string }[]) => rows.map((b) => ({ id: String(b._id), name: b.name }));
const listQuery = z.object({ batchId: idSchema.optional(), subjectId: idSchema.optional() });
async function inReach(req: Request): Promise<Types.ObjectId[]> {
  const { batchId } = parse(listQuery, req.query);
  return batchId ? [(await loadBatch(req, batchId))._id] : Batch.distinct('_id', { ...batchScope(req), workspaceId: req.workspace!._id });
}
const filesOf = async (workspaceId: Types.ObjectId, ownerIds: Types.ObjectId[], scope: 'academic' | 'homework') => {
  const files = await PrivateFile.find({ workspaceId, ownerId: { $in: ownerIds }, scope }).sort({ createdAt: 1 });
  return (owner: Types.ObjectId) => files.filter((f) => f.ownerId.equals(owner)).map(toPublicPrivateFile);
};
const MAX_FILES = 10;
async function addFile(req: Request, res: Response, ownerId: Types.ObjectId) {
  const workspaceId = req.workspace!._id;
  if ((await PrivateFile.countDocuments({ workspaceId, ownerId })) >= MAX_FILES) throw conflict('TOO_MANY_FILES', `At most ${MAX_FILES} files.`);
  const mimeType = (req.headers['content-type'] ?? '').split(';')[0]!;
  const file = await storePrivateFile({ workspaceId, userId: req.user!._id, scope: 'academic', ownerId, label: '', name: uploadFileName(req.headers['x-file-name'], mimeType), mimeType, data: req.body });
  changed(req);
  res.status(201).json({ file: toPublicPrivateFile(file) });
}
async function fileOf(req: Request, ownerIds: Types.ObjectId[]) {
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: req.workspace!._id, ownerId: { $in: ownerIds } });
  if (!file) throw notFound('File not found.');
  return file;
}

// ---- Study material ----

async function loadMaterial(req: Request) {
  const doc = await Material.findOne({ _id: objectId(req.params.materialId, 'Material'), workspaceId: req.workspace!._id });
  const batches = doc ? await reachable(req, doc.batchIds) : [];
  if (!doc || !batches.length) throw notFound('Material not found.');
  return { doc, batches };
}
async function materialViews(req: Request, docs: MaterialDoc[]) {
  const workspaceId = req.workspace!._id;
  const [batches, subjects, files, opens] = await Promise.all([
    Batch.find({ workspaceId, _id: { $in: docs.flatMap((d) => d.batchIds) } }).select('name').lean(),
    Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId) } }).select('name').lean(),
    filesOf(workspaceId, docs.map((d) => d._id), 'academic'),
    MaterialOpen.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, materialId: { $in: docs.map((d) => d._id) } } }, { $group: { _id: '$materialId', n: { $sum: 1 } } }]),
  ]);
  const [batchOf, subjectOf, opened] = [byId(batches), byId(subjects), new Map(opens.map((o) => [String(o._id), o.n]))];
  return docs.map((d) => ({ id: d.id as string, title: d.title, kind: d.kind, chapter: d.chapter, text: d.text, url: d.url, subject: d.subjectId ? { id: String(d.subjectId), name: subjectOf.get(String(d.subjectId))?.name ?? '' } : null, batches: names(d.batchIds.flatMap((b) => batchOf.get(String(b)) ?? [])), publishedAt: d.publishedAt ?? null, by: d.by, createdAt: d.createdAt, files: files(d._id), openedBy: opened.get(d.id as string) ?? 0 }));
}
materialRouter.get('/', async (req, res) => {
  const { subjectId } = parse(listQuery, req.query);
  const docs = await Material.find({ workspaceId: req.workspace!._id, batchIds: { $in: await inReach(req) }, ...(subjectId ? { subjectId } : {}) }).sort({ createdAt: -1 }).limit(300);
  res.json({ materials: await materialViews(req, docs) });
});
const materialSchema = z.object({ title: z.string().trim().min(1, 'Enter a title.').max(160), kind: z.enum(MATERIAL_KINDS), subjectId: idSchema.nullable(), chapter: z.string().trim().max(120), text: z.string().trim().max(10_000), url: httpUrl, batchIds: batchIdsSchema });
materialRouter.post('/', async (req, res) => {
  const input = parse(materialSchema.extend({ subjectId: idSchema.nullable().default(null), chapter: z.string().trim().max(120).default(''), text: z.string().trim().max(10_000).default(''), url: httpUrl.default(''), kind: z.enum(MATERIAL_KINDS).default('notes') }), req.body);
  await checkTarget(req, input);
  const doc = await Material.create({ ...input, workspaceId: req.workspace!._id, userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ material: (await materialViews(req, [doc]))[0] });
});
materialRouter.get('/:materialId', async (req, res) => {
  const { doc, batches } = await loadMaterial(req);
  const workspaceId = req.workspace!._id;
  const opens = await MaterialOpen.find({ workspaceId, materialId: doc._id, studentId: { $in: await studentsIn(workspaceId, batches.map((b) => b._id)) } }).sort({ lastAt: -1 }).limit(1000).lean();
  const students = byId(await Student.find({ workspaceId, _id: { $in: opens.map((o) => o.studentId) } }).select('name number').lean());
  res.json({ material: (await materialViews(req, [doc]))[0], opens: opens.map((o) => ({ student: { id: String(o.studentId), name: students.get(String(o.studentId))?.name ?? 'Student' }, times: o.times, firstAt: o.firstAt, lastAt: o.lastAt })) });
});
materialRouter.patch('/:materialId', async (req, res) => {
  const input = parse(materialSchema.partial(), req.body);
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  await checkTarget(req, input);
  doc.set(input);
  await doc.save();
  changed(req);
  res.json({ material: (await materialViews(req, [doc]))[0] });
});
/** Families see it from now on. `tell` also sends them one message. */
materialRouter.post('/:materialId/publish', async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  if (!doc.text && !doc.url && !(await PrivateFile.exists({ workspaceId: doc.workspaceId, ownerId: doc._id }))) throw conflict('MATERIAL_EMPTY', 'Add a file, a link or a text first.');
  doc.publishedAt ??= new Date();
  await doc.save();
  changed(req);
  res.json({ material: (await materialViews(req, [doc]))[0], told: tell ? await tellNew(req.workspace!, { kind: 'material', doc }) : null });
});
materialRouter.post('/:materialId/unpublish', async (req, res) => {
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  doc.publishedAt = null;
  await doc.save();
  changed(req);
  res.json({ material: (await materialViews(req, [doc]))[0] });
});
materialRouter.post('/:materialId/files', raw, async (req, res) => {
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  await addFile(req, res, doc._id);
});
materialRouter.get('/:materialId/files/:fileId', async (req, res) => {
  sendPrivateFile(res, await fileOf(req, [(await loadMaterial(req)).doc._id]));
});
materialRouter.delete('/:materialId/files/:fileId', async (req, res) => {
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  await deletePrivateFile(await fileOf(req, [doc._id]));
  changed(req);
  res.status(204).end();
});
materialRouter.delete('/:materialId', async (req, res) => {
  const { doc, batches } = await loadMaterial(req);
  mayChange(req, doc, batches.length);
  for (const f of await PrivateFile.find({ workspaceId: doc.workspaceId, ownerId: doc._id, scope: 'academic' })) await deletePrivateFile(f);
  await MaterialOpen.deleteMany({ workspaceId: doc.workspaceId, materialId: doc._id });
  await Material.deleteOne({ _id: doc._id, workspaceId: doc.workspaceId });
  changed(req);
  res.status(204).end();
});

// ---- Homework ----

async function loadHomework(req: Request) {
  const doc = await Homework.findOne({ _id: objectId(req.params.homeworkId, 'Homework'), workspaceId: req.workspace!._id });
  const batches = doc ? await reachable(req, doc.batchIds) : [];
  if (!doc || !batches.length) throw notFound('Homework not found.');
  return { doc, batches };
}
async function homeworkViews(req: Request, docs: HomeworkDoc[]) {
  const workspaceId = req.workspace!._id;
  const scope = (await Batch.find({ ...batchScope(req), workspaceId, _id: { $in: docs.flatMap((d) => d.batchIds) } }).select('name').lean());
  const batchOf = byId(scope);
  const [subjects, files, enrolled, subs] = await Promise.all([
    Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId) } }).select('name').lean(),
    filesOf(workspaceId, docs.map((d) => d._id), 'academic'),
    Enrolment.find({ workspaceId, status: 'active', batchId: { $in: scope.map((b) => b._id) } }).select('studentId batchId').lean(),
    Submission.find({ workspaceId, homeworkId: { $in: docs.map((d) => d._id) } }).select('homeworkId studentId status').lean(),
  ]);
  const subjectOf = byId(subjects);
  return docs.map((d) => {
    const ids = new Set(enrolled.filter((e) => d.batchIds.some((b) => b.equals(e.batchId!))).map((e) => String(e.studentId)));
    const mine = subs.filter((s) => s.homeworkId.equals(d._id) && ids.has(String(s.studentId)));
    const n = (...of: string[]) => mine.filter((s) => of.includes(s.status)).length;
    return { id: d.id as string, title: d.title, text: d.text, subject: d.subjectId ? { id: String(d.subjectId), name: subjectOf.get(String(d.subjectId))?.name ?? '' } : null, batches: names(d.batchIds.flatMap((b) => batchOf.get(String(b)) ?? [])), dueOn: d.dueOn, overdue: !!d.publishedAt && d.dueOn < today(req), maxMarks: d.maxMarks ?? null, publishedAt: d.publishedAt ?? null, by: d.by, createdAt: d.createdAt, files: files(d._id), students: ids.size, submitted: n('submitted', 'checked'), checked: n('checked'), pending: ids.size - n('submitted', 'checked') };
  });
}
async function homeworkDetail(req: Request, doc: HomeworkDoc, batches: { _id: Types.ObjectId }[]) {
  const workspaceId = req.workspace!._id;
  const ids = await studentsIn(workspaceId, batches.map((b) => b._id));
  const [students, subs] = await Promise.all([Student.find({ workspaceId, _id: { $in: ids } }).select('name number').sort({ name: 1 }).lean(), Submission.find({ workspaceId, homeworkId: doc._id, studentId: { $in: ids } })]);
  const files = await filesOf(workspaceId, subs.map((s) => s._id), 'homework');
  return {
    homework: (await homeworkViews(req, [doc]))[0],
    students: students.map((s) => {
      const x = subs.find((y) => y.studentId.equals(s._id));
      return { id: String(s._id), name: s.name, number: s.number, submission: x ? { status: x.status, via: x.via, text: x.text, submittedAt: x.submittedAt, late: x.late, marks: x.marks ?? null, feedback: x.feedback, checkedBy: x.checkedBy ?? null, files: files(x._id) } : null };
    }),
  };
}
homeworkRouter.get('/', async (req, res) => {
  const { subjectId } = parse(listQuery, req.query);
  const docs = await Homework.find({ workspaceId: req.workspace!._id, batchIds: { $in: await inReach(req) }, ...(subjectId ? { subjectId } : {}) }).sort({ dueOn: -1, _id: -1 }).limit(300);
  res.json({ homework: await homeworkViews(req, docs) });
});
const homeworkSchema = z.object({ title: z.string().trim().min(1, 'Enter a title.').max(160), text: z.string().trim().max(10_000), subjectId: idSchema.nullable(), batchIds: batchIdsSchema, dueOn: daySchema, maxMarks: z.number().min(1, 'Enter the highest marks.').max(1000).nullable() });
homeworkRouter.post('/', async (req, res) => {
  const input = parse(homeworkSchema.extend({ text: z.string().trim().max(10_000).default(''), subjectId: idSchema.nullable().default(null), maxMarks: homeworkSchema.shape.maxMarks.default(null) }), req.body);
  if (input.dueOn < today(req)) throw invalid('dueOn', 'The last date has passed already.');
  await checkTarget(req, input);
  const doc = await Homework.create({ ...input, workspaceId: req.workspace!._id, userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ homework: (await homeworkViews(req, [doc]))[0] });
});
homeworkRouter.get('/:homeworkId', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  res.json(await homeworkDetail(req, doc, batches));
});
homeworkRouter.patch('/:homeworkId', async (req, res) => {
  const input = parse(homeworkSchema.partial(), req.body);
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  await checkTarget(req, input);
  if (input.maxMarks !== undefined && input.maxMarks !== doc.maxMarks && (await Submission.exists({ workspaceId: doc.workspaceId, homeworkId: doc._id, marks: input.maxMarks === null ? { $ne: null } : { $gt: input.maxMarks } }))) throw invalid('maxMarks', 'Some students already have more marks than that.');
  doc.set(input);
  await doc.save();
  changed(req);
  res.json({ homework: (await homeworkViews(req, [doc]))[0] });
});
homeworkRouter.post('/:homeworkId/publish', async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  if (!doc.publishedAt && doc.dueOn < today(req)) throw invalid('dueOn', 'The last date has passed already.');
  doc.publishedAt ??= new Date();
  await doc.save();
  changed(req);
  res.json({ homework: (await homeworkViews(req, [doc]))[0], told: tell ? await tellNew(req.workspace!, { kind: 'homework', doc }) : null });
});
homeworkRouter.post('/:homeworkId/remind', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  if (!doc.publishedAt) throw conflict('NOT_PUBLISHED', 'Publish the homework first.');
  const { sent, failed, reason } = await remindPending(req.workspace!, doc, today(req));
  res.json({ told: { sent, failed, reason }, pending: (await pendingOf(doc.workspaceId as Types.ObjectId, doc)).length });
});
homeworkRouter.post('/:homeworkId/files', raw, async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  await addFile(req, res, doc._id);
});
/** A file of the homework, or of a submission of one of this person's students. */
homeworkRouter.get('/:homeworkId/files/:fileId', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  const workspaceId = req.workspace!._id;
  const subs = await Submission.find({ workspaceId, homeworkId: doc._id, studentId: { $in: await studentsIn(workspaceId, batches.map((b) => b._id)) } }).select('_id').lean();
  sendPrivateFile(res, await fileOf(req, [doc._id, ...subs.map((s) => s._id)]));
});
homeworkRouter.delete('/:homeworkId/files/:fileId', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  await deletePrivateFile(await fileOf(req, [doc._id]));
  changed(req);
  res.status(204).end();
});
const checkSchema = z.object({ status: z.enum(['submitted', 'checked', 'redo']), marks: z.number().min(0).max(1000).nullable().default(null), feedback: z.string().trim().max(2000).default('') });
/** Marks and feedback for one student. Without a submission it notes that the work was handed in on paper. */
homeworkRouter.put('/:homeworkId/students/:studentId', async (req, res) => {
  const input = parse(checkSchema, req.body);
  const { doc, batches } = await loadHomework(req);
  const workspaceId = req.workspace!._id;
  const studentId = objectId(req.params.studentId, 'Student');
  if (!doc.publishedAt) throw conflict('NOT_PUBLISHED', 'Publish the homework first.');
  if (!(await studentsIn(workspaceId, batches.map((b) => b._id))).some((s) => s.equals(studentId))) throw notFound('Student not found.');
  if (input.marks !== null && (doc.maxMarks === null || doc.maxMarks === undefined)) throw invalid('marks', 'This homework has no marks.');
  if (input.marks !== null && input.marks > doc.maxMarks!) throw invalid('marks', `Marks cannot be more than ${doc.maxMarks}.`);
  const checked = input.status !== 'submitted';
  await Submission.updateOne({ workspaceId, homeworkId: doc._id, studentId }, { $set: { ...input, checkedBy: checked ? req.user!.name : null, checkedAt: checked ? new Date() : null }, $setOnInsert: { via: 'paper', submittedAt: new Date(), late: today(req) > doc.dueOn } }, { upsert: true });
  changed(req);
  res.json(await homeworkDetail(req, doc, batches));
});
/** Takes back a note made by mistake. Work a student sent in is never deleted here. */
homeworkRouter.delete('/:homeworkId/students/:studentId', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  const workspaceId = req.workspace!._id;
  const studentId = objectId(req.params.studentId, 'Student');
  if (!(await studentsIn(workspaceId, batches.map((b) => b._id))).some((s) => s.equals(studentId))) throw notFound('Student not found.');
  const r = await Submission.deleteOne({ workspaceId, homeworkId: doc._id, studentId, via: 'paper' });
  if (!r.deletedCount) throw conflict('SENT_BY_STUDENT', 'The student sent this work in. Give it back to do again instead.');
  changed(req);
  res.json(await homeworkDetail(req, doc, batches));
});
homeworkRouter.delete('/:homeworkId', async (req, res) => {
  const { doc, batches } = await loadHomework(req);
  mayChange(req, doc, batches.length);
  const workspaceId = req.workspace!._id;
  if (await Submission.exists({ workspaceId, homeworkId: doc._id })) throw conflict('HAS_SUBMISSIONS', 'Students have already handed in work, so this homework stays.');
  for (const f of await PrivateFile.find({ workspaceId, ownerId: doc._id, scope: 'academic' })) await deletePrivateFile(f);
  await Homework.deleteOne({ _id: doc._id, workspaceId });
  changed(req);
  res.status(204).end();
});

// ---- Timetable of days ----

const rangeSchema = z.object({ from: daySchema.optional(), to: daySchema.optional(), batchId: idSchema.optional(), teacherId: idSchema.optional(), subjectId: idSchema.optional(), room: z.string().trim().max(60).optional() });
/** Classes of a week (or up to 42 days) by batch, teacher, subject or room. */
timetableRouter.get('/', requirePermission('students:view'), async (req, res) => {
  const q = parse(rangeSchema, req.query);
  const now = today(req);
  const from = q.from ?? now;
  const to = q.to ?? addDays(from, 6);
  if (to < from || to > addDays(from, 41)) throw invalid('to', 'Choose up to 6 weeks.');
  const workspaceId = req.workspace!._id;
  const batches = q.batchId ? [await loadBatch(req, q.batchId)] : await Batch.find({ ...batchScope(req), workspaceId, status: 'active' });
  const all = await classesBetween(workspaceId, batches, from, to);
  const changes = await TimetableChange.find({ workspaceId, day: { $gte: from, $lte: to }, batchId: { $in: batches.map((b) => b._id) }, toldAt: null }).select('batchId day').lean();
  const room = q.room?.toLowerCase();
  res.json({
    from,
    to,
    today: now,
    classes: all.filter((c) => (!q.teacherId || c.teacherId === q.teacherId) && (!q.subjectId || c.subjectId === q.subjectId) && (!room || c.room.toLowerCase() === room)),
    /** Batch and day with changes nobody was told about. */
    untold: [...new Map(changes.map((c) => [`${String(c.batchId)}:${c.day}`, { batchId: String(c.batchId), batch: batches.find((b) => b._id.equals(c.batchId))?.name ?? '', day: c.day }])).values()],
  });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');
const changeSchema = z.object({ batchId: idSchema, day: daySchema, kind: z.enum(['cancelled', 'changed', 'extra']), slotStart: time.nullable().default(null), start: time.optional(), end: time.optional(), teacherId: idSchema.nullable().default(null), subjectId: idSchema.nullable().default(null), room: z.string().trim().max(60).default(''), note: z.string().trim().max(200).default(''), allowClash: z.boolean().default(false) });

/** Who or what is taken at that time on that day. */
async function busy(req: Request, c: { day: string; start: string; end: string; teacherId: string | null; room: string }, skip: (x: ClassView) => boolean): Promise<string[]> {
  const workspaceId = req.workspace!._id;
  const all = await classesBetween(workspaceId, await Batch.find({ workspaceId, status: 'active' }), c.day, c.day);
  const out: string[] = [];
  for (const x of all) {
    if (skip(x) || x.state === 'cancelled' || x.state === 'holiday' || x.start >= c.end || c.start >= x.end) continue;
    if (c.teacherId && x.teacherId === c.teacherId) out.push(`${x.teacher} is teaching ${x.batch} ${x.start}–${x.end}.`);
    else if (c.room && x.room.trim().toLowerCase() === c.room.trim().toLowerCase()) out.push(`${roomName(x.room)} is used by ${x.batch} ${x.start}–${x.end}.`);
  }
  if (c.teacherId) {
    const profile = await StaffProfile.findOne({ workspaceId, userId: c.teacherId }).select('name').lean();
    if (profile && (await onLeave(workspaceId, c.day, c.day)).some((l) => l.staffId.equals(profile._id))) out.push(`${profile.name} is on leave on ${dayLabel(c.day)}.`);
  }
  return [...new Set(out)];
}

/** Cancels, changes or adds one class on one day. Saving the same class again replaces the earlier change. */
timetableRouter.post('/changes', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(changeSchema, req.body);
  const workspaceId = req.workspace!._id;
  const batch = await loadBatch(req, input.batchId);
  if (input.day < today(req)) throw invalid('day', 'This day has passed.');
  if (batch.status !== 'active' || input.day < batch.startDate || (batch.endDate && input.day > batch.endDate)) throw invalid('day', 'The batch does not run on this day.');
  const slot = input.kind === 'extra' ? null : batch.slots.find((s) => s.day === weekdayOf(input.day) && s.start === input.slotStart);
  if (input.kind !== 'extra' && !slot) throw invalid('slotStart', 'There is no regular class at this time on this day.');
  const start = (input.kind === 'cancelled' ? null : input.start) ?? slot?.start;
  const end = (input.kind === 'cancelled' ? null : input.end) ?? slot?.end;
  if (!start || !end) throw invalid('start', 'Choose a time.');
  if (end <= start) throw invalid('end', 'A class must end after it starts.');
  if (input.teacherId && !(await staffWith(workspaceId, 'attendance:mark')).some((t) => t.id === input.teacherId)) throw invalid('teacherId', 'Choose a teacher from your team.');
  await checkTarget(req, { subjectId: input.subjectId });
  if (input.kind !== 'cancelled' && !input.allowClash) {
    const teacherId = input.teacherId ?? (slot?.teacherId ? String(slot.teacherId) : batch.teacherId ? String(batch.teacherId) : null);
    const problems = await busy(req, { day: input.day, start, end, teacherId, room: input.room || slot?.room || batch.room }, (x) => x.batchId === input.batchId && !!slot && x.slotStart === slot.start);
    if (problems.length) throw new AppError(409, 'TIMETABLE_CLASH', problems.slice(0, 5).join(' '), { clashes: problems });
  }
  if (slot) for (const old of await TimetableChange.find({ workspaceId, batchId: batch._id, day: input.day, slotStart: slot.start })) await undoChange(old);
  const { allowClash: _, slotStart: __, ...rest } = input;
  const change = await TimetableChange.create({ ...rest, batchId: batch._id, slotStart: slot?.start ?? null, start, end, workspaceId, by: req.user!.name });
  // The substitute may open the batch on that day, to mark attendance.
  if (input.teacherId && input.kind !== 'cancelled') await Batch.updateOne({ _id: batch._id, workspaceId }, { $push: { cover: { userId: input.teacherId, forId: null, from: input.day, to: input.day, changeId: change._id } } });
  changed(req);
  res.status(201).json({ id: change.id as string });
});
async function undoChange(c: ChangeDoc) {
  const workspaceId = c.workspaceId;
  await Batch.updateOne({ _id: c.batchId, workspaceId }, { $pull: { cover: { changeId: c._id } } });
  await TimetableChange.deleteOne({ _id: c._id, workspaceId });
}
timetableRouter.delete('/changes/:changeId', requirePermission('batches:manage'), async (req, res) => {
  const c = await TimetableChange.findOne({ _id: objectId(req.params.changeId, 'Change'), workspaceId: req.workspace!._id });
  if (!c) throw notFound('Change not found.');
  await loadBatch(req, String(c.batchId));
  await undoChange(c);
  changed(req);
  res.json({ wasTold: !!c.toldAt });
});
/** One message to the batch and its teachers with everything that is different on that day. */
timetableRouter.post('/changes/tell', requirePermission('batches:manage'), async (req, res) => {
  const { batchId, day } = parse(z.object({ batchId: idSchema, day: daySchema }), req.body);
  const workspaceId = req.workspace!._id;
  const batch = await loadBatch(req, batchId);
  if (day < today(req)) throw invalid('day', 'This day has passed.');
  const changes = await TimetableChange.find({ workspaceId, batchId: batch._id, day }).select('_id updatedAt toldAt slotStart').lean();
  if (!changes.some((c) => !c.toldAt)) throw conflict('NOTHING_NEW', 'Everybody was already told about this day.');
  const of = new Set(changes.map((c) => String(c._id)));
  const classes = (await classesBetween(workspaceId, [batch], day, day)).filter((c) => c.changeId && of.has(c.changeId));
  const line = (c: ClassView) => {
    const what = c.subject || 'class';
    if (c.state === 'cancelled') return `${c.slotStart} ${what} cancelled${c.note ? ` (${c.note})` : ''}`;
    return `${c.state === 'extra' ? 'Extra class' : c.slotStart !== c.start ? `${what} moved from ${c.slotStart} to` : what} ${c.start}-${c.end}${c.state === 'extra' && c.subject ? ` ${c.subject}` : ''}${c.teacher ? ` with ${c.teacher}` : ''}${c.room ? `, ${roomName(c.room)}` : ''}${c.note ? ` (${c.note})` : ''}`;
  };
  const regular = classes.flatMap((c) => batch.slots.filter((s) => s.day === weekdayOf(day) && s.start === c.slotStart).map((s) => s.teacherId ?? batch.teacherId));
  const teachers = [...new Map([...regular, ...(await TimetableChange.distinct('teacherId', { workspaceId, batchId: batch._id, day }))].filter((t): t is Types.ObjectId => !!t).map((t) => [String(t), t])).values()];
  const key = `edu-day:${batch.id as string}:${day}:${Math.max(...changes.map((c) => c.updatedAt.getTime()))}`;
  const told = await tellBatch(req.workspace!, batch, `${DAYS[weekdayOf(day)]} ${dayLabel(day)}: ${classes.map(line).join('. ')}`, key, teachers);
  // `updatedAt` stays: it is part of the key, so a second click sends nothing new.
  if (told.sent || !told.failed) await TimetableChange.updateMany({ workspaceId, _id: { $in: changes.map((c) => c._id) } }, { $set: { toldAt: new Date() } }, { timestamps: false });
  changed(req);
  res.json({ told });
});

// ---- Remarks to the family ----

remarkRouter.get('/:studentId', async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const rows = await Remark.find({ workspaceId: req.workspace!._id, studentId: s._id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ remarks: rows.map((r) => ({ id: String(r._id), text: r.text, by: r.by, at: r.createdAt, mine: r.userId.equals(req.user!._id) || has(req, 'batches:manage') })) });
});
remarkRouter.post('/:studentId', async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1, 'Write a remark.').max(1000) }), req.body);
  const s = await loadStudent(req, req.params.studentId);
  const r = await Remark.create({ workspaceId: req.workspace!._id, studentId: s._id, text, userId: req.user!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ id: r.id as string });
});
remarkRouter.delete('/:studentId/:remarkId', async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const workspaceId = req.workspace!._id;
  const r = await Remark.findOneAndDelete({ _id: objectId(req.params.remarkId, 'Remark'), workspaceId, studentId: s._id, ...(has(req, 'batches:manage') ? {} : { userId: req.user!._id }) });
  if (!r) throw notFound('Remark not found.');
  await audit(req, { workspaceId, action: 'education.remark_deleted', targetType: 'student', targetId: s.id as string });
  changed(req);
  res.status(204).end();
});
