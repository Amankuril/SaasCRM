import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { Appointment } from '../appointments/appointment.model.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { formatMoney } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { createInvoice } from '../fees/fees.service.js';
import { Conversation } from '../inbox/conversation.model.js';
import { canViewAll, messagePreview, visibilityFilter } from '../inbox/conversation.service.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { Message } from '../messages/message.model.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, storePrivateFile, toPublicPrivateFile } from '../panel/privateFile.service.js';
import { RmCall, RmEmployee } from '../rmdialer/rm.model.js';
import { Counter, Task } from '../tasks/task.model.js';
import { listColumns } from '../tasks/task.routes.js';
import { batchScope, byId, changed, daySchema, escapeRe, has, idSchema, invalid, isTeacher, loadBatch, loadCourse, loadStudent, moneySchema, teacherStudentIds, today } from './access.js';
import { addPlan, admit, checkPlan, endEnrolment, moveBatch } from './admission.service.js';
import { attendancePct } from './attendance.service.js';
import { Attendance, Batch, Course, Enquiry, Enrolment, Student, Test, type EnrolmentDoc, type StudentDoc } from './education.model.js';
import { contactFor, planSchema } from './enquiry.routes.js';

export const studentRouter = Router({ mergeParams: true });
const PER_PAGE = 50;

const listSchema = z.object({ q: z.string().trim().max(100).default(''), status: z.enum(['active', 'completed', 'left', 'all']).default('active'), courseId: idSchema.optional(), batchId: idSchema.optional(), page: z.coerce.number().int().min(1).default(1) });
studentRouter.get('/', requirePermission('students:view'), async (req, res) => {
  const input = parse(listSchema, req.query);
  const workspaceId = req.workspace!._id;
  const teacher = isTeacher(req);
  const and: Record<string, unknown>[] = [];
  if (teacher) and.push({ _id: { $in: await teacherStudentIds(req) } });
  if (input.batchId || input.courseId) {
    if (input.batchId) await loadBatch(req, input.batchId);
    and.push({ _id: { $in: await Enrolment.distinct('studentId', { workspaceId, ...(input.batchId ? { batchId: new Types.ObjectId(input.batchId) } : {}), ...(input.courseId ? { courseId: new Types.ObjectId(input.courseId) } : {}), ...(input.status === 'active' ? { status: 'active' as const } : {}) }) } });
  }
  if (input.q) {
    const rx = { $regex: escapeRe(input.q), $options: 'i' };
    const digits = input.q.replace(/\D/g, '');
    // Teachers do not see phone numbers, so they cannot search by them either.
    const contacts = !teacher && digits.length >= 3 ? await Contact.find({ workspaceId, phoneE164: { $regex: digits } }).select('_id').limit(1000).lean() : [];
    and.push({ $or: [{ name: rx }, ...(teacher ? [] : [{ guardianName: rx }, { contactId: { $in: contacts.map((c) => c._id) } }]), ...(/^\d{1,9}$/.test(input.q) ? [{ number: Number(input.q) }] : [])] });
  }
  const filter = { workspaceId, ...(input.status === 'all' ? {} : { status: input.status }), ...(and.length ? { $and: and } : {}) };
  const [rows, total] = await Promise.all([Student.find(filter).sort({ name: 1, _id: 1 }).skip((input.page - 1) * PER_PAGE).limit(PER_PAGE).select('-events'), Student.countDocuments(filter)]);
  const ids = rows.map((s) => s._id);
  const [contacts, enrolments, due] = await Promise.all([
    teacher ? [] : Contact.find({ workspaceId, _id: { $in: rows.map((s) => s.contactId) } }).select('phoneE164').lean(),
    Enrolment.find({ workspaceId, studentId: { $in: ids }, status: 'active' }).lean(),
    has(req, 'fees:view') ? FeeInvoice.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectId: { $in: ids }, status: { $in: ['open', 'partial'] } } }, { $group: { _id: '$subjectId', n: { $sum: { $subtract: ['$total', '$paid'] } } } }]) : [],
  ]);
  const [courses, batches] = await Promise.all([Course.find({ workspaceId, _id: { $in: enrolments.map((e) => e.courseId) } }).select('name').lean(), Batch.find({ ...batchScope(req), workspaceId, _id: { $in: enrolments.map((e) => e.batchId) } }).select('name').lean()]);
  const [contactOf, courseOf, batchOf] = [byId(contacts), byId(courses), byId(batches)];
  const dueOf = new Map(due.map((d) => [String(d._id), d.n]));
  res.json({
    students: rows.map((s) => ({
      id: s.id as string,
      number: s.number,
      name: s.name,
      status: s.status,
      guardianName: teacher ? '' : s.guardianName,
      phone: contactOf.get(String(s.contactId))?.phoneE164 ?? null,
      courses: enrolments.filter((e) => e.studentId.equals(s._id) && (!teacher || batchOf.has(String(e.batchId)))).map((e) => ({ course: courseOf.get(String(e.courseId))?.name ?? 'Course', batch: batchOf.get(String(e.batchId))?.name ?? null })),
      due: has(req, 'fees:view') ? (dueOf.get(String(s._id)) ?? 0) : null,
    })),
    total,
    pages: Math.max(1, Math.ceil(total / PER_PAGE)),
  });
});

