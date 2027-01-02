import { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { addToCalendarUrl, bookSlot, BY_CUSTOMER, cancelBooking, changeText, pastCutoff, rescheduleTo } from './booking.service.js';
import { manageUrl } from './bookingAccess.service.js';
import { languageOf, leadText, say, spokenService, whenText, type BookingLanguage } from './bookingText.js';
import { ClinicService, Doctor } from './clinic.model.js';
import { teachersForParent } from '../education/bookingLeads.js';
import { confirmationMessage, ownChangeText, reminderChoices, reminderFlowOf } from './reminderFlow.service.js';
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
  | { kind: 'done'; outcome: 'booked' | 'rescheduled' | 'cancelled'; appointment: AppointmentDoc; text: string; calendarUrl: string | null; /** Turns the sentence into the confirmation with its buttons; null = plain text. */ message: ((text: string) => Outgoing) | null }
  /** Nothing to do: no free time, no upcoming appointment, or the customer kept it. */
  | { kind: 'none'; text: string };

const PREFIX = 'bk';
const MAX_ROWS = 10;
const DAY = 86_400_000;
export const isBookingReply = (replyId: unknown): replyId is string => typeof replyId === 'string' && replyId.startsWith(`${PREFIX}:`);
const feeText = (price: number, lang: BookingLanguage) => (price > 0 ? `₹${price}` : lang === 'hi' ? 'निःशुल्क' : 'free');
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
  const settings = await bookingSettings(workspaceId);
  const lang = languageOf(settings.language);
  if (!c.subject) {
    const all = await ClinicService.find({ workspaceId, active: true, bookable: true, ...(cfg.serviceId ? { _id: cfg.serviceId } : {}) }).sort({ name: 1 }).limit(50).lean();
    // Parent meetings are only shown to parents of present students.
    const parent = all.some((s) => s.kind === 'parent_meeting') && (await teachersForParent(workspaceId, contact._id)).length > 0;
    const services = all.filter((s) => s.kind !== 'parent_meeting' || parent).slice(0, MAX_ROWS);
    if (all.length && !services.length) return { kind: 'none', text: say(lang, 'parentsOnly') };
    const staff = cfg.askStaff ? 'ask' : 'any';
    if (services.length > 1) {
      return list(say(lang, 'askService'), say(lang, 'chooseService'), services.map((s) => ({ id: idOf({ ...c, subject: String(s._id), staff }), title: clip(s.name, 24), description: `${s.durationMinutes} min${s.price != null ? ` · ${feeText(s.price, lang)}` : ''}` })));
    }
    c = { ...c, subject: services[0] ? String(services[0]._id) : '-', staff };
  }
  const service = c.subject === '-' ? null : await ClinicService.findOne({ _id: c.subject, workspaceId, active: true }).lean();
  if (c.subject !== '-' && !service) return { kind: 'none', text: say(lang, 'gone') };
  const teachers = service?.kind === 'parent_meeting' ? (await teachersForParent(workspaceId, contact._id)).map((x) => x.id) : null;
  const chosen = /^[a-f0-9]{24}$/.test(c.staff);
  if (teachers && (!teachers.length || (chosen && !teachers.includes(c.staff)))) return { kind: 'none', text: say(lang, 'parentsOnly') };

  if (c.staff === 'ask' || (teachers && !chosen)) {
    const all = (await Doctor.find({ workspaceId, active: true }).sort({ name: 1 }).lean()).filter((d) => !teachers || teachers.includes(String(d._id)));
    const able = service?.doctorIds?.length ? all.filter((d) => service.doctorIds.some((id) => String(id) === String(d._id))) : all;
    if (teachers && able.length === 1) c = { ...c, staff: String(able[0]!._id) };
    else if (teachers && !able.length) return { kind: 'none', text: say(lang, 'parentsOnly') };
    else if (able.length > 1) {
      return list(say(lang, 'askStaff'), say(lang, 'choose'), [...(teachers ? [] : [{ id: idOf({ ...c, staff: 'any' }), title: say(lang, 'anyone') }]), ...able.slice(0, MAX_ROWS - 1).map((d) => ({ id: idOf({ ...c, staff: String(d._id) }), title: clip(d.name, 24), ...(d.specialty ? { description: clip(d.specialty, 72) } : {}) }))]);
    }
    if (!teachers) c = { ...c, staff: 'any' };
  }
  const what = { serviceId: service ? String(service._id) : null, doctorId: /^[a-f0-9]{24}$/.test(c.staff) ? c.staff : null, durationMinutes: service?.durationMinutes ?? 30 };
  const picked = await pickTime(ws, cfg, c, what);
  if (!(picked instanceof Date)) return picked;
  const name = service?.name ?? (ws.panel === 'general' || lang === 'en' ? 'Appointment' : say(lang, 'appointment'));
  const before = (minutes: number) => say(lang, 'before', { lead: leadText(minutes, lang) });
  const choices = reminderChoices(await reminderFlowOf(workspaceId));
  if (c.ok !== 'ok') {
    if (choices.length && !c.remind) {
      const all = choices.map((r) => leadText(r.minutes, lang));
      // No title starts with "No", "Yes" or "Cancel": those words answer a reminder.
      const rows = [
        ...(choices.length > 1 ? [{ id: idOf({ ...c, remind: 'all' }), title: say(lang, 'allRemind'), description: clip(say(lang, 'before', { lead: all.join(', ') }), 72) }] : []),
        ...choices.slice(0, MAX_ROWS - 2).map((r) => ({ id: idOf({ ...c, remind: r.key }), title: before(r.minutes) })),
        { id: idOf({ ...c, remind: 'skip' }), title: say(lang, 'skipRemind') },
      ];
      return list(say(lang, 'askRemind'), say(lang, 'chooseRemind'), rows);
    }
    const { address } = settings;
    const doctor = what.doctorId ? await Doctor.findOne({ _id: what.doctorId, workspaceId }).select('name').lean() : null;
    const wanted = choices.filter((r) => c.remind === 'all' || r.key === c.remind).map((r) => leadText(r.minutes, lang));
    const lines = [
      say(lang, 'check'),
      '',
      `${say(lang, 'lService')}: ${name}${service?.price != null ? ` (${feeText(service.price, lang)})` : ''}`,
      ...(doctor ? [`${say(lang, 'lWith')}: ${doctor.name}`] : []),
      `${say(lang, 'lWhen')}: ${whenText(picked, ws.timezone, lang)}`,
      ...(contact.name || contact.profileName ? [`${say(lang, 'lName')}: ${contact.name || contact.profileName}`] : []),
      ...(address ? [`${say(lang, 'lWhere')}: ${address}`] : []),
      ...(choices.length ? [`${say(lang, 'lReminder')}: ${wanted.length ? say(lang, 'before', { lead: wanted.join(lang === 'en' ? ' and ' : ', ') }) : say(lang, 'noReminder')}`] : []),
    ];
    return {
      kind: 'ask',
      message: {
        type: 'buttons',
        text: lines.join('\n').slice(0, 1000),
        buttons: [
          { id: idOf({ ...c, ok: 'ok' }), title: say(lang, 'bookIt') },
          { id: idOf({ ...c, time: '', remind: '' }), title: say(lang, 'otherTime') },
          { id: idOf({ ...c, subject: '', staff: '', date: '', time: '', remind: '' }), title: say(lang, 'startOver') },
        ],
      } as Outgoing,
    };
  }
  try {
    const reminders = !choices.length || c.remind === 'all' || !c.remind ? undefined : choices.filter((r) => r.key === c.remind).map((r) => r.key);
    const appointment = await bookSlot(ws, { ...what, startAt: picked, contactId: contact._id, service: name, reminders, source: cfg.source, language: lang }, BY_CUSTOMER.chat);
    return done(ws, appointment, 'booked');
  } catch (err) {
    return retry(err, ws, cfg, c, what);
  }
}

