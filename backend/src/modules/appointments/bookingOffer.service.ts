import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Contact } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { manageUrl } from './bookingAccess.service.js';
import { languageOf, say, spokenService, whenText } from './bookingText.js';
import { bookingSettings } from './slots.js';

const MIN = 60_000;
export const OPEN = ['requested', 'scheduled', 'confirmed'] as const;

/** Open bookings that fall inside a leave or holiday. */
export async function bookingsDuring(workspaceId: Types.ObjectId, o: { doctorId: string | Types.ObjectId | null; from: Date; to: Date }): Promise<AppointmentDoc[]> {
  const rows = await Appointment.find({
    workspaceId,
    status: { $in: [...OPEN] },
    ...(o.doctorId ? { doctorId: o.doctorId } : {}),
    startAt: { $gt: new Date(Math.max(Date.now(), o.from.getTime() - 24 * 60 * MIN)), $lt: o.to },
  })
    .sort({ startAt: 1 })
    .limit(500);
  return rows.filter((a) => a.startAt.getTime() + (a.durationMinutes ?? 30) * MIN > o.from.getTime());
}

/**
 * Asks a customer to choose a new time: because we are away, or because they did not come.
 * Returns why it was not sent, so the team can call instead.
 */
export async function offerNewTime(ws: WorkspaceDoc, appt: AppointmentDoc, why: 'leave' | 'no_show'): Promise<SendResult> {
  const contact = await Contact.findOne({ _id: appt.contactId, workspaceId: ws._id });
  if (!contact) return { sent: false, reason: 'The customer was deleted.' };
  const lang = languageOf(appt.language, (await bookingSettings(ws._id)).language);
  const name = contact.name || contact.profileName || '';
  const when = whenText(appt.startAt, ws.timezone, lang);
  const service = spokenService(ws, appt.service, lang);
  // A missed booking is over: the new time is a new booking.
  const link = why === 'leave' ? manageUrl(ws._id, appt._id) : bookingLink(ws._id);
  // Once a day at most for the same booking and time.
  const key = `offer:${why}:${appt.id as string}:${appt.startAt.getTime()}:${new Date().toISOString().slice(0, 10)}`;
  if (!isInServiceWindow(contact)) {
    return why === 'leave'
      ? sendPanelMessage(ws, contact, 'offer_slot', { name: name || 'there', what: service, business: ws.name, link }, key)
      : sendPanelMessage(ws, contact, 'no_show', { name: name || 'there', date: when, business: ws.name, link }, key);
  }
  const text = why === 'leave' ? say(lang, 'offerLeave', { name, what: say(lang, 'what', { service, when }) }) : say(lang, 'offerNoShow', { name, when, link });
  const input: SendInput =
    why === 'leave'
      ? { to: contact.phoneE164, type: 'buttons', text, buttons: [{ id: `bk:reschedule:${appt.id as string}`, title: say(lang, 'newTime') }, { id: `bk:cancel:${appt.id as string}`, title: say(lang, 'cancel') }] }
      : { to: contact.phoneE164, type: 'text', text };
  try {
    const { message } = await queueOutboundMessage(ws, null, input, key, { source: 'chatbot' });
    return message.status === 'failed' ? { sent: false, reason: 'WhatsApp did not accept the message.' } : { sent: true };
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, appointmentId: appt.id as string }, 'Offer of a new time failed');
    return { sent: false, reason: err instanceof AppError ? err.message : 'The message could not be sent.' };
  }
}
