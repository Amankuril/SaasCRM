import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { csvCell } from '../../lib/csv.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { User } from '../auth/user.model.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { Patient } from '../practice/practice.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { syncAppointmentLater } from '../integrations/calendar.service.js';
import { APPOINTMENT_SOURCES, APPOINTMENT_STATUSES, Appointment, type AppointmentDoc } from './appointment.model.js';
import { ClinicService, Doctor } from './clinic.model.js';
import { isTaken, notifyCustomer, recordChange, withBookingLock } from './booking.service.js';
import { BUSY } from './slots.js';
import { onAppointmentChanged } from './clinic.service.js';

const objectIdString = z.string().regex(/^[a-f0-9]{24}$/);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  source: z.enum(APPOINTMENT_SOURCES).optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  doctorId: objectIdString.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

const remindersInput = z.array(z.object({ key: z.string().regex(/^[a-z0-9]{1,20}$/), templateId: objectIdString.nullable().default(null) })).max(8).nullable();

const appointmentInput = z
  .object({
    // An existing contact, or a phone number (the contact is created if new).
    contactId: objectIdString.optional(),
    phone: z.string().trim().min(5).max(30).optional(),
    name: z.string().trim().max(200).optional(),
    service: z.string().trim().min(1, 'What is the appointment for?').max(120),
    startAt: z.string().datetime({ offset: true }),
    durationMinutes: z.number().int().min(5).max(24 * 60).default(30),
    notes: z.string().trim().max(2000).default(''),
    assigneeId: objectIdString.nullable().default(null),
    doctorId: objectIdString.nullable().default(null),
    serviceId: objectIdString.nullable().default(null),
    /** Clinic panel: the patient; the phone number comes from their record. */
    patientId: objectIdString.optional(),
    status: z.enum(['scheduled', 'confirmed', 'requested']).default('scheduled'),
    source: z.enum(['manual', 'calling', 'whatsapp']).default('manual'),
    /** Reminders for this appointment, each with its own template if wanted; null = as set in the reminder flow. */
    reminders: remindersInput.default(null),
    /** Book even though the staff member is busy then. */
    allowOverlap: z.boolean().default(false),
  })
  .refine((v) => !!v.contactId || !!v.phone || !!v.patientId, { message: 'Choose a customer or enter a phone number.', path: ['phone'] });

const updateSchema = z.object({
  service: z.string().trim().min(1).max(120),
  startAt: z.string().datetime({ offset: true }),
  durationMinutes: z.number().int().min(5).max(24 * 60),
  notes: z.string().trim().max(2000),
  assigneeId: objectIdString.nullable(),
  doctorId: objectIdString.nullable(),
  serviceId: objectIdString.nullable(),
  status: z.enum(APPOINTMENT_STATUSES),
  allowOverlap: z.boolean(),
  reminders: remindersInput,
});

/** Mongo filter for the list and export (search matches service, customer name or phone). */
async function buildFilter(workspaceId: Types.ObjectId, input: z.infer<typeof listSchema>) {
  const filter: Record<string, unknown> = { workspaceId };
  if (input.source) filter.source = input.source;
  if (input.status) filter.status = input.status;
  if (input.doctorId) filter.doctorId = new Types.ObjectId(input.doctorId);
  if (input.from || input.to) filter.startAt = { ...(input.from ? { $gte: new Date(input.from) } : {}), ...(input.to ? { $lte: new Date(input.to) } : {}) };
  if (input.q) {
    const rx = { $regex: escapeRegex(input.q), $options: 'i' };
    const digits = input.q.replace(/\D/g, '');
    const contactIds = await Contact.distinct('_id', { workspaceId, $or: [{ name: rx }, { profileName: rx }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] });
    filter.$or = [{ service: rx }, { contactId: { $in: contactIds } }];
  }
  return filter;
}

