import express, { Router, type Request, type Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AppError, conflict, notFound, unauthorized } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { limit } from '../../lib/ipLimit.js';
import { objectId, parse } from '../../lib/validate.js';
import { publish } from '../../realtime/bus.js';
import { Homework, Material, MaterialOpen, Remark, Subject, Submission, type HomeworkDoc } from '../academics/academics.model.js';
import { batchesOf, classesBetween } from '../academics/timetable.service.js';
import { readSession, sendCode, verifyCode, type Door } from '../appointments/bookingAccess.service.js';
import { BOOKING_LANGUAGES, languageOf } from '../appointments/bookingText.js';
import { isMinor } from '../privacy/consent.service.js';
import { ParentConsent } from '../privacy/privacy.model.js';
import { bookingSettings } from '../appointments/slots.js';
import { commerceSettings } from '../commerce/catalog.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { byId, daySchema, invalid } from '../education/access.js';
import { attendancePct } from '../education/attendance.service.js';
import { Attendance, Student, Test } from '../education/education.model.js';
import { EduEvent, EventGuest, Notice } from '../events/event.model.js';
import { answerEvent, whenOf } from '../events/event.service.js';
import { Exam } from '../exams/exam.model.js';
import { admitCardPdf, papersOf, reportCardPdf, resultsOf, subjectNames, ticketsFor } from '../exams/exam.service.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { balanceOf, dayIn, paymentLinkFor } from '../fees/fees.service.js';
import { receiptFileName, receiptPdf } from '../fees/receipt.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_TYPES, deletePrivateFile, sendPrivateFile, storePrivateFile } from '../panel/privateFile.service.js';
import { studentsOf } from '../panelAutomations/parentWords.service.js';
import { appIcons } from '../admin/branding.routes.js';
import { platformSettings } from '../admin/admin.service.js';
import { learningPortal } from '../learning/learning.service.js';
import { quizPortal } from '../quiz/quiz.portal.js';
import { servicesOf } from '../services/library.service.js';
import { addDays } from '../reminders/schedule.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { Workspace, instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';

/**
 * Mounted at /api/public/portal/:workspaceId. Families sign in with a code sent to their WhatsApp number and
 * see only the students that number is registered for. The list is read again on every request, so a number
 * that was changed or a student who left loses access at once.
 */
export const portalRouter = Router();

type Child = Awaited<ReturnType<typeof studentsOf>>[number];
interface Family {
  ws: WorkspaceDoc;
  workspaceId: Types.ObjectId;
  phone: string;
  children: Child[];
}

/** Everybody this number belongs to, also when it is not the one messages go to. */
async function familyOf(ws: WorkspaceDoc, phone: string): Promise<Child[]> {
  const contact = await Contact.findOne({ workspaceId: ws._id, phoneE164: phone }).select('_id').lean();
  return studentsOf(ws, { _id: contact?._id ?? new Types.ObjectId(), phoneE164: phone });
}
const doorOf = (ws: WorkspaceDoc): Door => ({
  name: 'portal',
  minutes: 7 * 24 * 60,
  text: (lang, code, business) =>
    lang === 'hi' ? `${business} पोर्टल का आपका कोड ${code} है। यह 10 मिनट तक चलेगा। इसे किसी को न बताएँ।` : lang === 'hinglish' ? `${business} portal ka aapka code ${code} hai. Yeh 10 minute chalega. Kisi ko na batayein.` : `${code} is your code for the ${business} portal. It works for 10 minutes. Do not share it.`,
  contactOf: async (workspaceId, phone) => ((await familyOf(ws, phone)).length ? findOrCreateContact(workspaceId, phone, 'manual_send') : null),
});

