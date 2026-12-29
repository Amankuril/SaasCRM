import { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { addToCalendarUrl, bookSlot, cancelBooking, changeText, rescheduleTo } from './booking.service.js';
import { ClinicService, Doctor } from './clinic.model.js';
import { whenLabel } from './clinic.service.js';
import { leadLabel, ownChangeText, reminderChoices, reminderFlowOf } from './reminderFlow.service.js';
import { bookingSettings, freeSlots, localTime } from './slots.js';

/**
 * Service, staff, date, time, reminder, then a summary to accept: the same order as the booking page.
 * Booking, moving and cancelling inside a WhatsApp chat, used by flows and keyword triggers.
 *
 * Every option carries the whole choice so far in its id ("bk:book:<service>:<staff>:<date>:<time>:<reminder>:ok"),
 * so nothing is stored between messages: an old list still works, and the slot is checked again
 * before anything is written.
 */
export const BOOKING_OPERATIONS = ['book', 'reschedule', 'cancel'] as const;
export type BookingOperation = (typeof BOOKING_OPERATIONS)[number];

export interface BookingConfig {
  operation: BookingOperation;
  /** A fixed service; empty = the customer chooses. */
  serviceId?: string | null;
  /** Let the customer choose the staff member. */
  askStaff?: boolean;
  datePrompt?: string;
  timePrompt?: string;
  source: 'flow' | 'whatsapp';
}

type Outgoing = SendInput extends infer T ? (T extends { to: string } ? Omit<T, 'to'> : never) : never;
export type BookingStep =
  | { kind: 'ask'; message: Outgoing }
  | { kind: 'done'; outcome: 'booked' | 'rescheduled' | 'cancelled'; appointment: AppointmentDoc; text: string; calendarUrl: string | null }
  /** Nothing to do: no free time, no upcoming appointment, or the customer kept it. */
  | { kind: 'none'; text: string };

const PREFIX = 'bk';
const MAX_ROWS = 10;
const DAY = 86_400_000;
export const isBookingReply = (replyId: unknown): replyId is string => typeof replyId === 'string' && replyId.startsWith(`${PREFIX}:`);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface Choice {
  operation: BookingOperation;
  /** Service id, or the appointment id when moving or cancelling. "-" = the general appointment. */
  subject: string;
  /** Staff id, "any", or "ask" while the customer still has to choose. */
  staff: string;
  date: string;
  time: string;
  /** "all", "skip" or the key of one reminder. */
  remind: string;
  /** "ok" once the customer accepted the summary. */
  ok: string;
}
const idOf = (c: Choice) => [PREFIX, c.operation, c.subject, c.staff, c.date, c.time, c.remind, c.ok].join(':').replace(/:+$/, '');

function readChoice(id: string): Choice | null {
  const [, operation, subject = '', staff = '', date = '', time = '', remind = '', ok = ''] = id.split(':');
  if (!BOOKING_OPERATIONS.includes(operation as BookingOperation)) return null;
  if (!/^(|-|[a-f0-9]{24})$/.test(subject) || !/^(|any|ask|[a-f0-9]{24})$/.test(staff) || !/^(|from\d{4}-\d\d-\d\d|\d{4}-\d\d-\d\d)$/.test(date) || !/^(|yes|no|(from)?\d{4})$/.test(time) || !/^[a-z0-9]{0,20}$/.test(remind) || !/^(|ok)$/.test(ok)) return null;
  return { operation: operation as BookingOperation, subject, staff, date, time, remind, ok };
}

const list = (text: string, buttonText: string, rows: { id: string; title: string; description?: string }[]): BookingStep => ({ kind: 'ask', message: { type: 'list', text, buttonText, rows } as Outgoing });

/** One step: `replyId` is the option the customer tapped, or null to begin. Null when the option is not a booking one. */
export async function bookingStep(ws: WorkspaceDoc, contact: ContactDoc, cfg: BookingConfig, replyId: string | null): Promise<BookingStep | null> {
  const choice = replyId ? readChoice(replyId) : { operation: cfg.operation, subject: '', staff: '', date: '', time: '', remind: '', ok: '' };
  if (!choice || choice.operation !== cfg.operation) return null;
  return choice.operation === 'book' ? book(ws, contact, cfg, choice) : change(ws, contact, cfg, choice);
}

async function book(ws: WorkspaceDoc, contact: ContactDoc, cfg: BookingConfig, c: Choice): Promise<BookingStep> {
  const workspaceId = ws._id;
  if (!c.subject) {
    const services = await ClinicService.find({ workspaceId, active: true, bookable: true, ...(cfg.serviceId ? { _id: cfg.serviceId } : {}) }).sort({ name: 1 }).limit(MAX_ROWS).lean();
    const staff = cfg.askStaff ? 'ask' : 'any';
    if (services.length > 1) {
      return list('What would you like to book?', 'Choose service', services.map((s) => ({ id: idOf({ ...c, subject: String(s._id), staff }), title: clip(s.name, 24), description: `${s.durationMinutes} min${s.price != null ? ` · ₹${s.price}` : ''}` })));
    }
    c = { ...c, subject: services[0] ? String(services[0]._id) : '-', staff };
  }
  const service = c.subject === '-' ? null : await ClinicService.findOne({ _id: c.subject, workspaceId, active: true }).lean();
  if (c.subject !== '-' && !service) return { kind: 'none', text: 'Sorry, this service can no longer be booked.' };

  if (c.staff === 'ask') {
    const all = await Doctor.find({ workspaceId, active: true }).sort({ name: 1 }).lean();
    const able = service?.doctorIds?.length ? all.filter((d) => service.doctorIds.some((id) => String(id) === String(d._id))) : all;
    if (able.length > 1) {
      return list('Who would you like to see?', 'Choose', [{ id: idOf({ ...c, staff: 'any' }), title: 'Anyone available' }, ...able.slice(0, MAX_ROWS - 1).map((d) => ({ id: idOf({ ...c, staff: String(d._id) }), title: clip(d.name, 24), ...(d.specialty ? { description: clip(d.specialty, 72) } : {}) }))]);
    }
    c = { ...c, staff: 'any' };
  }
  const what = { serviceId: service ? String(service._id) : null, doctorId: /^[a-f0-9]{24}$/.test(c.staff) ? c.staff : null, durationMinutes: service?.durationMinutes ?? 30 };
  const picked = await pickTime(ws, cfg, c, what);
  if (!(picked instanceof Date)) return picked;
  const name = service?.name ?? 'Appointment';
  const choices = reminderChoices(await reminderFlowOf(workspaceId));
  if (c.ok !== 'ok') {
    if (choices.length && !c.remind) {
      const all = choices.map((r) => leadLabel(r.minutes));
      // No title starts with "No", "Yes" or "Cancel": those words answer a reminder.
      const rows = [
        ...(choices.length > 1 ? [{ id: idOf({ ...c, remind: 'all' }), title: 'All reminders', description: clip(`${all.join(', ')} before`, 72) }] : []),
        ...choices.slice(0, MAX_ROWS - 2).map((r) => ({ id: idOf({ ...c, remind: r.key }), title: `${leadLabel(r.minutes)} before` })),
        { id: idOf({ ...c, remind: 'skip' }), title: 'Skip reminders' },
      ];
      return list('When should we remind you?', 'Choose reminder', rows);
    }
    const [doctor, { address }] = await Promise.all([what.doctorId ? Doctor.findOne({ _id: what.doctorId, workspaceId }).select('name').lean() : null, bookingSettings(workspaceId)]);
    const wanted = choices.filter((r) => c.remind === 'all' || r.key === c.remind).map((r) => leadLabel(r.minutes));
    const lines = [
      'Please check your booking:',
      '',
      `Service: ${name}${service?.price != null ? ` (₹${service.price})` : ''}`,
      ...(doctor ? [`With: ${doctor.name}`] : []),
      `When: ${whenLabel(picked, ws.timezone)}`,
      ...(contact.name || contact.profileName ? [`Name: ${contact.name || contact.profileName}`] : []),
      ...(address ? [`Where: ${address}`] : []),
      ...(choices.length ? [`Reminder: ${wanted.length ? `${wanted.join(' and ')} before` : 'none'}`] : []),
    ];
    return {
      kind: 'ask',
      message: {
        type: 'buttons',
        text: lines.join('\n').slice(0, 1000),
        buttons: [
          { id: idOf({ ...c, ok: 'ok' }), title: 'Book it' },
          { id: idOf({ ...c, time: '', remind: '' }), title: 'Other time' },
          { id: idOf({ ...c, subject: '', staff: '', date: '', time: '', remind: '' }), title: 'Start over' },
        ],
      } as Outgoing,
    };
  }
  try {
    const reminders = !choices.length || c.remind === 'all' || !c.remind ? undefined : choices.filter((r) => r.key === c.remind).map((r) => r.key);
    const appointment = await bookSlot(ws, { ...what, startAt: picked, contactId: contact._id, service: name, reminders, source: cfg.source }, 'Customer (WhatsApp)');
    return done(ws, appointment, 'booked');
  } catch (err) {
    return retry(err, ws, cfg, c, what);
  }
}

async function change(ws: WorkspaceDoc, contact: ContactDoc, cfg: BookingConfig, c: Choice): Promise<BookingStep> {
  const open = { workspaceId: ws._id, contactId: contact._id, status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } };
  if (!c.subject) {
    const mine = await Appointment.find(open).sort({ startAt: 1 }).limit(MAX_ROWS);
    if (!mine.length) return { kind: 'none', text: 'You have no upcoming appointment.' };
    if (mine.length > 1) {
      return list(cfg.operation === 'cancel' ? 'Which appointment do you want to cancel?' : 'Which appointment do you want to move?', 'Choose', mine.map((a) => ({ id: idOf({ ...c, subject: a.id as string }), title: clip(a.service, 24), description: whenLabel(a.startAt, ws.timezone) })));
    }
    c = { ...c, subject: mine[0]!.id as string };
  }
  // Only the customer's own appointment, whatever the id says.
  const appt = Types.ObjectId.isValid(c.subject) ? await Appointment.findOne({ ...open, _id: c.subject }) : null;
  if (!appt) return { kind: 'none', text: 'This appointment can no longer be changed.' };
  const label = `${appt.service} on ${whenLabel(appt.startAt, ws.timezone)}`;

  if (cfg.operation === 'cancel') {
    if (c.time === 'no') return { kind: 'none', text: `Your appointment stays as it is: ${label}.` };
    if (c.time !== 'yes') {
      // The titles avoid the words that answer a reminder ("Yes", "Cancel").
      const id = (time: string) => `${PREFIX}:cancel:${appt.id as string}:::${time}`;
      return { kind: 'ask', message: { type: 'buttons', text: `Cancel your ${label}?`, buttons: [{ id: id('yes'), title: 'Please cancel' }, { id: id('no'), title: 'Keep it' }] } as Outgoing };
    }
    await cancelBooking(ws, appt, 'Customer (WhatsApp)');
    return done(ws, appt, 'cancelled');
  }

  const what = { serviceId: appt.serviceId ? String(appt.serviceId) : null, doctorId: appt.doctorId ? String(appt.doctorId) : null, durationMinutes: appt.durationMinutes, ignoreAppointmentId: appt._id };
  const picked = await pickTime(ws, { ...cfg, datePrompt: cfg.datePrompt ?? `Your ${label}. Which day works better?` }, c, what);
  if (!(picked instanceof Date)) return picked;
  try {
    await rescheduleTo(ws, appt, picked, 'Customer (WhatsApp)');
    return done(ws, appt, 'rescheduled');
  } catch (err) {
    return retry(err, ws, cfg, c, what);
  }
}

