import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { Appointment, type AppointmentDoc } from '../appointments/appointment.model.js';
import { notifyCustomer } from '../appointments/booking.service.js';
import { recordChange } from '../appointments/booking.service.js';
import { onAppointmentChanged } from '../appointments/clinic.service.js';
import { localTime } from '../appointments/slots.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { CalendarBusy, CalendarConnection, type CalendarConnectionDoc } from './calendar.model.js';
import { calendarToken, syncAppointment } from './calendar.service.js';
import { calendarClient, type CalendarChange } from './googleCalendar.js';
import { SheetAccessError } from './googleSheets.js';

const DAY = 86_400_000;
const FULL_EVERY = 7 * DAY;
/** Longer than the furthest day customers can book (180) plus the time between full reads. */
const WINDOW_DAYS = 190;
const RETRY_MS = 15 * 60_000;
const OPEN = ['requested', 'scheduled', 'confirmed'];

const instant = (m: CalendarChange['start'], tz: string) => (!m ? null : 'at' in m ? m.at : localTime(m.date, '00:00', tz));

/** An event we made was moved or deleted in Google: do the same to the appointment. */
async function applyToAppointment(ws: WorkspaceDoc, a: AppointmentDoc, e: CalendarChange): Promise<void> {
  if (!OPEN.includes(a.status)) return;
  const previous = a.status;
  if (e.cancelled) {
    if (a.startAt.getTime() < Date.now()) return; // tidying up old events is not a cancellation
    a.set({ status: 'cancelled', statusChangedAt: new Date(), googleEventId: null, googleStartAt: null, googleEndAt: null });
    recordChange(a, 'cancelled', 'Google Calendar');
    await a.save();
    await onAppointmentChanged(ws._id, a, previous, 'Google Calendar');
    await notifyCustomer(ws, a, 'cancelled');
  } else {
    const start = instant(e.start, ws.timezone);
    const end = instant(e.end, ws.timezone);
    if (!start || !end) return;
    const known = a.googleStartAt ?? a.startAt;
    const knownEnd = a.googleEndAt ?? new Date(known.getTime() + a.durationMinutes * 60_000);
    if (start.getTime() === known.getTime() && end.getTime() === knownEnd.getTime()) return; // our own write, or only the text changed
    if (a.startAt.getTime() !== known.getTime()) {
      await syncAppointment(ws._id, a._id); // moved here too and not sent yet: this app wins
      return;
    }
    const moved = start.getTime() !== a.startAt.getTime();
    a.set({ googleStartAt: start, googleEndAt: end, durationMinutes: Math.min(24 * 60, Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000))) });
    if (moved) {
      const from = a.startAt;
      a.set({ rescheduledFrom: from, startAt: start, reminder24At: null, reminder2At: null, remindedAt: null, whatsappReminderAt: null, reply: null });
      recordChange(a, 'rescheduled', 'Google Calendar', from);
    }
    await a.save();
    if (moved) await notifyCustomer(ws, a, 'rescheduled');
  }
  publish(String(ws._id), { type: 'appointments.changed' });
}

/** Reads what changed in Google since last time: appointments follow, and other events block booking times. */
export async function pullCalendar(conn: CalendarConnectionDoc): Promise<void> {
  const workspaceId = conn.workspaceId as unknown as Types.ObjectId;
  const ws = await Workspace.findById(workspaceId);
  if (!ws) return;
  const started = new Date();
  const key = { _id: conn._id, workspaceId };
  try {
    const token = await calendarToken(conn);
    const client = calendarClient();
    let full = !conn.syncToken || !conn.fullPullAt || started.getTime() - conn.fullPullAt.getTime() > FULL_EVERY;
    const readAll = () => client.changes(token, conn.calendarId, { timeMin: new Date(started.getTime() - DAY), timeMax: new Date(started.getTime() + WINDOW_DAYS * DAY) });
    let result;
    if (full) result = await readAll();
    else {
      try {
        result = await client.changes(token, conn.calendarId, { syncToken: conn.syncToken! });
      } catch (err) {
        if (!(err instanceof SheetAccessError && err.code === 'NOT_FOUND')) throw err;
        full = true;
        result = await readAll();
      }
    }

    const mine = new Map((await Appointment.find({ workspaceId, googleEventId: { $in: result.items.map((e) => e.id) } })).map((a) => [a.googleEventId!, a]));
    const taken: string[] = [];
    for (const e of result.items) {
      const appt = mine.get(e.id);
      if (appt) {
        // A first or complete read also lists old edits: only follow the ones made since the last read.
        const isNew = !full || (conn.lastPulledAt && e.updated && e.updated > conn.lastPulledAt);
        if (isNew) await applyToAppointment(ws, appt, e);
        continue;
      }
      const from = instant(e.start, ws.timezone);
      const to = instant(e.end, ws.timezone);
      if (e.cancelled || e.ours || e.free || !from || !to || to <= from) {
        if (!full) await CalendarBusy.deleteOne({ workspaceId, eventId: e.id });
        continue;
      }
      taken.push(e.id);
      await CalendarBusy.updateOne({ workspaceId, eventId: e.id }, { $set: { from, to } }, { upsert: true });
    }
    if (full) await CalendarBusy.deleteMany({ workspaceId, eventId: { $nin: taken } });
    await CalendarConnection.updateOne({ ...key, calendarId: conn.calendarId }, { $set: { syncToken: result.nextSyncToken, lastPulledAt: started, lastError: null, ...(full ? { fullPullAt: started } : {}) } });
  } catch (err) {
    logger.warn({ err, workspaceId: String(workspaceId) }, 'Reading Google Calendar changes failed');
    await CalendarConnection.updateOne(key, { $set: { lastError: err instanceof Error ? err.message : 'Google Calendar could not be read.' } });
  }
}

export async function pullAllCalendars(now = new Date()): Promise<void> {
  const conns = await CalendarConnection.find({}).setOptions({ skipTenantScope: true });
  for (const conn of conns) {
    if (conn.lastError && now.getTime() - conn.updatedAt.getTime() < RETRY_MS) continue;
    await pullCalendar(conn);
  }
}