const gone = () => notFound('This page does not exist, or the portal is closed right now.');
async function openPortal(req: Request): Promise<WorkspaceDoc> {
  const raw = String(req.params.workspaceId ?? '');
  const ws = /^[a-f0-9]{24}$/.test(raw) ? await Workspace.findById(raw) : null;
  if (!ws || ws.status === 'suspended' || ws.panel !== 'education' || !instituteOf(ws).portal) throw gone();
  return ws;
}
async function family(req: Request): Promise<Family> {
  const ws = await openPortal(req);
  const token = /^Portal (\S{10,1000})$/.exec(req.get('authorization') ?? '')?.[1];
  const phone = token ? readSession(ws._id, token, 'portal') : null;
  const children = phone ? await familyOf(ws, phone) : [];
  if (!phone || !children.length) throw unauthorized('Please sign in again.', 'PORTAL_LOCKED');
  return { ws, workspaceId: ws._id, phone, children };
}
async function child(req: Request): Promise<Family & { student: Child; today: string }> {
  const f = await family(req);
  const student = f.children.find((c) => String(c._id) === req.params.studentId);
  if (!student) throw notFound('Student not found.');
  return { ...f, student, today: dayIn(f.ws.timezone) };
}
function pdf(res: Response, name: string, data: Buffer): void {
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(data);
}

// ---- Sign in ----

const phoneOf = (ws: WorkspaceDoc, raw: string): string => {
  const phone = normalizePhone(raw, ws.country ?? 'IN');
  if (!phone) throw invalid('phone', 'Enter a valid mobile number.');
  return phone;
};
const phoneInput = z.string().trim().min(8, 'Enter your mobile number.').max(20);

