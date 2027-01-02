import { Types } from 'mongoose';
import { AppError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { publish } from '../../../realtime/bus.js';
import { AuditLog } from '../../audit/auditLog.model.js';
import { assertWithinLimit } from '../../billing/billing.service.js';
import { Contact } from '../../contacts/contact.model.js';
import { findOrCreateContact } from '../../contacts/contact.service.js';
import { FeeInvoice, FeePayment, type FeeMethod } from '../../fees/fees.model.js';
import { cancelInvoice, createInvoice, recordPayment, recordRefund } from '../../fees/fees.service.js';
import { Conversation } from '../../inbox/conversation.model.js';
import { Invitation } from '../../invitations/invitation.model.js';
import { Workspace, type WorkspaceDoc } from '../../workspaces/workspace.model.js';
import { admit, releaseSeat } from '../admission.service.js';
import { Admission, Attendance, Batch, Course, Enquiry, Enrolment, Student, Test, openKeyOf, type EnquirySource } from '../education.model.js';
import { Guardian } from '../guardian.routes.js';
import { EduImport, EduImportRow, type ImportDoc, type ImportRowDoc } from './import.model.js';

type Data = Record<string, string | number | null>;
interface Result {
  outcome: 'created' | 'updated' | 'skipped';
  message?: string;
  made?: Record<string, unknown>;
}
interface Ctx {
  ws: WorkspaceDoc;
  job: ImportDoc;
  merge: boolean;
}
const oid = (v: unknown) => new Types.ObjectId(String(v));
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const AT_ONCE = 8;
const notify = (job: ImportDoc) => publish(String(job.workspaceId), { type: 'panel.changed' });

/** Groups that must not run at the same time (one family, one class) are done row by row; different groups side by side. */
async function inGroups(rows: ImportRowDoc[], keyOf: (r: ImportRowDoc) => string, each: (group: ImportRowDoc[]) => Promise<void>, step: () => Promise<void>) {
  const groups = [...rows.reduce((m, r) => m.set(keyOf(r), [...(m.get(keyOf(r)) ?? []), r]), new Map<string, ImportRowDoc[]>()).values()];
  for (let i = 0; i < groups.length; i += AT_ONCE) {
    await Promise.all(groups.slice(i, i + AT_ONCE).map(each));
    if (i % (AT_ONCE * 25) === 0) await step();
  }
}

/** Saves the rows that were fine in the preview. Runs in the background; a retry goes on with the rows that are left. */
export async function runImport(data: { workspaceId: string; importId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const [job, ws] = await Promise.all([EduImport.findOne({ _id: data.importId, workspaceId, status: 'running' }), Workspace.findById(workspaceId)]);
  if (!job || !ws) return;
  const ctx: Ctx = { ws, job, merge: job.options!.duplicates === 'merge' };
  const where = { workspaceId, importId: job._id };
  try {
    const todo = { ...where, state: { $in: ['ok' as const, 'duplicate' as const] }, outcome: null };
    if (job.kind === 'leads' || job.kind === 'students') {
      const fresh = new Set((await EduImportRow.find({ ...todo, state: 'ok' }).select('data.phone').lean()).map((r) => str((r.data as Data).phone)));
      const known = await Contact.countDocuments({ workspaceId, phoneE164: { $in: [...fresh] } });
      if (fresh.size > known) await assertWithinLimit(workspaceId, 'contacts', await Contact.countDocuments({ workspaceId }), fresh.size - known);
    }
    // Duplicates are left alone unless "fill in what is missing" was chosen.
    if (!ctx.merge) await EduImportRow.updateMany({ ...todo, state: 'duplicate' }, { $set: { outcome: 'skipped' } });
    const rows = await EduImportRow.find(todo).sort({ n: 1 });
    const count = async () => {
      const done = await EduImportRow.aggregate<{ _id: string; n: number }>([{ $match: { ...where, outcome: { $ne: null } } }, { $group: { _id: '$outcome', n: { $sum: 1 } } }]);
      const n = (o: string) => done.find((d) => d._id === o)?.n ?? 0;
      await EduImport.updateOne({ _id: job._id, workspaceId }, { $set: { report: { created: n('created'), updated: n('updated'), skipped: n('skipped'), failed: n('failed') } } });
      notify(job);
    };
    const one = async (row: ImportRowDoc, fn: () => Promise<Result>) => {
      let r: { outcome: 'created' | 'updated' | 'skipped' | 'failed'; message?: string; made?: Record<string, unknown> };
      try {
        r = await fn();
      } catch (err) {
        if (!(err instanceof AppError)) logger.warn({ err, importId: data.importId, row: row.n }, 'Import row failed');
        r = { outcome: 'failed', message: err instanceof AppError ? err.message : 'This row could not be saved. Try it again on its own.' };
      }
      await EduImportRow.updateOne({ _id: row._id, workspaceId }, { $set: { outcome: r.outcome, message: r.message ?? null, made: r.made ?? null } });
    };
    const d = (r: ImportRowDoc) => r.data as Data;
    if (job.kind === 'attendance' || job.kind === 'marks') {
      const save = job.kind === 'attendance' ? saveAttendance : saveMarks;
      await inGroups(rows, (r) => `${str(d(r).batchId)}:${str(d(r).day)}:${str(d(r).test).toLowerCase()}`, (g) => save(ctx, g), count);
    } else {
      const save = { leads: saveLead, students: saveStudent, parents: saveParent, fees: saveFee, staff: saveStaff, timetable: saveSlot }[job.kind];
      const turn = { n: 0 };
      await inGroups(rows, (r) => str(d(r).phone || d(r).studentId || d(r).email || d(r).batchId), async (g) => {
        for (const row of g) await one(row, () => save(ctx, row, d(row), turn));
      }, count);
    }
    await count();
    await EduImport.updateOne({ _id: job._id, workspaceId }, { $set: { status: 'done', finishedAt: new Date(), error: null } });
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, importId: data.importId }, 'Import failed');
    await EduImport.updateOne({ _id: job._id, workspaceId }, { $set: { status: 'failed', finishedAt: new Date(), error: err instanceof AppError ? err.message : 'The upload stopped. What was saved is in the report; start it again to go on with the rest.' } });
  }
  publish(String(workspaceId), { type: 'contacts.changed' });
  notify(job);
}

