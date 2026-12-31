import express, { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { nextNumber } from '../fees/fees.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { PRIVATE_MAX, PRIVATE_TYPES, deletePrivateFile, storePrivateFile, toPublicPrivateFile } from '../panel/privateFile.service.js';
import { allowed, auditOpened, careTeam, doctorScope, loadPatient, ownPatientIds } from './access.js';
import { ClinicLead, Patient, PatientPackage, Visit } from './practice.model.js';
import { changed, doctorNames, invalid, toPublicPackage, toPublicPatient, toPublicVisit } from './practice.service.js';

export const patientRouter = Router({ mergeParams: true });
const view = requirePermission('patients:view');
const manage = requirePermission('patients:manage');
const oid = z.string().regex(/^[a-f0-9]{24}$/);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.').refine((d) => new Date(`${d}T00:00:00Z`).toJSON()?.startsWith(d) ?? false, 'Choose a date.');

patientRouter.get('/', view, async (req, res) => {
  const { q, page, contactId, archived } = parse(z.object({ q: z.string().trim().max(100).default(''), contactId: oid.optional(), archived: z.enum(['true', 'false']).default('false'), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const scope = await doctorScope(req);
  const digits = q.replace(/\D/g, '');
  const filter: Record<string, unknown> = {
    workspaceId,
    archived: archived === 'true',
    ...(scope ? { _id: { $in: await ownPatientIds(workspaceId, scope) } } : {}),
    ...(contactId ? { contactId: new Types.ObjectId(contactId) } : {}),
    ...(q ? { $or: [{ name: { $regex: escapeRe(q), $options: 'i' } }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : []), ...(/^#?\d{1,9}$/.test(q) ? [{ number: Number(digits) }] : [])] } : {}),
  };
  const limit = 50;
  const [rows, total] = await Promise.all([Patient.find(filter).sort(q ? { name: 1, _id: 1 } : { createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit), Patient.countDocuments(filter)]);
  // When someone last came is about their care: not for the accountant.
  const last = allowed(req, 'patients:manage') || scope ? await Visit.aggregate<{ _id: Types.ObjectId; day: string }>([{ $match: { workspaceId, patientId: { $in: rows.map((p) => p._id) } } }, { $group: { _id: '$patientId', day: { $max: '$day' } } }]) : [];
  res.json({ patients: rows.map((p) => ({ ...toPublicPatient(p, false), lastVisit: last.find((l) => l._id.equals(p._id))?.day ?? null })), total, pages: Math.max(1, Math.ceil(total / limit)), linked: !scope || scope.length > 0 });
});

const fields = z.object({
  name: z.string().trim().min(1, "Enter the patient's name.").max(120),
  relation: z.string().trim().max(40),
  gender: z.enum(['', 'female', 'male', 'other']),
  birthDate: daySchema.nullable(),
  address: z.string().trim().max(300),
});
const createSchema = fields.partial().required({ name: true }).extend({ phone: z.string().trim().max(30).optional(), contactId: oid.optional(), consent: z.boolean().default(false), force: z.boolean().default(false) });

patientRouter.post('/', manage, async (req, res) => {
  const { phone, contactId, consent, force, ...data } = parse(createSchema, req.body);
  const workspaceId = req.workspace!._id;
  let contact;
  if (contactId) {
    contact = await Contact.findOne({ _id: contactId, workspaceId });
    if (!contact) throw notFound('Contact not found.');
  } else {
    const number = normalizePhone(phone ?? '', req.workspace!.country);
    if (!number) throw invalid('phone', 'Enter a valid phone number.');
    contact = await findOrCreateContact(workspaceId, number, 'clinic');
    if (!contact.name) await Contact.updateOne({ _id: contact._id, workspaceId, name: null }, { $set: { name: data.name } });
  }
  const same = force ? null : await Patient.findOne({ workspaceId, contactId: contact._id, name: { $regex: `^${escapeRe(data.name)}$`, $options: 'i' }, archived: false }).select('number').lean();
  if (same) throw conflict('PATIENT_EXISTS', `${data.name} is already registered on this number as patient ${same.number}.`);
  // The first patient made from a referred lead was sent by the same person.
  const lead = (await Patient.exists({ workspaceId, contactId: contact._id })) ? null : await ClinicLead.findOne({ workspaceId, contactId: contact._id, referredBy: { $ne: null } }).lean();
  const patient = await Patient.create({
    workspaceId,
    ...data,
    number: await nextNumber(workspaceId, 'patient'),
    contactId: contact._id,
    phoneE164: contact.phoneE164,
    consents: consent ? [{ given: true, at: new Date(), byUserId: req.user!._id, byName: req.user!.name }] : [],
    ...(lead ? { referredBy: lead.referredBy, referredAt: lead.referredAt } : {}),
    createdBy: req.user!._id,
  });
  await audit(req, { workspaceId, action: 'clinic.patient_created', targetType: 'patient', targetId: patient.id as string });
  changed(workspaceId);
  res.status(201).json({ patient: toPublicPatient(patient, false) });
});

patientRouter.get('/:id', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const patient = await loadPatient(req, req.params.id);
  const clinical = allowed(req, 'clinical:view');
  const care = clinical || allowed(req, 'patients:manage');
  // The accountant gets the person and, through Billing, the bills. Nothing about visits.
  if (!care) return void res.json({ patient: toPublicPatient(patient, false), family: [], visits: [], files: [], packages: [], appointments: [] });
  const scope = await doctorScope(req);
  const own = scope ? await ownPatientIds(workspaceId, scope) : null;
  const names = await doctorNames(workspaceId);
  const [family, visits, files, packages, appointments] = await Promise.all([
    Patient.find({ workspaceId, contactId: patient.contactId, archived: false, _id: { $ne: patient._id, ...(own ? { $in: own } : {}) } }).select('name number relation').lean(),
    Visit.find({ workspaceId, patientId: patient._id }).sort({ arrivedAt: -1 }).limit(100),
    PrivateFile.find({ workspaceId, ownerId: patient._id, scope: clinical ? { $in: ['patient', 'clinical'] } : 'patient' }).sort({ createdAt: -1 }).limit(200),
    PatientPackage.find({ workspaceId, patientId: patient._id }).sort({ createdAt: -1 }).limit(50),
    Appointment.find({ workspaceId, patientId: patient._id, startAt: { $gt: new Date() }, status: { $in: ['requested', 'scheduled', 'confirmed'] }, ...(scope ? { doctorId: { $in: scope } } : {}) }).sort({ startAt: 1 }).limit(20).lean(),
  ]);
  if (clinical) await auditOpened(req, 'patient', patient.id as string);
  res.json({
    patient: toPublicPatient(patient, clinical),
    family: family.map((f) => ({ id: String(f._id), name: f.name, number: f.number, relation: f.relation })),
    visits: visits.map((v) => ({ ...toPublicVisit(v, names.get(String(v.doctorId)) ?? null, clinical), editable: allowed(req, 'clinical:edit') && (!scope || scope.some((d) => d.equals(v.doctorId))) })),
    files: files.map(toPublicPrivateFile),
    packages: packages.map(toPublicPackage),
    appointments: appointments.map((a) => ({ id: String(a._id), service: a.service, startAt: a.startAt, status: a.status, doctor: names.get(String(a.doctorId)) ?? null })),
  });
});

patientRouter.patch('/:id', manage, async (req, res) => {
  const { phone, ...data } = parse(fields.partial().extend({ phone: z.string().trim().max(30).optional(), archived: z.boolean().optional() }), req.body);
  const workspaceId = req.workspace!._id;
  const patient = await loadPatient(req, req.params.id);
  patient.set(data);
  if (phone !== undefined) {
    const number = normalizePhone(phone, req.workspace!.country);
    if (!number) throw invalid('phone', 'Enter a valid phone number.');
    if (number !== patient.phoneE164) patient.set({ phoneE164: number, contactId: (await findOrCreateContact(workspaceId, number, 'clinic'))._id });
  }
  const moved = patient.isModified('contactId');
  await patient.save();
  // Open bills and coming appointments follow to the new number, or their messages go to the old one.
  if (moved)
    await Promise.all([
      FeeInvoice.updateMany({ workspaceId, subjectId: patient._id, status: { $in: ['open', 'partial'] } }, { $set: { contactId: patient.contactId } }),
      Appointment.updateMany({ workspaceId, patientId: patient._id, status: { $in: ['requested', 'scheduled', 'confirmed'] } }, { $set: { contactId: patient.contactId } }),
    ]);
  await audit(req, { workspaceId, action: 'clinic.patient_updated', targetType: 'patient', targetId: patient.id as string, metadata: { fields: Object.keys({ ...data, ...(phone !== undefined ? { phone } : {}) }) } });
  changed(workspaceId);
  res.json({ patient: toPublicPatient(patient, false) });
});

patientRouter.post('/:id/consent', manage, async (req, res) => {
  const body = parse(z.object({ given: z.boolean(), note: z.string().trim().max(300).default('') }), req.body);
  const patient = await loadPatient(req, req.params.id);
  const next = (await Patient.findOneAndUpdate({ _id: patient._id, workspaceId: req.workspace!._id }, { $push: { consents: { ...body, at: new Date(), byUserId: req.user!._id, byName: req.user!.name } } }, { new: true }))!;
  await audit(req, { workspaceId: req.workspace!._id, action: 'clinic.consent_recorded', targetType: 'patient', targetId: patient.id as string, metadata: { given: body.given } });
  changed(req.workspace!._id);
  res.json({ patient: toPublicPatient(next, false) });
});

patientRouter.patch('/:id/clinical', requirePermission('clinical:edit'), async (req, res) => {
  const body = parse(z.object({ allergies: z.string().trim().max(1000), clinicalNotes: z.string().trim().max(5000) }).partial(), req.body);
  const patient = await loadPatient(req, req.params.id);
  patient.set(body);
  await patient.save();
  // Which parts changed, never what they say.
  await audit(req, { workspaceId: req.workspace!._id, action: 'clinical.record_changed', targetType: 'patient', targetId: patient.id as string, metadata: { fields: Object.keys(body) } });
  changed(req.workspace!._id);
  res.json({ patient: toPublicPatient(patient, true) });
});

const uploadSchema = z.object({ scope: z.enum(['patient', 'clinical']), label: z.string().trim().max(100).default(''), visitId: oid.optional() });
/** Prescriptions and reports are clinical; identity papers and consent forms are the front desk's. */
const filePermission = (scope: 'patient' | 'clinical') => (scope === 'clinical' ? 'clinical:edit' : 'patients:manage') as 'clinical:edit' | 'patients:manage';

patientRouter.post('/:id/files', careTeam, express.raw({ type: PRIVATE_TYPES, limit: PRIVATE_MAX + 1024 * 1024 }), async (req, res) => {
  const { scope, label, visitId } = parse(uploadSchema, req.query);
  if (!allowed(req, filePermission(scope))) throw forbidden();
  const workspaceId = req.workspace!._id;
  const patient = await loadPatient(req, req.params.id);
  if (visitId && !(await Visit.exists({ _id: visitId, workspaceId, patientId: patient._id }))) throw notFound('Visit not found.');
  let name = 'file';
  try {
    name = decodeURIComponent(req.get('x-file-name') ?? 'file').slice(0, 200) || 'file';
  } catch {
    // A name that cannot be read is not worth refusing the file for.
  }
  const file = await storePrivateFile({ workspaceId, userId: req.user!._id, scope, ownerId: patient._id, visitId: visitId ? new Types.ObjectId(visitId) : null, label, name, mimeType: (req.get('content-type') ?? '').split(';')[0]!.trim(), data: req.body });
  await audit(req, { workspaceId, action: scope === 'clinical' ? 'clinical.file_added' : 'clinic.file_added', targetType: 'patient', targetId: patient.id as string, metadata: { fileId: file.id as string } });
  changed(workspaceId);
  res.status(201).json({ file: toPublicPrivateFile(file) });
});

patientRouter.delete('/:id/files/:fileId', careTeam, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const patient = await loadPatient(req, req.params.id);
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId, ownerId: patient._id, scope: { $in: ['patient', 'clinical'] } });
  if (!file) throw notFound('File not found.');
  if (!allowed(req, filePermission(file.scope as 'patient' | 'clinical'))) throw forbidden();
  await deletePrivateFile(file);
  await audit(req, { workspaceId, action: file.scope === 'clinical' ? 'clinical.file_deleted' : 'clinic.file_deleted', targetType: 'patient', targetId: patient.id as string, metadata: { fileId: file.id as string } });
  changed(workspaceId);
  res.status(204).end();
});