portalRouter.get('/:workspaceId', async (req, res) => {
  const ws = await openPortal(req);
  const [conn, settings] = await Promise.all([getConnection(ws._id), bookingSettings(ws._id)]);
  res.json({ name: ws.name, logoUrl: ws.logoUrl ?? null, language: languageOf(settings.language), whatsapp: conn?.status === 'connected' ? (conn.displayPhoneNumber ?? null) : null });
});
/** The portal on the home screen: the institute's name, and it opens on its own page. */
portalRouter.get('/:workspaceId/manifest.webmanifest', async (req, res) => {
  const ws = await openPortal(req);
  const home = `/portal/${ws.id as string}`;
  res.set('Cache-Control', 'no-cache').type('application/manifest+json');
  res.send(JSON.stringify({ id: home, name: ws.name, short_name: ws.name.length > 12 ? (ws.name.split(' ')[0] ?? ws.name).slice(0, 12) : ws.name, start_url: home, scope: home, display: 'standalone', background_color: '#ebedf1', theme_color: '#ebedf1', icons: appIcons(await platformSettings()) }));
});
portalRouter.post('/:workspaceId/code', async (req, res) => {
  // A class that signs in at the institute shares one address. Each number has its own, smaller limit.
  limit(req, 'portal-code', 60);
  const ws = await openPortal(req);
  const body = parse(z.object({ phone: phoneInput, language: z.enum(BOOKING_LANGUAGES).optional() }), req.body);
  await sendCode(ws, phoneOf(ws, body.phone), languageOf(body.language), doorOf(ws));
  res.json({ ok: true });
});
portalRouter.post('/:workspaceId/login', async (req, res) => {
  limit(req, 'portal-login', 120);
  const ws = await openPortal(req);
  const body = parse(z.object({ phone: phoneInput, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6 digits.') }), req.body);
  res.json(await verifyCode(ws, phoneOf(ws, body.phone), body.code, doorOf(ws)));
});

portalRouter.get('/:workspaceId/me', async (req, res) => {
  const { ws, workspaceId, children } = await family(req);
  const list = await Promise.all(children.map(async (s) => ({ id: String(s._id), name: s.name, number: s.number, rollNo: s.rollNo ?? '', batches: (await batchesOf(workspaceId, s._id)).map((b) => b.name) })));
  res.json({ name: ws.name, logoUrl: ws.logoUrl ?? null, currency: ws.currency, today: dayIn(ws.timezone), children: list });
});

// ---- One student ----

const one = '/:workspaceId/students/:studentId';
quizPortal(portalRouter, one, child);
learningPortal(portalRouter, one, child);

/** Published homework of the student's batches with what was handed in. */
async function homeworkOf(workspaceId: Types.ObjectId, studentId: Types.ObjectId, from: string) {
  const batches = await batchesOf(workspaceId, studentId);
  const docs = await Homework.find({ workspaceId, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null }, dueOn: { $gte: from } }).sort({ dueOn: -1, _id: -1 }).limit(100);
  const subs = await Submission.find({ workspaceId, studentId, homeworkId: { $in: docs.map((d) => d._id) } });
  return { docs, subOf: (id: Types.ObjectId) => subs.find((s) => s.homeworkId.equals(id)), subs };
}
const waits = (s: { status: string } | undefined) => !s || s.status === 'redo';
const openBills = (workspaceId: Types.ObjectId, studentId: Types.ObjectId) => FeeInvoice.find({ workspaceId, subjectType: 'student', subjectId: studentId, status: { $ne: 'cancelled' } }).sort({ dueDate: -1 }).limit(200);

portalRouter.get(`${one}/home`, async (req, res) => {
  const { workspaceId, student, today } = await child(req);
  const batches = await batchesOf(workspaceId, student._id);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [classes, hw, bills, pct, month] = await Promise.all([classesBetween(workspaceId, batches, today, addDays(today, 1)), homeworkOf(workspaceId, student._id, addDays(today, -7)), openBills(workspaceId, student._id), attendancePct(workspaceId, [student._id]), attendancePct(workspaceId, [student._id], { from: monthStart, to: today })]);
  const due = bills.map((b) => ({ left: balanceOf(b), dueDate: b.dueDate })).filter((b) => b.left > 0);
  res.json({
    today,
    classes: classes.map(publicClass),
    homeworkPending: hw.docs.filter((d) => waits(hw.subOf(d._id))).length,
    attendance: { all: pct.get(String(student._id)) ?? null, month: month.get(String(student._id)) ?? null },
    fees: { left: due.reduce((n, b) => n + b.left, 0), overdue: due.filter((b) => b.dueDate < today).reduce((n, b) => n + b.left, 0), nextDue: due.map((b) => b.dueDate).sort()[0] ?? null },
  });
});

const publicClass = (c: Awaited<ReturnType<typeof classesBetween>>[number]) => ({ day: c.day, start: c.start, end: c.end, batch: c.batch, subject: c.subject, teacher: c.teacher, room: c.room, state: c.state, note: c.note });
portalRouter.get(`${one}/timetable`, async (req, res) => {
  const { workspaceId, student, today } = await child(req);
  const from = parse(z.object({ from: daySchema.optional() }), req.query).from ?? today;
  if (Math.abs(Date.parse(from) - Date.parse(today)) > 370 * 86_400_000) throw invalid('from', 'Choose a day within one year.');
  const to = addDays(from, 6);
  res.json({ from, to, classes: (await classesBetween(workspaceId, await batchesOf(workspaceId, student._id), from, to)).map(publicClass) });
});

const files = async (workspaceId: Types.ObjectId, ownerIds: Types.ObjectId[], scope: 'academic' | 'homework') => {
  const list = await PrivateFile.find({ workspaceId, ownerId: { $in: ownerIds }, scope }).sort({ createdAt: 1 });
  return (owner: Types.ObjectId | undefined) => (owner ? list.filter((f) => f.ownerId.equals(owner)).map((f) => ({ id: f.id as string, name: f.name, size: f.size, mimeType: f.mimeType })) : []);
};
async function sendFile(req: Request, res: Response, workspaceId: Types.ObjectId, ownerIds: Types.ObjectId[], scope: 'academic' | 'homework') {
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId, ownerId: { $in: ownerIds }, scope: scope === 'academic' ? 'academic' : { $in: ['academic', 'homework'] } });
  if (!file) throw notFound('File not found.');
  sendPrivateFile(res, file);
}