const SOURCE = 'import';
async function contactOf(ctx: Ctx, phone: string, name: string, email: string) {
  const isNew = !(await Contact.exists({ workspaceId: ctx.ws._id, phoneE164: phone }));
  const contact = await findOrCreateContact(ctx.ws._id, phone, SOURCE);
  const set = { ...(name && !contact.name ? { name } : {}), ...(email && !contact.email ? { email } : {}) };
  if (Object.keys(set).length) await Contact.updateOne({ _id: contact._id, workspaceId: ctx.ws._id }, { $set: set });
  return { contact, isNew };
}

async function saveLead(ctx: Ctx, row: ImportRowDoc, d: Data, turn: { n: number }): Promise<Result> {
  const workspaceId = ctx.ws._id;
  const { contact, isNew } = await contactOf(ctx, str(d.phone), str(d.name), str(d.email));
  const extra = { courseId: d.courseId ? oid(d.courseId) : null, parentName: str(d.parentName), parentPhone: d.parentPhone as string | null, school: str(d.school), qualification: str(d.qualification), location: str(d.location), note: str(d.note) };
  const open = await Enquiry.findOne({ workspaceId, contactId: contact._id, status: 'open' }).sort({ createdAt: 1 });
  if (open) {
    const before: Record<string, unknown> = {};
    for (const [k, v] of Object.entries({ ...extra, studentName: str(d.name) })) {
      if (!v || open.get(k)) continue;
      before[k] = open.get(k) ?? null;
      open.set(k, v);
    }
    if (!Object.keys(before).length) return { outcome: 'skipped', message: 'Nothing new in this row.' };
    open.openKey = openKeyOf(contact._id, open.courseId, open.studentName);
    await open.save();
    return { outcome: 'updated', made: { enquiryId: String(open._id), before } };
  }
  const assign = ctx.job.options!.assign ?? [];
  const ownerId = assign.length ? assign[turn.n++ % assign.length]! : (contact.ownerId ?? null);
  const enquiry = await Enquiry.create({ ...extra, workspaceId, contactId: contact._id, studentName: str(d.name), source: (d.source as EnquirySource | null) ?? 'import', ownerId, branchId: ctx.job.options!.branchId ?? null, stage: 'new', openKey: openKeyOf(contact._id, extra.courseId, str(d.name)), createdBy: ctx.job.userId, importId: ctx.job._id, events: [{ at: new Date(), text: `Added from ${ctx.job.fileName}`.slice(0, 500), by: ctx.job.userName }] });
  return { outcome: 'created', made: { enquiryId: String(enquiry._id), ...(isNew ? { contactId: String(contact._id) } : {}) } };
}