async function serialize(workspaceId: Types.ObjectId, items: AppointmentDoc[]) {
  const [contacts, users, doctors] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: items.map((a) => a.contactId) } }).select('name profileName phoneE164 rm.status').lean(),
    User.find({ _id: { $in: items.map((a) => a.assigneeId).filter(Boolean) } }).select('name').lean(),
    Doctor.find({ workspaceId, _id: { $in: items.map((a) => a.doctorId).filter(Boolean) } }).select('name').lean(),
  ]);
  const contactById = new Map(contacts.map((c) => [c._id.toString(), c]));
  const userName = new Map(users.map((u) => [u._id.toString(), u.name]));
  return items.map((a) => {
    const c = contactById.get(a.contactId.toString());
    return {
      id: a.id as string,
      contact: c ? { id: c._id.toString(), name: c.name || c.profileName || c.phoneE164, phone: c.phoneE164 } : null,
      service: a.service,
      startAt: a.startAt,
      durationMinutes: a.durationMinutes,
      status: a.status,
      source: a.source,
      notes: a.notes,
      assignee: a.assigneeId ? { id: a.assigneeId.toString(), name: userName.get(a.assigneeId.toString()) ?? 'Former member' } : null,
      createdAt: a.createdAt,
      calendar: { synced: !!a.googleEventId, error: a.calendarError ?? null },
      doctor: a.doctorId ? { id: a.doctorId.toString(), name: doctors.find((d) => String(d._id) === String(a.doctorId))?.name ?? 'Removed doctor' } : null,
      serviceId: a.serviceId ? a.serviceId.toString() : null,
      reply: a.reply ?? null,
      reminders: a.reminders ? a.reminders.map((r) => ({ key: r.key, templateId: r.templateId ? r.templateId.toString() : null })) : null,
      rescheduledFrom: a.rescheduledFrom ?? null,
      history: a.history.map((h) => ({ at: h.at, kind: h.kind, from: h.from ?? null, to: h.to ?? null, status: h.status ?? null, by: h.by ?? null })),
      payment: a.payment ? { status: a.payment.status, amount: a.payment.amount, currency: a.payment.currency } : null,
      leadStatus: c?.rm?.status ?? null,
    };
  });
}

