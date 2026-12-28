import type { Types } from 'mongoose';
import { decryptSecret } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { Appointment, type AppointmentDoc } from '../appointments/appointment.model.js';
import { Contact } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { CalendarConnection, type CalendarConnectionDoc } from './calendar.model.js';
import { calendarClient, type CalendarEvent } from './googleCalendar.js';
import { SheetAccessError, refreshAccessToken } from './googleSheets.js';
import { GoogleAccount } from './sheets.model.js';

const tokenCache = new Map<string, { token: string; until: number }>();

/** A fresh access token for the Google account behind a calendar connection. */
export async function calendarToken(conn: Pick<CalendarConnectionDoc, 'workspaceId' | 'googleAccountId'>): Promise<string> {
  const account = await GoogleAccount.findOne({ _id: conn.googleAccountId, workspaceId: conn.workspaceId });
  if (!account) throw new SheetAccessError('GOOGLE_AUTH', 'The connected Google account was removed. Connect Google Calendar again.');
  const cached = tokenCache.get(account.id as string);
  if (cached && cached.until > Date.now()) return cached.token;
  const { accessToken, expiresIn } = await refreshAccessToken(decryptSecret(account.refreshTokenEnc));
  tokenCache.set(account.id as string, { token: accessToken, until: Date.now() + (expiresIn - 120) * 1000 });
  return accessToken;
}

const SOURCE_LABEL: Record<string, string> = { ai_assistant: 'AI agent', flow: 'a flow', manual: 'the inbox', api: 'the API', form: 'a form', reminder: 'a reminder', booking_page: 'the booking page', calling: 'Calling', whatsapp: 'WhatsApp' };

async function eventFor(a: AppointmentDoc, conn: CalendarConnectionDoc, timeZone: string): Promise<CalendarEvent> {
  const contact = await Contact.findOne({ _id: a.contactId, workspaceId: a.workspaceId }).select('name profileName phoneE164 email').lean();
  const who = contact ? contact.name || contact.profileName || contact.phoneE164 : 'Customer';
  return {
    summary: `${a.service} · ${who}`,
    description: [`Customer: ${who}`, contact ? `WhatsApp: ${contact.phoneE164}` : null, a.notes ? `Notes: ${a.notes}` : null, `Booked through ${SOURCE_LABEL[a.source] ?? a.source}.`].filter(Boolean).join('\n'),
    start: a.startAt,
    end: new Date(a.startAt.getTime() + a.durationMinutes * 60_000),
    timeZone,
    reminderMinutes: conn.reminderMinutes.length ? conn.reminderMinutes : [30, 10],
    inviteEmail: conn.inviteCustomers ? (contact?.email ?? null) : null,
  };
}

/**
 * Brings Google Calendar in line with one appointment: creates the event, moves it,
 * or removes it once the appointment is cancelled or deleted. Never throws: a
 * failure is stored on the appointment and the connection so the UI can show it.
 */
export async function syncAppointment(workspaceId: Types.ObjectId, appointmentId: Types.ObjectId | string, opts: { deleted?: { googleEventId: string | null } } = {}): Promise<void> {
  const conn = await CalendarConnection.findOne({ workspaceId });
  if (!conn) return;
  try {
    const token = await calendarToken(conn);
    const client = calendarClient();
    if (opts.deleted) {
      if (opts.deleted.googleEventId) await client.deleteEvent(token, conn.calendarId, opts.deleted.googleEventId).catch(ignoreGone);
      return;
    }
    const a = await Appointment.findOne({ _id: appointmentId, workspaceId });
    if (!a) return;
    if (['cancelled', 'no_show'].includes(a.status)) {
      if (a.googleEventId) await client.deleteEvent(token, conn.calendarId, a.googleEventId).catch(ignoreGone);
      a.set({ googleEventId: null, googleStartAt: null, googleEndAt: null, calendarError: null });
      await a.save();
      return;
    }
    const ws = await Workspace.findById(workspaceId).select('timezone').lean();
    const event = await eventFor(a, conn, ws?.timezone ?? 'Asia/Kolkata');
    if (a.googleEventId) {
      try {
        await client.updateEvent(token, conn.calendarId, a.googleEventId, event);
      } catch (err) {
        // Deleted in Google (or the calendar was switched): create it again.
        if (!(err instanceof SheetAccessError && err.code === 'NOT_FOUND')) throw err;
        a.googleEventId = await client.createEvent(token, conn.calendarId, event);
      }
    } else a.googleEventId = await client.createEvent(token, conn.calendarId, event);
    a.set({ calendarError: null, googleStartAt: event.start, googleEndAt: event.end });
    await a.save();
    await CalendarConnection.updateOne({ _id: conn._id, workspaceId }, { lastError: null, lastSyncedAt: new Date() });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Google Calendar sync failed.';
    logger.warn({ err, appointmentId: String(appointmentId) }, 'Google Calendar sync failed');
    if (!opts.deleted) await Appointment.updateOne({ _id: appointmentId, workspaceId }, { calendarError: message });
    await CalendarConnection.updateOne({ _id: conn._id, workspaceId }, { lastError: message });
  }
}