async function change(ws: WorkspaceDoc, contact: ContactDoc, cfg: BookingConfig, c: Choice): Promise<BookingStep> {
  const open = { workspaceId: ws._id, contactId: contact._id, status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } };
  const settings = await bookingSettings(ws._id);
  const general = languageOf(settings.language);
  if (!c.subject) {
    const mine = await Appointment.find(open).sort({ startAt: 1 }).limit(MAX_ROWS);
    if (!mine.length) return { kind: 'none', text: say(general, 'none') };
    if (mine.length > 1) {
      return list(say(general, cfg.operation === 'cancel' ? 'askWhichCancel' : 'askWhichMove'), say(general, 'choose'), mine.map((a) => ({ id: idOf({ ...c, subject: a.id as string }), title: clip(a.service, 24), description: whenText(a.startAt, ws.timezone, general) })));
    }
    c = { ...c, subject: mine[0]!.id as string };
  }
  // Only the customer's own appointment, whatever the id says.
  const appt = Types.ObjectId.isValid(c.subject) ? await Appointment.findOne({ ...open, _id: c.subject }) : null;
  if (!appt) return { kind: 'none', text: say(general, 'closed') };
  const lang = languageOf(appt.language, general);
  const label = say(lang, 'what', { service: spokenService(ws, appt.service, lang), when: whenText(appt.startAt, ws.timezone, lang) });
  if (pastCutoff(settings, appt)) return { kind: 'none', text: say(lang, 'tooLate') };

  if (cfg.operation === 'cancel') {
    if (c.time === 'no') return { kind: 'none', text: say(lang, 'kept', { what: label }) };
    if (c.time !== 'yes') {
      // The titles avoid the words that answer a reminder ("Yes", "Cancel").
      const id = (time: string) => `${PREFIX}:cancel:${appt.id as string}:::${time}`;
      return { kind: 'ask', message: { type: 'buttons', text: say(lang, 'askCancel', { what: label }), buttons: [{ id: id('yes'), title: say(lang, 'pleaseCancel') }, { id: id('no'), title: say(lang, 'keep') }] } as Outgoing };
    }
    try {
      await cancelBooking(ws, appt, BY_CUSTOMER.chat);
    } catch (err) {
      if (err instanceof AppError && err.code === 'BOOKING_CLOSED') return { kind: 'none', text: say(lang, 'closed') };
      throw err;
    }
    return done(ws, appt, 'cancelled');
  }

  const what = { serviceId: appt.serviceId ? String(appt.serviceId) : null, doctorId: appt.doctorId ? String(appt.doctorId) : null, durationMinutes: appt.durationMinutes, ignoreAppointmentId: appt._id };
  const picked = await pickTime(ws, { ...cfg, datePrompt: cfg.datePrompt ?? say(lang, 'askMove', { what: label }) }, c, what, '', lang);
  if (!(picked instanceof Date)) return picked;
  try {
    await rescheduleTo(ws, appt, picked, BY_CUSTOMER.chat);
    return done(ws, appt, 'rescheduled');
  } catch (err) {
    if (err instanceof AppError && err.code === 'BOOKING_CLOSED') return { kind: 'none', text: say(lang, 'closed') };
    if (err instanceof AppError && err.code === 'SAME_TIME') return { kind: 'none', text: say(lang, 'kept', { what: label }) };
    return retry(err, ws, cfg, c, what);
  }
}

