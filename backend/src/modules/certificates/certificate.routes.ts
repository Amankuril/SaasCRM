import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { byId, changed, escapeRe, idSchema, invalid, loadBatch, loadStudent, studentScope, today } from '../education/access.js';
import { Student } from '../education/education.model.js';
import { nextNumber } from '../fees/fees.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { deletePrivateFile, storePrivateFile } from '../panel/privateFile.service.js';
import { Certificate, CertificateTemplate, type CertificateDoc } from './certificate.model.js';
import { BUILT_IN, FIELDS, TYPED, activeIn, admissionFormPdf, certificatePdf, fill, idCardsPdf, templatesOf, wordsIn } from './certificate.service.js';

/** Mounted at /education/certificates: certificates with a register, ID cards of a batch and the admission form. */
export const certificateRouter = Router({ mergeParams: true });
certificateRouter.use(requirePermission('certificates:manage'));

const pdf = (res: Response, name: string, data: Buffer) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(data);

// ---- Wording ----

certificateRouter.get('/templates', async (req, res) => {
  res.json({ templates: await templatesOf(req.workspace!._id), fields: Object.entries(FIELDS).map(([key, label]) => ({ key, label, typed: TYPED.includes(key as never) })) });
});
const templateSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), title: z.string().trim().min(1, 'Enter a heading.').max(80), body: z.string().trim().min(10, 'Write the text.').max(3000), active: z.boolean().default(true) });
function checkWords(body: string) {
  const wrong = wordsIn(body).filter((w) => !(w in FIELDS));
  if (wrong.length) throw invalid('body', `There is no detail called ${wrong.map((w) => `{{${w}}}`).join(', ')}.`);
}
certificateRouter.post('/templates', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(templateSchema, req.body);
  checkWords(input.body);
  if ((await CertificateTemplate.countDocuments({ workspaceId: req.workspace!._id })) >= 50) throw conflict('TOO_MANY', 'At most 50 certificates.');
  const key = `own-${randomBytes(6).toString('hex')}`;
  await CertificateTemplate.create({ ...input, key, workspaceId: req.workspace!._id });
  res.status(201).json({ key });
});
certificateRouter.put('/templates/:key', requirePermission('batches:manage'), async (req, res) => {
  const input = parse(templateSchema, req.body);
  checkWords(input.body);
  const where = { workspaceId: req.workspace!._id, key: String(req.params.key) };
  const builtIn = BUILT_IN.some((b) => b.key === where.key);
  const r = await CertificateTemplate.updateOne(where, { $set: input }, { upsert: builtIn });
  if (!r.matchedCount && !r.upsertedCount) throw notFound('Certificate not found.');
  res.json({ ok: true });
});
/** The wording that came with the app is back; one the institute added is gone. Given certificates stay as they are. */
certificateRouter.delete('/templates/:key', requirePermission('batches:manage'), async (req, res) => {
  await CertificateTemplate.deleteOne({ workspaceId: req.workspace!._id, key: String(req.params.key) });
  res.status(204).end();
});

// ---- Giving one out ----

const typed = z.object({ reason: z.string().trim().max(200).default(''), conduct: z.string().trim().max(100).default('') });
async function prepare(req: Request, studentId: string, key: string) {
  const student = await loadStudent(req, studentId);
  const template = (await templatesOf(req.workspace!._id)).find((t) => t.key === key && t.active);
  if (!template) throw invalid('template', 'Choose a certificate from the list.');
  return { student, template };
}
certificateRouter.post('/preview', async (req, res) => {
  const input = parse(z.object({ studentId: idSchema, template: z.string().max(40), values: typed.default({ reason: '', conduct: '' }) }), req.body);
  const { student, template } = await prepare(req, input.studentId, input.template);
  res.json({ title: template.title, asks: wordsIn(template.body).filter((w) => TYPED.includes(w as never)), ...(await fill(req.workspace!, student, template.body, input.values)) });
});
const view = (names: Map<string, { name: string; number: number }>) => (c: CertificateDoc) => ({ id: c.id as string, number: c.number, name: c.name, title: c.title, text: c.text, day: c.day, by: c.by, fileId: c.fileId ? String(c.fileId) : null, cancelledAt: c.cancelledAt ?? null, cancelReason: c.cancelReason, student: { id: String(c.studentId), name: names.get(String(c.studentId))?.name ?? 'Deleted student', number: names.get(String(c.studentId))?.number ?? null } });
const views = async (req: Request, rows: CertificateDoc[]) => rows.map(view(byId(await Student.find({ workspaceId: req.workspace!._id, _id: { $in: rows.map((r) => r.studentId) } }).select('name number').lean())));

