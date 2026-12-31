import { addDays, localDate, zonedToUtc } from '../reminders/schedule.js';

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** Minutes since midnight in a timezone. */
export function localMinutes(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}

export interface Quiet {
  start: string;
  end: string;
}
/** 20:00 to 09:00 runs over midnight; the same time twice means there are no quiet hours. */
export function isQuiet(at: Date, timeZone: string, quiet: Quiet): boolean {
  const [now, start, end] = [localMinutes(at, timeZone), minutes(quiet.start), minutes(quiet.end)];
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** `at`, or the end of the quiet hours it falls in. */
export function afterQuiet(at: Date, timeZone: string, quiet: Quiet): Date {
  if (!isQuiet(at, timeZone, quiet)) return at;
  const day = localDate(at, timeZone);
  const today = zonedToUtc(day, quiet.end, timeZone);
  return today > at ? today : zonedToUtc(addDays(day, 1), quiet.end, timeZone);
}
