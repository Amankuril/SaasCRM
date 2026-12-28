import { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { Contact } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { syncAppointmentLater } from '../integrations/calendar.service.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { BookingSettings, Doctor } from './clinic.model.js';
import { onAppointmentChanged, whenLabel } from './clinic.service.js';
import { BUSY, bookingSettings, freeSlots } from './slots.js';

const MIN = 60_000;
const LOCK_MS = 15_000;
export const slotTaken = () => new AppError(409, 'SLOT_TAKEN', 'That time was just taken. Please pick another.');

/** Runs one booking at a time per workspace, across all servers: check and write cannot interleave. */
export async function withBookingLock<T>(workspaceId: Types.ObjectId, fn: () => Promise<T>): Promise<T> {
  await bookingSettings(workspaceId);
  let until: Date | null = null;
  for (let i = 0; i < 100 && !until; i++) {
    const now = new Date();
    const mine = new Date(now.getTime() + LOCK_MS);
    const got = await BookingSettings.updateOne({ workspaceId, $or: [{ bookingLockUntil: null }, { bookingLockUntil: { $lt: now } }] }, { $set: { bookingLockUntil: mine } });
    if (got.modifiedCount) until = mine;
    else await new Promise((r) => setTimeout(r, 50 + Math.random() * 50));
  }
  if (!until) throw new AppError(503, 'BUSY', 'Many bookings are being made right now. Please try again.');
  try {
    return await fn();
  } finally {
    await BookingSettings.updateOne({ workspaceId, bookingLockUntil: until }, { $set: { bookingLockUntil: null } });
  }
}

/** Whether a time overlaps the staff member's other appointments, or more than fit at once when there is no staff. */
export async function isTaken(workspaceId: Types.ObjectId, a: { startAt: Date; durationMinutes: number; doctorId: Types.ObjectId | string | null }, ignore?: Types.ObjectId): Promise<boolean> {
  const end = a.startAt.getTime() + a.durationMinutes * MIN;
  const near = await Appointment.find({
    workspaceId,
    ...(ignore ? { _id: { $ne: ignore } } : {}),
    ...(a.doctorId ? { doctorId: a.doctorId } : {}),
    status: { $in: BUSY },
    startAt: { $lt: new Date(end), $gte: new Date(a.startAt.getTime() - 24 * 60 * MIN) },
  })
    .select('startAt durationMinutes')
    .lean();
  const clashes = near.filter((b) => b.startAt.getTime() + (b.durationMinutes ?? 30) * MIN > a.startAt.getTime()).length;
  return clashes >= (a.doctorId ? 1 : ((await bookingSettings(workspaceId)).parallel ?? 1));
}

export interface SlotChoice {
  startAt: Date;
  serviceId: string | null;
  /** null = whoever is free. */
  doctorId: string | null;
  durationMinutes: number;
}

/** The free slot for a choice, or null when it is gone. Call it inside the lock. */
async function findSlot(ws: WorkspaceDoc, c: SlotChoice, ignore?: Types.ObjectId) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: ws.timezone }).format(c.startAt);
  const slots = await freeSlots(ws._id, ws.timezone, { date, serviceId: c.serviceId, doctorId: c.doctorId, durationMinutes: c.durationMinutes, ignoreAppointmentId: ignore });
  return slots.find((s) => new Date(s.startAt).getTime() === c.startAt.getTime()) ?? null;
}

/** After any booking change made for a customer: calendar, lead status and open screens. */
async function changed(ws: WorkspaceDoc, appt: AppointmentDoc, previous: string | null, by: string) {
  syncAppointmentLater(ws._id, appt._id);
  publish(String(ws._id), { type: 'appointments.changed' });
  await onAppointmentChanged(ws._id, appt, previous, by);
}

/** Books a free slot from the booking setup. Throws SLOT_TAKEN when someone else got it. */
export async function bookSlot(ws: WorkspaceDoc, c: SlotChoice & { contactId: Types.ObjectId; service: string; source: 'flow' | 'whatsapp' | 'booking_page'; notes?: string }, by: string): Promise<AppointmentDoc> {
  const settings = await bookingSettings(ws._id);
  const appt = await withBookingLock(ws._id, async () => {
    const slot = await findSlot(ws, c);
    if (!slot) throw slotTaken();
    return Appointment.create({
      workspaceId: ws._id,
      contactId: c.contactId,
      service: c.service,
      serviceId: c.serviceId,
      doctorId: c.doctorId ?? slot.doctorIds[0] ?? null,
      startAt: c.startAt,
      durationMinutes: c.durationMinutes,
      notes: c.notes ?? '',
      source: c.source,
      status: settings.requireApproval ? 'requested' : 'scheduled',
    });
  });
  await changed(ws, appt, null, by);
  return appt;
}

