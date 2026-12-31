import { Types } from 'mongoose';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { publish } from '../../realtime/bus.js';
import { Appointment, type AppointmentDoc } from '../appointments/appointment.model.js';
import { ClinicService, Doctor } from '../appointments/clinic.model.js';
import { onAppointmentChanged } from '../appointments/clinic.service.js';
import { bookingSettings } from '../appointments/slots.js';
import { toMinor } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { dayIn, dayLabel, nextNumber } from '../fees/fees.service.js';
import { syncAppointmentLater } from '../integrations/calendar.service.js';
import { panelSettings, sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { end } from '../panelAutomations/log.js';
import { claimReview } from '../panelAutomations/reviews.service.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { advanceLead } from './leadStage.js';
import { Patient, Visit, type PatientDoc, type PatientPackageDoc, type VisitDoc, type VisitStatus } from './practice.model.js';

export const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });
export const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;
export const changed = (workspaceId: Types.ObjectId) => publish(String(workspaceId), { type: 'panel.changed' });

export function toPublicPatient(p: PatientDoc, clinical: boolean) {
  const consent = p.consents.at(-1);
  return {
    id: p.id as string,
    number: p.number,
    name: p.name,
    relation: p.relation,
    gender: p.gender,
    birthDate: p.birthDate ?? null,
    phone: p.phoneE164,
    contactId: String(p.contactId),
    address: p.address,
    consent: consent ? { given: consent.given, at: consent.at, by: consent.byName ?? null, note: consent.note } : null,
    archived: p.archived,
    createdAt: p.createdAt,
    // Left out, not blanked, for everyone without clinical access.
    ...(clinical ? { allergies: p.allergies, clinicalNotes: p.clinicalNotes } : {}),
  };
}

export function toPublicVisit(v: VisitDoc, doctorName: string | null, clinical: boolean) {
  return {
    id: v.id as string,
    patientId: String(v.patientId),
    doctorId: v.doctorId ? String(v.doctorId) : null,
    doctor: doctorName,
    service: v.service,
    walkIn: !v.appointmentId,
    day: v.day,
    token: v.token,
    status: v.status,
    arrivedAt: v.arrivedAt,
    nextVisit: v.nextVisit ?? null,
    ...(clinical ? { notes: v.notes, diagnosis: v.diagnosis, plan: v.plan } : {}),
  };
}

export const toPublicPackage = (p: PatientPackageDoc) => ({
  id: p.id as string,
  patientId: String(p.patientId),
  name: p.name,
  total: p.total,
  used: p.used,
  left: p.total - p.used,
  status: p.status,
  uses: p.uses.map((u) => ({ id: String(u._id), at: u.at, by: u.by ?? null, visitId: u.visitId ? String(u.visitId) : null })),
  createdAt: p.createdAt,
});

export async function doctorNames(workspaceId: Types.ObjectId): Promise<Map<string, string>> {
  return new Map((await Doctor.find({ workspaceId }).select('name').lean()).map((d) => [String(d._id), d.name]));
}

async function checkDoctor(workspaceId: Types.ObjectId, doctorId: string | null): Promise<Types.ObjectId | null> {
  if (doctorId) {
    const doctor = await Doctor.findOne({ _id: doctorId, workspaceId }).select('_id').lean();
    if (!doctor) throw invalid('doctorId', 'Choose a doctor.');
    return doctor._id;
  }
  if (await Doctor.exists({ workspaceId, active: true })) throw invalid('doctorId', 'Choose a doctor.');
  return null;
}

/** Puts a patient in today's queue. The counter gives every arrival its own token, however many come at once. */
async function arrive(workspace: WorkspaceDoc, patient: PatientDoc, doctorId: Types.ObjectId | null, service: string, appointmentId: Types.ObjectId | null): Promise<VisitDoc> {
  const workspaceId = workspace._id;
  const day = dayIn(workspace.timezone);
  const visit = await Visit.create({ workspaceId, patientId: patient._id, contactId: patient.contactId, doctorId, appointmentId, service, day, token: await nextNumber(workspaceId, `token:${day}:${doctorId ?? 'any'}`), arrivedAt: new Date() });
  // They came back: earlier recalls are answered.
  await Visit.updateMany({ workspaceId, patientId: patient._id, _id: { $ne: visit._id }, recallClosed: false }, { $set: { recallClosed: true } });
  await advanceLead(workspaceId, patient.contactId, 'visited');
  changed(workspaceId);
  return visit;
}

