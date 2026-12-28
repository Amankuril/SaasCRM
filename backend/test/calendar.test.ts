import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '../src/lib/crypto.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { CalendarConnection } from '../src/modules/integrations/calendar.model.js';
import { sendAppointmentReminders, syncAppointment } from '../src/modules/integrations/calendar.service.js';
import { setCalendarClient, type CalendarChange, type CalendarClient, type CalendarEvent } from '../src/modules/integrations/googleCalendar.js';
import { pullCalendar } from '../src/modules/integrations/calendarPull.service.js';
import { SheetAccessError } from '../src/modules/integrations/googleSheets.js';
import { GoogleAccount } from '../src/modules/integrations/sheets.model.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

class FakeCalendar implements CalendarClient {
  events = new Map<string, CalendarEvent>();
  deleted: string[] = [];
  n = 0;
  incoming: CalendarChange[] = [];
  reads: object[] = [];
  expired = false;
  async changes(_t: string, _c: string, from: object) {
    this.reads.push(from);
    if (this.expired && 'syncToken' in from) throw new SheetAccessError('NOT_FOUND', 'gone');
    const items = this.incoming;
    this.incoming = [];
    return { items, nextSyncToken: `sync${this.reads.length}` };
  }
  async calendars() {
    return [{ id: 'primary-id', name: 'Clinic', primary: true }];
  }
  async createEvent(_t: string, _c: string, e: CalendarEvent) {
    const id = `ev${++this.n}`;
    this.events.set(id, e);
    return id;
  }
  async updateEvent(_t: string, _c: string, id: string, e: CalendarEvent) {
    this.events.set(id, e);
  }
  async deleteEvent(_t: string, _c: string, id: string) {
    this.deleted.push(id);
    this.events.delete(id);
  }
}

let fake: FakeProvider;
let calendar: FakeCalendar;
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
  calendar = new FakeCalendar();
  setCalendarClient(calendar);
  // Google's token endpoint: hand out an access token for the stored refresh token.
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    String(input).startsWith('https://oauth2.googleapis.com/token') ? new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }), { status: 200 }) : realFetch(input, init),
  );
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  setCalendarClient(undefined);
  vi.restoreAllMocks();
});

