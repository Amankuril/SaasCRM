import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AppError, conflict, forbidden } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { checkBranch } from './institute.routes.js';
import { batchScope, byId, changed, daySchema, has, idSchema, invalid, isTeacher, loadBatch, loadCourse, moneySchema, namesOf, roomName, staffWith, teaches } from './access.js';
import { tellBatch } from './notify.service.js';
import { endEnrolment } from './admission.service.js';
import { Subject } from '../academics/academics.model.js';
import { Batch, Course, Enquiry, Enrolment, Student, type BatchDoc, type CourseDoc } from './education.model.js';
import { attendancePct } from './attendance.service.js';

export const courseRouter = Router({ mergeParams: true });
export const batchRouter = Router({ mergeParams: true });

// ---- Courses ----

/** Teachers see the course, never its price. */
const toCourse = (c: CourseDoc, fee: boolean) => ({ id: c.id as string, name: c.name, fee: fee ? c.fee : null, duration: c.duration, description: c.description, department: c.department ?? '', active: c.active });
const courseSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), fee: moneySchema, duration: z.string().trim().max(60).default(''), description: z.string().trim().max(1000).default(''), department: z.string().trim().max(60).default(''), active: z.boolean().default(true) });

courseRouter.get('/', requirePermission('students:view'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const mine = isTeacher(req) ? { _id: { $in: await Batch.distinct('courseId', { workspaceId, ...teaches(req) }) } } : {};
  const courses = await Course.find({ workspaceId, ...mine }).sort({ active: -1, name: 1 }).limit(500);
  res.json({ courses: courses.map((c) => toCourse(c, !isTeacher(req))) });
});
courseRouter.post('/', requirePermission('batches:manage'), async (req, res) => {
  const course = await Course.create({ ...parse(courseSchema, req.body), workspaceId: req.workspace!._id });
  changed(req);
  res.status(201).json({ course: toCourse(course, true) });
});
/** A new fee counts for new admissions; existing bills stay as agreed. */
courseRouter.patch('/:courseId', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(courseSchema.partial(), req.body);
  const course = await loadCourse(req, req.params.courseId);
  // Defaults of fields that were not sent must not overwrite saved ones.
  for (const key of Object.keys(req.body as object) as (keyof typeof input)[]) if (input[key] !== undefined) course.set(key, input[key]);
  await course.save();
  await audit(req, { workspaceId: course.workspaceId, action: 'education.course_updated', targetType: 'course', targetId: course.id as string, metadata: { fee: course.fee } });
  changed(req);
  res.json({ course: toCourse(course, true) });
});
courseRouter.delete('/:courseId', requirePermission('batches:manage'), async (req, res) => {
  const course = await loadCourse(req, req.params.courseId);
  const where = { workspaceId: course.workspaceId, courseId: course._id };
  if ((await Batch.exists(where)) || (await Enrolment.exists(where)) || (await Enquiry.exists(where))) throw conflict('COURSE_IN_USE', 'This course has batches, students or enquiries. Turn it off instead.');
  await Course.deleteOne({ _id: course._id, workspaceId: course.workspaceId });
  changed(req);
  res.status(204).end();
});

// ---- Batches ----

export async function serializeBatches(workspaceId: Types.ObjectId, batches: BatchDoc[]) {
  const [courses, teachers, taken] = await Promise.all([
    Course.find({ workspaceId, _id: { $in: batches.map((b) => b.courseId) } }).select('name').lean(),
    namesOf(batches.map((b) => b.teacherId)),
    Enrolment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, status: 'active', batchId: { $in: batches.map((b) => b._id) } } }, { $group: { _id: '$batchId', n: { $sum: 1 } } }]),
  ]);
  const courseOf = byId(courses);
  const count = new Map(taken.map((t) => [String(t._id), t.n]));
  return batches.map((b) => ({
    id: b.id as string,
    name: b.name,
    course: { id: String(b.courseId), name: courseOf.get(String(b.courseId))?.name ?? 'Course' },
    teacher: b.teacherId ? { id: String(b.teacherId), name: teachers.get(String(b.teacherId)) ?? 'Former member' } : null,
    branchId: b.branchId ? String(b.branchId) : null,
    section: b.section ?? '',
    stream: b.stream ?? '',
    room: b.room,
    seats: b.seats,
    taken: count.get(String(b._id)) ?? 0,
    slots: b.slots.map((s) => ({ day: s.day, start: s.start, end: s.end, subjectId: s.subjectId ? String(s.subjectId) : null, teacherId: s.teacherId ? String(s.teacherId) : null, room: s.room ?? '' })),
    startDate: b.startDate,
    endDate: b.endDate ?? null,
    status: b.status,
  }));
}