export async function walkIn(workspace: WorkspaceDoc, patient: PatientDoc, input: { doctorId: string | null; service: string }): Promise<VisitDoc> {
  const doctorId = await checkDoctor(workspace._id, input.doctorId);
  const waiting = await Visit.findOne({ workspaceId: workspace._id, patientId: patient._id, doctorId, day: dayIn(workspace.timezone), status: { $in: ['waiting', 'with_doctor'] } }).select('token').lean();
  if (waiting) throw conflict('ALREADY_WAITING', `${patient.name} is already in the queue with token ${waiting.token}.`);
  return arrive(workspace, patient, doctorId, input.service, null);
}

async function appointmentStatus(workspace: WorkspaceDoc, appt: AppointmentDoc, previous: string, by: string) {
  syncAppointmentLater(workspace._id, appt._id);
  await onAppointmentChanged(workspace._id, appt, previous, by);
  publish(String(workspace._id), { type: 'appointments.changed' });
}

export async function checkIn(workspace: WorkspaceDoc, appt: AppointmentDoc, input: { patientId: string | null; doctorId: string | null }, by: string): Promise<VisitDoc> {
  const workspaceId = workspace._id;
  const already = () => Visit.findOne({ workspaceId, appointmentId: appt._id });
  const before = await already();
  if (before) return before;
  if (dayIn(workspace.timezone, appt.startAt) !== dayIn(workspace.timezone)) throw conflict('NOT_TODAY', 'This appointment is on another day. Move it to today, or add the patient as a walk-in.');
  const patientId = appt.patientId ?? (input.patientId ? new Types.ObjectId(input.patientId) : null);
  const patient = patientId ? await Patient.findOne({ _id: patientId, workspaceId }) : null;
  if (!patient) throw patientId ? notFound('Patient not found.') : conflict('PATIENT_NEEDED', 'Choose which patient this visit is for.');
  if (!patient.contactId.equals(appt.contactId)) throw invalid('patientId', 'This patient has another phone number than the booking.');
  const doctorId = await checkDoctor(workspaceId, appt.doctorId ? String(appt.doctorId) : input.doctorId);
  const previous = appt.status;
  const claimed = await Appointment.findOneAndUpdate({ _id: appt._id, workspaceId, status: { $in: ['requested', 'scheduled', 'confirmed', 'checked_in'] } }, { $set: { status: 'checked_in', statusChangedAt: new Date(), patientId: patient._id } }, { new: true });
  if (!claimed) throw conflict('APPOINTMENT_CLOSED', 'This appointment was cancelled or already closed.');
  let visit: VisitDoc;
  try {
    visit = await arrive(workspace, patient, doctorId, appt.service, appt._id);
  } catch (err) {
    // Two people checked in the same appointment: the first token counts.
    const first = isDuplicate(err) ? await already() : null;
    if (first) return first;
    throw err;
  }
  await appointmentStatus(workspace, claimed, previous, by);
  return visit;
}

const MOVES: Record<VisitStatus, VisitStatus[]> = { waiting: ['with_doctor', 'done', 'left'], with_doctor: ['waiting', 'done'], done: ['with_doctor'], left: ['waiting'] };

export async function moveVisit(workspace: WorkspaceDoc, visit: VisitDoc, to: VisitStatus, by: string): Promise<VisitDoc> {
  const workspaceId = workspace._id;
  if (visit.status === to) return visit;
  const from = (Object.keys(MOVES) as VisitStatus[]).filter((s) => MOVES[s].includes(to));
  const now = new Date();
  const next = await Visit.findOneAndUpdate(
    { _id: visit._id, workspaceId, status: { $in: from } },
    { $set: { status: to, ...(to === 'with_doctor' ? { startedAt: now, endedAt: null } : to === 'waiting' ? { startedAt: null, endedAt: null } : { endedAt: now }) } },
    { new: true },
  );
  if (!next) throw conflict('VISIT_CHANGED', 'The queue changed in the meantime. Check the patient and try again.');
  if (next.appointmentId) {
    const status = to === 'done' ? 'completed' : to === 'left' ? 'no_show' : 'checked_in';
    const before = await Appointment.findOneAndUpdate({ _id: next.appointmentId, workspaceId, status: { $nin: [status, 'cancelled'] } }, { $set: { status, statusChangedAt: now } });
    const appt = before && (await Appointment.findOne({ _id: before._id, workspaceId }));
    if (before && appt) await appointmentStatus(workspace, appt, before.status, by);
  }
  changed(workspaceId);
  return next;
}

