import { Router, type Request } from 'express';
import { z } from 'zod';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Doctor } from '../appointments/clinic.model.js';
import { localTime } from '../appointments/slots.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { dayIn } from '../fees/fees.service.js';
import { allowed, careTeam, doctorScope, loadPatient } from './access.js';
import { advanceLead } from './leadStage.js';
import { daySchema } from './patients.routes.js';
import { Patient, VISIT_STATUSES, Visit, type VisitDoc } from './practice.model.js';
import { VISIT_MESSAGES, changed, checkIn, doctorNames, messageAboutVisit, moveVisit, toPublicVisit, walkIn } from './practice.service.js';

export const queueRouter = Router({ mergeParams: true });
const manage = requirePermission('patients:manage');
const oid = z.string().regex(/^[a-f0-9]{24}$/);

/** The visit, if this person may work on it: a doctor only on their own. */
async function loadVisit(req: Request): Promise<VisitDoc> {
  const visit = await Visit.findOne({ _id: objectId(req.params.id, 'Visit'), workspaceId: req.workspace!._id });
  const scope = await doctorScope(req);
  if (!visit || (scope && !scope.some((d) => d.equals(visit.doctorId)))) throw notFound('Visit not found.');
  return visit;
}

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** One clinic day: everyone who is booked and everyone who came. */
queueRouter.get('/queue', careTeam, async (req, res) => {
  const tz = req.workspace!.timezone;
  const day = parse(z.object({ day: daySchema.optional() }), req.query).day ?? dayIn(tz);
  const workspaceId = req.workspace!._id;
  const scope = await doctorScope(req);
  const who = scope ? { doctorId: { $in: scope } } : {};
  const [visits, bookings, doctors] = await Promise.all([
    Visit.find({ workspaceId, day, ...who }).sort({ token: 1 }).limit(500).lean(),
    Appointment.find({ workspaceId, startAt: { $gte: localTime(day, '00:00', tz), $lt: localTime(nextDay(day), '00:00', tz) }, status: { $ne: 'cancelled' }, ...who }).sort({ startAt: 1 }).limit(500).lean(),
    Doctor.find({ workspaceId, active: true, ...(scope ? { _id: { $in: scope } } : {}) }).sort({ name: 1 }).select('name').lean(),
  ]);
  const names = await doctorNames(workspaceId);
  const seen = new Set(visits.map((v) => String(v.appointmentId)));
  const open = bookings.filter((a) => !seen.has(String(a._id)));
  const [patients, contacts] = await Promise.all([
    Patient.find({ workspaceId, _id: { $in: [...visits.map((v) => v.patientId), ...open.map((a) => a.patientId).filter(Boolean)] } }).select('name number phoneE164').lean(),
    Contact.find({ workspaceId, _id: { $in: open.map((a) => a.contactId) } }).select('name profileName phoneE164').lean(),
  ]);
  const patientOf = new Map(patients.map((p) => [String(p._id), p]));
  const contactOf = new Map(contacts.map((c) => [String(c._id), c]));
  const appointmentOf = new Map(bookings.map((a) => [String(a._id), a]));
  const front = allowed(req, 'patients:manage');
  const person = (patientId: unknown, contactId: unknown) => {
    const p = patientOf.get(String(patientId));
    const c = contactOf.get(String(contactId));
    // Doctors get the patient, not the lead behind the booking.
    return { patient: p ? { id: String(p._id), name: p.name, number: p.number } : null, name: p?.name ?? (c ? c.name || c.profileName || (front ? c.phoneE164 : 'New patient') : 'Unknown'), ...(front ? { phone: p?.phoneE164 ?? c?.phoneE164 ?? null, contactId: String(contactId) } : {}) };
  };
  const doctor = (id: unknown) => (id ? { id: String(id), name: names.get(String(id)) ?? 'Removed doctor' } : null);
  const LABEL: Record<string, string> = { requested: 'requested', scheduled: 'booked', confirmed: 'confirmed', checked_in: 'arrived', completed: 'done', no_show: 'no_show' };
  res.json({
    day,
    today: dayIn(tz),
    linked: !scope || scope.length > 0,
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name })),
    entries: [
      ...visits.map((v) => ({ key: `v${v._id}`, visitId: String(v._id), appointmentId: v.appointmentId ? String(v.appointmentId) : null, token: v.token, ...person(v.patientId, v.contactId), doctor: doctor(v.doctorId), service: v.service, startAt: appointmentOf.get(String(v.appointmentId))?.startAt ?? null, arrivedAt: v.arrivedAt, startedAt: v.startedAt ?? null, status: v.status as string })),
      ...open.map((a) => ({ key: `a${a._id}`, visitId: null, appointmentId: String(a._id), token: null, ...person(a.patientId, a.contactId), doctor: doctor(a.doctorId), service: a.service, startAt: a.startAt, arrivedAt: null, startedAt: null, status: LABEL[a.status] ?? a.status })),
    ],
  });
});

