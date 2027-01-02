import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { localTime } from '../src/modules/appointments/slots.js';
import { FlowExecution } from '../src/modules/flows/flow.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider, inboundButtonPayload, inboundPayload, sign } from './fakeProvider.js';
import { api, createWorkspace, signup } from './helpers.js';

const PHONE_ID = '1112223334445';
const [A, B] = ['919811112222', '919822223333'] as const;
let fake: FakeProvider;
beforeEach(() => setWhatsAppProvider((fake = new FakeProvider())));
afterEach(() => setWhatsAppProvider(undefined));

let seq = 0;
async function post(payload: unknown) {
  const body = JSON.stringify(payload);
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
}
const say = (text: string, from: string = A) => post(inboundPayload(PHONE_ID, { id: `wamid.bk.${++seq}`, from, text }));
const tap = (buttonId: string, from: string = A) => post(inboundButtonPayload(PHONE_ID, { id: `wamid.bt.${++seq}`, from, buttonId, title: 'x' }));
interface Sent { type: string; text: string; url?: string; rows?: { id: string; title: string }[]; buttons?: { id: string; title: string }[] }
const last = () => fake.sent.at(-1)!.message as unknown as Sent & { body?: string };
const words = () => JSON.stringify(last());

async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}`;
  await api().put(`${base}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  await api().put(`${base}/clinic/settings`).set(as).send({ bookingEnabled: true, hours: { days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '18:00', breakStart: '', breakEnd: '' }, slotMinutes: 30, noticeMinutes: 1440 }).expect(200);
  const doc = (await api().post(`${base}/clinic/doctors`).set(as).send({ name: 'Asha' }).expect(201)).body.id as string;
  const svc = (await api().post(`${base}/clinic/services`).set(as).send({ name: 'Haircut', durationMinutes: 30, doctorIds: [doc] }).expect(201)).body.id as string;
  const trigger = (keyword: string, operation: string) => api().post(`${base}/auto-replies`).set(as).send({ name: keyword, keywords: [keyword], match: 'equals', active: true, action: { type: 'appointment', config: { operation } } }).expect(201);
  const appts = () => Appointment.find({ workspaceId: ws.id }).sort({ createdAt: 1 });
  return { ws, as, base, doc, svc, trigger, appts };
}

describe('booking from WhatsApp keywords', () => {
  it('books, moves and cancels, and never gives one time to two customers', async () => {
    const ctx = await setup();
    await ctx.trigger('book', 'book');
    await ctx.trigger('move', 'reschedule');
    await ctx.trigger('stop visit', 'cancel');

    await say('book');
    expect(last().type).toBe('list');
    const day = last().rows![1]!.id;
    await tap(day);
    const times = last().rows!;
    // 16 half-hours do not fit one WhatsApp list.
    expect(times).toHaveLength(10);
    expect(times[9]!.title).toBe('More times');
    await tap(times[9]!.id);
    expect(last().rows).toHaveLength(7);

    // Both customers hold the same list and tap the same time at once.
    await say('book', B);
    await tap(times[0]!.id);
    // A summary first; nothing is booked until the customer accepts it.
    expect(last().type).toBe('buttons');
    expect(last().body).toContain('Service: Haircut');
    expect(last().buttons!.map((b) => b.title)).toEqual(['Book it', 'Other time', 'Start over']);
    expect(await ctx.appts()).toHaveLength(0);
    const accept = last().buttons![0]!.id;
    await Promise.all([tap(accept), tap(accept, B)]);
    const [first, ...rest] = await ctx.appts();
    expect(rest).toHaveLength(0);
    expect(first).toMatchObject({ service: 'Haircut', source: 'whatsapp', status: 'scheduled' });
    expect(String(first!.doctorId)).toBe(ctx.doc);
    const all = fake.sent.map((s) => JSON.stringify(s.message));
    expect(all.some((m) => m.includes('no longer free'))).toBe(true);
    // The confirmation has buttons to move or cancel, and the link to the booking.
    expect(all.some((m) => m.includes(`bk:reschedule:${first!.id as string}`) && m.includes(`bk:cancel:${first!.id as string}`) && m.includes(`/my/${first!.id as string}.`))).toBe(true);

    const winner = (await import('../src/modules/contacts/contact.model.js')).Contact;
    const from = (await winner.findOne({ _id: first!.contactId, workspaceId: ctx.ws.id }))!.phoneE164.slice(1);
    const other = from === A ? B : A;
    await say('move', other);
    expect(words()).toContain('no upcoming appointment');

    await say('move', from);
    await tap(last().rows![1]!.id, from);
    const before = first!.startAt;
    await tap(last().rows![2]!.id, from);
    const moved = (await ctx.appts())[0]!;
    expect(moved.startAt).not.toEqual(before);
    expect(moved.rescheduledFrom).toEqual(before);

    // Someone else's id does nothing.
    await tap(`bk:cancel:${moved.id as string}:::yes`, other);
    expect((await ctx.appts())[0]!.status).toBe('scheduled');

    await say('stop visit', from);
    const [yes, no] = last().buttons!;
    await tap(no!.id, from);
    expect((await ctx.appts())[0]!.status).toBe('scheduled');
    await tap(yes!.id, from);
    expect((await ctx.appts())[0]!.status).toBe('cancelled');
  });
});