export interface BillLine {
  serviceId?: string | null;
  name?: string;
  quantity: number;
  price?: number;
}

/** Bill lines with their prices. Without fees:manage only the price list counts, so a discount cannot hide in a price. */
export async function billLines(workspace: WorkspaceDoc, lines: BillLine[], freePrices: boolean) {
  const services = await ClinicService.find({ workspaceId: workspace._id, _id: { $in: lines.map((l) => l.serviceId).filter(Boolean) } }).lean();
  return lines.map((l) => {
    const service = l.serviceId ? services.find((s) => String(s._id) === l.serviceId) : null;
    if (l.serviceId && !service) throw invalid('items', 'Choose a service from the list.');
    const listed = service?.price != null ? toMinor(service.price, workspace.currency) : null;
    const price = freePrices ? (l.price ?? listed) : listed;
    if (price == null) throw invalid('items', freePrices ? 'Enter a price for every line.' : 'You can only bill services that have a price. Ask a manager to add this one.');
    if (!freePrices && l.price !== undefined && l.price !== listed) throw invalid('items', 'Only a manager or accountant can change prices.');
    const name = service?.name ?? l.name?.trim();
    if (!name) throw invalid('items', 'Enter a name for every line.');
    return { name, quantity: l.quantity, price };
  });
}

export const VISIT_MESSAGES = ['recall', 'report_ready', 'review'] as const;
export type VisitMessage = (typeof VISIT_MESSAGES)[number];

/**
 * Sends a message about a visit. It is noted on the visit first, so a second click or a second
 * person cannot send it again: a review request once per visit, the others once in 20 hours.
 */
export async function messageAboutVisit(workspace: WorkspaceDoc, visit: VisitDoc, kind: VisitMessage, by: string): Promise<SendResult> {
  const workspaceId = workspace._id;
  const patient = await Patient.findOne({ _id: visit.patientId, workspaceId });
  if (!patient) throw notFound('Patient not found.');
  if (kind === 'recall' && !visit.nextVisit) throw conflict('NO_FOLLOW_UP', 'Set the next visit date first.');
  // The same link for everyone, whatever they thought of the visit.
  const reviewUrl = kind === 'review' ? (await panelSettings(workspaceId)).reviewUrl : '';
  if (kind === 'review' && !reviewUrl) return { sent: false, reason: 'Add your review link in the billing and message settings first.' };
  const at = new Date();
  const messageId = new Types.ObjectId();
  const claimed = await Visit.updateOne(
    { _id: visit._id, workspaceId, messages: { $not: { $elemMatch: { key: kind, ...(kind === 'review' ? {} : { at: { $gt: new Date(at.getTime() - 20 * 3_600_000) } }) } } } },
    { $push: { messages: { _id: messageId, key: kind, at, by } } },
  );
  if (!claimed.modifiedCount) throw new AppError(409, 'ALREADY_SENT', kind === 'review' ? 'The review request for this visit was already sent.' : 'This message was already sent today.');
  // Once per person in half a year, together with the automatic requests.
  const asked = kind === 'review' ? await claimReview(workspaceId, patient.contactId, at) : null;
  if (kind === 'review' && !asked) {
    await Visit.updateOne({ _id: visit._id, workspaceId }, { $pull: { messages: { _id: messageId } } });
    throw new AppError(409, 'ALREADY_ASKED', 'This person was already asked for a review in the last 6 months.');
  }
  const contact = await Contact.findOne({ _id: patient.contactId, workspaceId });
  const link = kind === 'review' ? reviewUrl : (await bookingSettings(workspaceId)).bookingEnabled ? bookingLink(workspaceId) : `contact ${workspace.name}`;
  const ahead = kind === 'recall' && visit.nextVisit! >= dayIn(workspace.timezone);
  const result = await sendPanelMessage(workspace, contact, ahead ? 'follow_up' : kind, { name: patient.name, business: workspace.name, link, date: visit.nextVisit ? dayLabel(visit.nextVisit) : '' });
  if (asked) await end(asked, result.sent ? 'done' : 'skipped', result.sent ? `Sent by ${by}` : result.reason);
  if (!result.sent) await Visit.updateOne({ _id: visit._id, workspaceId }, { $pull: { messages: { _id: messageId } } });
  changed(workspaceId);
  return result;
}