const personSchema = z.object({
  name: z.string().trim().min(1, "Enter the student's name.").max(120),
  guardianName: z.string().trim().max(120).default(''),
  guardianRelation: z.string().trim().max(40).default(''),
  birthDate: daySchema.nullable().default(null),
  address: z.string().trim().max(500).default(''),
});
const enrolSchema = z.object({ courseId: idSchema, batchId: idSchema.nullable().default(null), startedOn: daySchema.optional(), plan: planSchema.nullable().default(null), welcome: z.boolean().default(true), /** Made once per form, so a double click counts once. */ key: z.string().min(8).max(80) });

async function enrolInput(req: Request, input: z.infer<typeof enrolSchema>) {
  const course = await loadCourse(req, input.courseId);
  const batch = input.batchId ? await loadBatch(req, input.batchId) : null;
  if (batch && !batch.courseId.equals(course._id)) throw invalid('batchId', 'Choose a batch of this course.');
  if (input.plan) {
    checkPlan(input.plan, course, has(req, 'fees:manage'));
    await assertFeature(req.workspace!._id, 'fees');
  }
  return { course, batch, plan: input.plan, startedOn: input.startedOn ?? today(req), welcome: input.welcome, actor: { id: req.user!._id, name: req.user!.name } };
}

/** A student who never was an enquiry, for example everyone already studying here. */
studentRouter.post('/', requirePermission('students:manage'), async (req, res) => {
  const { phone, ...input } = parse(personSchema.merge(enrolSchema).extend({ phone: z.string().trim().min(5, "Enter the parent's phone number.").max(30) }), req.body);
  const enrol = await enrolInput(req, input);
  const { contact } = await contactFor(req, phone, input.guardianName || input.name);
  const r = await admit(req.workspace!, { ...enrol, key: `form:${input.key}`, student: { name: input.name, guardianName: input.guardianName, guardianRelation: input.guardianRelation, birthDate: input.birthDate, address: input.address, contactId: contact._id } });
  if (r.created) await audit(req, { workspaceId: req.workspace!._id, action: 'education.student_added', targetType: 'student', targetId: r.student.id as string, metadata: { course: enrol.course.name, discount: input.plan?.discount ?? 0 } });
  changed(req);
  res.status(r.created ? 201 : 200).json({ studentId: r.student.id as string, already: !r.created, message: r.message });
});