describe('booking in a flow with the booking setup', () => {
  const node = (id: string, type: string, data: object = {}) => ({ id, type, position: { x: 0, y: 0 }, data });
  const edge = (source: string, target: string, sourceHandle = 'next') => ({ id: `${source}-${sourceHandle}`, source, target, sourceHandle });

  it('books and continues, and takes the "none" path when there is nothing to cancel', async () => {
    const ctx = await setup();
    const make = async (keyword: string, operation: string, done: string) => {
      const flow = (await api().post(`${ctx.base}/flows`).set(ctx.as).send({ name: keyword }).expect(201)).body.flow;
      const draftGraph = {
        nodes: [node('t', 'trigger', { event: 'keyword', keywords: [keyword], match: 'exact' }), node('b', 'book_appointment', { mode: 'setup', operation, serviceId: operation === 'book' ? ctx.svc : null, timeoutMinutes: 60 }), node('ok', 'send_text', { text: 'Done {{vars.appointment_service}}' }), node('no', 'send_text', { text: 'Nothing found' })],
        edges: [edge('t', 'b'), edge('b', 'ok', done), edge('b', 'no', 'none')],
      };
      await api().patch(`${ctx.base}/flows/${flow.id}`).set(ctx.as).send({ draftGraph }).expect(200);
      const res = await api().post(`${ctx.base}/flows/${flow.id}/publish`).set(ctx.as).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    await make('fbook', 'book', 'booked');
    await make('fcancel', 'cancel', 'cancelled');

    await say('fcancel');
    expect(words()).toContain('Nothing found');
    await say('fbook');
    await tap(last().rows![0]!.id);
    await tap(last().rows![0]!.id);
    await tap(last().buttons![0]!.id);
    expect(words()).toContain('Done Haircut');
    expect((await ctx.appts())[0]).toMatchObject({ source: 'flow', status: 'scheduled' });
    await say('fcancel');
    await tap(last().buttons![0]!.id);
    expect((await ctx.appts())[0]!.status).toBe('cancelled');
    expect(words()).toContain('Done Haircut');
    expect(await FlowExecution.countDocuments({ workspaceId: ctx.ws.id, status: 'completed' })).toBe(3);
  });
});

describe('booking by the team', () => {
  it('warns when the staff member is busy, allows it on request, and messages the customer when turned on', async () => {
    const ctx = await setup();
    await api().put(`${ctx.base}/clinic/settings`).set(ctx.as).send({ confirmation: { enabled: true, templateId: null } }).expect(200);
    await say('hello');
    const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const at = (t: string) => localTime(date, t, 'Asia/Kolkata').toISOString();
    const book = (phone: string, startAt: string, extra: object = {}) => api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: `+${phone}`, service: 'Haircut', serviceId: ctx.svc, doctorId: ctx.doc, startAt, durationMinutes: 30, ...extra });
    const one = (await book(A, at('10:00')).expect(201)).body.appointment;
    expect(words()).toContain('Your appointment is booked');
    expect((await book(B, at('10:15')).expect(409)).body.error.code).toBe('STAFF_BUSY');
    await book(B, at('10:15'), { allowOverlap: true }).expect(201);
    const two = (await book(B, at('12:00')).expect(201)).body.appointment;
    await api().patch(`${ctx.base}/appointments/${two.id}`).set(ctx.as).send({ startAt: at('10:00') }).expect(409);
    await api().patch(`${ctx.base}/appointments/${one.id}`).set(ctx.as).send({ notes: 'Window seat' }).expect(200);
    await api().patch(`${ctx.base}/appointments/${one.id}`).set(ctx.as).send({ status: 'cancelled' }).expect(200);
    expect(words()).toContain('is cancelled');
  });
});