type What = { serviceId: string | null; doctorId: string | null; durationMinutes: number; ignoreAppointmentId?: Types.ObjectId };

/** Asks for the day, then the time. Returns the moment once both are chosen. */
async function pickTime(ws: WorkspaceDoc, cfg: BookingConfig, c: Choice, what: What, notice = ''): Promise<BookingStep | Date> {
  const tz = ws.timezone;
  const dayLabel = (date: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00Z`));
  if (!c.date || c.date.startsWith('from')) {
    const { maxDaysAhead } = await bookingSettings(ws._id);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    const last = new Date(new Date(`${today}T12:00:00Z`).getTime() + (maxDaysAhead ?? 30) * DAY).toISOString().slice(0, 10);
    const days: { date: string; count: number }[] = [];
    let date = c.date ? c.date.slice(4) : today;
    if (date < today) date = today;
    // One more than fits, to know whether "More dates" is needed.
    for (let i = 0; i < 60 && date <= last && days.length <= MAX_ROWS; i++) {
      const slots = await freeSlots(ws._id, tz, { ...what, date });
      if (slots.length) days.push({ date, count: slots.length });
      date = new Date(new Date(`${date}T12:00:00Z`).getTime() + DAY).toISOString().slice(0, 10);
    }
    if (!days.length) return { kind: 'none', text: `${notice}Sorry, there is no free time right now. Our team will get back to you.` };
    const more = days.length > MAX_ROWS;
    const rows = days.slice(0, more ? MAX_ROWS - 1 : MAX_ROWS).map((d) => ({ id: idOf({ ...c, date: d.date, time: '' }), title: dayLabel(d.date), description: `${d.count} free ${d.count === 1 ? 'time' : 'times'}` }));
    return list(`${notice}${cfg.datePrompt || 'Which day works for you?'}`, 'Choose date', more ? [...rows, { id: idOf({ ...c, date: `from${days[MAX_ROWS - 1]!.date}`, time: '' }), title: 'More dates', description: 'Show later days' }] : rows);
  }
  if (!c.time || c.time.startsWith('from')) {
    const clock = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).replace(':', '');
    const slots = (await freeSlots(ws._id, tz, { ...what, date: c.date })).filter((s) => !c.time || clock(s.startAt) >= c.time.slice(4));
    if (!slots.length) return pickTime(ws, cfg, { ...c, date: '', time: '' }, what, `Sorry, ${dayLabel(c.date)} is fully booked. `);
    const more = slots.length > MAX_ROWS;
    const rows = slots.slice(0, more ? MAX_ROWS - 1 : MAX_ROWS).map((s) => ({ id: idOf({ ...c, time: clock(s.startAt) }), title: new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(s.startAt)) }));
    const message = list(`${notice}${cfg.timePrompt || 'Pick a time.'}`, 'Choose time', more ? [...rows, { id: idOf({ ...c, time: `from${clock(slots[MAX_ROWS - 1]!.startAt)}` }), title: 'More times', description: 'Show later times' }] : rows);
    if (message.kind === 'ask') (message.message as { footer?: string }).footer = dayLabel(c.date);
    return message;
  }
  if (!/^\d{4}$/.test(c.time)) return { kind: 'none', text: 'Please choose a time from the list.' };
  return localTime(c.date, `${c.time.slice(0, 2)}:${c.time.slice(2)}`, tz);
}

/** Someone took the slot first: offer what is left on that day. */
async function retry(err: unknown, ws: WorkspaceDoc, cfg: BookingConfig, c: Choice, what: What): Promise<BookingStep> {
  if (!(err instanceof AppError && err.code === 'SLOT_TAKEN')) throw err;
  return (await pickTime(ws, cfg, { ...c, time: '', remind: '', ok: '' }, what, 'Sorry, that time is no longer free. ')) as BookingStep;
}

async function done(ws: WorkspaceDoc, appointment: AppointmentDoc, outcome: 'booked' | 'rescheduled' | 'cancelled'): Promise<BookingStep> {
  const { address } = await bookingSettings(ws._id);
  return { kind: 'done', outcome, appointment, text: (await ownChangeText(ws, appointment, outcome)) ?? (await changeText(ws, appointment, outcome)), calendarUrl: outcome !== 'cancelled' && appointment.status !== 'requested' ? addToCalendarUrl(ws, appointment, address) : null };
}

/** The message for a step, ready to send. */
export function stepMessage(step: BookingStep, text?: string): Outgoing {
  if (step.kind === 'ask') return step.message;
  if (step.kind === 'done' && step.calendarUrl) return { type: 'cta_url', text: text ?? step.text, buttonText: 'Add to calendar', url: step.calendarUrl } as Outgoing;
  return { type: 'text', text: text ?? step.text } as Outgoing;
}

/** A tap on a booking option outside a waiting flow (keyword triggers, or a list from an ended flow). */
export async function handleBookingTap(ws: WorkspaceDoc, contact: ContactDoc, replyId: string, key: string): Promise<boolean> {
  const operation = replyId.split(':')[1] as BookingOperation;
  const step = await bookingStep(ws, contact, { operation, source: 'whatsapp' }, replyId);
  if (!step) return false;
  await queueOutboundMessage(ws, null, { ...stepMessage(step), to: contact.phoneE164 } as SendInput, key, { source: 'chatbot' });
  return true;
}