type What = { serviceId: string | null; doctorId: string | null; durationMinutes: number; ignoreAppointmentId?: Types.ObjectId };

/** Asks for the day, then the time. Returns the moment once both are chosen. */
async function pickTime(ws: WorkspaceDoc, cfg: BookingConfig, c: Choice, what: What, notice = '', wanted?: BookingLanguage): Promise<BookingStep | Date> {
  const tz = ws.timezone;
  const lang = wanted ?? languageOf((await bookingSettings(ws._id)).language);
  const dayLabel = (date: string) => new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00Z`));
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
    if (!days.length) return { kind: 'none', text: `${notice}${say(lang, 'noTime')}` };
    const more = days.length > MAX_ROWS;
    const rows = days.slice(0, more ? MAX_ROWS - 1 : MAX_ROWS).map((d) => ({ id: idOf({ ...c, date: d.date, time: '' }), title: dayLabel(d.date), ...(lang === 'en' ? { description: `${d.count} free ${d.count === 1 ? 'time' : 'times'}` } : {}) }));
    return list(`${notice}${cfg.datePrompt || say(lang, 'askDay')}`, say(lang, 'chooseDate'), more ? [...rows, { id: idOf({ ...c, date: `from${days[MAX_ROWS - 1]!.date}`, time: '' }), title: say(lang, 'moreDates') }] : rows);
  }
  if (!c.time || c.time.startsWith('from')) {
    const clock = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).replace(':', '');
    const slots = (await freeSlots(ws._id, tz, { ...what, date: c.date })).filter((s) => !c.time || clock(s.startAt) >= c.time.slice(4));
    if (!slots.length) return pickTime(ws, cfg, { ...c, date: '', time: '' }, what, say(lang, 'full', { day: dayLabel(c.date) }), lang);
    const more = slots.length > MAX_ROWS;
    const rows = slots.slice(0, more ? MAX_ROWS - 1 : MAX_ROWS).map((s) => ({ id: idOf({ ...c, time: clock(s.startAt) }), title: new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(s.startAt)) }));
    const message = list(`${notice}${cfg.timePrompt || say(lang, 'askTime')}`, say(lang, 'chooseTime'), more ? [...rows, { id: idOf({ ...c, time: `from${clock(slots[MAX_ROWS - 1]!.startAt)}` }), title: say(lang, 'moreTimes') }] : rows);
    if (message.kind === 'ask') (message.message as { footer?: string }).footer = dayLabel(c.date);
    return message;
  }
  if (!/^\d{4}$/.test(c.time)) return { kind: 'none', text: say(lang, 'askTime') };
  return localTime(c.date, `${c.time.slice(0, 2)}:${c.time.slice(2)}`, tz);
}

/** Someone took the slot first: offer what is left on that day. */
async function retry(err: unknown, ws: WorkspaceDoc, cfg: BookingConfig, c: Choice, what: What): Promise<BookingStep> {
  if (!(err instanceof AppError && err.code === 'SLOT_TAKEN')) throw err;
  const lang = languageOf((await bookingSettings(ws._id)).language);
  return (await pickTime(ws, cfg, { ...c, time: '', remind: '', ok: '' }, what, say(lang, 'taken'), lang)) as BookingStep;
}

async function done(ws: WorkspaceDoc, appointment: AppointmentDoc, outcome: 'booked' | 'rescheduled' | 'cancelled'): Promise<BookingStep> {
  const { address } = await bookingSettings(ws._id);
  const text = (await ownChangeText(ws, appointment, outcome)) ?? (await changeText(ws, appointment, outcome));
  const on = outcome !== 'cancelled' && appointment.status !== 'requested';
  const ready = on ? await confirmationMessage(ws, appointment, text) : null;
  const tail = ready ? ready.text.slice(ready.text.lastIndexOf('\n\n')) : '';
  return { kind: 'done', outcome, appointment, text, calendarUrl: on ? addToCalendarUrl(ws, appointment, address) : null, message: ready ? (own) => (own === text ? ready : { ...ready, text: `${own.slice(0, 1020 - tail.length)}${tail}` }) as Outgoing : null };
}

/** The message for a step, ready to send. */
export function stepMessage(step: BookingStep, text?: string): Outgoing {
  if (step.kind === 'ask') return step.message;
  if (step.kind === 'done' && step.message) return step.message(text ?? step.text);
  return { type: 'text', text: text ?? step.text } as Outgoing;
}

const BOOK_WORD = /^(book|booking|book now|demo|book demo|demo class|appointment|book appointment|बुक|बुकिंग|डेमो|अपॉइंटमेंट)[.!]?$/i;
const MINE_WORD = /^(my booking|my bookings|my appointment|meri booking|मेरी बुकिंग)[.!]?$/i;

/**
 * BOOK, DEMO, APPOINTMENT and MY BOOKING work without any setup, once online booking is open.
 * The business's own keyword rules and flows are asked first. False = not one of these words.
 */
export async function handleBookingWord(ws: WorkspaceDoc, contact: ContactDoc, text: string, key: string): Promise<boolean> {
  const word = text.trim();
  const mine = MINE_WORD.test(word);
  if (!mine && !BOOK_WORD.test(word)) return false;
  const settings = await bookingSettings(ws._id);
  if (!settings.bookingEnabled || settings.chatKeywords === false) return false;
  const send = (message: Outgoing) => queueOutboundMessage(ws, null, { ...message, to: contact.phoneE164 } as SendInput, key, { source: 'chatbot' });
  if (mine) {
    const lang = languageOf(settings.language);
    const open = await Appointment.find({ workspaceId: ws._id, contactId: contact._id, status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } }).sort({ startAt: 1 }).limit(5);
    const lines = open.map((a) => `${say(lang, 'what', { service: spokenService(ws, a.service, lang), when: whenText(a.startAt, ws.timezone, lang) })}\n${manageUrl(ws._id, a._id)}`);
    await send({ type: 'text', text: lines.length ? [say(lang, 'mine'), ...lines].join('\n\n') : say(lang, 'none') } as Outgoing);
    return true;
  }
  const services = await ClinicService.find({ workspaceId: ws._id, active: true, bookable: true }).select('kind').limit(50).lean();
  if (!services.length) return false;
  // "DEMO" goes straight to the demo when there is exactly one.
  const demos = /demo|डेमो/i.test(word) ? services.filter((s) => s.kind === 'demo') : [];
  const step = await bookingStep(ws, contact, { operation: 'book', askStaff: true, serviceId: demos.length === 1 ? String(demos[0]!._id) : null, source: 'whatsapp' }, null);
  if (!step) return false;
  await send(stepMessage(step));
  return true;
}

/** A tap on a booking option outside a waiting flow (keyword triggers, or a list from an ended flow). */
export async function handleBookingTap(ws: WorkspaceDoc, contact: ContactDoc, replyId: string, key: string): Promise<boolean> {
  const operation = replyId.split(':')[1] as BookingOperation;
  const step = await bookingStep(ws, contact, { operation, source: 'whatsapp' }, replyId);
  if (!step) return false;
  await queueOutboundMessage(ws, null, { ...stepMessage(step), to: contact.phoneE164 } as SendInput, key, { source: 'chatbot' });
  return true;
}