portalRouter.get(`${one}/homework`, async (req, res) => {
  const { workspaceId, student, today } = await child(req);
  const { docs, subOf, subs } = await homeworkOf(workspaceId, student._id, addDays(today, -180));
  const [subjects, given, handed] = await Promise.all([subjectNames(workspaceId, docs.map((d) => d.subjectId)), files(workspaceId, docs.map((d) => d._id), 'academic'), files(workspaceId, subs.map((s) => s._id), 'homework')]);
  res.json({
    homework: docs.map((d) => {
      const s = subOf(d._id);
      return { id: d.id as string, title: d.title, text: d.text, subject: subjects.get(String(d.subjectId)) ?? '', dueOn: d.dueOn, late: waits(s) && d.dueOn < today, maxMarks: d.maxMarks ?? null, by: d.by, files: given(d._id), submission: s ? { status: s.status, via: s.via, text: s.text, submittedAt: s.submittedAt, late: s.late, marks: s.marks ?? null, feedback: s.feedback, files: handed(s._id) } : null };
    }),
  });
});
async function loadHomework(req: Request) {
  const f = await child(req);
  const batches = await batchesOf(f.workspaceId, f.student._id);
  const hw = await Homework.findOne({ _id: objectId(req.params.homeworkId, 'Homework'), workspaceId: f.workspaceId, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null } });
  if (!hw) throw notFound('Homework not found.');
  return { ...f, hw };
}
/** Marks the homework as handed in. Work that was checked stays as it is. */
async function handIn(f: { workspaceId: Types.ObjectId; student: Child; today: string; hw: HomeworkDoc }, text?: string) {
  const where = { workspaceId: f.workspaceId, homeworkId: f.hw._id, studentId: f.student._id };
  const old = await Submission.findOne(where);
  if (old?.status === 'checked') throw conflict('ALREADY_CHECKED', 'The teacher has checked this work already.');
  const set = { status: 'submitted' as const, via: 'portal' as const, submittedAt: new Date(), late: f.today > f.hw.dueOn, ...(text !== undefined ? { text } : {}) };
  try {
    // Not when it was checked in this very moment.
    const r = await Submission.findOneAndUpdate({ ...where, status: { $ne: 'checked' } }, { $set: set }, { upsert: true, new: true });
    return r!;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw conflict('TRY_AGAIN', 'Please try again.');
    throw err;
  }
}
portalRouter.post(`${one}/homework/:homeworkId`, async (req, res) => {
  limit(req, 'portal-write', 120);
  const { text } = parse(z.object({ text: z.string().trim().min(1, 'Write something or add a file.').max(10_000) }), req.body);
  const f = await loadHomework(req);
  await handIn(f, text);
  publish(f.ws.id as string, { type: 'panel.changed' });
  res.json({ ok: true });
});
const MAX_FILES = 5;
portalRouter.post(`${one}/homework/:homeworkId/files`, express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
  limit(req, 'portal-write', 120);
  const f = await loadHomework(req);
  const old = await Submission.findOne({ workspaceId: f.workspaceId, homeworkId: f.hw._id, studentId: f.student._id }).select('_id status').lean();
  if (old?.status === 'checked') throw conflict('ALREADY_CHECKED', 'The teacher has checked this work already.');
  if (old && (await PrivateFile.countDocuments({ workspaceId: f.workspaceId, ownerId: old._id, scope: 'homework' })) >= MAX_FILES) throw conflict('TOO_MANY_FILES', `At most ${MAX_FILES} files.`);
  const mimeType = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  // The file is checked and kept first: a broken file must not count as handed in.
  const ownerId = old?._id ?? new Types.ObjectId();
  const file = await storePrivateFile({ workspaceId: f.workspaceId, userId: null, scope: 'homework', ownerId, label: '', name: uploadFileName(req.headers['x-file-name'], 'homework'), mimeType, data: req.body });
  try {
    const s = await handIn(f);
    if (!s._id.equals(ownerId)) await PrivateFile.updateOne({ _id: file._id, workspaceId: f.workspaceId }, { $set: { ownerId: s._id } });
  } catch (err) {
    await deletePrivateFile(file);
    throw err;
  }
  publish(f.ws.id as string, { type: 'panel.changed' });
  res.status(201).json({ file: { id: file.id as string, name: file.name } });
});
portalRouter.get(`${one}/homework/:homeworkId/files/:fileId`, async (req, res) => {
  const f = await loadHomework(req);
  const sub = await Submission.findOne({ workspaceId: f.workspaceId, homeworkId: f.hw._id, studentId: f.student._id }).select('_id').lean();
  await sendFile(req, res, f.workspaceId, [f.hw._id, ...(sub ? [sub._id] : [])], 'homework');
});
portalRouter.delete(`${one}/homework/:homeworkId/files/:fileId`, async (req, res) => {
  const f = await loadHomework(req);
  const sub = await Submission.findOne({ workspaceId: f.workspaceId, homeworkId: f.hw._id, studentId: f.student._id });
  const file = sub ? await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: f.workspaceId, ownerId: sub._id, scope: 'homework' }) : null;
  if (!sub || !file) throw notFound('File not found.');
  if (sub.status === 'checked') throw conflict('ALREADY_CHECKED', 'The teacher has checked this work already.');
  await deletePrivateFile(file);
  // Nothing left: it is not handed in any more. Work given back to do again keeps what the teacher wrote.
  if (!sub.text && !sub.feedback && !(await PrivateFile.exists({ workspaceId: f.workspaceId, ownerId: sub._id }))) await Submission.deleteOne({ _id: sub._id, workspaceId: f.workspaceId, status: 'submitted' });
  publish(f.ws.id as string, { type: 'panel.changed' });
  res.status(204).end();
});