queueRouter.post('/queue/walkin', manage, async (req, res) => {
  const body = parse(z.object({ patientId: oid, doctorId: oid.nullable().default(null), service: z.string().trim().max(120).default('') }), req.body);
  const visit = await walkIn(req.workspace!, await loadPatient(req, body.patientId), body);
  res.status(201).json({ visit: toPublicVisit(visit, null, false) });
});

queueRouter.post('/queue/checkin', manage, async (req, res) => {
  const body = parse(z.object({ appointmentId: oid, patientId: oid.nullable().default(null), doctorId: oid.nullable().default(null) }), req.body);
  const appt = await Appointment.findOne({ _id: body.appointmentId, workspaceId: req.workspace!._id });
  if (!appt) throw notFound('Appointment not found.');
  const visit = await checkIn(req.workspace!, appt, body, req.user!.name);
  res.status(201).json({ visit: toPublicVisit(visit, null, false) });
});

queueRouter.post('/visits/:id/status', careTeam, async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(VISIT_STATUSES) }), req.body);
  const visit = await moveVisit(req.workspace!, await loadVisit(req), status, req.user!.name);
  res.json({ visit: toPublicVisit(visit, null, false) });
});

const CLINICAL = ['notes', 'diagnosis', 'plan'] as const;
queueRouter.patch('/visits/:id', careTeam, async (req, res) => {
  const body = parse(z.object({ notes: z.string().trim().max(5000), diagnosis: z.string().trim().max(1000), plan: z.string().trim().max(5000), nextVisit: daySchema.nullable() }).partial().strict(), req.body);
  const written = CLINICAL.filter((k) => body[k] !== undefined);
  if (written.length && !allowed(req, 'clinical:edit')) throw forbidden();
  const workspaceId = req.workspace!._id;
  const visit = await loadVisit(req);
  const next = (await Visit.findOneAndUpdate({ _id: visit._id, workspaceId }, { $set: { ...body, ...(body.nextVisit && body.nextVisit !== visit.nextVisit ? { recallClosed: false } : {}) } }, { new: true }))!;
  if (written.length) await audit(req, { workspaceId, action: 'clinical.visit_changed', targetType: 'patient', targetId: String(visit.patientId), metadata: { visitId: visit.id as string, fields: written } });
  if (body.plan) await advanceLead(workspaceId, visit.contactId, 'treatment_plan');
  changed(workspaceId);
  res.json({ visit: toPublicVisit(next, null, allowed(req, 'clinical:view')) });
});

// ---- Recall ----

queueRouter.get('/recall', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { days } = parse(z.object({ days: z.coerce.number().int().min(0).max(90).default(7) }), req.query);
  const today = dayIn(req.workspace!.timezone);
  const until = dayIn('UTC', new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000));
  const since = dayIn('UTC', new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 86_400_000));
  const [due, recent, names] = await Promise.all([
    Visit.find({ workspaceId, recallClosed: false, nextVisit: { $ne: null, $lte: until } }).sort({ nextVisit: 1 }).limit(200).lean(),
    Visit.find({ workspaceId, status: 'done', day: { $gte: since } }).sort({ endedAt: -1 }).limit(100).lean(),
    doctorNames(workspaceId),
  ]);
  const ids = [...due, ...recent].map((v) => v.patientId);
  const [patients, booked] = await Promise.all([
    Patient.find({ workspaceId, _id: { $in: ids }, archived: false }).select('name number phoneE164').lean(),
    Appointment.find({ workspaceId, patientId: { $in: due.map((v) => v.patientId) }, startAt: { $gt: new Date() }, status: { $in: ['requested', 'scheduled', 'confirmed'] } }).sort({ startAt: 1 }).select('patientId startAt').lean(),
  ]);
  const row = (v: (typeof due)[number]) => {
    const p = patients.find((x) => x._id.equals(v.patientId));
    return p ? [{ visitId: String(v._id), patient: { id: String(p._id), name: p.name, number: p.number }, phone: p.phoneE164, doctor: names.get(String(v.doctorId)) ?? null, day: v.day, nextVisit: v.nextVisit ?? null, overdue: !!v.nextVisit && v.nextVisit < today, bookedAt: booked.find((a) => p._id.equals(a.patientId!))?.startAt ?? null, messages: v.messages.map((m) => ({ key: m.key, at: m.at, by: m.by ?? null })) }] : [];
  };
  res.json({ due: due.flatMap(row), recent: recent.flatMap(row) });
});

queueRouter.post('/visits/:id/message', manage, async (req, res) => {
  const { kind } = parse(z.object({ kind: z.enum(VISIT_MESSAGES) }), req.body);
  res.json(await messageAboutVisit(req.workspace!, await loadVisit(req), kind, req.user!.name));
});

queueRouter.post('/visits/:id/recall-done', manage, async (req, res) => {
  const visit = await loadVisit(req);
  await Visit.updateOne({ _id: visit._id, workspaceId: req.workspace!._id }, { $set: { recallClosed: true } });
  changed(req.workspace!._id);
  res.json({ ok: true });
});