let phoneId = 820000000;
async function connected() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = auth(owner);
  await api().put(`/api/workspaces/${ws.id}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: String(phoneId++), accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  const account = await GoogleAccount.create({ workspaceId: ws.id, email: 'clinic@example.com', refreshTokenEnc: encryptSecret('1//refresh') });
  await CalendarConnection.create({ workspaceId: ws.id, googleAccountId: account._id, calendarId: 'primary', calendarName: 'clinic@example.com' });
  return { ws, as, base: `/api/workspaces/${ws.id}` };
}

async function waitFor(check: () => Promise<boolean>) {
  for (let i = 0; i < 50 && !(await check()); i++) await new Promise((r) => setTimeout(r, 20));
}

describe('google calendar', () => {
  it('creates, moves and removes the event as the appointment changes', async () => {
    const ctx = await connected();
    const startAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const booked = (await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919876500001', name: 'Priya', service: 'Consultation', startAt, durationMinutes: 45 }).expect(201)).body.appointment;
    await waitFor(async () => !!(await Appointment.findById(booked.id).setOptions({ skipTenantScope: true }))?.googleEventId);
    expect([...calendar.events.values()]).toEqual([expect.objectContaining({ summary: 'Consultation · Priya', reminderMinutes: [30, 10], timeZone: 'Asia/Kolkata' })]);
    const event = [...calendar.events.values()][0]!;
    expect(event.end.getTime() - event.start.getTime()).toBe(45 * 60_000);

    const later = new Date(Date.now() + 4 * 86_400_000);
    await api().patch(`${ctx.base}/appointments/${booked.id}`).set(ctx.as).send({ startAt: later.toISOString() }).expect(200);
    await waitFor(async () => calendar.events.get('ev1')?.start.getTime() === later.getTime());
    expect(calendar.events.get('ev1')!.start.getTime()).toBe(later.getTime());

    await api().patch(`${ctx.base}/appointments/${booked.id}`).set(ctx.as).send({ status: 'cancelled' }).expect(200);
    await waitFor(async () => calendar.deleted.length > 0);
    expect(calendar.deleted).toEqual(['ev1']);

    const state = (await api().get(`${ctx.base}/integrations/google-calendar`).set(ctx.as).expect(200)).body;
    expect(state.connection).toMatchObject({ email: 'clinic@example.com', reminderMinutes: [30, 10], lastError: null });
    expect((await api().get(`${ctx.base}/integrations/google-calendar/calendars`).set(ctx.as).expect(200)).body.calendars).toHaveLength(1);
    await api().delete(`${ctx.base}/integrations/google-calendar`).set(ctx.as).expect(204);
    expect((await api().get(`${ctx.base}/integrations/google-calendar`).set(ctx.as).expect(200)).body.connection).toBeNull();
  });

  it('records a sync failure on the appointment instead of failing the booking', async () => {
    const ctx = await connected();
    calendar.createEvent = async () => {
      throw new (await import('../src/modules/integrations/googleSheets.js')).SheetAccessError('NOT_SHARED', 'The connected Google account cannot write to this calendar.');
    };
    const booked = (await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919876500002', service: 'Cleaning', startAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(201)).body.appointment;
    await syncAppointment((await Appointment.findById(booked.id).setOptions({ skipTenantScope: true }))!.workspaceId, booked.id);
    const list = (await api().get(`${ctx.base}/appointments`).set(ctx.as).expect(200)).body.appointments;
    expect(list[0].calendar).toEqual({ synced: false, error: 'The connected Google account cannot write to this calendar.' });
  });

  it('sends one WhatsApp reminder before the meeting, by template outside the 24h window', async () => {
    const ctx = await connected();
    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'meeting_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 't9', components: [{ type: 'BODY', text: 'Hi {{1}}, your {{2}} is on {{3}}.' }] });
    await api().patch(`${ctx.base}/integrations/google-calendar`).set(ctx.as).send({ whatsappReminder: { enabled: true, minutesBefore: 30, templateId: template.id } }).expect(200);
    await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919876500003', name: 'Asha', service: 'Check-up', startAt: new Date(Date.now() + 20 * 60_000).toISOString() }).expect(201);
    await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919876500004', name: 'Later', service: 'Check-up', startAt: new Date(Date.now() + 5 * 3_600_000).toISOString() }).expect(201);

    expect(await sendAppointmentReminders()).toBe(1);
    expect(await sendAppointmentReminders()).toBe(0);
    await waitFor(async () => fake.sent.length > 0);
    expect(fake.sent[0]!.message).toMatchObject({ type: 'template', template: { name: 'meeting_reminder', bodyParams: ['Asha', 'Check-up', expect.any(String)] } });
  });
});

describe('changes made in Google Calendar', () => {
  const change = (id: string, start: Date | null, minutes = 30, extra: Partial<CalendarChange> = {}): CalendarChange => ({ id, cancelled: !start, ours: false, updated: new Date(), start: start && { at: start }, end: start && { at: new Date(start.getTime() + minutes * 60_000) }, free: false, ...extra });
  const pull = async (wsId: string) => pullCalendar((await CalendarConnection.findOne({ workspaceId: wsId }))!);

  it('moves and cancels the appointment, and ignores its own writes', async () => {
    const ctx = await connected();
    await pull(ctx.ws.id); // first read only sets the starting point
    const startAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 3 * 86_400_000);
    const { id } = (await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919876500002', service: 'Consultation', startAt: startAt.toISOString(), durationMinutes: 30 }).expect(201)).body.appointment;
    const get = async () => (await Appointment.findOne({ _id: id, workspaceId: ctx.ws.id }))!;
    await waitFor(async () => !!(await get()).googleEventId);
    const eventId = (await get()).googleEventId!;

    calendar.incoming = [change(eventId, startAt, 30, { ours: true })];
    await pull(ctx.ws.id);
    expect(await get()).toMatchObject({ status: 'scheduled', rescheduledFrom: null });

    const later = new Date(startAt.getTime() + 2 * 3_600_000);
    calendar.incoming = [change(eventId, later, 60, { ours: true })];
    await pull(ctx.ws.id);
    expect((await get()).startAt).toEqual(later);
    expect(await get()).toMatchObject({ durationMinutes: 60, rescheduledFrom: startAt });

    calendar.incoming = [change(eventId, null)];
    await pull(ctx.ws.id);
    expect(await get()).toMatchObject({ status: 'cancelled', googleEventId: null });
  });

  it('blocks booking times taken by other events, and rereads everything when the token expires', async () => {
    const ctx = await connected();
    const slots = async (date: string) => {
      const { freeSlots } = await import('../src/modules/appointments/slots.js');
      return (await freeSlots((await CalendarConnection.findOne({ workspaceId: ctx.ws.id }))!.workspaceId as never, 'Asia/Kolkata', { date, serviceId: null, doctorId: null })).map((x) => x.startAt);
    };
    let d = new Date(Date.now() + 2 * 86_400_000);
    while (d.getUTCDay() === 0) d = new Date(d.getTime() + 86_400_000);
    const date = d.toISOString().slice(0, 10);
    const free = await slots(date);
    const first = new Date(free[0]!);
    calendar.incoming = [change('lunch', first, 15), change('fyi', new Date(free[1]!), 15, { free: true })];
    await pull(ctx.ws.id);
    const now = await slots(date);
    expect(now).not.toContain(free[0]);
    expect(now).toContain(free[1]);

    calendar.expired = true;
    await pull(ctx.ws.id); // full read: the event is gone
    expect(calendar.reads.at(-1)).toHaveProperty('timeMin');
    expect(await slots(date)).toEqual(free);
    expect((await CalendarConnection.findOne({ workspaceId: ctx.ws.id }))!.lastError).toBeNull();
  });
});