async function checkClinic(workspaceId: Types.ObjectId, input: { doctorId?: string | null; serviceId?: string | null }) {
  if (input.doctorId && !(await Doctor.exists({ _id: input.doctorId, workspaceId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { doctorId: ['Choose a doctor.'] });
  if (input.serviceId && !(await ClinicService.exists({ _id: input.serviceId, workspaceId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { serviceId: ['Choose a service.'] });
}

/** Staff cannot be booked twice at once, unless the person booking says so. */
async function checkFree(workspaceId: Types.ObjectId, a: { startAt: Date; durationMinutes: number; doctorId: Types.ObjectId | string | null }, allowOverlap: boolean, ignore?: Types.ObjectId) {
  if (allowOverlap) return;
  // With staff set up but nobody chosen, the front desk decides later who takes it.
  if (!a.doctorId && (await Doctor.exists({ workspaceId, active: true }))) return;
  if (!(await isTaken(workspaceId, a, ignore))) return;
  throw conflict('STAFF_BUSY', a.doctorId ? 'This staff member already has an appointment at that time.' : 'Another appointment is already booked at that time.');
}

/**
 * Clinic panel: one patient per doctor and time, always. "Anyone free" is settled here, inside
 * the booking lock, so two bookings cannot count on the same free doctor.
 */
async function clinicDoctor(workspaceId: Types.ObjectId, a: { startAt: Date; durationMinutes: number; doctorId: Types.ObjectId | string | null; serviceId: Types.ObjectId | string | null }, ignore?: Types.ObjectId): Promise<Types.ObjectId | null> {
  let candidates: (Types.ObjectId | null)[] = [a.doctorId ? new Types.ObjectId(a.doctorId) : null];
  if (!a.doctorId) {
    const [doctors, service] = await Promise.all([Doctor.find({ workspaceId, active: true }).sort({ name: 1 }).select('_id').lean(), a.serviceId ? ClinicService.findOne({ _id: a.serviceId, workspaceId }).select('doctorIds').lean() : null]);
    const can = service?.doctorIds?.length ? doctors.filter((d) => service.doctorIds.some((x) => x.equals(d._id))) : doctors;
    if (can.length) candidates = can.map((d) => d._id);
  }
  for (const doctorId of candidates) if (!(await isTaken(workspaceId, { ...a, doctorId }, ignore))) return doctorId;
  throw conflict('SLOT_TAKEN', a.doctorId ? 'This doctor already has an appointment at that time. Choose another time.' : 'No doctor is free at that time. Choose another time.');
}

async function checkAssignee(workspaceId: Types.ObjectId, assigneeId: string | null | undefined) {
  if (assigneeId && !(await WorkspaceMember.exists({ workspaceId, userId: assigneeId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { assigneeId: ['Choose a teammate.'] });
}

async function load(req: Request) {
  const appointment = await Appointment.findOne({ _id: objectId(req.params.appointmentId, 'Appointment'), workspaceId: req.workspace!._id });
  if (!appointment) throw notFound('Appointment not found.');
  return appointment;
}

/** Mounted at /api/workspaces/:workspaceId/appointments. */
export const appointmentRouter = Router({ mergeParams: true });

appointmentRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const input = parse(listSchema, req.query);
  const workspaceId = req.workspace!._id;
  const filter = await buildFilter(workspaceId, input);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const [items, total, upcoming, doneThisMonth, cancelled] = await Promise.all([
    Appointment.find(filter)
      .sort({ startAt: input.sort === 'oldest' ? 1 : -1 })
      .skip((input.page - 1) * input.limit)
      .limit(input.limit),
    Appointment.countDocuments(filter),
    Appointment.countDocuments({ workspaceId, status: { $in: ['scheduled', 'confirmed'] }, startAt: { $gte: now } }),
    Appointment.countDocuments({ workspaceId, status: 'completed', startAt: { $gte: monthStart, $lt: nextMonth } }),
    Appointment.countDocuments({ workspaceId, status: 'cancelled' }),
  ]);
  res.json({ appointments: await serialize(workspaceId, items), total, pages: Math.max(1, Math.ceil(total / input.limit)), stats: { upcoming, doneThisMonth, cancelled } });
});

appointmentRouter.get('/export', requirePermission('workspace:read'), async (req, res) => {
  const input = parse(listSchema, req.query);
  const workspaceId = req.workspace!._id;
  const items = await Appointment.find(await buildFilter(workspaceId, input))
    .sort({ startAt: input.sort === 'oldest' ? 1 : -1 })
    .limit(20_000);
  const rows = await serialize(workspaceId, items);
  const lines = [['customer', 'phone', 'service', 'starts_at', 'duration_minutes', 'status', 'source', 'assigned_to', 'notes'].join(',')];
  for (const r of rows) {
    lines.push([r.contact?.name, r.contact?.phone, r.service, new Date(r.startAt).toISOString(), r.durationMinutes, r.status, r.source, r.assignee?.name, r.notes].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="appointments-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(lines.join('\n'));
});

appointmentRouter.post('/', requirePermission('contacts:manage'), async (req, res) => {
  const input = parse(appointmentInput, req.body);
  const workspaceId = req.workspace!._id;
  await checkAssignee(workspaceId, input.assigneeId);
  await checkClinic(workspaceId, input);
  const clinic = req.workspace!.panel === 'clinic';
  const patient = clinic && input.patientId ? await Patient.findOne({ _id: input.patientId, workspaceId }).select('contactId').lean() : null;
  if (input.patientId && !patient) throw notFound('Patient not found.');
  let contactId: Types.ObjectId;
  if (patient) contactId = patient.contactId;
  else if (input.contactId) {
    const contact = await Contact.findOne({ _id: input.contactId, workspaceId }).select('_id').lean();
    if (!contact) throw notFound('Contact not found.');
    contactId = contact._id;
  } else {
    const phone = normalizePhone(input.phone!, req.workspace!.country);
    if (!phone) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { phone: ['Enter a valid phone number.'] });
    const contact = await findOrCreateContact(workspaceId, phone, 'appointment');
    if (input.name && !contact.name) await Contact.updateOne({ _id: contact._id, workspaceId }, { name: input.name });
    contactId = contact._id;
  }
  const appointment = await withBookingLock(workspaceId, async () => {
    const at = { startAt: new Date(input.startAt), durationMinutes: input.durationMinutes };
    const doctorId = clinic ? await clinicDoctor(workspaceId, { ...at, doctorId: input.doctorId, serviceId: input.serviceId }) : input.doctorId;
    if (!clinic) await checkFree(workspaceId, { ...at, doctorId }, input.allowOverlap);
    const booking = new Appointment({
    workspaceId,
    contactId,
    service: input.service,
    startAt: new Date(input.startAt),
    durationMinutes: input.durationMinutes,
    notes: input.notes,
    assigneeId: input.assigneeId,
    doctorId,
    serviceId: input.serviceId,
    ...(patient ? { patientId: patient._id } : {}),
    status: input.status,
    source: input.source,
    createdBy: req.user!._id,
    reminders: input.reminders,
    });
    recordChange(booking, 'booked', req.user!.name);
    await booking.save();
    return booking;
  });
  syncAppointmentLater(workspaceId, appointment._id);
  await onAppointmentChanged(workspaceId, appointment, null, req.user!.name);
  await notifyCustomer(req.workspace!, appointment, 'booked');
  publish(req.workspace!.id as string, { type: 'appointments.changed' });
  res.status(201).json({ appointment: (await serialize(workspaceId, [appointment]))[0] });
});

appointmentRouter.patch('/:appointmentId', requirePermission('contacts:manage'), async (req, res) => {
  const appointment = await load(req);
  const input = parse(updateSchema.partial(), req.body);
  await checkAssignee(req.workspace!._id, input.assigneeId);
  await checkClinic(req.workspace!._id, input);
  const previous = appointment.status;
  const { startAt, status, allowOverlap, ...rest } = input;
  // Cancelled is final: its time may be someone else's by now. Notes can still be written.
  if (previous === 'cancelled' && ((status && status !== 'cancelled') || (startAt && new Date(startAt).getTime() !== appointment.startAt.getTime()))) {
    throw conflict('BOOKING_CANCELLED', 'A cancelled booking cannot be opened or moved again. Make a new booking.');
  }
  const before = { startAt: appointment.startAt.getTime(), doctorId: String(appointment.doctorId ?? ''), durationMinutes: appointment.durationMinutes };
  appointment.set(rest);
  if (startAt && new Date(startAt).getTime() !== appointment.startAt.getTime()) {
    const from = appointment.startAt;
    appointment.rescheduledFrom = from;
    appointment.startAt = new Date(startAt);
    appointment.set({ reminder24At: null, reminder2At: null, remindedAt: null, reply: null });
    recordChange(appointment, 'rescheduled', req.user!.name, from);
  }
  if (status && status !== appointment.status) {
    appointment.set({ status, statusChangedAt: new Date() });
    recordChange(appointment, status === 'cancelled' ? 'cancelled' : 'status', req.user!.name);
  }
  // A new time means a new reminder.
  if (startAt) appointment.whatsappReminderAt = null;
  const moved = appointment.startAt.getTime() !== before.startAt;
  const takesTime = moved || String(appointment.doctorId ?? '') !== before.doctorId || appointment.durationMinutes > before.durationMinutes || (req.workspace!.panel === 'clinic' && !BUSY.includes(previous));
  if (takesTime && BUSY.includes(appointment.status)) {
    await withBookingLock(req.workspace!._id, async () => {
      const slot = { startAt: appointment.startAt, durationMinutes: appointment.durationMinutes, doctorId: appointment.doctorId ?? null };
      if (req.workspace!.panel === 'clinic') appointment.doctorId = await clinicDoctor(req.workspace!._id, { ...slot, serviceId: appointment.serviceId ?? null }, appointment._id);
      else await checkFree(req.workspace!._id, slot, !!allowOverlap, appointment._id);
      await appointment.save();
    });
  } else await appointment.save();
  syncAppointmentLater(req.workspace!._id, appointment._id);
  await onAppointmentChanged(req.workspace!._id, appointment, previous, req.user!.name);
  if (previous !== 'cancelled' && appointment.status === 'cancelled') await notifyCustomer(req.workspace!, appointment, 'cancelled');
  else if (previous === 'requested' && ['scheduled', 'confirmed'].includes(appointment.status)) await notifyCustomer(req.workspace!, appointment, 'booked');
  else if (moved && BUSY.includes(appointment.status)) await notifyCustomer(req.workspace!, appointment, 'rescheduled');
  publish(req.workspace!.id as string, { type: 'appointments.changed' });
  res.json({ appointment: (await serialize(req.workspace!._id, [appointment]))[0] });
});

appointmentRouter.delete('/:appointmentId', requirePermission('contacts:manage'), async (req, res) => {
  const appointment = await load(req);
  await Appointment.deleteOne({ _id: appointment._id, workspaceId: req.workspace!._id });
  syncAppointmentLater(req.workspace!._id, appointment._id, { deleted: { googleEventId: appointment.googleEventId ?? null } });
  publish(req.workspace!.id as string, { type: 'appointments.changed' });
  res.status(204).end();
});
