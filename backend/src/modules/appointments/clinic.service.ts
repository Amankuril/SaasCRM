import { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { Contact } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { AutoReply } from '../autoreplies/autoReply.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { leadFollowsAppointment } from '../practice/leadStage.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { appointmentEvent, bookingLink, setLeadStatus } from '../rmdialer/rm.automation.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { Doctor } from './clinic.model.js';
import { bookingSettings } from './slots.js';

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
  if (!appt) return null;
  const workspace = await Workspace.findById(workspaceId);
  const contact = await Contact.findOne({ _id: contactId, workspaceId });
  if (!workspace || !contact) return null;
  const previous = appt.status;
  let reply: string;
  if (kind === 'confirmed') {
    appt.set({ status: 'confirmed', reply: 'confirmed', statusChangedAt: now });
    reply = `Thank you! Your ${appt.service} on ${whenLabel(appt.startAt, workspace.timezone)} is confirmed. See you soon.`;
  } else if (kind === 'cancelled') {
    appt.set({ status: 'cancelled', reply: 'cancelled', statusChangedAt: now });
    reply = `Your appointment is cancelled. To book again, use: ${bookingLink(workspaceId)}`;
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
    reply = `No problem. Pick a new time here: ${bookingLink(workspaceId)} — or our team will call you shortly.`;
  }
  await appt.save();
  await onAppointmentChanged(workspaceId, appt, previous, 'Patient (WhatsApp)');
  if (isInServiceWindow(contact)) {
    await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'text', text: reply }, `clinic-reply-${appt.id}-${kind}-${now.getTime()}`, { source: 'chatbot' }).catch((err) => logger.warn({ err }, 'Reminder reply message failed'));
  }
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
