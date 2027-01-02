import { Types } from 'mongoose';
import { Workspace } from '../workspaces/workspace.model.js';
import { CalendarBusy, CalendarConnection } from '../integrations/calendar.model.js';
import { Appointment } from './appointment.model.js';
import { BlockedSlot, BookingSettings, ClinicService, Doctor, type BookingSettingsDoc, type Hours } from './clinic.model.js';

const MIN = 60_000;
export const BUSY = ['requested', 'scheduled', 'confirmed', 'checked_in', 'completed'];

/** Minutes east of UTC for a timezone at a moment (e.g. 330 for Asia/Kolkata). */
export function tzOffsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - at.getTime()) / MIN);
}

/** The UTC instant of a clinic-local date (YYYY-MM-DD) and time (HH:MM). */
export function localTime(date: string, hhmm: string, tz: string): Date {
  const naive = new Date(`${date}T${hhmm}:00Z`);
  return new Date(naive.getTime() - tzOffsetMinutes(tz, naive) * MIN);
}

const toMin = (s: string | null | undefined) => {
  if (!s || !/^\d{1,2}:\d{2}$/.test(s)) return null;
  const [h = 0, m = 0] = s.split(':').map(Number);
  return h * 60 + m;
};

export async function bookingSettings(workspaceId: Types.ObjectId): Promise<BookingSettingsDoc> {
  const found = await BookingSettings.findOne({ workspaceId });
  if (found) return found;
  // "Clinic" is the clinics' word for a visit, and counts as won. Someone who came to a demo is not admitted yet.
  const education = await Workspace.exists({ _id: workspaceId, panel: 'education' });
  try {
    return await BookingSettings.create({ workspaceId, ...(education ? { statusMap: { completed: 'Interested' } } : {}) });
  } catch {
    return (await BookingSettings.findOne({ workspaceId }))!;
  }
}

export interface Slot {
  startAt: string;
  doctorIds: string[];
}

/**
 * Free start times on one clinic-local day for a service: inside the doctor's (or the
 * clinic's) hours, outside the break, after the notice period, not blocked, and not
 * overlapping that doctor's other appointments. With no doctors set up, up to
 * `parallel` patients can share a time.
 */
export async function freeSlots(workspaceId: Types.ObjectId, tz: string, input: { date: string; serviceId?: string | null; doctorId?: string | null; durationMinutes?: number; ignoreAppointmentId?: Types.ObjectId }, now = new Date()): Promise<Slot[]> {
  const settings = await bookingSettings(workspaceId);
  const service = input.serviceId ? await ClinicService.findOne({ _id: input.serviceId, workspaceId, active: true }).lean() : null;
  const duration = service?.durationMinutes ?? input.durationMinutes ?? 30;
  let doctors = await Doctor.find({ workspaceId, active: true }).lean();
  if (service?.doctorIds?.length) doctors = doctors.filter((d) => service.doctorIds.some((id) => String(id) === String(d._id)));
  if (input.doctorId) doctors = doctors.filter((d) => String(d._id) === input.doctorId);
  const anyDoctors = (await Doctor.countDocuments({ workspaceId, active: true })) > 0;
  if (anyDoctors && !doctors.length) return [];

  const dayStart = localTime(input.date, '00:00', tz);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * MIN);
  const weekday = new Date(`${input.date}T12:00:00Z`).getUTCDay();
  const earliest = new Date(now.getTime() + (settings.noticeMinutes ?? 0) * MIN);
  if (dayStart.getTime() > now.getTime() + (settings.maxDaysAhead ?? 30) * 24 * 60 * MIN) return [];

  const googleBlocks = await CalendarConnection.exists({ workspaceId, blockBusy: true });
  const [appts, clinicBlocks, busy] = await Promise.all([
    Appointment.find({ workspaceId, ...(input.ignoreAppointmentId ? { _id: { $ne: input.ignoreAppointmentId } } : {}), status: { $in: BUSY }, startAt: { $lt: dayEnd, $gte: new Date(dayStart.getTime() - 12 * 60 * MIN) } }).select('startAt durationMinutes doctorId').lean(),
    BlockedSlot.find({ workspaceId, from: { $lt: dayEnd }, to: { $gt: dayStart } }).lean(),
    googleBlocks ? CalendarBusy.find({ workspaceId, from: { $lt: dayEnd }, to: { $gt: dayStart } }).lean() : [],
  ]);
  // The owner's other Google Calendar events close the whole business, like a holiday.
  const blocks: { doctorId?: Types.ObjectId | null; from: Date; to: Date }[] = [...clinicBlocks, ...busy.map((b) => ({ from: b.from, to: b.to }))];
  const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) => aStart < bEnd && bStart < aEnd;

  const columns: { id: string | null; hours: Hours }[] = anyDoctors ? doctors.map((d) => ({ id: String(d._id), hours: (d.hours as Hours | null) ?? settings.hours })) : [{ id: null, hours: settings.hours }];
  const step = settings.slotMinutes ?? 15;
  const result = new Map<number, string[]>();
  for (const col of columns) {
    const h = col.hours;
    if (!h?.days?.includes(weekday)) continue;
    const open = toMin(h.start);
    const close = toMin(h.end);
    if (open == null || close == null) continue;
    const bs = toMin(h.breakStart);
    const be = toMin(h.breakEnd);
    for (let m = open; m + duration <= close; m += step) {
      if (bs != null && be != null && m < be && bs < m + duration) continue;
      const start = dayStart.getTime() + m * MIN;
      // Day-light saving safety: recompute from the local clock.
      const startAt = localTime(input.date, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, tz).getTime() || start;
      const endAt = startAt + duration * MIN;
      if (startAt < earliest.getTime()) continue;
      if (blocks.some((b) => (b.doctorId == null || String(b.doctorId) === col.id) && overlaps(startAt, endAt, b.from.getTime(), b.to.getTime()))) continue;
      const clashing = appts.filter((a) => overlaps(startAt, endAt, a.startAt.getTime(), a.startAt.getTime() + (a.durationMinutes ?? 30) * MIN));
      if (col.id) {
        if (clashing.some((a) => String(a.doctorId) === col.id)) continue;
      } else if (clashing.length >= (settings.parallel ?? 1)) continue;
      const list = result.get(startAt) ?? [];
      if (col.id) list.push(col.id);
      result.set(startAt, list);
    }
  }
  return [...result.entries()].sort((a, b) => a[0] - b[0]).map(([t, ids]) => ({ startAt: new Date(t).toISOString(), doctorIds: ids }));
}