batchRouter.get('/', requirePermission('students:view'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['active', 'closed']).default('active') }), req.query);
  const batches = await Batch.find({ ...batchScope(req), workspaceId: req.workspace!._id, status }).sort({ name: 1 }).limit(500);
  res.json({ batches: await serializeBatches(req.workspace!._id, batches) });
});

/** Who can teach, and who works on admissions (for the pickers). */
batchRouter.get('/staff', async (req, res) => {
  if (!has(req, 'students:manage') && !has(req, 'batches:manage')) throw forbidden();
  const [teachers, counsellors] = await Promise.all([staffWith(req.workspace!._id, 'attendance:mark'), staffWith(req.workspace!._id, 'students:manage')]);
  res.json({ teachers, counsellors });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');
const batchSchema = z.object({
  courseId: idSchema,
  name: z.string().trim().min(1, 'Enter a name.').max(120),
  teacherId: idSchema.nullable(),
  branchId: idSchema.nullable().optional(),
  section: z.string().trim().max(40).optional(),
  stream: z.string().trim().max(60).optional(),
  room: z.string().trim().max(60),
  seats: z.number().int().min(1, 'Enter the number of seats.').max(5000),
  slots: z.array(z.object({ day: z.number().int().min(0).max(6), start: time, end: time, subjectId: idSchema.nullable().optional(), teacherId: idSchema.nullable().optional(), room: z.string().trim().max(60).optional() }).refine((s) => s.end > s.start, 'A class must end after it starts.')).max(70),
  startDate: daySchema,
  endDate: daySchema.nullable(),
  /** Save although the teacher or room is taken then. */
  allowClash: z.boolean().default(false),
});
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type Slot = BatchDoc['slots'][number];
/** Who teaches a class and where: its own teacher and room, or those of the batch. */
export const placeOf = (b: { teacherId?: Types.ObjectId | null; room: string }, s: { teacherId?: Types.ObjectId | null; room?: string | null }) => ({ teacherId: s.teacherId ?? b.teacherId ?? null, room: s.room || b.room });
/** A screen that only knows days and times must not wipe the subject, teacher and room of a class. */
const withDetails = (next: z.infer<typeof batchSchema>['slots'], old: Slot[]) =>
  next.map((s) => {
    const same = old.find((o) => o.day === s.day && o.start === s.start);
    return { ...s, subjectId: s.subjectId === undefined ? (same?.subjectId ?? null) : s.subjectId, teacherId: s.teacherId === undefined ? (same?.teacherId ?? null) : s.teacherId, room: s.room === undefined ? (same?.room ?? '') : s.room };
  });

/** Other running batches with the same teacher or room at the same time. */
async function clashes(workspaceId: Types.ObjectId, b: Pick<BatchDoc, 'teacherId' | 'room' | 'slots' | 'startDate' | 'endDate'>, ignore: Types.ObjectId | null): Promise<string[]> {
  const others = await Batch.find({ workspaceId, status: 'active', ...(ignore ? { _id: { $ne: ignore } } : {}) }).select('name teacherId room slots startDate endDate').lean();
  const found: string[] = [];
  for (const o of others) {
    if ((o.endDate && o.endDate < b.startDate) || (b.endDate && b.endDate < o.startDate)) continue;
    for (const s of b.slots)
      for (const x of o.slots) {
        if (s.day !== x.day || s.start >= x.end || x.start >= s.end) continue;
        const [mine, theirs] = [placeOf(b, s), placeOf(o, x)];
        const teacher = !!mine.teacherId && !!theirs.teacherId && mine.teacherId.equals(theirs.teacherId);
        if (!teacher && (!mine.room.trim() || mine.room.trim().toLowerCase() !== theirs.room.trim().toLowerCase())) continue;
        found.push(`${teacher ? 'The teacher' : roomName(theirs.room)} is busy on ${DAYS[s.day]} ${x.start}–${x.end} (${o.name}).`);
      }
  }
  return [...new Set(found)];
}
async function check(req: Parameters<typeof loadCourse>[0], input: Partial<z.infer<typeof batchSchema>>, b: Pick<BatchDoc, 'teacherId' | 'room' | 'slots' | 'startDate' | 'endDate'>, ignore: Types.ObjectId | null) {
  if (b.endDate && b.endDate < b.startDate) throw invalid('endDate', 'The batch must end after it starts.');
  const slotTeachers = (input.slots ?? []).flatMap((s) => (s.teacherId ? [s.teacherId] : []));
  if (input.teacherId || slotTeachers.length) {
    const team = new Set((await staffWith(req.workspace!._id, 'attendance:mark')).map((t) => t.id));
    if (input.teacherId && !team.has(input.teacherId)) throw invalid('teacherId', 'Choose a teacher from your team.');
    if (slotTeachers.some((t) => !team.has(t))) throw invalid('slots', 'Choose teachers from your team.');
  }
  const subjects = [...new Set((input.slots ?? []).flatMap((s) => (s.subjectId ? [s.subjectId] : [])))];
  if (subjects.length && (await Subject.countDocuments({ workspaceId: req.workspace!._id, _id: { $in: subjects } })) !== subjects.length) throw invalid('slots', 'Choose subjects from the list.');
  if (input.branchId) await checkBranch(req, input.branchId);
  if (b.slots.some((s, i) => b.slots.some((x, j) => j > i && s.day === x.day && s.start < x.end && x.start < s.end))) throw invalid('slots', 'Two classes of this batch overlap.');
  const problems = input.allowClash ? [] : await clashes(req.workspace!._id, b, ignore);
  if (problems.length) throw new AppError(409, 'TIMETABLE_CLASH', problems.slice(0, 5).join(' '), { clashes: problems });
}

batchRouter.post('/', requirePermission('batches:manage'), async (req, res) => {
  const { allowClash, ...input } = parse(batchSchema, req.body);
  const workspaceId = req.workspace!._id;
  await loadCourse(req, input.courseId);
  const batch = new Batch({ ...input, workspaceId });
  await check(req, { ...input, allowClash }, batch, null);
  await batch.save();
  changed(req);
  res.status(201).json({ batch: (await serializeBatches(workspaceId, [batch]))[0] });
});

batchRouter.get('/:batchId', requirePermission('students:view'), async (req, res) => {
  const batch = await loadBatch(req, req.params.batchId);
  const workspaceId = req.workspace!._id;
  const enrolments = await Enrolment.find({ workspaceId, batchId: batch._id, status: 'active' }).select('studentId').lean();
  const ids = enrolments.map((e) => e.studentId);
  const [students, pct] = await Promise.all([Student.find({ workspaceId, _id: { $in: ids } }).select('name number').sort({ name: 1 }).lean(), attendancePct(workspaceId, ids, { batchId: batch._id })]);
  res.json({ batch: (await serializeBatches(workspaceId, [batch]))[0], students: students.map((s) => ({ id: String(s._id), name: s.name, number: s.number, attendance: pct.get(String(s._id)) ?? null })) });
});

batchRouter.patch('/:batchId', requirePermission('batches:manage'), async (req, res) => {
  const { allowClash, courseId, seats, notify, slots: sentSlots, ...input } = parse(batchSchema.partial().extend({ /** Tell the parents and the teacher what changed, in one message. */ notify: z.boolean().optional() }), req.body);
  const workspaceId = req.workspace!._id;
  const batch = await loadBatch(req, req.params.batchId);
  if (batch.status === 'closed') throw conflict('BATCH_CLOSED', 'This batch is closed.');
  if (courseId && !batch.courseId.equals(courseId)) {
    await loadCourse(req, courseId);
    if (await Enrolment.exists({ workspaceId, batchId: batch._id })) throw invalid('courseId', 'This batch already has students, so its course cannot change.');
    batch.courseId = new Types.ObjectId(courseId);
  }
  const old = { slots: batch.slots.map((s) => ({ day: s.day, start: s.start, end: s.end })), room: batch.room, teacherId: batch.teacherId };
  batch.set(input);
  if (sentSlots) batch.set('slots', withDetails(sentSlots, [...batch.slots]));
  await check(req, { teacherId: batch.isModified('teacherId') ? input.teacherId : null, slots: sentSlots, allowClash }, batch, batch._id);
  if (seats !== undefined && seats !== batch.seats) {
    const ok = await Batch.updateOne({ _id: batch._id, workspaceId, $expr: { $lte: [{ $size: '$seatHolders' }, seats] } }, { $set: { seats } });
    if (!ok.matchedCount) throw invalid('seats', 'More students than that are already in this batch.');
  }
  await batch.save();
  changed(req);
  let told = null;
  if (notify) {
    const key = (s: { day: number; start: string; end: string }) => `${s.day}-${s.start}-${s.end}`;
    const slots = batch.slots.map(key).sort().join() !== old.slots.map(key).sort().join();
    const teacherName = String(old.teacherId) !== String(batch.teacherId) && batch.teacherId ? (await namesOf([batch.teacherId])).get(String(batch.teacherId)) : null;
    const change = [
      slots && (batch.slots.length ? `New timetable: ${[...batch.slots].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start)).map((s) => `${DAYS[s.day]!.slice(0, 3)} ${s.start}-${s.end}`).join(', ')}` : 'There are no regular classes at the moment'),
      batch.room !== old.room && batch.room && `Room: ${batch.room}`,
      teacherName && `Teacher: ${teacherName}`,
    ].filter(Boolean).join('. ');
    if (change) told = await tellBatch(req.workspace!, batch, change, `edu-change:${String(batch._id)}:${batch.updatedAt.getTime()}`);
  }
  res.json({ batch: (await serializeBatches(workspaceId, [(await Batch.findOne({ _id: batch._id, workspaceId }))!]))[0], ...(told ? { told } : {}) });
});

/** Ends the batch: its students completed the course and can join the next one. */
batchRouter.post('/:batchId/close', requirePermission('batches:manage'), async (req, res) => {
  const batch = await loadBatch(req, req.params.batchId);
  const workspaceId = req.workspace!._id;
  // Closed first, so nobody is admitted while the students are being completed.
  await Batch.updateOne({ _id: batch._id, workspaceId }, { $set: { status: 'closed' } });
  const enrolments = await Enrolment.find({ workspaceId, batchId: batch._id, status: 'active' });
  for (const e of enrolments) await endEnrolment(req.workspace!, e, 'completed', '', req.user!.name);
  await audit(req, { workspaceId, action: 'education.batch_closed', targetType: 'batch', targetId: batch.id as string, metadata: { students: enrolments.length } });
  changed(req);
  res.json({ completed: enrolments.length });
});

batchRouter.delete('/:batchId', requirePermission('batches:manage'), async (req, res) => {
  const batch = await loadBatch(req, req.params.batchId);
  const workspaceId = req.workspace!._id;
  // The seat check and the delete are one step: nobody can be admitted in between.
  const gone = (await Enrolment.exists({ workspaceId, batchId: batch._id })) ? null : await Batch.deleteOne({ _id: batch._id, workspaceId, seatHolders: { $size: 0 } });
  if (!gone?.deletedCount) throw conflict('BATCH_IN_USE', 'This batch has or had students. Close it instead.');
  changed(req);
  res.status(204).end();
});