const DAY_ITEMS = 30;
async function timeline(req: Request, s: StudentDoc) {
  const workspaceId = req.workspace!._id;
  const { contactId } = s;
  const viewAll = canViewAll(req.membership!);
  // Chats and calls follow the inbox rules: counsellors see their own and unassigned ones.
  const [chat, employees] = await Promise.all([Conversation.findOne({ workspaceId, contactId, ...visibilityFilter(req.membership!) }).select('_id').lean(), viewAll ? null : RmEmployee.find({ workspaceId, userId: req.user!._id }).select('rmUserId').lean()]);
  const [messages, calls, visits, payments, absences] = await Promise.all([
    chat ? Message.find({ workspaceId, contactId }).sort({ createdAt: -1 }).limit(DAY_ITEMS).select('direction type content createdAt').lean() : [],
    has(req, 'calling:view') ? RmCall.find({ workspaceId, contactId, ...(employees ? { 'employee.id': { $in: employees.map((e) => e.rmUserId) } } : {}) }).sort({ callAt: -1 }).limit(DAY_ITEMS).select('callType callAt durationSeconds connected outcome').lean() : [],
    Appointment.find({ workspaceId, contactId }).sort({ startAt: -1 }).limit(DAY_ITEMS).select('service startAt status').lean(),
    has(req, 'fees:view') ? FeePayment.find({ workspaceId, subjectId: s._id }).sort({ createdAt: -1 }).limit(DAY_ITEMS).lean() : [],
    Attendance.find({ workspaceId, marks: { $elemMatch: { studentId: s._id, status: 'absent' } } }).sort({ day: -1 }).limit(DAY_ITEMS).select('day createdAt').lean(),
  ]);
  const cur = req.workspace!.currency;
  return [
    ...s.events.map((e) => ({ at: e.at, kind: e.kind as string, text: e.text, by: e.by ?? null })),
    ...messages.map((m) => ({ at: m.createdAt, kind: m.direction === 'inbound' ? 'message_in' : 'message_out', text: messagePreview(m.type, (m.content ?? {}) as Record<string, unknown>), by: null })),
    ...calls.map((c) => ({ at: c.callAt, kind: 'call', text: `${c.connected ? `Call, ${Math.max(1, Math.round(c.durationSeconds / 60))} min` : 'Call not answered'}${c.outcome ? ` · ${c.outcome}` : ''}`, by: null })),
    ...visits.map((a) => ({ at: a.startAt, kind: 'visit', text: `${a.service} (${a.status.replace('_', ' ')})`, by: null })),
    ...payments.map((p) => ({ at: p.createdAt, kind: 'payment', text: `${p.mistake ? 'Correction: removed' : p.type === 'refund' ? 'Refunded' : 'Paid'} ${formatMoney(p.amount, cur)} (${p.method}), receipt ${p.receipt}`, by: p.by ?? null })),
    ...absences.map((a) => ({ at: a.createdAt, kind: 'absent', text: `Absent on ${a.day}`, by: null })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 80);
}

async function detail(req: Request, s: StudentDoc) {
  const workspaceId = req.workspace!._id;
  const teacher = isTeacher(req);
  const manage = has(req, 'students:manage');
  const all = await Enrolment.find({ workspaceId, studentId: s._id }).sort({ startedOn: -1, _id: -1 });
  const batches = byId(await Batch.find({ ...batchScope(req), workspaceId, _id: { $in: all.map((e) => e.batchId) } }).lean());
  // A teacher sees only what happened in their own batches.
  const enrolments = teacher ? all.filter((e) => batches.has(String(e.batchId))) : all;
  const inBatches = teacher ? { $in: [...batches.values()].map((b) => b._id) } : undefined;
  const [courses, contact, pct, days, tests, files, referred, referrer, activity] = await Promise.all([
    Course.find({ workspaceId, _id: { $in: enrolments.map((e) => e.courseId) } }).select('name').lean(),
    teacher ? null : Contact.findOne({ _id: s.contactId, workspaceId }).select('name profileName phoneE164').lean(),
    attendancePct(workspaceId, [s._id], inBatches ? { batchId: inBatches } : {}),
    Attendance.find({ workspaceId, 'marks.studentId': s._id, ...(inBatches ? { batchId: inBatches } : {}) }).sort({ day: -1 }).limit(DAY_ITEMS).lean(),
    Test.find({ workspaceId, 'results.studentId': s._id, ...(inBatches ? { batchId: inBatches } : {}) }).sort({ day: -1 }).limit(DAY_ITEMS).lean(),
    manage ? PrivateFile.find({ workspaceId, ownerId: s._id, scope: 'student' }).sort({ createdAt: -1 }).limit(100) : [],
    manage ? Promise.all([Student.find({ workspaceId, referredBy: s._id }).select('name').lean(), Enquiry.find({ workspaceId, referredBy: s._id, status: 'open' }).select('_id').lean()]) : null,
    manage && s.referredBy ? Student.findOne({ _id: s.referredBy, workspaceId }).select('name').lean() : null,
    manage ? timeline(req, s) : null,
  ]);
  const courseOf = byId(courses);
  return {
    student: {
      id: s.id as string,
      number: s.number,
      name: s.name,
      status: s.status,
      joinedOn: s.joinedOn,
      guardianName: teacher ? '' : s.guardianName,
      guardianRelation: teacher ? '' : s.guardianRelation,
      contact: contact ? { id: String(contact._id), name: contact.name || contact.profileName || contact.phoneE164, phone: contact.phoneE164 } : null,
      phone: teacher ? null : (s.phone ?? null),
      birthDate: teacher ? null : (s.birthDate ?? null),
      address: teacher ? '' : s.address,
      referredBy: referrer ? { id: String(referrer._id), name: referrer.name } : null,
    },
    enrolments: enrolments.map((e) => ({
      id: e.id as string,
      course: { id: String(e.courseId), name: courseOf.get(String(e.courseId))?.name ?? 'Course' },
      batch: e.batchId ? { id: String(e.batchId), name: batches.get(String(e.batchId))?.name ?? 'Batch' } : null,
      status: e.status,
      startedOn: e.startedOn,
      endedOn: e.endedOn ?? null,
      endReason: e.endReason,
      hasPlan: !!e.plan && e.billed,
      endsOn: batches.get(String(e.batchId))?.endDate ?? null,
    })),
    attendance: { pct: pct.get(String(s._id)) ?? null, recent: days.map((d) => ({ day: d.day, status: d.marks.find((m) => m.studentId.equals(s._id))!.status })) },
    tests: tests.map((t) => ({ id: String(t._id), name: t.name, day: t.day, maxMarks: t.maxMarks, marks: t.results.find((r) => r.studentId.equals(s._id))?.marks ?? null })),
    files: files.map(toPublicPrivateFile),
    referred: referred ? { students: referred[0].map((x) => ({ id: String(x._id), name: x.name })), openEnquiries: referred[1].length } : null,
    timeline: activity,
  };
}

studentRouter.get('/:studentId', requirePermission('students:view'), async (req, res) => {
  res.json(await detail(req, await loadStudent(req, req.params.studentId)));
});

const editSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the student's name.").max(120),
    guardianName: z.string().trim().max(120),
    guardianRelation: z.string().trim().max(40),
    birthDate: daySchema.nullable(),
    address: z.string().trim().max(500),
    /** The student's own number. */
    phone: z.string().trim().max(30),
    /** The parent's number: another number is another contact. */
    contactPhone: z.string().trim().min(5, "Enter the parent's phone number.").max(30),
  })
  .partial();
