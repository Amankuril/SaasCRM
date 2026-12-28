import { SheetAccessError } from './googleSheets.js';

/**
 * Google Calendar API (v3), the few calls the app needs: list the account's
 * calendars and create, update or delete one event per appointment.
 */

export interface CalendarInfo {
  id: string;
  name: string;
  primary: boolean;
}

export interface CalendarEvent {
  summary: string;
  description: string;
  start: Date;
  end: Date;
  timeZone: string;
  /** Minutes before the start at which Google reminds the calendar owner. */
  reminderMinutes: number[];
  /** Customer to invite by email, if any. */
  inviteEmail?: string | null;
}

/** An event as Google returns it when changes are read. */
export interface CalendarChange {
  id: string;
  cancelled: boolean;
  /** Created by this app for an appointment. */
  ours: boolean;
  updated: Date | null;
  start: { at: Date } | { date: string } | null;
  end: { at: Date } | { date: string } | null;
  /** Shown as "Free", or declined by the owner: does not take time. */
  free: boolean;
}

export interface CalendarClient {
  calendars(accessToken: string): Promise<CalendarInfo[]>;
  createEvent(accessToken: string, calendarId: string, event: CalendarEvent): Promise<string>;
  updateEvent(accessToken: string, calendarId: string, eventId: string, event: CalendarEvent): Promise<void>;
  deleteEvent(accessToken: string, calendarId: string, eventId: string): Promise<void>;
  /** Changes since a sync token, or every event in the window. Throws NOT_FOUND when the token is too old. */
  changes(accessToken: string, calendarId: string, from: { syncToken: string } | { timeMin: Date; timeMax: Date }): Promise<{ items: CalendarChange[]; nextSyncToken: string | null }>;
}

const API = 'https://www.googleapis.com/calendar/v3';
const TIMEOUT_MS = 15_000;

async function call<T>(accessToken: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T | null> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => null);
  if (!res) throw new SheetAccessError('UNAVAILABLE', 'Google Calendar could not be reached. Try again in a minute.');
  if (res.status === 401) throw new SheetAccessError('GOOGLE_AUTH', 'Google access has expired. Reconnect Google Calendar.');
  if (res.status === 403) throw new SheetAccessError('NOT_SHARED', 'The connected Google account cannot write to this calendar. Choose another calendar or reconnect with calendar access.');
  if (res.status === 404 || res.status === 410) throw new SheetAccessError('NOT_FOUND', 'The calendar or event no longer exists.');
  if (!res.ok) throw new SheetAccessError('UNAVAILABLE', `Google Calendar answered ${res.status}. Try again in a minute.`);
  if (res.status === 204) return null;
  return (await res.json()) as T;
}

const body = (e: CalendarEvent) => ({
  summary: e.summary,
  description: e.description,
  start: { dateTime: e.start.toISOString(), timeZone: e.timeZone },
  end: { dateTime: e.end.toISOString(), timeZone: e.timeZone },
  extendedProperties: { private: { app: 'appointments' } },
  ...(e.inviteEmail ? { attendees: [{ email: e.inviteEmail }] } : {}),
  reminders: { useDefault: false, overrides: e.reminderMinutes.map((minutes) => ({ method: 'popup', minutes })) },
});

/** Google emails invited customers about new and changed events. */
const notify = (e: CalendarEvent) => (e.inviteEmail ? '?sendUpdates=all' : '');

const googleClient: CalendarClient = {
  async calendars(accessToken) {
    const data = await call<{ items?: { id: string; summary: string; summaryOverride?: string; primary?: boolean; accessRole: string }[] }>(accessToken, '/users/me/calendarList?minAccessRole=writer');
    return (data?.items ?? []).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary }));
  },
  async createEvent(accessToken, calendarId, event) {
    const data = await call<{ id: string }>(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events${notify(event)}`, { method: 'POST', body: body(event) });
    return data!.id;
  },
  async updateEvent(accessToken, calendarId, eventId, event) {
    await call(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${notify(event)}`, { method: 'PATCH', body: body(event) });
  },
  async deleteEvent(accessToken, calendarId, eventId) {
    await call(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: 'DELETE' });
  },
  async changes(accessToken, calendarId, from) {
    type Moment = { dateTime?: string; date?: string };
    type Item = { id: string; status?: string; updated?: string; start?: Moment; end?: Moment; transparency?: string; attendees?: { self?: boolean; responseStatus?: string }[]; extendedProperties?: { private?: Record<string, string> } };
    const moment = (m?: Moment) => (m?.dateTime ? { at: new Date(m.dateTime) } : m?.date ? { date: m.date } : null);
    const items: CalendarChange[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | null = null;
    do {
      const q = new URLSearchParams({ singleEvents: 'true', showDeleted: 'true', maxResults: '2500', ...('syncToken' in from ? { syncToken: from.syncToken } : { timeMin: from.timeMin.toISOString(), timeMax: from.timeMax.toISOString() }), ...(pageToken ? { pageToken } : {}) });
      const page = await call<{ items?: Item[]; nextPageToken?: string; nextSyncToken?: string }>(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
      for (const e of page?.items ?? []) {
        items.push({
          id: e.id,
          cancelled: e.status === 'cancelled',
          ours: e.extendedProperties?.private?.app === 'appointments',
          updated: e.updated ? new Date(e.updated) : null,
          start: moment(e.start),
          end: moment(e.end),
          free: e.transparency === 'transparent' || !!e.attendees?.some((a) => a.self && a.responseStatus === 'declined'),
        });
      }
      pageToken = page?.nextPageToken;
      nextSyncToken = page?.nextSyncToken ?? nextSyncToken;
    } while (pageToken);
    return { items, nextSyncToken };
  },
};

let client: CalendarClient = googleClient;
export const calendarClient = () => client;
/** Tests swap in a fake. */
export function setCalendarClient(c: CalendarClient | undefined) {
  client = c ?? googleClient;
}
