import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { sendClinicReminders } from '../src/modules/appointments/clinic.service.js';
import { BookingSettings } from '../src/modules/appointments/clinic.model.js';
import { ReminderFlow, ReminderLog } from '../src/modules/appointments/reminderFlow.model.js';
import { localTime } from '../src/modules/appointments/slots.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider, inboundButtonPayload, inboundPayload, sign } from './fakeProvider.js';
import { api, createWorkspace, signup } from './helpers.js';

const PHONE_ID = '1112223334445';
const A = '919811112222';
const HOUR = 3_600_000;
let fake: FakeProvider;
beforeEach(() => setWhatsAppProvider((fake = new FakeProvider())));
afterEach(() => setWhatsAppProvider(undefined));

let seq = 0;
async function post(payload: unknown) {
  const body = JSON.stringify(payload);
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
}
const say = (text: string) => post(inboundPayload(PHONE_ID, { id: `wamid.rf.${++seq}`, from: A, text }));
const tap = (buttonId: string, title = 'x') => post(inboundButtonPayload(PHONE_ID, { id: `wamid.rt.${++seq}`, from: A, buttonId, title }));
const sent = () => fake.sent.map((s) => s.message as unknown as { type: string; body?: string; rows?: { id: string; title: string }[]; buttons?: { id: string; title: string }[] });
const last = () => sent().at(-1)!;

interface Step { key: string; kind: string; minutes: number; enabled: boolean; templateId: string | null; text: string }
async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}`;
  await api().put(`${base}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  await api().put(`${base}/clinic/settings`).set(as).send({ bookingEnabled: true, hours: { days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '18:00', breakStart: '', breakEnd: '' }, slotMinutes: 30, noticeMinutes: 0 }).expect(200);
  const svc = (await api().post(`${base}/clinic/services`).set(as).send({ name: 'Haircut', durationMinutes: 30 }).expect(201)).body.id as string;
  const flow = async () => (await api().get(`${base}/reminder-flow`).set(as).expect(200)).body.flow as { active: boolean; steps: Step[] };
  const save = async (change: (s: Step) => Partial<Step> = () => ({}), active = true) => api().put(`${base}/reminder-flow`).set(as).send({ active, steps: (await flow()).steps.map((s) => ({ ...s, ...change(s) })) });
  const book = async (startAt: Date, extra: object = {}) => (await api().post(`${base}/appointments`).set(as).send({ phone: `+${A}`, name: 'Asha', service: 'Haircut', serviceId: svc, startAt: startAt.toISOString(), ...extra }).expect(201)).body.appointment as { id: string };
  const log = async () => (await api().get(`${base}/reminder-flow/log`).set(as).expect(200)).body.items as { kind: string; minutes: number; status: string; reason: string }[];
  return { ws, as, base, svc, flow, save, book, log };
}

