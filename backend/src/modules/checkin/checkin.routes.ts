import { Router } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { changed, idSchema, invalid, isTeacher, loadBatch, loadStudent, studentScope, teacherStudentIds, today } from '../education/access.js';
import { Enrolment, Student } from '../education/education.model.js';
import { Machine, Punch } from './checkin.model.js';
import { LATE_AFTER, cardOf, checkIn } from './checkin.service.js';

/** ID cards, scans and attendance machines. */
export const checkinRouter = Router({ mergeParams: true });
checkinRouter.use(requirePermission('attendance:mark'));

checkinRouter.get('/', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const day = today(req);
  const mine = isTeacher(req) ? { studentId: { $in: await teacherStudentIds(req) } } : {};
  const [punches, people] = await Promise.all([Punch.find({ workspaceId, day, ...mine }).sort({ at: -1 }).limit(30).lean(), Punch.distinct('studentId', { workspaceId, day, ...mine })]);
  const students = await Student.find({ workspaceId, _id: { $in: punches.map((p) => p.studentId) } }).select('name number').lean();
  res.json({
    lateAfter: LATE_AFTER,
    came: people.length,
    recent: punches.flatMap((p) => {
      const s = students.find((x) => x._id.equals(p.studentId));
      return s ? [{ id: String(p._id), at: p.at, via: p.via, by: p.by, student: { id: String(s._id), name: s.name, number: s.number } }] : [];
    }),
  });
});

/** The code of a card, or the student's number typed by hand. */
checkinRouter.post('/scan', async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().min(1, 'Scan a card or type the number.').max(200) }), req.body);
  const workspaceId = req.workspace!._id;
  const key = /^ZCID:([\w-]{16})$/.exec(code)?.[1];
  const number = /^\d{1,9}$/.test(code) ? Number(code) : null;
  const s = key || number !== null ? await Student.findOne({ ...studentScope(req), workspaceId, ...(key ? { cardKey: key } : { number: number! }) }) : null;
  if (!s || (isTeacher(req) && !(await teacherStudentIds(req)).some((x) => x.equals(s._id)))) throw notFound(key ? 'This card belongs to nobody here. It may be an old card.' : number !== null ? 'No student with this number.' : 'This is not an ID card of this institute.');
  if (s.status !== 'active' || s.archivedAt) throw conflict('NOT_ACTIVE', `${s.name} (#${s.number}) is not an active student.`);
  const at = new Date();
  res.json({ student: { id: s.id as string, name: s.name, number: s.number, photoId: s.photoId ? String(s.photoId) : null }, at, ...(await checkIn(req.workspace!, s, at, key ? 'card' : 'number', req.user!.name)) });
});

/** Everybody of a batch with the code for their card. */
checkinRouter.get('/cards', async (req, res) => {
  const { batchId } = parse(z.object({ batchId: idSchema }), req.query);
  const batch = await loadBatch(req, batchId);
  const workspaceId = req.workspace!._id;
  const ids = await Enrolment.distinct('studentId', { workspaceId, batchId: batch._id, status: 'active' });
  const students = await Student.find({ workspaceId, _id: { $in: ids }, status: 'active' }).sort({ name: 1 }).limit(500).lean();
  const cards = [];
  for (const s of students) cards.push({ id: String(s._id), name: s.name, number: s.number, rollNo: s.rollNo ?? '', photoId: s.photoId ? String(s.photoId) : null, guardianName: s.guardianName, emergencyPhone: s.emergencyPhone ?? null, code: await cardOf(workspaceId, s._id) });
  res.json({ batch: { id: batch.id as string, name: batch.name }, cards });
});
checkinRouter.get('/cards/:studentId', async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  res.json({ code: await cardOf(req.workspace!._id, s._id) });
});
/** After a card was lost: the old one stops working. */
checkinRouter.post('/cards/:studentId/renew', requirePermission('students:manage'), async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const code = await cardOf(req.workspace!._id, s._id, true);
  changed(req);
  res.json({ code });
});

// ---- Machines ----

const manage = requirePermission('batches:manage');
checkinRouter.get('/machines', manage, async (req, res) => {
  const list = await Machine.find({ workspaceId: req.workspace!._id }).sort({ name: 1 });
  res.json({ machines: list.map((m) => ({ id: m.id as string, name: m.name, serial: m.serial, lastSeenAt: m.lastSeenAt ?? null, lastPunchAt: m.lastPunchAt ?? null, unknown: m.unknown })) });
});
checkinRouter.post('/machines', manage, async (req, res) => {
  const input = parse(z.object({ name: z.string().trim().min(1, 'Enter a name.').max(60), serial: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{5,40}$/, 'Copy the serial number from the machine: Menu > System info.') }), req.body);
  if ((await Machine.countDocuments({ workspaceId: req.workspace!._id })) >= 50) throw conflict('TOO_MANY', 'At most 50 machines.');
  const m = await Machine.create({ ...input, workspaceId: req.workspace!._id }).catch((err: { code?: number }) => {
    if (err.code === 11000) throw invalid('serial', 'This machine was added already. If it is not in your list, ask support.');
    throw err;
  });
  await audit(req, { workspaceId: req.workspace!._id, action: 'attendance.machine_added', targetType: 'machine', targetId: String(m._id), metadata: { serial: input.serial } });
  changed(req);
  res.status(201).json({ id: String(m._id) });
});
checkinRouter.delete('/machines/:machineId', manage, async (req, res) => {
  const m = await Machine.findOneAndDelete({ _id: objectId(req.params.machineId, 'Machine'), workspaceId: req.workspace!._id });
  if (!m) throw notFound('Machine not found.');
  await audit(req, { workspaceId: req.workspace!._id, action: 'attendance.machine_removed', targetType: 'machine', targetId: String(m._id), metadata: { serial: m.serial } });
  changed(req);
  res.status(204).end();
});