portalRouter.get(`${one}/materials`, async (req, res) => {
  const { workspaceId, student } = await child(req);
  const batches = await batchesOf(workspaceId, student._id);
  const docs = await Material.find({ workspaceId, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null } }).sort({ publishedAt: -1 }).limit(300).lean();
  const [subjects, given] = await Promise.all([Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId) } }).select('name').lean().then(byId), files(workspaceId, docs.map((d) => d._id), 'academic')]);
  res.json({ materials: docs.map((d) => ({ id: String(d._id), title: d.title, kind: d.kind, subject: subjects.get(String(d.subjectId))?.name ?? '', chapter: d.chapter, text: d.text, url: d.url, publishedAt: d.publishedAt, files: given(d._id) })) });
});
async function loadMaterial(req: Request) {
  const f = await child(req);
  const batches = await batchesOf(f.workspaceId, f.student._id);
  const doc = await Material.findOne({ _id: objectId(req.params.materialId, 'Material'), workspaceId: f.workspaceId, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null } }).select('_id').lean();
  if (!doc) throw notFound('Material not found.');
  return { ...f, doc };
}
/** Teachers see who opened what. */
portalRouter.post(`${one}/materials/:materialId/open`, async (req, res) => {
  limit(req, 'portal-write', 120);
  const { workspaceId, student, doc } = await loadMaterial(req);
  const now = new Date();
  await MaterialOpen.updateOne({ workspaceId, materialId: doc._id, studentId: student._id }, { $inc: { times: 1 }, $set: { lastAt: now }, $setOnInsert: { firstAt: now } }, { upsert: true });
  res.status(204).end();
});
portalRouter.get(`${one}/materials/:materialId/files/:fileId`, async (req, res) => {
  const { workspaceId, doc } = await loadMaterial(req);
  await sendFile(req, res, workspaceId, [doc._id], 'academic');
});