describe('reminder flow', () => {
  it('starts ready but off, and takes over older reminder settings', async () => {
    const ctx = await setup();
    const flow = await ctx.flow();
    expect(flow.active).toBe(false);
    expect(flow.steps.map((s) => [s.kind, s.minutes])).toEqual([['booked', 0], ['before', 1440], ['before', 120], ['rescheduled', 0], ['cancelled', 0]]);
    await say('hi');
    await ctx.book(new Date(Date.now() + 3 * HOUR));
    const due = new Date(Date.now() + 1.5 * HOUR);
    expect(await sendClinicReminders(due)).toBe(0);
    expect(fake.sent).toHaveLength(0);

    // A workspace from before the flow existed: only what was on stays on.
    await ReminderFlow.deleteOne({ workspaceId: ctx.ws.id });
    await BookingSettings.updateOne({ workspaceId: ctx.ws.id }, { $set: { reminder2h: { enabled: true, templateId: null } } });
    expect(await sendClinicReminders(due)).toBe(1);
    const taken = await ctx.flow();
    expect(taken.active).toBe(true);
    expect(taken.steps.filter((s) => s.enabled).map((s) => s.key)).toEqual(['hours']);
  });

  it('confirms, reminds once per time, follows a move and stops after a cancellation', async () => {
    const ctx = await setup();
    await say('hi');
    expect((await ctx.save((s) => (s.key === 'hours' ? { minutes: 180, text: 'See you soon {{name}}: {{service}}' } : {}))).status).toBe(200);
    const start = Date.now() + 30 * HOUR;
    const appt = await ctx.book(new Date(start));
    expect(last().body).toContain('is booked');

    const at = (hoursBefore: number, from = start) => new Date(from - hoursBefore * HOUR + 60_000);
    expect(await sendClinicReminders(at(26))).toBe(0);
    expect(await sendClinicReminders(at(24))).toBe(1);
    expect(await sendClinicReminders(at(24))).toBe(0);
    expect(last().buttons!.map((b) => b.title)).toEqual(['Confirm', 'Reschedule', 'Cancel']);

    // Moved: the message for a move, and both reminders again at the new time.
    const moved = start + 48 * HOUR;
    await api().patch(`${ctx.base}/appointments/${appt.id}`).set(ctx.as).send({ startAt: new Date(moved).toISOString() }).expect(200);
    expect(last().body).toContain('is moved');
    expect(await sendClinicReminders(at(3))).toBe(0);
    expect(await sendClinicReminders(at(24, moved))).toBe(1);
    expect(await sendClinicReminders(at(3, moved))).toBe(1);
    expect(last().body).toBe('See you soon Asha: Haircut');

    // The button names its own appointment.
    await tap(last().buttons![0]!.id, 'Confirm');
    expect((await Appointment.findOne({ _id: appt.id, workspaceId: ctx.ws.id }))!.status).toBe('confirmed');

    const second = await ctx.book(new Date(start + HOUR));
    await api().patch(`${ctx.base}/appointments/${second.id}`).set(ctx.as).send({ status: 'cancelled' }).expect(200);
    expect(JSON.stringify(last())).toContain('is cancelled');
    expect(await sendClinicReminders(at(24, start + HOUR))).toBe(0);
    expect((await ctx.log()).map((l) => l.kind)).toEqual(['cancelled', 'booked', 'before', 'before', 'rescheduled', 'before', 'booked']);
  });

  it('says in the log why a message did not go out, and keeps choices made for one appointment', async () => {
    const ctx = await setup();
    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'visit_soon', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 'v1', components: [{ type: 'BODY', text: 'Hi {{1}}, your {{2}} is on {{3}}.' }] });
    await ctx.save();
    // Never wrote in: text is not allowed, and there is no template yet.
    const start = Date.now() + 30 * HOUR;
    await ctx.book(new Date(start), { reminders: [{ key: 'hours', templateId: template.id }] });
    expect(fake.sent).toHaveLength(0);
    expect((await ctx.log())[0]).toMatchObject({ kind: 'booked', status: 'skipped', reason: expect.stringContaining('no template') });
    // Only the 2-hour reminder was chosen, with its own template.
    expect(await sendClinicReminders(new Date(start - 24 * HOUR))).toBe(0);
    expect(await sendClinicReminders(new Date(start - 2 * HOUR))).toBe(1);
    expect(last().type).toBe('template');
    expect((await ctx.log())[0]).toMatchObject({ minutes: 120 });
    expect(await ReminderLog.countDocuments({ workspaceId: ctx.ws.id })).toBe(2);
  });

  it('rejects two reminders at the same time and a missing step', async () => {
    const ctx = await setup();
    expect((await ctx.save((s) => (s.kind === 'before' ? { minutes: 60 } : {}))).status).toBe(400);
    const { steps } = await ctx.flow();
    await api().put(`${ctx.base}/reminder-flow`).set(ctx.as).send({ active: true, steps: steps.filter((s) => s.kind !== 'cancelled') }).expect(400);
  });

  it('asks for the reminder in the WhatsApp booking and shows the summary', async () => {
    const ctx = await setup();
    await ctx.save();
    await api().post(`${ctx.base}/auto-replies`).set(ctx.as).send({ name: 'book', keywords: ['book'], match: 'equals', active: true, action: { type: 'appointment', config: { operation: 'book' } } }).expect(201);
    await say('book');
    await tap(last().rows![1]!.id);
    await tap(last().rows![0]!.id);
    expect(last().rows!.map((r) => r.title)).toEqual(['All reminders', '1 day before', '2 hours before', 'Skip reminders']);
    await tap(last().rows![2]!.id);
    expect(last().body).toContain('Reminder: 2 hours before');
    // Back to the times, then accept.
    const accept = last().buttons![0]!.id;
    await tap(last().buttons![1]!.id);
    expect(last().type).toBe('list');
    await tap(accept);
    const appt = (await Appointment.findOne({ workspaceId: ctx.ws.id }))!;
    expect(appt.reminders!.map((r) => r.key)).toEqual(['hours']);

    // The public page offers the same reminders.
    const pub = (await api().get(`/api/public/book/${ctx.ws.id}`).expect(200)).body;
    expect(pub.reminders).toEqual([{ key: 'day', minutes: 1440 }, { key: 'hours', minutes: 120 }]);
  });

  it('does not book two people at one time when there is no staff', async () => {
    const ctx = await setup();
    const date = new Date(Date.now() + 3 * 24 * HOUR).toISOString().slice(0, 10);
    const startAt = localTime(date, '11:00', 'Asia/Kolkata');
    await ctx.book(startAt);
    const res = await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: '+919822223333', service: 'Haircut', startAt: startAt.toISOString() });
    expect(res.status).toBe(409);
    await ctx.book(startAt, { allowOverlap: true });
  });
});
