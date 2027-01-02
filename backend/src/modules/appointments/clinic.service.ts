import { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { Contact } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { AutoReply } from '../autoreplies/autoReply.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { leadFollowsAppointment } from '../practice/leadStage.js';
import { enquiryFollowsAppointment } from '../education/bookingLeads.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { appointmentEvent, bookingLink, setLeadStatus } from '../rmdialer/rm.automation.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { languageOf, say, spokenService, whenText } from './bookingText.js';
import { Doctor } from './clinic.model.js';
import { bookingSettings } from './slots.js';
import { BY_CUSTOMER, pastCutoff, recordChange } from './booking.service.js';
import { manageUrl } from './bookingAccess.service.js';
import { syncAppointmentLater } from '../integrations/calendar.service.js';
import { publish } from '../../realtime/bus.js';

const MIN = 60_000;

export function whenLabel(at: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(at);
}

/**
 * After an appointment is created or its status changes: run the matching Calling
 * automations and move the lead's status (which also reaches RMDialer).
 */
export async function onAppointmentChanged(workspaceId: Types.ObjectId, appt: AppointmentDoc, previous: string | null, by: string | null): Promise<void> {
  try {
    if (previous === appt.status) return;
    await leadFollowsAppointment(workspaceId, appt.contactId, appt.status, previous === null);
    await enquiryFollowsAppointment(workspaceId, appt, previous === null);
    const settings = await bookingSettings(workspaceId);
    const map = settings.statusMap ?? { booked: '', completed: '', noShow: '', cancelled: '' };
    const contact = await Contact.findOne({ _id: appt.contactId, workspaceId });
    if (!contact) return;
    const doctor = appt.doctorId ? await Doctor.findOne({ _id: appt.doctorId, workspaceId }).select('name').lean() : null;
    const ref = { _id: appt._id, contactId: appt.contactId, startAt: appt.startAt, service: appt.service, doctor: doctor?.name ?? null };
    let to: string | null | undefined = null;
    if (previous === null && ['scheduled', 'confirmed', 'requested'].includes(appt.status)) {
      to = map.booked;
      await appointmentEvent(workspaceId, 'appointment_booked', ref);
    } else if (appt.status === 'completed') {
      to = map.completed;
      await appointmentEvent(workspaceId, 'appointment_completed', ref);
    } else if (appt.status === 'no_show') {
      to = map.noShow;
      await Contact.updateOne({ _id: contact._id, workspaceId, rm: { $ne: null } }, { $inc: { 'rm.noShowCount': 1 } });
      await appointmentEvent(workspaceId, 'appointment_no_show', ref);
    } else if (appt.status === 'cancelled') to = map.cancelled;
    // Only leads (contacts that are in Calling) get a status.
    if (to && contact.rm) await setLeadStatus(workspaceId, contact, to, 'appointment', by);
  } catch (err) {
    logger.warn({ err, appointmentId: String(appt._id) }, 'Appointment follow-up failed');
  }
}

export { sendClinicReminders } from './reminderFlow.service.js';

const REMINDED = [{ reminder24At: { $ne: null } }, { reminder2At: { $ne: null } }, { remindedAt: { $ne: null } }, { whatsappReminderAt: { $ne: null } }];
const CONFIRM = /^\s*(confirm|confirmed|yes|haan|ha|ok|okay|done|👍)\b/i;
const CANCEL = /^\s*(cancel|cancelled|no|nahi)\b/i;
const RESCHEDULE = /^\s*(reschedule|change|another time|change time)\b/i;

/** A patient answers a reminder with a button (or by typing confirm / cancel / reschedule). */
export async function handleReminderReply(workspaceId: Types.ObjectId, contactId: Types.ObjectId, text: string, now = new Date(), replyId = ''): Promise<string | null> {
  // A button of our own message names the appointment; a template button or typed word means the next one.
  const [, tapped, tappedId] = /^rem:(confirm|reschedule|cancel):([a-f0-9]{24})$/.exec(replyId) ?? [];
  // Options of the booking chat say what they mean in their id; their words are not an answer to a reminder.
  if (replyId.startsWith('bk:')) return null;
  const kind = tapped ? ({ confirm: 'confirmed', reschedule: 'reschedule', cancel: 'cancelled' } as const)[tapped as 'confirm'] : CONFIRM.test(text) ? 'confirmed' : CANCEL.test(text) ? 'cancelled' : RESCHEDULE.test(text) ? 'reschedule' : null;
  if (!kind) return null;
  const appt = await Appointment.findOne({
    workspaceId,
    contactId,
    status: { $in: ['scheduled', 'confirmed'] },
    ...(tappedId
      ? { _id: tappedId, startAt: { $gt: now } }
      : {
          startAt: { $gt: now },
          // Asked lately, or the visit is near: otherwise a "yes" is about something else.
          $and: [{ $or: REMINDED }, { $or: [{ startAt: { $lt: new Date(now.getTime() + 3 * 24 * 60 * MIN) } }, { remindedAt: { $gt: new Date(now.getTime() - 2 * 24 * 60 * MIN) } }] }],
        }),
  }).sort({ startAt: 1 });
  if (!appt && !tappedId) return null;
  const workspace = await Workspace.findById(workspaceId);
  const contact = await Contact.findOne({ _id: contactId, workspaceId });
  if (!workspace || !contact) return null;
  const settings = await bookingSettings(workspaceId);
  const lang = languageOf(appt?.language, settings.language);
  const answer = async (text: string, key: string) => {
    if (!isInServiceWindow(contact)) return;
    await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'text', text }, key, { source: 'chatbot' }).catch((err) => logger.warn({ err }, 'Reminder reply message failed'));
  };
  // A button of an old reminder: the booking was cancelled, moved into the past or is over.
  if (!appt) {
    await answer(say(lang, 'closed'), `clinic-reply-${tappedId}-closed-${now.getTime()}`);
    return null;
  }
  if (kind !== 'confirmed' && pastCutoff(settings, appt, now.getTime())) {
    await answer(say(lang, 'tooLate'), `clinic-reply-${appt.id as string}-late-${now.getTime()}`);
    return null;
  }
  const previous = appt.status;
  const values = { service: spokenService(workspace, appt.service, lang), when: whenText(appt.startAt, workspace.timezone, lang), link: bookingLink(workspaceId) };
  let reply: string;
  if (kind === 'confirmed') {
    appt.set({ status: 'confirmed', reply: 'confirmed', statusChangedAt: now });
    recordChange(appt, 'status', BY_CUSTOMER.reminder, null, now);
    reply = say(lang, 'thanks', values);
  } else if (kind === 'cancelled') {
    appt.set({ status: 'cancelled', reply: 'cancelled', statusChangedAt: now });
    recordChange(appt, 'cancelled', BY_CUSTOMER.reminder, null, now);
    reply = say(lang, 'cancelledRebook', values);
  } else {
    appt.set({ reply: 'reschedule' });
    await appt.save();
    if (isInServiceWindow(contact)) {
      const { bookingStep, stepMessage } = await import('./bookingChat.js');
      const step = await bookingStep(workspace, contact, { operation: 'reschedule', source: 'whatsapp' }, `bk:reschedule:${appt.id as string}`);
      if (step?.kind === 'ask') {
        await queueOutboundMessage(workspace, null, { ...stepMessage(step), to: contact.phoneE164 } as SendInput, `clinic-reply-${appt.id as string}-reschedule-${now.getTime()}`, { source: 'chatbot' });
        return kind;
      }
    }
    await FollowUp.create({ workspaceId, contactId, dueAt: now, note: `Wants to reschedule the ${appt.service} on ${whenLabel(appt.startAt, workspace.timezone)}`, source: 'automation' });
    reply = say(lang, 'pickNew', { link: manageUrl(workspaceId, appt._id) });
  }
  await appt.save();
  if (previous !== appt.status) {
    syncAppointmentLater(workspaceId, appt._id);
    publish(String(workspaceId), { type: 'appointments.changed' });
  }
  await onAppointmentChanged(workspaceId, appt, previous, 'Patient (WhatsApp)');
  await answer(reply, `clinic-reply-${appt.id}-${kind}-${now.getTime()}`);
  return kind;
}

onDomainEvents(
  async (workspaceId, events) => {
    for (const e of events) {
      if (e.type !== 'message.inbound' || !e.text) continue;
      // A keyword trigger for appointments answers this word itself.
      if (await AutoReply.exists({ workspaceId, active: true, 'action.type': 'appointment', keywords: e.text.trim().toLowerCase() })) continue;
      await handleReminderReply(workspaceId, new Types.ObjectId(e.contactId), e.text, new Date(), e.replyId);
    }
  },
  async (workspaceId) => !!(await Appointment.exists({ workspaceId, startAt: { $gt: new Date() }, $or: REMINDED })),
);