studentRouter.patch('/:studentId', requirePermission('students:manage'), async (req, res) => {
  const { phone, contactPhone, ...input } = parse(editSchema, req.body);
  const workspaceId = req.workspace!._id;
  const s = await loadStudent(req, req.params.studentId);
  s.set(input);
  if (phone !== undefined) {
    const own = phone ? normalizePhone(phone, req.workspace!.country) : null;
    if (phone && !own) throw invalid('phone', 'Enter a valid phone number.');
    s.phone = own;
  }
  if (contactPhone) {
    const { contact } = await contactFor(req, contactPhone, s.guardianName || s.name);
    if (!contact._id.equals(s.contactId)) {
      s.contactId = contact._id;
      s.events.push({ at: new Date(), kind: 'event', text: `Parent's number changed to ${contact.phoneE164}`, by: req.user!.name });
    }
  }
  await s.save();
  // Unpaid bills follow the name and the number.
  await FeeInvoice.updateMany({ workspaceId, subjectId: s._id, status: { $in: ['open', 'partial'] } }, { $set: { subjectName: s.name, contactId: s.contactId } });
  changed(req);
  res.json(await detail(req, s));
});

/** Joins the next course, or the same one again after it was completed. */
studentRouter.post('/:studentId/enrolments', requirePermission('students:manage'), async (req, res) => {
  const input = parse(enrolSchema, req.body);
  const s = await loadStudent(req, req.params.studentId);
  const enrol = await enrolInput(req, input);
  const r = await admit(req.workspace!, { ...enrol, key: `enrol:${s.id as string}:${input.key}`, student: s });
  if (r.created) await audit(req, { workspaceId: s.workspaceId, action: 'education.student_enrolled', targetType: 'student', targetId: s.id as string, metadata: { course: enrol.course.name, discount: input.plan?.discount ?? 0 } });
  changed(req);
  res.status(r.created ? 201 : 200).json({ ...(await detail(req, r.student)), message: r.message });
});