/** Exams of this student whose result is out, with the batch they wrote it in. */
async function publishedExams(workspaceId: Types.ObjectId, studentId: Types.ObjectId, examId?: Types.ObjectId) {
  const papers = await Test.find({ workspaceId, examId: examId ?? { $ne: null }, locked: true, $or: [{ 'results.studentId': studentId }, { absent: studentId }] }).select('examId batchId').lean();
  const exams = await Exam.find({ workspaceId, _id: { $in: papers.map((p) => p.examId) }, status: 'published' }).sort({ publishedAt: -1 }).limit(24);
  return exams.map((exam) => ({ exam, batchIds: [...new Map(papers.filter((p) => exam._id.equals(p.examId!)).map((p) => [String(p.batchId), p.batchId])).values()] }));
}
portalRouter.get(`${one}/results`, async (req, res) => {
  const { ws, workspaceId, student, today } = await child(req);
  const batches = await batchesOf(workspaceId, student._id);
  const [published, tests, coming] = await Promise.all([
    publishedExams(workspaceId, student._id),
    Test.find({ workspaceId, examId: null, 'results.studentId': student._id }).sort({ day: -1 }).limit(60).lean(),
    Exam.find({ workspaceId, status: 'scheduled', batchIds: { $in: batches.map((b) => b._id) } }).sort({ createdAt: -1 }).limit(12),
  ]);
  const subjects = await subjectNames(workspaceId, tests.map((t) => t.subjectId));
  const exams = await Promise.all(
    published.map(async ({ exam, batchIds }) => {
      const r = (await resultsOf(ws, exam, batchIds)).find((x) => x.studentId === String(student._id));
      const base = { id: exam.id as string, name: exam.name, publishedAt: exam.publishedAt ?? null };
      // A held result only says that it is held: the reason is for the team.
      if (!r || r.held) return { ...base, held: true as const };
      return { ...base, held: false as const, batch: r.batch, papers: r.papers.map(({ testId: _, ...p }) => p), total: r.total, max: r.max, percent: r.percent, grade: r.grade, rank: r.rank, passed: r.passed, complete: r.complete };
    }),
  );
  const upcoming = (
    await Promise.all(
      coming.map(async (exam) => {
        const papers = (await papersOf(exam)).filter((p) => p.day >= today && batches.some((b) => b._id.equals(p.batchId)));
        const names = await subjectNames(workspaceId, papers.map((p) => p.subjectId));
        return { id: exam.id as string, name: exam.name, instructions: exam.instructions, papers: papers.map((p) => ({ subject: names.get(String(p.subjectId)) ?? p.name, day: p.day, start: p.start ?? '', end: p.end ?? '', room: p.room })) };
      }),
    )
  ).filter((e) => e.papers.length);
  const marks = tests.map((t) => ({ id: String(t._id), name: t.name, subject: subjects.get(String(t.subjectId)) ?? '', day: t.day, max: t.maxMarks, marks: t.results.find((r) => r.studentId.equals(student._id))?.marks ?? null }));
  const progress = [
    ...marks.flatMap((m) => (m.marks === null ? [] : [{ day: m.day, name: m.name, percent: Math.round((m.marks / m.max) * 100) }])),
    ...exams.flatMap((e) => (e.held || e.percent === null || !e.papers.length ? [] : [{ day: e.papers.at(-1)!.day, name: e.name, percent: Math.round(e.percent) }])),
  ].sort((a, b) => a.day.localeCompare(b.day));
  res.json({ upcoming, exams, tests: marks, progress });
});
portalRouter.get(`${one}/exams/:examId/report-card.pdf`, async (req, res) => {
  const { ws, workspaceId, student } = await child(req);
  const [found] = await publishedExams(workspaceId, student._id, objectId(req.params.examId, 'Exam'));
  const r = found ? (await resultsOf(ws, found.exam, found.batchIds)).filter((x) => x.studentId === String(student._id) && !x.held) : [];
  if (!found || !r.length) throw notFound('There is no report card.');
  pdf(res, `report-card-${student.number}.pdf`, reportCardPdf(ws, found.exam, r));
});
portalRouter.get(`${one}/exams/:examId/admit-card.pdf`, async (req, res) => {
  const { ws, workspaceId, student } = await child(req);
  const ids = (await batchesOf(workspaceId, student._id)).map((b) => b._id);
  const exam = await Exam.findOne({ _id: objectId(req.params.examId, 'Exam'), workspaceId, status: { $ne: 'draft' }, batchIds: { $in: ids } });
  const people = exam ? await ticketsFor(ws, exam, exam.batchIds.filter((b) => ids.some((i) => i.equals(b))), student._id) : [];
  if (!exam || !people.length) throw notFound('There is no admit card.');
  pdf(res, `admit-card-${student.number}.pdf`, admitCardPdf(ws, exam, people));
});

