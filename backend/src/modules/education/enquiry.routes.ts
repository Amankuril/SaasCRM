import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { audit } from '../audit/audit.service.js';
import { FollowUp } from '../audience/followUp.model.js';
import { assertFeature, assertWithinLimit } from '../billing/billing.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { seesOwnOnly } from '../roles.js';
import { changed, daySchema, enquiryScope, escapeRe, has, idSchema, invalid, loadBatch, loadCourse, moneySchema, namesOf, roleOf, staffWith, today } from './access.js';
import { checkAdmission, checkFields, recordChecks } from './admissionCheck.js';
import { admit, checkPlan } from './admission.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { recordPayment } from '../fees/fees.service.js';
import { mayDiscount } from '../fees/approvals.js';
import { FEE_METHODS, FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { inBranch } from './branch.model.js';
import { checkBranch } from './institute.routes.js';
import { applyList, enquiryTimeline } from './enquiry.lists.js';
import { Course, ENQUIRY_SOURCES, Enquiry, INTERESTS, Student, openKeyOf, type EnquiryDoc } from './education.model.js';
import { admissionStages, mirrorStage, serializeEnquiries } from './enquiry.service.js';

/** Enquiries hold lead data: teachers and accountants never reach them. */
export const enquiryRouter = Router({ mergeParams: true });
enquiryRouter.use(requirePermission('students:manage'));

const PER_COLUMN = 40;
const PER_PAGE = 50;

export async function load(req: Request): Promise<EnquiryDoc> {
  const enquiry = await Enquiry.findOne({ ...enquiryScope(req), workspaceId: req.workspace!._id, _id: objectId(req.params.enquiryId, 'Enquiry') });
  if (!enquiry) throw notFound('Enquiry not found.');
  return enquiry;
}
export const one = async (req: Request, e: EnquiryDoc) => (await serializeEnquiries(req.workspace!._id, [e]))[0]!;

/** Nothing is left to do once the person's last enquiry is closed. */
async function finishFollowUps(req: Request, enquiry: EnquiryDoc): Promise<void> {
  const where = { workspaceId: req.workspace!._id, contactId: enquiry.contactId, status: 'open' as const };
  if (await Enquiry.exists(where)) return;
  await FollowUp.updateMany({ ...where, source: 'zeta' }, { $set: { status: 'done', completedAt: new Date() } });
}

async function checkOwner(req: Request, ownerId: string | null): Promise<void> {
  if (!ownerId) return;
  if (seesOwnOnly(roleOf(req)) && ownerId !== req.user!.id) throw forbidden('You can take an enquiry yourself, but not give it to someone else.');
  if (!(await staffWith(req.workspace!._id, 'students:manage')).some((m) => m.id === ownerId)) throw invalid('ownerId', 'Choose a team member who works on admissions.');
}
function phoneOf(req: Request, phone: string): string {
  const p = normalizePhone(phone, req.workspace!.country);
  if (!p) throw invalid('phone', 'Enter a valid phone number.');
  return p;
}
/** The contact of a number. One number is one contact, so a repeated enquiry joins the same person. */
export async function contactFor(req: Request, phone: string, name: string) {
  const workspaceId = req.workspace!._id;
  const e164 = phoneOf(req, phone);
  const known = await Contact.exists({ workspaceId, phoneE164: e164 });
  if (!known) await assertWithinLimit(workspaceId, 'contacts', await Contact.countDocuments({ workspaceId }));
  const contact = await findOrCreateContact(workspaceId, e164, 'admission');
  if (name && !contact.name) {
    contact.name = name;
    await contact.save();
  }
  publish(req.workspace!.id as string, { type: 'contacts.changed' });
  return { contact, isNew: !known };
}

const listSchema = z.object({
  view: z.enum(['board', 'list']).default('board'),
  q: z.string().trim().max(100).default(''),
  stage: z.string().max(40).optional(),
  source: z.enum(ENQUIRY_SOURCES).optional(),
  courseId: idSchema.optional(),
  owner: z.union([z.enum(['me', 'none']), idSchema]).optional(),
  branchId: idSchema.optional(),
  interest: z.enum(INTERESTS).optional(),
  /** Ready-made lists (enquiry.lists). */
  list: z.enum(['all', 'not_contacted', 'follow_up', 'demo_scheduled', 'demo_completed', 'applications', 'duplicates', 'archived']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
});
enquiryRouter.get('/', async (req, res) => {
  const input = parse(listSchema, req.query);
  const workspaceId = req.workspace!._id;
  const and: Record<string, unknown>[] = [];
  if (input.source) and.push({ source: input.source });
  if (input.courseId) and.push({ courseId: new Types.ObjectId(input.courseId) });
  if (input.owner) and.push({ ownerId: input.owner === 'none' ? null : input.owner === 'me' ? req.user!._id : new Types.ObjectId(input.owner) });
  if (input.q) {
    const rx = { $regex: escapeRe(input.q), $options: 'i' };
    const digits = input.q.replace(/\D/g, '');
    const contacts = await Contact.find({ workspaceId, $or: [{ name: rx }, { profileName: rx }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] }).select('_id').limit(1000).lean();
    and.push({ $or: [{ studentName: rx }, { contactId: { $in: contacts.map((c) => c._id) } }] });
  }
  if (input.interest) and.push({ interest: input.interest });
  if (input.branchId) and.push(await inBranch(workspaceId, input.branchId));
  await applyList(req, input.list, and);
  const filter = { ...enquiryScope(req), workspaceId, ...(and.length ? { $and: and } : {}) };
  const stages = await admissionStages(workspaceId);
  if (input.view === 'list') {
    const where = input.stage ? { ...filter, stage: input.stage } : filter;
    const [rows, total] = await Promise.all([Enquiry.find(where).sort({ createdAt: -1, _id: -1 }).skip((input.page - 1) * PER_PAGE).limit(PER_PAGE), Enquiry.countDocuments(where)]);
    res.json({ stages, enquiries: await serializeEnquiries(workspaceId, rows), total, pages: Math.max(1, Math.ceil(total / PER_PAGE)) });
    return;
  }
  // A stage deleted in Audience: its enquiries stand in the first column.
  const known = stages.map((s) => s.key);
  const columns = await Promise.all(
    stages.map(async (s, i) => {
      const where = { ...filter, stage: i === 0 ? { $nin: known.slice(1) } : s.key };
      const [rows, count] = await Promise.all([Enquiry.find(where).sort({ stageAt: -1, _id: -1 }).limit(PER_COLUMN), Enquiry.countDocuments(where)]);
      return { ...s, count, enquiries: await serializeEnquiries(workspaceId, rows) };
    }),
  );
  res.json({ stages, columns });
});

/** While a number is typed: who it already belongs to. */
enquiryRouter.get('/lookup', async (req, res) => {
  const { phone } = parse(z.object({ phone: z.string().trim().min(5).max(30) }), req.query);
  const workspaceId = req.workspace!._id;
  const e164 = normalizePhone(phone, req.workspace!.country);
  const contact = e164 ? await Contact.findOne({ workspaceId, phoneE164: e164 }).select('name profileName phoneE164').lean() : null;
  if (!contact) return void res.json({ contact: null, enquiries: [], students: [] });
  const [open, students] = await Promise.all([Enquiry.find({ workspaceId, contactId: contact._id, status: 'open' }).limit(10), Student.find({ workspaceId, contactId: contact._id }).select('name status').limit(10).lean()]);
  const [owners, courses] = await Promise.all([namesOf(open.map((e) => e.ownerId)), Course.find({ workspaceId, _id: { $in: open.map((e) => e.courseId) } }).select('name').lean()]);
  res.json({
    contact: { id: String(contact._id), name: contact.name || contact.profileName || contact.phoneE164 },
    enquiries: open.map((e) => ({ id: e.id as string, studentName: e.studentName, course: courses.find((c) => c._id.equals(e.courseId))?.name ?? null, owner: e.ownerId ? (owners.get(String(e.ownerId)) ?? 'Former member') : null })),
    students: students.map((s) => ({ id: String(s._id), name: s.name, status: s.status })),
  });
});

const createSchema = z.object({
  phone: z.string().trim().min(5, 'Enter a phone number.').max(30),
  contactName: z.string().trim().max(120).default(''),
  studentName: z.string().trim().max(120).default(''),
  courseId: idSchema.nullable().default(null),
  source: z.enum(ENQUIRY_SOURCES).default('walk_in'),
  ownerId: idSchema.nullable().optional(),
  note: z.string().trim().max(2000).default(''),
  referredBy: idSchema.nullable().default(null),
  email: z.string().trim().email('Enter a valid email address.').max(254).or(z.literal('')).default(''),
  branchId: idSchema.nullable().optional(),
  interest: z.enum(INTERESTS).nullable().optional(),
  parentName: z.string().trim().max(120).optional(),
  parentPhone: z.string().trim().max(30).optional(),
  qualification: z.string().trim().max(120).optional(),
  school: z.string().trim().max(160).optional(),
  location: z.string().trim().max(160).optional(),
  expectedOn: daySchema.nullable().optional(),
});
/** The extra lead details, checked. */
async function profile(req: Request, input: { branchId?: string | null | undefined; interest?: (typeof INTERESTS)[number] | null | undefined; parentName?: string | undefined; parentPhone?: string | undefined; qualification?: string | undefined; school?: string | undefined; location?: string | undefined; expectedOn?: string | null | undefined }) {
  if (input.branchId) await checkBranch(req, input.branchId);
  const parentPhone = input.parentPhone ? normalizePhone(input.parentPhone, req.workspace!.country) : null;
  if (input.parentPhone && !parentPhone) throw invalid('parentPhone', 'Enter a valid phone number.');
  const all = { branchId: input.branchId, interest: input.interest, parentName: input.parentName, parentPhone: input.parentPhone === undefined ? undefined : parentPhone, qualification: input.qualification, school: input.school, location: input.location, expectedOn: input.expectedOn };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}
enquiryRouter.post('/', async (req, res) => {
  const input = parse(createSchema, req.body);
  const workspaceId = req.workspace!._id;
  // Someone who works on their own list keeps what they add.
  const ownerId = input.ownerId ?? (seesOwnOnly(roleOf(req)) ? (req.user!.id as string) : null);
  await checkOwner(req, ownerId);
  if (input.courseId) await loadCourse(req, input.courseId);
  if (input.referredBy && !(await Student.exists({ _id: input.referredBy, workspaceId }))) throw invalid('referredBy', 'Choose a student.');
  const details = await profile(req, input);
  const { contact, isNew } = await contactFor(req, input.phone, input.contactName);
  if (input.email && !contact.email) {
    contact.email = input.email.toLowerCase();
    await contact.save();
  }

  const merge = async (): Promise<EnquiryDoc | null> => {
    const open = await Enquiry.find({ workspaceId, contactId: contact._id, status: 'open' }).sort({ createdAt: 1 });
    const same = open.find(
      (e) => (!e.courseId || !input.courseId || String(e.courseId) === input.courseId) && (!e.studentName || !input.studentName || e.studentName.toLowerCase() === input.studentName.toLowerCase()),
    );
    if (!same) return null;
    if (seesOwnOnly(roleOf(req)) && same.ownerId && !same.ownerId.equals(req.user!._id)) {
      const owner = (await namesOf([same.ownerId])).get(String(same.ownerId)) ?? 'a former member';
      throw conflict('ENQUIRY_EXISTS', `This person already has an open enquiry with ${owner}.`);
    }
    if (!same.courseId && input.courseId) same.courseId = new Types.ObjectId(input.courseId);
    if (!same.studentName) same.studentName = input.studentName;
    if (!same.ownerId && ownerId) same.ownerId = new Types.ObjectId(ownerId);
    if (!same.referredBy && input.referredBy) same.referredBy = new Types.ObjectId(input.referredBy);
    if (input.note && !same.note.includes(input.note)) same.note = [same.note, input.note].filter(Boolean).join('\n').slice(0, 2000);
    for (const [k, v] of Object.entries(details)) if (v && !same.get(k)) same.set(k, v);
    same.archivedAt = null;
    same.events.push({ at: new Date(), text: `Asked again (${input.source.replace('_', ' ')})`, by: req.user!.name });
    same.openKey = openKeyOf(contact._id, same.courseId, same.studentName);
    await same.save();
    return same;
  };

  let enquiry = await merge();
  const merged = !!enquiry;
  if (!enquiry) {
    try {
      enquiry = await Enquiry.create({ ...details, events: [{ at: new Date(), text: 'Enquiry added', by: req.user!.name }], workspaceId, contactId: contact._id, studentName: input.studentName, courseId: input.courseId, source: input.source, ownerId, note: input.note, referredBy: input.referredBy, stage: 'new', openKey: openKeyOf(contact._id, input.courseId, input.studentName), createdBy: req.user!._id });
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      enquiry = (await merge())!;
    }
  }
  if (!contact.ownerId && enquiry.ownerId) await Contact.updateOne({ _id: contact._id, workspaceId, ownerId: null }, { $set: { ownerId: enquiry.ownerId } });
  await mirrorStage(workspaceId, enquiry);
  changed(req);
  res.status(merged ? 200 : 201).json({ enquiry: await one(req, enquiry), merged, knownContact: !isNew });
});

enquiryRouter.get('/:enquiryId', async (req, res) => {
  res.json({ enquiry: await one(req, await load(req)) });
});
enquiryRouter.get('/:enquiryId/timeline', async (req, res) => {
  res.json(await enquiryTimeline(req, await load(req)));
});

const bulkSchema = z.object({ ids: z.array(idSchema).min(1).max(200), action: z.enum(['assign', 'stage', 'archive', 'restore']), ownerId: idSchema.nullable().optional(), stage: z.string().max(40).optional() });
/** The same change for several enquiries. Admitted and lost ones are left as they are, except for archiving. */
enquiryRouter.post('/bulk', async (req, res) => {
  const input = parse(bulkSchema, req.body);
  const workspaceId = req.workspace!._id;
  const where = { ...enquiryScope(req), workspaceId, _id: { $in: input.ids.map((i) => new Types.ObjectId(i)) } };
  const rows = await Enquiry.find(where);
  const note = (text: string) => ({ at: new Date(), text, by: req.user!.name });
  let changedRows = 0;
  if (input.action === 'archive' || input.action === 'restore') {
    const on = input.action === 'archive';
    const r = await Enquiry.updateMany({ ...where, archivedAt: on ? null : { $ne: null } }, { $set: { archivedAt: on ? new Date() : null }, $push: { events: note(on ? 'Archived' : 'Taken out of the archive') } });
    changedRows = r.modifiedCount;
  } else if (input.action === 'assign') {
    if (input.ownerId === undefined) throw invalid('ownerId', 'Choose a team member.');
    await checkOwner(req, input.ownerId);
    const to = input.ownerId ? ((await namesOf([new Types.ObjectId(input.ownerId)])).get(input.ownerId) ?? 'someone') : 'nobody';
    const r = await Enquiry.updateMany({ ...where, status: 'open' }, { $set: { ownerId: input.ownerId }, $push: { events: note(`Given to ${to}`) } });
    changedRows = r.modifiedCount;
  } else {
    if (!input.stage || input.stage === 'admitted' || input.stage === 'lost') throw invalid('stage', 'Choose an open stage.');
    const stage = (await admissionStages(workspaceId)).find((s) => s.key === input.stage);
    if (!stage) throw invalid('stage', 'Choose a stage.');
    for (const e of rows.filter((x) => x.status === 'open' && x.stage !== stage.key)) {
      e.set({ stage: stage.key, stageAt: new Date() });
      e.events.push(note(`Moved to ${stage.name}`));
      await e.save();
      await mirrorStage(workspaceId, e);
      changedRows++;
    }
  }
  await audit(req, { workspaceId, action: `education.enquiries_${input.action}`, metadata: { count: changedRows } });
  changed(req);
  res.json({ changed: changedRows, skipped: input.ids.length - changedRows });
});

/** Two open enquiries of the same person become one; the other is archived, not deleted. */
enquiryRouter.post('/:enquiryId/merge', async (req, res) => {
  const { otherId } = parse(z.object({ otherId: idSchema }), req.body);
  const keep = await load(req);
  const other = await Enquiry.findOne({ ...enquiryScope(req), workspaceId: req.workspace!._id, _id: new Types.ObjectId(otherId) });
  if (!other || other._id.equals(keep._id) || !other.contactId.equals(keep.contactId)) throw invalid('otherId', 'Choose another enquiry of the same person.');
  if (keep.status !== 'open' || other.status !== 'open') throw conflict('ENQUIRY_CLOSED', 'Only open enquiries can be merged.');
  for (const k of ['studentName', 'courseId', 'ownerId', 'referredBy', 'branchId', 'interest', 'parentName', 'parentPhone', 'qualification', 'school', 'location', 'expectedOn'] as const) if (!keep.get(k) && other.get(k)) keep.set(k, other.get(k));
  if (other.note && !keep.note.includes(other.note)) keep.note = [keep.note, other.note].filter(Boolean).join('\n').slice(0, 2000);
  if (!keep.application && other.application) keep.set('application', other.application);
  const at = new Date();
  // The other one first: its key has to be free before this one may take its course or name.
  other.set({ archivedAt: at, status: 'lost', stage: 'lost', lostReason: 'Merged with another enquiry', closedAt: at, openKey: null });
  other.events.push({ at, text: 'Merged into another enquiry', by: req.user!.name });
  await other.save();
  keep.openKey = openKeyOf(keep.contactId, keep.courseId, keep.studentName);
  keep.events.push({ at, text: 'Merged with a second enquiry of the same person', by: req.user!.name });
  await keep.save();
  await PrivateFile.updateMany({ workspaceId: keep.workspaceId, ownerId: other._id, scope: 'student' }, { $set: { ownerId: keep._id } });
  await audit(req, { workspaceId: keep.workspaceId, action: 'education.enquiries_merged', targetType: 'enquiry', targetId: keep.id as string, metadata: { other: otherId } });
  changed(req);
  res.json({ enquiry: await one(req, keep) });
});

const editSchema = z
  .object({
    studentName: z.string().trim().max(120),
    courseId: idSchema.nullable(),
    source: z.enum(ENQUIRY_SOURCES),
    ownerId: idSchema.nullable(),
    note: z.string().trim().max(2000),
    stage: z.string().max(40),
    lostReason: z.string().trim().max(300),
    email: z.string().trim().email('Enter a valid email address.').max(254).or(z.literal('')),
    branchId: idSchema.nullable(),
    interest: z.enum(INTERESTS).nullable(),
    parentName: z.string().trim().max(120),
    parentPhone: z.string().trim().max(30),
    qualification: z.string().trim().max(120),
    school: z.string().trim().max(160),
    location: z.string().trim().max(160),
    expectedOn: daySchema.nullable(),
  })
  .partial();
enquiryRouter.patch('/:enquiryId', async (req, res) => {
  const input = parse(editSchema, req.body);
  const workspaceId = req.workspace!._id;
  const enquiry = await load(req);
  if (enquiry.status === 'admitted') throw conflict('ALREADY_ADMITTED', 'This student is already admitted. Open the student to make changes.');
  if (input.ownerId !== undefined && input.ownerId !== (enquiry.ownerId ? String(enquiry.ownerId) : null)) {
    await checkOwner(req, input.ownerId);
    enquiry.ownerId = input.ownerId ? new Types.ObjectId(input.ownerId) : null;
    enquiry.events.push({ at: new Date(), text: input.ownerId ? `Given to ${(await namesOf([enquiry.ownerId])).get(input.ownerId) ?? 'someone'}` : 'Given to nobody', by: req.user!.name });
  }
  enquiry.set(await profile(req, input));
  if (input.email !== undefined) await Contact.updateOne({ _id: enquiry.contactId, workspaceId }, { $set: { email: input.email.toLowerCase() || null } });
  if (input.courseId !== undefined) enquiry.courseId = input.courseId ? (await loadCourse(req, input.courseId))._id : null;
  if (input.studentName !== undefined) enquiry.studentName = input.studentName;
  if (input.source) enquiry.source = input.source;
  if (input.note !== undefined) enquiry.note = input.note;
  const moving = input.stage !== undefined && input.stage !== enquiry.stage;
  if (moving) {
    if (input.stage === 'admitted') throw conflict('USE_ADMIT', 'Use "Admit" to turn an enquiry into a student.');
    const to = (await admissionStages(workspaceId)).find((s) => s.key === input.stage);
    if (!to) throw invalid('stage', 'Choose a stage.');
    enquiry.events.push({ at: new Date(), text: `Moved to ${to.name}`, by: req.user!.name });
    if (input.stage === 'lost' && !input.lostReason) throw invalid('lostReason', 'Say why this enquiry was lost.');
    const lost = input.stage === 'lost';
    enquiry.set({ stage: input.stage, stageAt: new Date(), status: lost ? 'lost' : 'open', closedAt: lost ? new Date() : null, lostReason: lost ? input.lostReason : '' });
  } else if (input.lostReason && enquiry.status === 'lost') enquiry.lostReason = input.lostReason;
  enquiry.openKey = enquiry.status === 'open' ? openKeyOf(enquiry.contactId, enquiry.courseId, enquiry.studentName) : null;
  try {
    await enquiry.save();
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    throw conflict('ENQUIRY_EXISTS', 'This person already has an open enquiry for this course.');
  }
  if (moving) await mirrorStage(workspaceId, enquiry);
  if (moving && enquiry.status === 'lost') await finishFollowUps(req, enquiry);
  changed(req);
  res.json({ enquiry: await one(req, enquiry) });
});

/** The next action is a normal follow-up, so it also shows under Follow-ups and in reminders. Null = done. */
enquiryRouter.put('/:enquiryId/next-action', async (req, res) => {
  const { action } = parse(z.object({ action: z.object({ note: z.string().trim().min(1, 'What has to be done?').max(1000), dueAt: z.string().datetime({ offset: true }) }).nullable() }), req.body);
  const workspaceId = req.workspace!._id;
  const enquiry = await load(req);
  const open = await FollowUp.findOne({ workspaceId, contactId: enquiry.contactId, status: 'open' }).sort({ dueAt: 1 });
  if (!action) {
    if (open) await FollowUp.updateOne({ _id: open._id, workspaceId }, { $set: { status: 'done', completedAt: new Date() } });
  } else if (open) {
    open.set({ note: action.note, dueAt: new Date(action.dueAt), reminderSentAt: null });
    await open.save();
  } else await FollowUp.create({ workspaceId, contactId: enquiry.contactId, note: action.note, dueAt: new Date(action.dueAt), assigneeId: enquiry.ownerId ?? req.user!._id, createdBy: req.user!._id });
  publish(req.workspace!.id as string, { type: 'contacts.changed' });
  changed(req);
  res.json({ enquiry: await one(req, enquiry) });
});

/** The fee plan as sent by the admission form. */
export const planSchema = z.object({
  fee: moneySchema,
  discount: moneySchema.default(0),
  discountReason: z.string().trim().max(200).default(''),
  installments: z.array(z.object({ amount: moneySchema, dueDate: daySchema })).max(36),
});
const admitSchema = z.object({
  studentName: z.string().trim().min(1, "Enter the student's name.").max(120),
  guardianName: z.string().trim().max(120).default(''),
  guardianRelation: z.string().trim().max(40).default(''),
  courseId: idSchema,
  batchId: idSchema.nullable().default(null),
  startedOn: daySchema.optional(),
  plan: planSchema.nullable().default(null),
  welcome: z.boolean().default(true),
  birthDate: daySchema.nullable().default(null),
  ...checkFields,
  /** Money taken now. It pays the bills in order of their due date. */
  payment: z.object({ amount: moneySchema.min(1, 'Enter an amount.'), method: z.enum(FEE_METHODS), reference: z.string().trim().max(100).default('') }).nullable().default(null),
});
/** One click: student, seat, enrolment and installments. Clicking twice gives the same student. */
enquiryRouter.post('/:enquiryId/admit', async (req, res) => {
  const input = parse(admitSchema, req.body);
  const workspaceId = req.workspace!._id;
  const enquiry = await load(req);
  if (enquiry.status === 'lost') throw conflict('ENQUIRY_LOST', 'This enquiry is marked as lost. Move it to another stage first.');
  if (enquiry.application && enquiry.application.status !== 'approved' && enquiry.status === 'open') throw conflict('APPLICATION_NOT_APPROVED', 'This application is not approved yet. Check the documents and approve it first.');
  const course = await loadCourse(req, input.courseId);
  const batch = input.batchId ? await loadBatch(req, input.batchId) : null;
  if (batch && !batch.courseId.equals(course._id)) throw invalid('batchId', 'Choose a batch of this course.');
  if (input.plan) {
    checkPlan(input.plan, course, await mayDiscount(req));
    await assertFeature(workspaceId, 'fees');
  }
  if (enquiry.status === 'open') checkAdmission(req, input);
  const net = input.plan ? input.plan.fee - input.plan.discount : 0;
  if (input.payment) {
    if (!has(req, 'fees:manage')) throw forbidden('Only people who manage fees can record a payment.');
    if (input.payment.amount > net) throw invalid('payment.amount', net ? 'This is more than the fee plan.' : 'Add a fee plan first: the payment belongs to a bill.');
  } else if (req.workspace!.institute?.requirePayment && enquiry.status === 'open' && !(input.plan && net === 0)) {
    throw conflict('PAYMENT_REQUIRED', 'Your institute confirms an admission only with its first payment. Add the fee plan and the amount received.');
  }
  const r = await admit(req.workspace!, {
    key: `enquiry:${enquiry.id as string}`,
    course,
    batch,
    plan: input.plan,
    startedOn: input.startedOn ?? today(req),
    welcome: input.welcome,
    actor: { id: req.user!._id, name: req.user!.name },
    student: { name: input.studentName, guardianName: input.guardianName, guardianRelation: input.guardianRelation, birthDate: input.birthDate, contactId: enquiry.contactId, enquiryId: enquiry._id, referredBy: enquiry.referredBy ?? null, branchId: enquiry.branchId ?? batch?.branchId ?? null },
  });
  await PrivateFile.updateMany({ workspaceId, ownerId: enquiry._id, scope: 'student' }, { $set: { ownerId: r.student._id } });
  await recordChecks(req, r.student, input, r.created);
  let paid = 0;
  if (input.payment) {
    const bills = await FeeInvoice.find({ workspaceId, sourceId: r.enrolment._id }).sort({ dueDate: 1, _id: 1 });
    const keyOf = (invoice: (typeof bills)[number]) => `admission:${String(r.enrolment._id)}:${invoice.id as string}`;
    const recorded = async (keys: string[]) => FeePayment.find({ workspaceId, key: { $in: keys } }).lean();
    // The same click sent twice: what the first one recorded counts, so the rest never lands on the next bill.
    const before = new Map((await recorded(bills.map(keyOf))).map((p) => [p.key, p.amount]));
    for (const amount of before.values()) paid += amount;
    for (const invoice of bills) {
      const key = keyOf(invoice);
      if (before.has(key) || invoice.status === 'cancelled') continue;
      // From the whole bill, not its balance: both requests then split the money in the same way.
      const amount = Math.min(input.payment.amount - paid, invoice.total);
      if (amount <= 0) break;
      try {
        await recordPayment(req.workspace!, invoice, { ...input.payment, amount, key, by: req.user!.name });
      } catch (err) {
        // The other request may hold this bill at this moment: its payment appears right after.
        let theirs = false;
        for (let i = 0; i < 10 && !theirs; i++) {
          await new Promise((done) => setTimeout(done, 100));
          theirs = (await recorded([key])).length > 0;
        }
        if (!theirs) throw err;
      }
      paid += amount;
    }
  }
  const done = await Enquiry.findOneAndUpdate({ _id: enquiry._id, workspaceId, status: { $ne: 'admitted' } }, { $set: { status: 'admitted', stage: 'admitted', stageAt: new Date(), closedAt: new Date(), openKey: null, studentId: r.student._id, courseId: r.enrolment.courseId, studentName: r.student.name, ownerId: enquiry.ownerId ?? req.user!._id } }, { new: true });
  if (done) {
    await mirrorStage(workspaceId, done);
    await finishFollowUps(req, enquiry);
    await audit(req, { workspaceId, action: 'education.student_admitted', targetType: 'student', targetId: r.student.id as string, metadata: { course: course.name, discount: input.plan?.discount ?? 0 } });
  }
  changed(req);
  res.status(r.created ? 201 : 200).json({ studentId: r.student.id as string, already: !r.created, message: r.message, paid });
});
