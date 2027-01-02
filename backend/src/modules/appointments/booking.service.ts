import { Types } from 'mongoose';
import { AppError, conflict } from '../../lib/errors.js';
import { publish } from '../../realtime/bus.js';
import { resetDomainInterest } from '../events/domainEvents.js';
import { syncAppointmentLater } from '../integrations/calendar.service.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { languageOf, say, spokenService, whenText, type BookingLanguage } from './bookingText.js';
import { BookingSettings, Doctor, type BookingSettingsDoc } from './clinic.model.js';
import { onAppointmentChanged } from './clinic.service.js';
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

/** Statuses a customer can still move or cancel. */
const OPEN = ['requested', 'scheduled', 'confirmed'];

/** Changes made by the customer, whichever way: the team is told about these. */
export const BY_CUSTOMER = { page: 'Booking page', chat: 'Customer (WhatsApp)', link: 'Customer (My booking)', reminder: 'Customer (reminder)' } as const;
const isCustomer = (by: string) => (Object.values(BY_CUSTOMER) as string[]).includes(by);

/** Adds a line to the booking's history and, when the customer did it, tells the team. Call before saving. */
export function recordChange(appt: AppointmentDoc, kind: 'booked' | 'rescheduled' | 'cancelled' | 'status', by: string, from: Date | null = null, now = new Date()): void {
  appt.history.push({ at: now, kind, from, to: kind === 'booked' || kind === 'rescheduled' ? appt.startAt : null, status: appt.status, by });
  if (kind === 'booked' || kind === 'rescheduled') appt.timeSetAt = now;
  if (kind !== 'status' && isCustomer(by)) appt.set('customerChange', { kind, at: now });
}

/** Too close to the time for the customer to change it themselves. */
export const pastCutoff = (settings: Pick<BookingSettingsDoc, 'changeCutoffMinutes'>, appt: Pick<AppointmentDoc, 'startAt'>, now = Date.now()): boolean => appt.startAt.getTime() - (settings.changeCutoffMinutes ?? 0) * MIN <= now;
export const notOpen = () => conflict('BOOKING_CLOSED', 'This booking was cancelled or is already over. Please make a new booking.');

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
  // The customer may answer our next message at once.
  resetDomainInterest(ws._id);
  await onAppointmentChanged(ws._id, appt, previous, by);
}

/** Books a free slot from the booking setup. Throws SLOT_TAKEN when someone else got it. */
export async function bookSlot(ws: WorkspaceDoc, c: SlotChoice & { contactId: Types.ObjectId; service: string; source: 'flow' | 'whatsapp' | 'booking_page' | 'calling'; notes?: string; /** Keys of the chosen reminders; undefined = all. */ reminders?: string[]; language?: BookingLanguage | null }, by: string): Promise<AppointmentDoc> {
  const settings = await bookingSettings(ws._id);
  const appt = await withBookingLock(ws._id, async () => {
    const slot = await findSlot(ws, c);
    if (!slot) throw slotTaken();
    const booking = new Appointment({
      workspaceId: ws._id,
      contactId: c.contactId,
      service: c.service,
      serviceId: c.serviceId,
      doctorId: c.doctorId ?? slot.doctorIds[0] ?? null,
      startAt: c.startAt,
      durationMinutes: c.durationMinutes,
      notes: c.notes ?? '',
      source: c.source,
      reminders: c.reminders ? c.reminders.map((key) => ({ key })) : null,
      status: settings.requireApproval ? 'requested' : 'scheduled',
      language: c.language ?? null,
    });
    recordChange(booking, 'booked', by);
    await booking.save();
    return booking;
  });
  await changed(ws, appt, null, by);
  return appt;
}

/** Moves an appointment to another free slot. It keeps its id and its staff member; a cancelled or past one cannot be moved. */
export async function rescheduleTo(ws: WorkspaceDoc, appt: AppointmentDoc, startAt: Date, by: string): Promise<void> {
  await withBookingLock(ws._id, async () => {
    // It may have been cancelled a moment ago.
    const present = await Appointment.findOne({ _id: appt._id, workspaceId: ws._id, status: { $in: OPEN } }).select('status startAt').lean();
    if (!present) throw notOpen();
    if (present.startAt.getTime() === startAt.getTime()) throw conflict('SAME_TIME', 'This is the time you already have. Choose another one.');
    const slot = await findSlot(ws, { startAt, serviceId: appt.serviceId ? String(appt.serviceId) : null, doctorId: appt.doctorId ? String(appt.doctorId) : null, durationMinutes: appt.durationMinutes }, appt._id);
    if (!slot) throw slotTaken();
    const from = present.startAt;
    appt.set({ rescheduledFrom: from, startAt, statusChangedAt: new Date(), reminder24At: null, reminder2At: null, remindedAt: null, whatsappReminderAt: null, reply: null });
    appt.status = present.status === 'confirmed' ? 'scheduled' : present.status;
    recordChange(appt, 'rescheduled', by, from);
    await appt.save();
  });
  await changed(ws, appt, appt.status, by);
}

export async function cancelBooking(ws: WorkspaceDoc, appt: AppointmentDoc, by: string): Promise<void> {
  const previous = appt.status;
  const now = new Date();
  // Only an open booking, and only once, also when two taps arrive together.
  // In the lock, so it cannot cross with a move of the same booking.
  const claimed = await withBookingLock(ws._id, () => Appointment.updateOne({ _id: appt._id, workspaceId: ws._id, status: { $in: OPEN } }, { $set: { status: 'cancelled', statusChangedAt: now } }).exec());
  if (!claimed.modifiedCount) throw notOpen();
  appt.set({ status: 'cancelled', statusChangedAt: now });
  recordChange(appt, 'cancelled', by, null, now);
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
  const [doctor, settings] = await Promise.all([appt.doctorId ? Doctor.findOne({ _id: appt.doctorId, workspaceId: ws._id }).select('name').lean() : null, bookingSettings(ws._id)]);
  const lang = languageOf(appt.language, settings.language);
  const values = { service: spokenService(ws, appt.service, lang), when: whenText(appt.startAt, ws.timezone, lang), staff: doctor?.name ?? '' };
  const what = say(lang, doctor ? 'whatWith' : 'what', values);
  return say(lang, kind !== 'cancelled' && appt.status === 'requested' ? 'requested' : kind, { what });
}

export { notifyCustomer } from './reminderFlow.service.js';