portalRouter.get(`${one}/attendance`, async (req, res) => {
  const { workspaceId, student, today } = await child(req);
  const month = parse(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.').optional() }), req.query).month ?? today.slice(0, 7);
  const range = { from: `${month}-01`, to: `${month}-31` };
  const [rows, all, mine] = await Promise.all([Attendance.find({ workspaceId, 'marks.studentId': student._id, day: { $gte: range.from, $lte: range.to } }).sort({ day: 1 }).lean(), attendancePct(workspaceId, [student._id]), attendancePct(workspaceId, [student._id], range)]);
  res.json({ month, all: all.get(String(student._id)) ?? null, pct: mine.get(String(student._id)) ?? null, days: rows.map((r) => ({ day: r.day, status: r.marks.find((m) => m.studentId.equals(student._id))!.status })) });
});

// ---- Fees ----

async function payable(workspaceId: Types.ObjectId): Promise<boolean> {
  const s = await commerceSettings(workspaceId);
  return s.online === 'razorpay' || (s.online === 'link' && !!s.paymentLink);
}
portalRouter.get(`${one}/fees`, async (req, res) => {
  const { ws, workspaceId, student, today } = await child(req);
  const bills = await openBills(workspaceId, student._id);
  const payments = await FeePayment.find({ workspaceId, invoiceId: { $in: bills.map((b) => b._id) } }).sort({ day: -1, _id: -1 }).lean();
  res.json({
    currency: ws.currency,
    canPay: await payable(workspaceId),
    bills: bills.map((b) => ({ id: b.id as string, number: b.number, title: b.title, total: b.total, paid: b.paid, left: balanceOf(b), dueDate: b.dueDate, status: b.status, overdue: balanceOf(b) > 0 && b.dueDate < today })),
    receipts: payments.filter((p) => !p.mistake).map((p) => ({ id: String(p._id), receipt: p.receipt, type: p.type, amount: p.amount, method: p.method, day: p.day })),
  });
});
portalRouter.post(`${one}/fees/:invoiceId/pay`, async (req, res) => {
  limit(req, 'portal-pay', 20);
  const { ws, workspaceId, student } = await child(req);
  const bill = await FeeInvoice.findOne({ _id: objectId(req.params.invoiceId, 'Bill'), workspaceId, subjectType: 'student', subjectId: student._id });
  if (!bill) throw notFound('Bill not found.');
  if (!(await payable(workspaceId))) throw conflict('PAYMENT_NOT_SET_UP', 'Fees cannot be paid online here. Please ask the institute.');
  res.json({ url: await paymentLinkFor(ws, bill) });
});
portalRouter.get(`${one}/receipts/:paymentId`, async (req, res) => {
  const { ws, workspaceId, student } = await child(req);
  const p = await FeePayment.findOne({ _id: objectId(req.params.paymentId, 'Receipt'), workspaceId, mistake: { $ne: true } });
  const bill = p ? await FeeInvoice.findOne({ _id: p.invoiceId, workspaceId, subjectType: 'student', subjectId: student._id }) : null;
  if (!p || !bill) throw notFound('Receipt not found.');
  pdf(res, receiptFileName(p), receiptPdf(ws, bill, p));
});

// ---- The parent's consent ----

/** The student's own number cannot answer for the parent. */
const ownNumber = (f: Family, student: Child) => student.phone === f.phone;
async function consentState(f: Family & { student: Child }) {
  const [s, last] = await Promise.all([Student.findOne({ _id: f.student._id, workspaceId: f.workspaceId }).select('birthDate guardianName guardianRelation phone contactId').lean(), ParentConsent.findOne({ workspaceId: f.workspaceId, studentId: f.student._id }).sort({ _id: -1 }).lean()]);
  return { s, last, minor: isMinor(s?.birthDate, f.ws.timezone) };
}
portalRouter.get(`${one}/consent`, async (req, res) => {
  const f = await child(req);
  const { s, last, minor } = await consentState(f);
  res.json({ minor, mayAnswer: !ownNumber(f, f.student), guardianName: s?.guardianName ?? '', relation: s?.guardianRelation ?? '', answer: last ? { given: last.given, at: last.at, by: last.guardianName } : null });
});
portalRouter.post(`${one}/consent`, async (req, res) => {
  limit(req, 'portal-write', 120);
  const body = parse(z.object({ given: z.boolean(), name: z.string().trim().min(1, 'Enter your name.').max(120), relation: z.string().trim().max(40).default('') }), req.body);
  const f = await child(req);
  if (ownNumber(f, f.student)) throw conflict('PARENT_ONLY', 'Only the parent can answer this, from their own number.');
  await ParentConsent.create({ workspaceId: f.workspaceId, studentId: f.student._id, given: body.given, at: new Date(), guardianName: body.name, relation: body.relation, method: 'portal', note: `Signed in with the number ending ${f.phone.slice(-4)}`, byName: null });
  publish(f.ws.id as string, { type: 'panel.changed' });
  res.status(201).json({ ok: true });
});

// ---- From the institute ----

portalRouter.get(`${one}/remarks`, async (req, res) => {
  const { workspaceId, student } = await child(req);
  const rows = await Remark.find({ workspaceId, studentId: student._id }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ remarks: rows.map((r) => ({ id: String(r._id), text: r.text, by: r.by, at: r.createdAt })) });
});
/** Seat in the bus, library books and hostel bed. */
portalRouter.get(`${one}/services`, async (req, res) => {
  const { ws, student, today } = await child(req);
  res.json({ today, currency: ws.currency, ...(await servicesOf(ws, student._id, today)) });
});
/** Certificates and other papers the office chose to show. */
portalRouter.get(`${one}/documents`, async (req, res) => {
  const { workspaceId, student } = await child(req);
  const rows = await PrivateFile.find({ workspaceId, ownerId: student._id, scope: 'student', shared: true }).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ documents: rows.map((f) => ({ id: String(f._id), label: f.label || f.name, name: f.name, mimeType: f.mimeType, size: f.size, at: f.createdAt })) });
});
portalRouter.get(`${one}/documents/:fileId`, async (req, res) => {
  const { workspaceId, student } = await child(req);
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId, ownerId: student._id, scope: 'student', shared: true });
  if (!file) throw notFound('File not found.');
  sendPrivateFile(res, file);
});