async function loadEnrolment(req: Request, s: StudentDoc): Promise<EnrolmentDoc> {
  const e = await Enrolment.findOne({ _id: objectId(req.params.enrolmentId, 'Course'), workspaceId: s.workspaceId, studentId: s._id });
  if (!e) throw notFound('Course not found.');
  if (e.status !== 'active') throw conflict('COURSE_ENDED', 'This course has already ended for the student.');
  return e;
}
const reload = async (req: Request, s: StudentDoc) => {
  changed(req);
  return detail(req, (await Student.findOne({ _id: s._id, workspaceId: s.workspaceId }))!);
};

studentRouter.post('/:studentId/enrolments/:enrolmentId/move', requirePermission('students:manage'), async (req, res) => {
  const { batchId } = parse(z.object({ batchId: idSchema }), req.body);
  const s = await loadStudent(req, req.params.studentId);
  await moveBatch(req.workspace!, await loadEnrolment(req, s), await loadBatch(req, batchId), req.user!.name);
  res.json(await reload(req, s));
});
studentRouter.post('/:studentId/enrolments/:enrolmentId/end', requirePermission('students:manage'), async (req, res) => {
  const input = parse(z.object({ as: z.enum(['completed', 'left']), reason: z.string().trim().max(300).default('') }), req.body);
  if (input.as === 'left' && !input.reason) throw invalid('reason', 'Say why the student left.');
  const s = await loadStudent(req, req.params.studentId);
  await endEnrolment(req.workspace!, await loadEnrolment(req, s), input.as, input.reason, req.user!.name);
  await audit(req, { workspaceId: s.workspaceId, action: `education.student_${input.as}`, targetType: 'student', targetId: s.id as string, metadata: { reason: input.reason } });
  res.json(await reload(req, s));
});
studentRouter.post('/:studentId/enrolments/:enrolmentId/plan', requirePermission('students:manage'), async (req, res) => {
  const { plan } = parse(z.object({ plan: planSchema }), req.body);
  const s = await loadStudent(req, req.params.studentId);
  const e = await loadEnrolment(req, s);
  checkPlan(plan, await loadCourse(req, String(e.courseId)), has(req, 'fees:manage'));
  await assertFeature(s.workspaceId, 'fees');
  await addPlan(req.workspace!, e, plan, { id: req.user!._id, name: req.user!.name });
  await audit(req, { workspaceId: s.workspaceId, action: 'education.fee_plan_added', targetType: 'student', targetId: s.id as string, metadata: { fee: plan.fee, discount: plan.discount } });
  res.json(await reload(req, s));
});