/** Moves an appointment to another free slot. The same staff member keeps it. */
export async function rescheduleTo(ws: WorkspaceDoc, appt: AppointmentDoc, startAt: Date, by: string): Promise<void> {
  await withBookingLock(ws._id, async () => {
    const slot = await findSlot(ws, { startAt, serviceId: appt.serviceId ? String(appt.serviceId) : null, doctorId: appt.doctorId ? String(appt.doctorId) : null, durationMinutes: appt.durationMinutes }, appt._id);
    if (!slot) throw slotTaken();
    appt.set({ rescheduledFrom: appt.startAt, startAt, statusChangedAt: new Date(), reminder24At: null, reminder2At: null, whatsappReminderAt: null, reply: null });
    if (appt.status === 'confirmed') appt.status = 'scheduled';
    await appt.save();
  });
  await changed(ws, appt, appt.status, by);
}

export async function cancelBooking(ws: WorkspaceDoc, appt: AppointmentDoc, by: string): Promise<void> {
  const previous = appt.status;
  appt.set({ status: 'cancelled', statusChangedAt: new Date() });
  await appt.save();
  await changed(ws, appt, previous, by);
}

/** A link that adds the appointment to the customer's own Google Calendar. */
export function addToCalendarUrl(ws: Pick<WorkspaceDoc, 'name'>, appt: Pick<AppointmentDoc, 'service' | 'startAt' | 'durationMinutes'>, address = ''): string {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const end = new Date(appt.startAt.getTime() + appt.durationMinutes * MIN);
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: `${appt.service} at ${ws.name}`, dates: `${stamp(appt.startAt)}/${stamp(end)}`, ...(address ? { location: address } : {}) })}`;
}

export type ChangeKind = 'booked' | 'rescheduled' | 'cancelled';

/** The sentence a customer reads after a change. */
export async function changeText(ws: WorkspaceDoc, appt: AppointmentDoc, kind: ChangeKind): Promise<string> {
  const doctor = appt.doctorId ? await Doctor.findOne({ _id: appt.doctorId, workspaceId: ws._id }).select('name').lean() : null;
  const what = `${appt.service}${doctor ? ` with ${doctor.name}` : ''} on ${whenLabel(appt.startAt, ws.timezone)}`;
  if (kind === 'cancelled') return `Your appointment is cancelled: ${what}.`;
  if (appt.status === 'requested') return `We received your request: ${what}. We will confirm it soon.`;
  return kind === 'booked' ? `Your appointment is booked: ${what}.` : `Your appointment is moved: ${what}.`;
}

/**
 * WhatsApp message about a change made outside the chat, when the business turned it on:
 * a normal message inside the 24-hour window, otherwise the approved template (not for cancellations,
 * because the template says the appointment is on). Never throws.
 */
export async function notifyCustomer(ws: WorkspaceDoc, appt: AppointmentDoc, kind: ChangeKind): Promise<void> {
  try {
    const settings = await bookingSettings(ws._id);
    if (!settings.confirmation?.enabled || appt.startAt.getTime() < Date.now()) return;
    const contact = await Contact.findOne({ _id: appt.contactId, workspaceId: ws._id });
    if (!contact || contact.blocked || contact.consent?.status === 'opted_out') return;
    const key = `appt-${kind}-${appt.id as string}-${appt.startAt.getTime()}-${appt.status}`;
    if (isInServiceWindow(contact)) {
      const text = await changeText(ws, appt, kind);
      const linked = kind !== 'cancelled' && appt.status !== 'requested';
      await queueOutboundMessage(ws, null, linked ? { to: contact.phoneE164, type: 'cta_url', text, buttonText: 'Add to calendar', url: addToCalendarUrl(ws, appt, settings.address) } : { to: contact.phoneE164, type: 'text', text }, key, { source: 'chatbot' });
      return;
    }
    if (kind === 'cancelled' || appt.status === 'requested' || !settings.confirmation.templateId) return;
    const template = await MessageTemplate.findOne({ _id: settings.confirmation.templateId, workspaceId: ws._id, status: 'APPROVED' });
    if (!template) return;
    const doctor = appt.doctorId ? await Doctor.findOne({ _id: appt.doctorId, workspaceId: ws._id }).select('name').lean() : null;
    const values = [contact.name || contact.profileName || 'there', appt.service, whenLabel(appt.startAt, ws.timezone), doctor?.name ?? ws.name, ws.name, settings.address || ws.name];
    const need = sendRequirements(template.components as TemplateComponent[]);
    await queueOutboundMessage(ws, null, { to: contact.phoneE164, type: 'template', templateId: template.id as string, bodyParams: Array.from({ length: need.body }, (_, i) => values[i] ?? ''), headerParams: need.header ? [ws.name] : undefined }, key, { source: 'chatbot' });
  } catch (err) {
    logger.warn({ err, appointmentId: String(appt._id) }, 'Appointment confirmation message failed');
  }
}