certificateRouter.get('/', async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(100).default(''), studentId: idSchema.optional(), template: z.string().max(40).default(''), page: z.coerce.number().int().min(1).max(10_000).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const limited = (req.membership!.branchIds ?? []).length > 0;
  const people = q.q || limited ? await Student.distinct('_id', { ...studentScope(req), workspaceId, ...(q.q ? { $or: [{ name: { $regex: escapeRe(q.q), $options: 'i' } }, ...(/^\d{1,9}$/.test(q.q) ? [{ number: Number(q.q) }] : [])] } : {}) }) : null;
  const where = { workspaceId, $and: [people ? { studentId: { $in: people } } : {}, q.studentId ? { studentId: q.studentId } : {}, q.template ? { template: q.template } : {}] };
  const [rows, total] = await Promise.all([Certificate.find(where).sort({ number: -1 }).skip((q.page - 1) * 50).limit(50), Certificate.countDocuments(where)]);
  res.json({ certificates: await views(req, rows), total, pages: Math.max(1, Math.ceil(total / 50)) });
});
/** Numbered, written into the register, and kept with the student's documents. The text is what the person saw and could correct. */
certificateRouter.post('/', async (req, res) => {
  const input = parse(z.object({ studentId: idSchema, template: z.string().max(40), text: z.string().trim().min(10, 'Write the text.').max(4000), share: z.boolean().default(false), key: z.string().min(8).max(80) }), req.body);
  const workspaceId = req.workspace!._id;
  const { student, template } = await prepare(req, input.studentId, input.template);
  if (input.text.includes('____') || wordsIn(input.text).length) throw invalid('text', 'Fill in the empty places first.');
  const before = await Certificate.findOne({ workspaceId, key: input.key });
  if (before) return void res.json({ certificate: (await views(req, [before]))[0] });
  const number = await nextNumber(workspaceId, 'certificate');
  const day = today(req);
  const data = certificatePdf(req.workspace!, { number, title: template.title, text: input.text, day });
  const file = await storePrivateFile({ workspaceId, userId: req.user!._id, scope: 'student', ownerId: student._id, label: `${template.name} no. ${number}`.slice(0, 100), name: `certificate-${number}.pdf`, mimeType: 'application/pdf', data });
  let c: CertificateDoc;
  try {
    if (input.share) await PrivateFile.updateOne({ _id: file._id, workspaceId }, { $set: { shared: true } });
    c = await Certificate.create({ workspaceId, number, studentId: student._id, template: template.key, name: template.name, title: template.title, text: input.text, day, by: req.user!.name, fileId: file._id, key: input.key });
  } catch (err) {
    await deletePrivateFile(file);
    if ((err as { code?: number }).code !== 11000) throw err;
    c = (await Certificate.findOne({ workspaceId, key: input.key }))!;
  }
  await audit(req, { workspaceId, action: 'education.certificate_issued', targetType: 'certificate', targetId: c.id as string, metadata: { number: c.number, name: c.name } });
  changed(req);
  res.status(201).json({ certificate: (await views(req, [c]))[0] });
});
/** Stays in the register as cancelled; the family no longer sees the file. */
certificateRouter.post('/:id/cancel', requirePermission('batches:manage'), async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, 'Write why.').max(300) }), req.body);
  const workspaceId = req.workspace!._id;
  const c = await Certificate.findOne({ _id: objectId(req.params.id, 'Certificate'), workspaceId });
  if (!c) throw notFound('Certificate not found.');
  await loadStudent(req, String(c.studentId));
  if (c.cancelledAt) throw conflict('CANCELLED', 'This certificate is cancelled already.');
  c.set({ cancelledAt: new Date(), cancelReason: reason });
  await c.save();
  if (c.fileId) await PrivateFile.updateOne({ _id: c.fileId, workspaceId }, { $set: { shared: false, label: `CANCELLED: ${c.name} no. ${c.number}`.slice(0, 100) } });
  await audit(req, { workspaceId, action: 'education.certificate_cancelled', targetType: 'certificate', targetId: c.id as string, metadata: { number: c.number, reason } });
  changed(req);
  res.json({ certificate: (await views(req, [c]))[0] });
});

// ---- ID cards and forms ----

certificateRouter.get('/id-cards.pdf', async (req, res) => {
  const { batchId } = parse(z.object({ batchId: idSchema }), req.query);
  const batch = await loadBatch(req, batchId);
  const students = await activeIn(req.workspace!._id, batch._id);
  if (!students.length) throw conflict('NO_STUDENTS', 'There are no active students in this batch.');
  const { data, withoutPhoto } = await idCardsPdf(req.workspace!, batch, students);
  res.set('X-Without-Photo', String(withoutPhoto.length));
  pdf(res, `id-cards-${students.length}.pdf`, data);
});
certificateRouter.get('/admission-form.pdf', async (req, res) => {
  const { studentId } = parse(z.object({ studentId: idSchema.optional() }), req.query);
  const s = studentId ? await loadStudent(req, studentId) : null;
  const contact = s ? await Contact.findOne({ _id: s.contactId, workspaceId: req.workspace!._id }).select('phoneE164').lean() : null;
  pdf(res, s ? `admission-form-${s.number}.pdf` : 'admission-form.pdf', await admissionFormPdf(req.workspace!, s, contact?.phoneE164 ?? ''));
});