/** One more bill: books, exam fee, late fee. */
studentRouter.post('/:studentId/charges', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(z.object({ title: z.string().trim().min(1, 'What is it for?').max(200), amount: moneySchema.min(1, 'Enter an amount.'), dueDate: daySchema }), req.body);
  const s = await loadStudent(req, req.params.studentId);
  await assertFeature(s.workspaceId, 'fees');
  const bill = await createInvoice(req.workspace!, { subjectType: 'student', subjectId: s._id, subjectName: s.name, contactId: s.contactId, title: input.title, items: [{ name: input.title, quantity: 1, price: input.amount }], dueDate: input.dueDate, by: req.user!.name, userId: req.user!._id });
  await audit(req, { workspaceId: s.workspaceId, action: 'education.charge_added', targetType: 'fee_invoice', targetId: bill.id as string, metadata: { amount: input.amount } });
  changed(req);
  res.status(201).json({ invoiceId: bill.id as string });
});

/** A note, or a complaint: that also opens a ticket on the task board. */
studentRouter.post('/:studentId/notes', requirePermission('students:manage'), async (req, res) => {
  const { kind, text } = parse(z.object({ kind: z.enum(['note', 'complaint']), text: z.string().trim().min(1, 'Write something first.').max(2000) }), req.body);
  const s = await loadStudent(req, req.params.studentId);
  const workspaceId = s.workspaceId;
  let ticket: number | null = null;
  if (kind === 'complaint') {
    const columns = await listColumns(workspaceId);
    const column = columns.find((c) => !c.isDone) ?? columns[0]!;
    const [counter, last] = await Promise.all([Counter.findOneAndUpdate({ workspaceId, name: 'task' }, { $inc: { seq: 1 } }, { upsert: true, new: true }), Task.findOne({ workspaceId, status: column.key }).sort({ position: -1 }).select('position').lean()]);
    ticket = counter.seq;
    await Task.create({ workspaceId, number: ticket, type: 'ticket', title: `Complaint: ${s.name}`, description: text, status: column.key, priority: 'high', contactId: s.contactId, position: (last?.position ?? 0) + 1, createdBy: req.user!._id });
    publish(String(workspaceId), { type: 'tasks.changed' });
  }
  await Student.updateOne({ _id: s._id, workspaceId }, { $push: { events: { at: new Date(), kind, text: ticket ? `${text.slice(0, 1950)} (ticket #${ticket})` : text, by: req.user!.name } } });
  res.status(201).json({ ...(await reload(req, s)), ticket });
});

studentRouter.post('/:studentId/files', requirePermission('students:manage'), express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const file = await storePrivateFile({ workspaceId: s.workspaceId, userId: req.user!._id, scope: 'student', ownerId: s._id, label: String(req.query.label ?? '').trim().slice(0, 100), name: uploadFileName(req.headers['x-file-name'], 'document'), mimeType: String(req.headers['content-type'] ?? '').split(';')[0]!.trim(), data: req.body });
  await audit(req, { workspaceId: s.workspaceId, action: 'education.file_added', targetType: 'student', targetId: s.id as string, metadata: { name: file.name } });
  changed(req);
  res.status(201).json({ file: toPublicPrivateFile(file) });
});
studentRouter.delete('/:studentId/files/:fileId', requirePermission('students:manage'), async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: s.workspaceId, ownerId: s._id, scope: 'student' });
  if (!file) throw notFound('File not found.');
  await deletePrivateFile(file);
  await audit(req, { workspaceId: s.workspaceId, action: 'education.file_deleted', targetType: 'student', targetId: s.id as string, metadata: { name: file.name } });
  changed(req);
  res.status(204).end();
});