const ignoreGone = (err: unknown) => {
  if (!(err instanceof SheetAccessError && err.code === 'NOT_FOUND')) throw err;
};

/** Fire-and-forget sync, for callers that must not wait on Google. */
export function syncAppointmentLater(workspaceId: Types.ObjectId, appointmentId: Types.ObjectId | string, opts?: { deleted?: { googleEventId: string | null } }) {
  void syncAppointment(workspaceId, appointmentId, opts).catch((err: unknown) => logger.error({ err }, 'Google Calendar sync crashed'));
}

const whenText = (d: Date, timeZone: string) =>
  d.toLocaleString('en-IN', { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/**
 * Optional WhatsApp reminder to the customer before an appointment: a plain
 * message inside the 24-hour window, otherwise the chosen approved template.
 */
export async function sendAppointmentReminders(now = new Date()): Promise<number> {
  const conns = await CalendarConnection.find({ 'whatsappReminder.enabled': true }).setOptions({ skipTenantScope: true });
  let sent = 0;
  for (const conn of conns) {
    const lead = (conn.whatsappReminder?.minutesBefore ?? 30) * 60_000;
    const due = await Appointment.find({
      workspaceId: conn.workspaceId,
      status: { $in: ['scheduled', 'confirmed'] },
      whatsappReminderAt: null,
      startAt: { $gt: now, $lte: new Date(now.getTime() + lead) },
    }).limit(200);
    if (!due.length) continue;
    const workspace = await Workspace.findById(conn.workspaceId);
    if (!workspace) continue;
    const template = conn.whatsappReminder?.templateId ? await MessageTemplate.findOne({ _id: conn.whatsappReminder.templateId, workspaceId: conn.workspaceId }) : null;
    for (const a of due) {
      // Claim it first so two workers never send the same reminder.
      const claimed = await Appointment.updateOne({ _id: a._id, workspaceId: conn.workspaceId, whatsappReminderAt: null }, { whatsappReminderAt: now });
      if (!claimed.modifiedCount) continue;
      const contact = await Contact.findOne({ _id: a.contactId, workspaceId: conn.workspaceId });
      if (!contact) continue;
      const name = contact.name || contact.profileName || 'there';
      const when = whenText(a.startAt, workspace.timezone);
      try {
        if (isInServiceWindow(contact)) {
          await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'text', text: `Hi ${name}, a reminder: your ${a.service} is on ${when}. See you soon!` }, `appt-reminder-${a.id}`, { source: 'chatbot' });
        } else if (template) {
          const values = [name, a.service, when];
          const need = sendRequirements(template.components as TemplateComponent[]).body;
          const bodyParams = Array.from({ length: need }, (_, i) => values[i] ?? when);
          await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'template', templateId: template.id as string, bodyParams }, `appt-reminder-${a.id}`, { source: 'chatbot' });
        } else continue;
        sent++;
      } catch (err) {
        logger.warn({ err, appointmentId: a.id }, 'Appointment WhatsApp reminder failed');
      }
    }
  }
  return sent;
}