async function saveStudent(ctx: Ctx, row: ImportRowDoc, d: Data): Promise<Result> {
  const workspaceId = ctx.ws._id;
  const { contact, isNew } = await contactOf(ctx, str(d.phone), str(d.guardianName) || str(d.name), str(d.email));
  const extra = { guardianName: str(d.guardianName), guardianRelation: str(d.guardianRelation), birthDate: d.birthDate as string | null, address: str(d.address), gender: d.gender as 'male' | null, rollNo: str(d.rollNo), email: str(d.email), phone: d.studentPhone as string | null };
  const old = await Student.findOne({ workspaceId, contactId: contact._id, name: { $regex: `^${str(d.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
  if (old) {
    // A retry after a crash finds the student it made itself: that admission is finished below.
    if (!old.importId?.equals(ctx.job._id)) {
      const before: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(extra)) {
        if (!v || old.get(k)) continue;
        before[k] = old.get(k) ?? null;
        old.set(k, v);
      }
      if (!Object.keys(before).length) return { outcome: 'skipped', message: 'Nothing new in this row.' };
      await old.save();
      return { outcome: 'updated', made: { studentId: String(old._id), before } };
    }
  }
  const [course, batch] = await Promise.all([Course.findOne({ _id: d.courseId, workspaceId }), d.batchId ? Batch.findOne({ _id: d.batchId, workspaceId }) : null]);
  if (!course) throw new AppError(400, 'COURSE_GONE', 'This course was deleted.');
  const r = await admit(ctx.ws, { key: `import:${String(ctx.job._id)}:${row.n}`, course, batch, plan: null, startedOn: str(d.joinedOn), welcome: false, actor: { id: ctx.job.userId, name: ctx.job.userName }, student: { ...extra, name: str(d.name), contactId: contact._id, branchId: ctx.job.options!.branchId ?? batch?.branchId ?? null, importId: ctx.job._id } });
  return { outcome: 'created', made: { studentId: String(r.student._id), enrolmentId: String(r.enrolment._id), ...(isNew ? { contactId: String(contact._id) } : {}) } };
}

async function saveParent(ctx: Ctx, _row: ImportRowDoc, d: Data): Promise<Result> {
  const workspaceId = ctx.ws._id;
  const contactId = oid(d.contactId);
  const old = await Guardian.findOne({ workspaceId, contactId }).lean();
  const before: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const k of ['relation', 'fatherName', 'motherName', 'altPhone', 'occupation', 'address', 'emergencyName', 'emergencyPhone'] as const) {
    // Only what is still empty: an old list must not overwrite what someone corrected since.
    if (!d[k] || old?.[k]) continue;
    before[k] = old?.[k] ?? null;
    set[k] = d[k];
  }
  if (Object.keys(set).length) await Guardian.updateOne({ workspaceId, contactId }, { $set: set, $setOnInsert: { workspaceId, contactId } }, { upsert: true });
  const contact = await Contact.findOne({ _id: contactId, workspaceId });
  const contactBefore: Record<string, unknown> = {};
  for (const k of ['name', 'email'] as const) if (d[k] && contact && !contact[k]) contactBefore[k] = null;
  if (Object.keys(contactBefore).length) await Contact.updateOne({ _id: contactId, workspaceId }, { $set: Object.fromEntries(Object.keys(contactBefore).map((k) => [k, d[k]])) });
  const named = d.name ? await Student.find({ workspaceId, contactId, guardianName: '' }).select('_id').lean() : [];
  if (named.length) await Student.updateMany({ workspaceId, _id: { $in: named.map((s) => s._id) } }, { $set: { guardianName: str(d.name) } });
  if (!Object.keys(set).length && !Object.keys(contactBefore).length && !named.length) return { outcome: 'skipped', message: 'Nothing new in this row.' };
  return { outcome: 'updated', made: { contactId: String(contactId), before, contactBefore, named: named.map((s) => String(s._id)) } };
}

async function saveFee(ctx: Ctx, row: ImportRowDoc, d: Data): Promise<Result> {
  // Money is never changed by an upload: a bill that exists stays as it is.
  if (row.state === 'duplicate') return { outcome: 'skipped', message: 'The bill already exists. Change it under Fees.' };
  const student = await Student.findOne({ _id: d.studentId, workspaceId: ctx.ws._id });
  if (!student) throw new AppError(400, 'STUDENT_GONE', 'This student was deleted.');
  const key = `import:${String(ctx.job._id)}:${row.n}`;
  const where = { workspaceId: ctx.ws._id, subjectId: student._id, sourceId: row._id };
  const invoice = (await FeeInvoice.findOne(where)) ?? (await createInvoice(ctx.ws, { subjectType: 'student', subjectId: student._id, subjectName: student.name, contactId: student.contactId, title: str(d.title), items: [{ name: str(d.title), quantity: 1, price: Number(d.amount) }], dueDate: str(d.dueDate), sourceId: row._id, by: ctx.job.userName, userId: ctx.job.userId }));
  if (Number(d.paid ?? 0) > 0) await recordPaymentQuietly(ctx, invoice, { amount: Number(d.paid), method: str(d.method) as FeeMethod, reference: str(d.reference), day: str(d.paidOn), key });
  return { outcome: 'created', made: { invoiceId: String(invoice._id) } };
}
/** Old payments: parents must not get hundreds of receipts for money they paid months ago. */
async function recordPaymentQuietly(ctx: Ctx, invoice: Parameters<typeof recordPayment>[1], p: { amount: number; method: FeeMethod; reference: string; day: string; key: string }) {
  await recordPayment(ctx.ws, invoice, { ...p, note: `From ${ctx.job.fileName}`.slice(0, 300), by: ctx.job.userName, quiet: true });
}

async function saveStaff(ctx: Ctx, _row: ImportRowDoc, d: Data): Promise<Result> {
  // The invitations were made when the upload was started, by the person who started it (import.routes).
  const invitation = await Invitation.findOne({ workspaceId: ctx.ws._id, email: str(d.email), acceptedAt: null, revokedAt: null }).select('_id').lean();
  if (!invitation) throw new AppError(400, 'NOT_INVITED', 'This person could not be invited.');
  return { outcome: 'created', made: { invitationId: String(invitation._id) } };
}

async function saveSlot(ctx: Ctx, _row: ImportRowDoc, d: Data): Promise<Result> {
  const where = { _id: oid(d.batchId), workspaceId: ctx.ws._id };
  const slot = { day: Number(d.day), start: str(d.start), end: str(d.end), subjectId: d.subjectId ? oid(d.subjectId) : null, teacherId: d.teacherId ? oid(d.teacherId) : null, room: str(d.room) };
  const batch = await Batch.findOne(where);
  if (!batch) throw new AppError(400, 'BATCH_GONE', 'This batch was deleted.');
  const old = batch.slots.find((s) => s.day === slot.day && s.start === slot.start && s.end === slot.end);
  if (old) {
    const before: Record<string, unknown> = {};
    for (const k of ['subjectId', 'teacherId', 'room'] as const) {
      if (!slot[k] || old[k]) continue;
      before[k] = old[k] ?? null;
      old.set(k, slot[k]);
    }
    if (!Object.keys(before).length) return { outcome: 'skipped', message: 'Nothing new in this row.' };
    await batch.save();
    return { outcome: 'updated', made: { batchId: String(batch._id), before } };
  }
  // Somebody may have changed the timetable since the preview.
  if (batch.slots.some((s) => s.day === slot.day && s.start < slot.end && slot.start < s.end)) throw new AppError(409, 'TIMETABLE_CLASH', 'The batch now has another class at this time.');
  if (batch.slots.length >= 70) throw new AppError(409, 'TOO_MANY', 'A batch can have up to 70 classes a week.');
  await Batch.updateOne(where, { $push: { slots: slot } });
  return { outcome: 'created', made: { batchId: String(batch._id) } };
}

const finish = (ctx: Ctx, rows: { row: ImportRowDoc; made: Record<string, unknown>; outcome: 'created' | 'updated' }[]) => EduImportRow.bulkWrite(rows.map((r) => ({ updateOne: { filter: { _id: r.row._id, workspaceId: ctx.ws._id }, update: { $set: { outcome: r.outcome, made: r.made } } } })));
const failGroup = (ctx: Ctx, rows: ImportRowDoc[], err: unknown) => {
  if (!(err instanceof AppError)) logger.warn({ err }, 'Import group failed');
  return EduImportRow.updateMany({ workspaceId: ctx.ws._id, _id: { $in: rows.map((r) => r._id) } }, { $set: { outcome: 'failed', message: err instanceof AppError ? err.message : 'This row could not be saved. Try it again on its own.' } });
};

/** One class and day at once. No absent messages: an upload is about the past. */
async function saveAttendance(ctx: Ctx, rows: ImportRowDoc[]): Promise<void> {
  try {
    const workspaceId = ctx.ws._id;
    const d = rows[0]!.data as Data;
    const where = { workspaceId, batchId: oid(d.batchId), day: str(d.day) };
    const now = await Attendance.findOne(where).lean();
    const marks = new Map((now?.marks ?? []).map((m) => [String(m.studentId), m.status as string]));
    const old = new Map(marks);
    for (const r of rows) marks.set(str((r.data as Data).studentId), str((r.data as Data).status));
    await Attendance.updateOne(where, { $set: { marks: [...marks].map(([studentId, status]) => ({ studentId: oid(studentId), status: status as 'present' })), takenBy: ctx.job.userName } }, { upsert: true });
    await finish(ctx, rows.map((row) => ({ row, outcome: old.has(str((row.data as Data).studentId)) ? 'updated' : 'created', made: { batchId: str(d.batchId), day: str(d.day), before: old.get(str((row.data as Data).studentId)) ?? null } })));
  } catch (err) {
    await failGroup(ctx, rows, err);
  }
}
async function saveMarks(ctx: Ctx, rows: ImportRowDoc[]): Promise<void> {
  try {
    const workspaceId = ctx.ws._id;
    const d = rows[0]!.data as Data;
    const all = await Test.find({ workspaceId, batchId: oid(d.batchId), day: str(d.day) });
    const test = all.find((t) => t.name.toLowerCase() === str(d.test).toLowerCase()) ?? new Test({ workspaceId, batchId: oid(d.batchId), name: str(d.test), day: str(d.day), maxMarks: Number(d.maxMarks), by: ctx.job.userName });
    if (test.locked) throw new AppError(409, 'RESULT_PUBLISHED', 'The result of this exam is published. Take it back first, then upload the marks.');
    const made = test.isNew;
    const results = new Map(test.results.map((r) => [String(r.studentId), r.marks ?? null]));
    const old = new Map(results);
    for (const r of rows) results.set(str((r.data as Data).studentId), (r.data as Data).marks === null ? null : Number((r.data as Data).marks));
    test.sent = test.sent.filter((s) => results.get(String(s)) === old.get(String(s)));
    test.set('results', [...results].map(([studentId, m]) => ({ studentId: oid(studentId), marks: m })));
    await test.save();
    await finish(ctx, rows.map((row) => ({ row, outcome: old.has(str((row.data as Data).studentId)) ? 'updated' : 'created', made: { testId: String(test._id), newTest: made, had: old.has(str((row.data as Data).studentId)), before: old.get(str((row.data as Data).studentId)) ?? null } })));
  } catch (err) {
    await failGroup(ctx, rows, err);
  }
}

// ---- undo ----

/** Takes back what the upload added. Anything people have worked with since (a payment, a chat, attendance) is kept and reported. */
export async function undoImport(data: { workspaceId: string; importId: string; by: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const [job, ws] = await Promise.all([EduImport.findOne({ _id: data.importId, workspaceId, status: 'undoing' }), Workspace.findById(workspaceId)]);
  if (!job || !ws) return;
  const where = { workspaceId, importId: job._id };
  const rows = await EduImportRow.find({ ...where, outcome: { $in: ['created', 'updated'] }, undo: null }).sort({ n: -1 });
  for (let i = 0; i < rows.length; i += AT_ONCE) {
    // One class or test holds many rows: those are taken back one after the other.
    const part = rows.slice(i, i + AT_ONCE);
    const one = async (row: ImportRowDoc) => {
      let kept: string | null;
      try {
        kept = await undoRow(ws, job, row);
      } catch (err) {
        logger.warn({ err, importId: data.importId, row: row.n }, 'Undo of an import row failed');
        kept = 'This row could not be taken back.';
      }
      await EduImportRow.updateOne({ _id: row._id, workspaceId }, { $set: { undo: kept ? 'kept' : 'removed', message: kept } });
    };
    if (['attendance', 'marks', 'students', 'leads', 'timetable'].includes(job.kind)) for (const r of part) await one(r);
    else await Promise.all(part.map(one));
  }
  const [removed, kept] = await Promise.all([EduImportRow.countDocuments({ ...where, undo: 'removed' }), EduImportRow.countDocuments({ ...where, undo: 'kept' })]);
  await EduImport.updateOne({ _id: job._id, workspaceId }, { $set: { status: 'undone', undoneAt: new Date(), undoneBy: data.by, undoReport: { removed, kept } } });
  await AuditLog.create({ workspaceId, action: 'education.import_undo_finished', targetType: 'import', targetId: String(job._id), metadata: { kind: job.kind, removed, kept, by: data.by } }).catch(() => undefined);
  publish(String(workspaceId), { type: 'contacts.changed' });
  notify(job);
}

/** The contact goes too, if the upload made it and nobody has used it. */
async function dropContact(workspaceId: Types.ObjectId, id: unknown) {
  if (!id) return;
  const contactId = oid(id);
  const q = { workspaceId, contactId };
  if ((await Promise.all([Conversation.exists(q), Enquiry.exists(q), Student.exists(q)])).some(Boolean)) return;
  await Guardian.deleteOne(q);
  await Contact.deleteOne({ _id: contactId, workspaceId, source: SOURCE, lastInboundAt: null, lastOutboundAt: null });
}

/** Null when taken back, or why it was kept. */
async function undoRow(ws: WorkspaceDoc, job: ImportDoc, row: ImportRowDoc): Promise<string | null> {
  const workspaceId = ws._id;
  const made = row.made as Record<string, unknown>;
  const before = (made.before ?? {}) as Record<string, unknown>;
  const studentId = str((row.data as Data).studentId);
  if (job.kind === 'leads') {
    const e = await Enquiry.findOne({ _id: made.enquiryId as string, workspaceId });
    if (!e) return null;
    if (row.outcome === 'updated') {
      e.set(before);
      e.openKey = e.status === 'open' ? openKeyOf(e.contactId, e.courseId, e.studentName) : null;
      await e.save();
      return null;
    }
    if (e.status !== 'open' || e.stage !== 'new' || e.events.length > 1 || e.application) return 'Someone has already worked on this enquiry.';
    await Enquiry.deleteOne({ _id: e._id, workspaceId });
    await dropContact(workspaceId, made.contactId);
    return null;
  }
  if (job.kind === 'students') {
    const _id = oid(made.studentId);
    const s = await Student.findOne({ _id, workspaceId });
    if (!s) return null;
    if (row.outcome === 'updated') {
      s.set(before);
      await s.save();
      return null;
    }
    const q = { workspaceId, studentId: _id };
    const used = await Promise.all([FeeInvoice.exists({ workspaceId, subjectId: _id }), Attendance.exists({ workspaceId, 'marks.studentId': _id }), Test.exists({ workspaceId, 'results.studentId': _id }), Enrolment.exists({ ...q, _id: { $ne: oid(made.enrolmentId) } })]);
    if (used.some(Boolean) || s.events.length > 1) return 'This student already has fees, attendance, marks or changes.';
    const enrolment = await Enrolment.findOne({ _id: oid(made.enrolmentId), workspaceId });
    if (enrolment?.batchId) await releaseSeat(workspaceId, enrolment.batchId, _id);
    await Enrolment.deleteMany(q);
    await Admission.deleteMany(q);
    await Student.deleteOne({ _id, workspaceId });
    await dropContact(workspaceId, made.contactId);
    return null;
  }
  if (job.kind === 'parents') {
    const contactId = oid(made.contactId);
    if (Object.keys(before).length) await Guardian.updateOne({ workspaceId, contactId }, { $set: before });
    const contactBefore = (made.contactBefore ?? {}) as Record<string, unknown>;
    if (Object.keys(contactBefore).length) await Contact.updateOne({ _id: contactId, workspaceId }, { $set: contactBefore });
    const named = (made.named ?? []) as string[];
    if (named.length) await Student.updateMany({ workspaceId, _id: { $in: named.map(oid) } }, { $set: { guardianName: '' } });
    return null;
  }
  if (job.kind === 'staff') {
    const r = await Invitation.updateOne({ _id: oid(made.invitationId), workspaceId, acceptedAt: null }, { $set: { revokedAt: new Date() } });
    return r.matchedCount ? null : 'This person has already joined. Remove them under Team.';
  }
  if (job.kind === 'fees') {
    const invoice = await FeeInvoice.findOne({ _id: oid(made.invoiceId), workspaceId });
    if (!invoice || invoice.status === 'cancelled') return null;
    const key = `import:${String(job._id)}:${row.n}`;
    if (await FeePayment.exists({ workspaceId, invoiceId: invoice._id, key: { $nin: [key, `undo:${key}`] } })) return 'Money was received on this bill since.';
    const payment = await FeePayment.findOne({ workspaceId, invoiceId: invoice._id, key });
    // Money records are never deleted: the payment is taken back as a mistake and the bill is cancelled.
    const now = payment ? await recordRefund(ws, invoice, { amount: payment.amount, method: payment.method as FeeMethod, day: payment.day, note: 'Upload undone', mistake: true, key: `undo:${key}`, by: job.userName }) : invoice;
    await cancelInvoice(workspaceId, now, job.userName);
    return null;
  }
  if (job.kind === 'attendance') {
    const q = { workspaceId, batchId: oid(made.batchId), day: str(made.day) };
    const a = await Attendance.findOne(q);
    const mark = a?.marks.find((m) => String(m.studentId) === studentId);
    if (!a || !mark) return null;
    if (mark.status !== (row.data as Data).status) return 'This mark was changed since.';
    const rest = a.marks.filter((m) => String(m.studentId) !== studentId).map((m) => ({ studentId: m.studentId, status: m.status }));
    if (made.before) rest.push({ studentId: oid(studentId), status: made.before as 'present' });
    if (!rest.length) await Attendance.deleteOne({ _id: a._id, workspaceId });
    else await Attendance.updateOne({ _id: a._id, workspaceId }, { $set: { marks: rest } });
    return null;
  }
  if (job.kind === 'timetable') {
    const d = row.data as Data;
    const batch = await Batch.findOne({ _id: oid(made.batchId), workspaceId });
    const slot = batch?.slots.find((s) => s.day === Number(d.day) && s.start === d.start && s.end === d.end);
    if (!batch || !slot) return null;
    if (row.outcome === 'updated') slot.set(before);
    else batch.set('slots', batch.slots.filter((s) => s !== slot));
    await batch.save();
    return null;
  }
  const t = await Test.findOne({ _id: oid(made.testId), workspaceId });
  const result = t?.results.find((x) => String(x.studentId) === studentId);
  if (!t || !result) return null;
  if (t.locked) return 'The result of this exam is published.';
  if ((result.marks ?? null) !== ((row.data as Data).marks ?? null)) return 'These marks were changed since.';
  const rest = t.results.filter((x) => String(x.studentId) !== studentId).map((x) => ({ studentId: x.studentId, marks: x.marks ?? null }));
  if (made.had) rest.push({ studentId: oid(studentId), marks: made.before as number | null });
  if (!rest.length && made.newTest) await Test.deleteOne({ _id: t._id, workspaceId });
  else {
    t.set('results', rest);
    await t.save();
  }
  return null;
}

/** Uploads that stopped in the middle (a restart) go on from where they were. */
export async function stuckImports(before: Date) {
  return EduImport.find({ status: { $in: ['running', 'undoing'] }, updatedAt: { $lt: before } }).setOptions({ skipTenantScope: true }).limit(20).select('workspaceId status userName').lean();
}