/** Notices and events that are for all, or for a batch or branch of this student. */
async function forStudent(workspaceId: Types.ObjectId, studentId: Types.ObjectId) {
  const batches = await batchesOf(workspaceId, studentId);
  return (t: { batchIds: Types.ObjectId[]; branchId?: Types.ObjectId | null }) => (!t.batchIds.length && !t.branchId) || batches.some((b) => (!t.batchIds.length || t.batchIds.some((i) => i.equals(b._id))) && (!t.branchId || (!!b.branchId && t.branchId.equals(b.branchId))));
}
portalRouter.get(`${one}/news`, async (req, res) => {
  const { ws, workspaceId, student, today } = await child(req);
  const mine = await forStudent(workspaceId, student._id);
  const [notices, events, guests] = await Promise.all([
    Notice.find({ workspaceId, publishedAt: { $gte: new Date(Date.now() - 180 * 86_400_000) } }).sort({ publishedAt: -1 }).limit(200).lean(),
    EduEvent.find({ workspaceId, status: { $ne: 'draft' }, families: true, publishedAt: { $ne: null }, to: { $gte: today }, from: { $lte: addDays(today, 180) } }).sort({ from: 1 }).limit(200).lean(),
    EventGuest.find({ workspaceId, contactId: student.contactId }).select('eventId answer').lean(),
  ]);
  res.json({
    notices: notices.filter(mine).slice(0, 50).map((n) => ({ id: String(n._id), title: n.title, text: n.text, at: n.publishedAt })),
    events: events.filter(mine).slice(0, 50).map((e) => ({ id: String(e._id), title: e.title, type: e.type, when: whenOf(e), from: e.from, to: e.to, place: e.place || ws.name, text: e.text, cancelled: e.status === 'cancelled', rsvp: e.rsvp && e.status === 'published', answer: guests.find((g) => g.eventId.equals(e._id))?.answer ?? null })),
  });
});
portalRouter.post(`${one}/events/:eventId/answer`, async (req, res) => {
  limit(req, 'portal-write', 120);
  const { answer } = parse(z.object({ answer: z.enum(['yes', 'no']) }), req.body);
  const { ws, workspaceId, student } = await child(req);
  const e = await EduEvent.findOne({ _id: objectId(req.params.eventId, 'Event'), workspaceId, status: 'published', families: true, rsvp: true }).lean();
  if (!e || !(await forStudent(workspaceId, student._id))(e)) throw notFound('Event not found.');
  // Also families who were not written to may say that they come.
  await EventGuest.updateOne({ workspaceId, eventId: e._id, contactId: student.contactId }, { $setOnInsert: { invitedAt: null } }, { upsert: true });
  if (!(await answerEvent(ws, student.contactId, String(e._id), answer, 'portal'))) throw new AppError(409, 'EVENT_OVER', 'This event is over or was cancelled.');
  res.json({ answer });
});
