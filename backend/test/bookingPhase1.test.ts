import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { BookingCode } from '../src/modules/appointments/bookingAccess.service.js';
import { bookingLinkPaid } from '../src/modules/appointments/bookingPayment.service.js';
import { sendClinicReminders } from '../src/modules/appointments/clinic.service.js';
import { Doctor } from '../src/modules/appointments/clinic.model.js';
import { ReminderLog } from '../src/modules/appointments/reminderFlow.model.js';
import { localTime } from '../src/modules/appointments/slots.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Batch, Course, Enquiry, Enrolment, Student } from '../src/modules/education/education.model.js';
import { noticesFor } from '../src/modules/workspaces/notifications.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider, failWith, inboundButtonPayload, inboundPayload, sign } from './fakeProvider.js';
import { addMember, api, signup } from './helpers.js';

/** The booking cases of the developer document (Part B), and what the phase adds around them. */
const A = '919811112222';
const HOUR = 3_600_000;
const TZ = 'Asia/Kolkata';
let fake: FakeProvider;
beforeEach(() => setWhatsAppProvider((fake = new FakeProvider())));
afterEach(() => setWhatsAppProvider(undefined));

let seq = 0;
let phoneIds = 760000000;
type Sent = { type: string; body?: string; text?: string; rows?: { id: string; title: string }[]; buttons?: { id: string; title: string }[] };
const last = () => fake.sent.at(-1)!.message as unknown as Sent;
const words = () => JSON.stringify(last());

/** Three days ahead: nothing is in the past, and both reminders are still to come. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + 3 * 24 * HOUR));
const at = (time: string, day = DAY) => localTime(day, time, TZ).toISOString();

async function setup(panel: 'general' | 'education' | 'clinic' = 'education', settings: object = {}) {
  const owner = await signup();
  const as = { Authorization: `Bearer ${owner.token}` };
  const ws = (await api().post('/api/workspaces').set(as).send({ name: 'Bright Classes', timezone: TZ, country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace as { id: string };
  const base = `/api/workspaces/${ws.id}`;
  const phoneId = String(phoneIds++);
  await api().put(`${base}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: phoneId, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  await api().put(`${base}/clinic/settings`).set(as).send({ bookingEnabled: true, hours: { days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '18:00', breakStart: '13:00', breakEnd: '14:00' }, slotMinutes: 15, noticeMinutes: 0, ...settings }).expect(200);
  const flow = (await api().get(`${base}/reminder-flow`).set(as).expect(200)).body.flow;
  await api().put(`${base}/reminder-flow`).set(as).send({ active: true, steps: flow.steps }).expect(200);
  const staff = async (name: string) => (await api().post(`${base}/clinic/doctors`).set(as).send({ name }).expect(201)).body.id as string;
  const service = async (name: string, durationMinutes: number, extra: object = {}) => (await api().post(`${base}/clinic/services`).set(as).send({ name, durationMinutes, ...extra }).expect(201)).body.id as string;
  const post = async (payload: unknown) => {
    const body = JSON.stringify(payload);
    await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
  };
  const say = (text: string, from = A) => post(inboundPayload(phoneId, { id: `wamid.p1.${++seq}`, from, text, name: 'Asha' }));
  const tap = (buttonId: string, title = 'x', from = A) => post(inboundButtonPayload(phoneId, { id: `wamid.p1t.${++seq}`, from, buttonId, title }));
  const pub = `/api/public/book/${ws.id}`;
  const slots = async (serviceId: string, doctorId?: string, day = DAY) => ((await api().get(`${pub}/slots?date=${day}&serviceId=${serviceId}${doctorId ? `&doctorId=${doctorId}` : ''}`).expect(200)).body.slots as { startAt: string }[]).map((s) => s.startAt);
  const book = (body: object) => api().post(pub).send({ name: 'Asha Verma', phone: A, ...body });
  const id = (await Workspace.findById(ws.id))!._id;
  const notices = async () => noticesFor((await Workspace.findById(ws.id))!, { userId: new (await import('mongoose')).Types.ObjectId(owner.id), role: 'owner' });
  return { owner, as, ws, id, base, pub, staff, service, say, tap, slots, book, notices };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/** The code from the message sent to the number. */
async function unlock(ctx: Ctx, phone = A) {
  await api().post(`${ctx.pub}/code`).send({ phone }).expect(200);
  const code = /\b(\d{6})\b/.exec(words())![1]!;
  const key = (await api().post(`${ctx.pub}/verify`).send({ phone, code }).expect(200)).body.key as string;
  return { Authorization: `Booking ${key}` };
}

describe('the 13 booking cases', () => {
  it('1-5: reminders are planned, and a 45-minute demo holds its whole time for that person only', async () => {
    const ctx = await setup();
    const [ravi, neha] = [await ctx.staff('Ravi'), await ctx.staff('Neha')];
    const demo = await ctx.service('Demo class', 45, { kind: 'demo' });

    // 1. Booked, with the 24-hour and the 2-hour reminder.
    const booked = (await ctx.book({ serviceId: demo, doctorId: ravi, startAt: at('10:00') }).expect(201)).body.booked;
    expect(booked.reminders.map((r: { minutes: number; at: string }) => [r.minutes, r.at])).toEqual([
      [1440, new Date(new Date(at('10:00')).getTime() - 24 * HOUR).toISOString()],
      [120, new Date(new Date(at('10:00')).getTime() - 2 * HOUR).toISOString()],
    ]);
    // 2. The same slot is not given twice.
    expect((await ctx.book({ phone: '919800000001', serviceId: demo, doctorId: ravi, startAt: at('10:00') }).expect(409)).body.error.code).toBe('SLOT_TAKEN');
    // 3 and 4. 10:30 is inside the demo; 11:00 is free.
    expect((await ctx.book({ phone: '919800000001', serviceId: demo, doctorId: ravi, startAt: at('10:30') }).expect(409)).body.error.code).toBe('SLOT_TAKEN');
    const free = await ctx.slots(demo, ravi);
    expect(free).not.toContain(at('10:00'));
    expect(free).not.toContain(at('10:30'));
    expect(free).toContain(at('11:00'));
    // Nothing runs into the break either.
    expect(free).not.toContain(at('12:30'));
    // 5. The other counsellor is free at 10:00.
    expect(await ctx.slots(demo, neha)).toContain(at('10:00'));
    await ctx.book({ phone: '919800000002', serviceId: demo, doctorId: neha, startAt: at('10:00') }).expect(201);
  });

  it('6: a past time cannot be booked', async () => {
    const ctx = await setup();
    const demo = await ctx.service('Demo class', 30);
    const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - 24 * HOUR));
    expect(await ctx.slots(demo, undefined, yesterday)).toEqual([]);
    await ctx.book({ serviceId: demo, startAt: at('10:00', yesterday) }).expect(409);
    expect(await Appointment.countDocuments({ workspaceId: ctx.id })).toBe(0);
  });

  it('7: booked inside 24 hours, only the 2-hour reminder goes out', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const start = Date.now() + 6 * HOUR;
    await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: `+${A}`, service: 'Demo', startAt: new Date(start).toISOString() }).expect(201);
    fake.sent = [];
    expect(await sendClinicReminders()).toBe(0);
    expect(await sendClinicReminders(new Date(start - 2 * HOUR + 60_000))).toBe(1);
    expect(fake.sent).toHaveLength(1);
    expect(last().buttons!.map((b) => b.title)).toEqual(['Confirm', 'Reschedule', 'Cancel']);
  });

  it('8-12: a move takes its reminders along and frees the old time; a cancellation stops them and is final', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const ravi = await ctx.staff('Ravi');
    const demo = await ctx.service('Demo class', 45, { kind: 'demo' });
    await ctx.book({ serviceId: demo, doctorId: ravi, startAt: at('10:00') }).expect(201);
    const appt = (await Appointment.findOne({ workspaceId: ctx.id }))!;
    const key = await unlock(ctx);
    const mine = `${ctx.pub}/mine/${appt.id as string}`;

    // 8. Moved to 16:00: same booking, and the reminders follow.
    const moved = (await api().post(`${mine}/reschedule`).set(key).send({ startAt: at('16:00') }).expect(200)).body.booking;
    expect(moved).toMatchObject({ id: appt.id, startAt: at('16:00'), status: 'scheduled' });
    expect(moved.history.map((h: { kind: string }) => h.kind)).toEqual(['booked', 'rescheduled']);
    expect(last().body).toContain('is moved');
    const before = (time: string, hours: number) => new Date(new Date(at(time)).getTime() - hours * HOUR + 60_000);
    expect(await sendClinicReminders(before('10:00', 24))).toBe(0);
    expect(await sendClinicReminders(before('16:00', 24))).toBe(1);
    // 9. The old time is free again.
    expect(await ctx.slots(demo, ravi)).toContain(at('10:00'));
    expect(await ctx.slots(demo, ravi)).not.toContain(at('16:00'));

    // 10. Cancelled: no more reminders.
    expect((await api().post(`${mine}/cancel`).set(key).expect(200)).body.booking).toMatchObject({ status: 'cancelled', canChange: false });
    expect(await sendClinicReminders(before('16:00', 2))).toBe(0);
    // 11. Its time opens.
    expect(await ctx.slots(demo, ravi)).toContain(at('16:00'));
    // 12. It cannot be moved or opened again: not by the customer, not by the team, not from an old button.
    expect((await api().post(`${mine}/reschedule`).set(key).send({ startAt: at('11:00') }).expect(409)).body.error.code).toBe('BOOKING_CLOSED');
    expect((await api().patch(`${ctx.base}/appointments/${appt.id as string}`).set(ctx.as).send({ startAt: at('11:00') }).expect(409)).body.error.code).toBe('BOOKING_CANCELLED');
    await api().patch(`${ctx.base}/appointments/${appt.id as string}`).set(ctx.as).send({ status: 'scheduled' }).expect(409);
    await ctx.tap(`rem:confirm:${appt.id as string}`, 'Confirm');
    expect(last().body ?? last().text).toContain('can no longer be changed');
    await ctx.tap(`bk:reschedule:${appt.id as string}`, 'Reschedule');
    expect(words()).toContain('can no longer be changed');
    expect((await Appointment.findById(appt._id).setOptions({ skipTenantScope: true }))!.status).toBe('cancelled');
  });

  it('13: no booking is shown without the code or its own link', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const other = await setup();
    const demo = await ctx.service('Demo class', 30);
    const key = (await ctx.book({ serviceId: demo, startAt: at('10:00') }).expect(201)).body.booked.key as string;
    const second = (await ctx.book({ phone: '919800000009', serviceId: demo, startAt: at('11:00') }).expect(201)).body.booked.key as string;
    const mine = `${ctx.pub}/mine`;
    const ids = (await Appointment.find({ workspaceId: ctx.id }).sort({ startAt: 1 })).map((a) => a.id as string);

    await api().get(mine).expect(401);
    await api().post(`${mine}/${ids[0]}/cancel`).expect(401);
    await api().get(mine).set({ Authorization: `Booking ${key.slice(0, -1)}x` }).expect(401);
    await api().get(`${other.pub}/mine`).set({ Authorization: `Booking ${key}` }).expect(401);
    // A team login is not a booking key, and a booking key is not a team login.
    await api().get(mine).set(ctx.as).expect(401);

    // The link opens its one booking only.
    const own = (await api().get(mine).set({ Authorization: `Booking ${second}` }).expect(200)).body.bookings;
    expect(own.map((b: { id: string }) => b.id)).toEqual([ids[1]]);
    await api().post(`${mine}/${ids[0]}/cancel`).set({ Authorization: `Booking ${second}` }).expect(404);

    // Unknown number: the same answer, no message.
    const count = fake.sent.length;
    await api().post(`${ctx.pub}/code`).send({ phone: '919899999999' }).expect(200, { ok: true });
    expect(fake.sent).toHaveLength(count);

    // The code opens the bookings of its number, once.
    await api().post(`${ctx.pub}/code`).send({ phone: A }).expect(200, { ok: true });
    const code = /\b(\d{6})\b/.exec(words())![1]!;
    await api().post(`${ctx.pub}/code`).send({ phone: A }).expect(429);
    const wrong = code === '000000' ? '000001' : '000000';
    await api().post(`${ctx.pub}/verify`).send({ phone: A, code: wrong }).expect(400);
    await api().post(`${ctx.pub}/verify`).send({ phone: '919800000009', code }).expect(400);
    const session = (await api().post(`${ctx.pub}/verify`).send({ phone: A, code }).expect(200)).body.key as string;
    expect((await api().get(mine).set({ Authorization: `Booking ${session}` }).expect(200)).body.bookings.map((b: { id: string }) => b.id)).toEqual([ids[0]]);
    await api().get('/api/workspaces').set({ Authorization: `Bearer ${session}` }).expect(401);
    await api().post(`${ctx.pub}/verify`).send({ phone: A, code }).expect(400);
  });
});

describe('codes', () => {
  it('end after five wrong tries and after ten minutes', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const ask = async () => {
      await BookingCode.collection.updateMany({ workspaceId: ctx.id }, { $set: { createdAt: new Date(Date.now() - 60_000) } });
      await api().post(`${ctx.pub}/code`).send({ phone: A }).expect(200);
      return /\b(\d{6})\b/.exec(words())![1]!;
    };
    const first = await ask();
    const wrong = first === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await api().post(`${ctx.pub}/verify`).send({ phone: A, code: wrong }).expect(400);
    await api().post(`${ctx.pub}/verify`).send({ phone: A, code: first }).expect(400);
    const second = await ask();
    await BookingCode.updateMany({ workspaceId: ctx.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await api().post(`${ctx.pub}/verify`).send({ phone: A, code: second }).expect(400);
  });
});

describe('the booking on WhatsApp', () => {
  it('starts from BOOK without any setup, confirms with Reschedule and Cancel, and asks before it cancels', async () => {
    const ctx = await setup();
    const demo = await ctx.service('Demo class', 45, { kind: 'demo' });
    await ctx.service('Counselling', 30, { kind: 'counselling' });
    await ctx.say('BOOK');
    expect(last().rows!.map((r) => r.title)).toEqual(['Counselling', 'Demo class']);
    // DEMO goes straight to the days of the only demo.
    await ctx.say('demo');
    expect(last().rows![0]!.id).toContain(demo);
    await ctx.tap(last().rows![2]!.id);
    await ctx.tap(last().rows![0]!.id);
    await ctx.tap(last().rows![0]!.id);
    await ctx.tap(last().buttons![0]!.id, 'Book it');
    expect(last().body).toContain('is booked');
    expect(last().body).toContain(`/book/${ctx.ws.id}/my/`);
    expect(last().buttons!.map((b) => b.title)).toEqual(['Reschedule', 'Cancel']);
    const appt = (await Appointment.findOne({ workspaceId: ctx.id }))!;
    await ctx.say('my booking');
    expect(words()).toContain(`/my/${appt.id as string}.`);

    // "Cancel" asks first; then the team is told.
    await ctx.tap(`bk:cancel:${appt.id as string}`, 'Cancel');
    expect((await Appointment.findOne({ workspaceId: ctx.id }))!.status).toBe('scheduled');
    await ctx.tap(last().buttons![0]!.id, 'Please cancel');
    expect((await Appointment.findOne({ workspaceId: ctx.id }))!.status).toBe('cancelled');
    expect((await ctx.notices()).filter((n) => n.group === 'appointments')[0]).toMatchObject({ title: 'Booking cancelled: Demo class' });

    // Switched off, the words are ordinary messages again.
    await api().put(`${ctx.base}/clinic/settings`).set(ctx.as).send({ chatKeywords: false }).expect(200);
    const count = fake.sent.length;
    await ctx.say('book');
    expect(fake.sent).toHaveLength(count);
  });

  it('speaks the chosen language, and a clinic never names the treatment', async () => {
    const ctx = await setup('clinic', { language: 'hi' });
    await ctx.say('hi');
    const svc = await ctx.service('HIV test', 15);
    await ctx.book({ serviceId: svc, startAt: at('10:00') }).expect(201);
    expect(last().body).toContain('आपकी बुकिंग हो गई है');
    expect(last().buttons![0]!.title).toBe('समय बदलें');
    await sendClinicReminders(new Date(new Date(at('10:00')).getTime() - 24 * HOUR + 60_000));
    expect(last().body).toContain('याद दिला दें');
    // The customer's own choice on the page wins.
    await ctx.book({ phone: '919800000003', serviceId: svc, startAt: at('11:00'), language: 'hinglish' }).expect(201);
    expect((await Appointment.findOne({ workspaceId: ctx.id, startAt: at('11:00') }))!.language).toBe('hinglish');
    expect(JSON.stringify(fake.sent)).not.toContain('HIV');
  });

  it('cannot be changed by the customer after the cut-off', async () => {
    const ctx = await setup('education', { changeCutoffMinutes: 7 * 24 * 60 });
    await ctx.say('hi');
    const demo = await ctx.service('Demo class', 30);
    const key = { Authorization: `Booking ${(await ctx.book({ serviceId: demo, startAt: at('10:00') }).expect(201)).body.booked.key as string}` };
    const [b] = (await api().get(`${ctx.pub}/mine`).set(key).expect(200)).body.bookings;
    expect(b).toMatchObject({ canChange: false, tooLate: true });
    expect((await api().post(`${ctx.pub}/mine/${b.id}/cancel`).set(key).expect(409)).body.error.code).toBe('TOO_LATE');
    await ctx.tap(`bk:cancel:${b.id}`, 'Cancel');
    expect(words()).toContain('too close');
    await ctx.tap(`rem:cancel:${b.id}`, 'Cancel');
    expect((await Appointment.findOne({ workspaceId: ctx.id }))!.status).toBe('scheduled');
  });
});

describe('reminders that fail', () => {
  it('are tried three times, then the team is told', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const start = Date.now() + 30 * HOUR;
    await api().post(`${ctx.base}/appointments`).set(ctx.as).send({ phone: `+${A}`, service: 'Demo', startAt: new Date(start).toISOString() }).expect(201);
    const t0 = start - 24 * HOUR + 60_000;
    const before = fake.sent.length;
    fake.nextSend(failWith('permanent', '131026', 'Message undeliverable'), failWith('permanent', '131026', 'Message undeliverable'), failWith('permanent', '131026', 'Message undeliverable'));
    // The log's own clock is the real one.
    const tick = (min: number) => sendClinicReminders(new Date(t0 + min * 60_000));
    await tick(0);
    await ReminderLog.collection.updateMany({ workspaceId: ctx.id, stepKey: 'day' }, { $set: { createdAt: new Date(t0) } });
    for (const min of [1, 2, 7, 8, 9, 18, 19, 20, 40]) await tick(min);
    expect(fake.sent.length - before).toBe(3);
    const log = (await ReminderLog.findOne({ workspaceId: ctx.id, stepKey: 'day' }))!;
    expect(log).toMatchObject({ status: 'failed', attempts: 3, retryAt: null });
    await ReminderLog.collection.updateMany({ workspaceId: ctx.id, stepKey: 'day' }, { $set: { createdAt: new Date() } });
    expect((await ctx.notices()).find((n) => n.id.startsWith('booking-reminders'))).toMatchObject({ tone: 'red', count: 1 });
  });
});

describe('leave and missed bookings', () => {
  it('lists the bookings a leave hits and asks each customer for a new time', async () => {
    const ctx = await setup();
    await ctx.say('hi');
    const [ravi, neha] = [await ctx.staff('Ravi'), await ctx.staff('Neha')];
    const demo = await ctx.service('Demo class', 45);
    await ctx.book({ serviceId: demo, doctorId: ravi, startAt: at('10:00') }).expect(201);
    await ctx.book({ phone: '919800000004', serviceId: demo, doctorId: ravi, startAt: at('15:00') }).expect(201);
    await ctx.book({ phone: '919800000005', serviceId: demo, doctorId: neha, startAt: at('10:00') }).expect(201);
    const leave = { doctorId: ravi, from: at('10:30'), to: at('18:00') };
    expect((await api().post(`${ctx.base}/clinic/blocked`).set(ctx.as).send(leave).expect(201)).body.affected).toBe(2);
    const items = (await api().get(`${ctx.base}/clinic/affected`).query(leave).set(ctx.as).expect(200)).body.items as { id: string; doctor: string }[];
    expect(items.map((i) => i.doctor)).toEqual(['Ravi', 'Ravi']);
    const { results } = (await api().post(`${ctx.base}/clinic/offers`).set(ctx.as).send({ ids: items.map((i) => i.id), why: 'leave' }).expect(200)).body;
    // The second customer never wrote, and no template is chosen: the team is told to call.
    expect(results).toEqual([{ id: items[0]!.id, sent: true }, { id: items[1]!.id, sent: false, reason: expect.stringContaining('no template') }]);
    expect(last().buttons!.map((b) => b.title)).toEqual(['Choose new time', 'Cancel']);
    await ctx.tap(last().buttons![0]!.id, 'Choose new time');
    await ctx.tap(last().rows![0]!.id);
    await ctx.tap(last().rows![0]!.id);
    expect(last().body).toContain('is moved');
  });
});

describe('education', () => {
  it('puts every booking into the admission pipeline once, and asks for a follow-up after the demo', async () => {
    const ctx = await setup();
    const demo = await ctx.service('Demo class', 30, { kind: 'demo' });
    await ctx.book({ serviceId: demo, startAt: at('10:00') }).expect(201);
    const contact = (await Contact.findOne({ workspaceId: ctx.id, phoneE164: `+${A}` }))!;
    const all = () => Enquiry.find({ workspaceId: ctx.id, contactId: contact._id }).sort({ createdAt: 1 });
    expect((await all()).map((e) => [e.stage, e.status, e.source])).toEqual([['demo', 'open', 'website']]);
    expect((await Contact.findById(contact._id).setOptions({ skipTenantScope: true }))!.lifecycleStage).toBe('demo');

    const appt = (await Appointment.findOne({ workspaceId: ctx.id }))!;
    await api().patch(`${ctx.base}/appointments/${appt.id as string}`).set(ctx.as).send({ status: 'completed' }).expect(200);
    expect(await FollowUp.countDocuments({ workspaceId: ctx.id, contactId: contact._id, status: 'open' })).toBe(1);

    // Lost, then back with a new booking: a new enquiry for the same contact.
    await Enquiry.updateOne({ workspaceId: ctx.id, contactId: contact._id }, { $set: { status: 'lost', stage: 'lost', openKey: null } });
    await ctx.book({ serviceId: demo, startAt: at('11:00') }).expect(201);
    expect((await all()).map((e) => e.status)).toEqual(['lost', 'open']);
    expect(await Contact.countDocuments({ workspaceId: ctx.id })).toBe(1);
  });

  it('lets only a registered parent meet the teacher of their own child', async () => {
    const ctx = await setup();
    const teacher = await signup();
    await addMember(ctx.owner, ctx.ws.id, teacher, 'teacher');
    const [ravi, neha] = [await ctx.staff('Ravi sir'), await ctx.staff('Neha miss')];
    await api().put(`${ctx.base}/clinic/doctors/${ravi}/login`).set(ctx.as).send({ userId: teacher.id }).expect(200);
    expect(String((await Doctor.findOne({ _id: ravi, workspaceId: ctx.id }))!.userId)).toBe(teacher.id);
    const ptm = await ctx.service('Parent-teacher meeting', 15, { kind: 'parent_meeting' });
    await ctx.say('hi');
    const contact = (await Contact.findOne({ workspaceId: ctx.id, phoneE164: `+${A}` }))!;
    const ask = { serviceId: ptm, doctorId: ravi, startAt: at('10:00') };
    expect((await ctx.book(ask).expect(403)).body.error.code).toBe('PARENTS_ONLY');
    const key = await unlock(ctx);
    await ctx.book(ask).set(key).expect(403);
    await ctx.say('book');
    expect(words()).toContain('parents of our present students');

    const course = await Course.create({ workspaceId: ctx.id, name: 'NEET', fee: 100 });
    const batch = await Batch.create({ workspaceId: ctx.id, name: 'Morning', courseId: course._id, teacherId: teacher.id, startDate: '2026-06-01', seats: 30 });
    const child = await Student.create({ workspaceId: ctx.id, number: 1, name: 'Aarav', contactId: contact._id, joinedOn: '2026-06-01' });
    await Enrolment.create({ workspaceId: ctx.id, studentId: child._id, courseId: course._id, batchId: batch._id, startedOn: '2026-06-01' });
    expect((await api().get(`${ctx.pub}/teachers`).set(key).expect(200)).body.teachers).toEqual([{ id: ravi, name: 'Ravi sir', specialty: '', children: ['Aarav'] }]);
    await api().get(`${ctx.pub}/teachers`).expect(401);
    await ctx.book({ ...ask, doctorId: neha }).set(key).expect(403);
    await ctx.book(ask).expect(403);
    const enquiries = await Enquiry.countDocuments({ workspaceId: ctx.id });
    await ctx.book(ask).set(key).expect(201);
    // A parent meeting is not an admission enquiry.
    expect(await Enquiry.countDocuments({ workspaceId: ctx.id })).toBe(enquiries);
    // On WhatsApp the teacher is already clear, so it goes on to the day.
    await ctx.say('book');
    expect(last().rows![0]!.id).toContain(ravi);
  });
});

describe('paying for a booking', () => {
  it('is at the visit unless Razorpay confirms it', async () => {
    const ctx = await setup('clinic');
    const svc = await ctx.service('Consultation', 30, { price: 500, onlinePayment: true });
    const info = (await api().get(ctx.pub).expect(200)).body;
    // No Razorpay keys: nothing to choose, and the booking works.
    expect(info.services[0]).toMatchObject({ price: 500, payOnline: false });
    expect((await ctx.book({ serviceId: svc, startAt: at('10:00'), payNow: true }).expect(201)).body.booked.payUrl).toBeNull();
    const appt = (await Appointment.findOne({ workspaceId: ctx.id }))!;
    await Appointment.updateOne({ _id: appt._id, workspaceId: ctx.id }, { $set: { payment: { status: 'pending', amount: 50_000, currency: 'INR', linkId: 'plink_1', linkUrl: 'https://rzp.io/x' } } });
    expect(await bookingLinkPaid(ctx.id, 'plink_other', null)).toBe(false);
    expect(await bookingLinkPaid(ctx.id, 'plink_1', 'pay_1')).toBe(true);
    expect((await Appointment.findOne({ workspaceId: ctx.id }))!.payment).toMatchObject({ status: 'paid', paymentId: 'pay_1' });
  });
});

describe('the pages around a booking', () => {
  it('gives the Front desk the day with its reminder times, and keeps My booking open when online booking is off', async () => {
    const ctx = await setup();
    const neha = await ctx.staff('Neha');
    const demo = await ctx.service('Demo class', 45, { kind: 'demo', price: 0 });
    await ctx.book({ serviceId: demo, doctorId: neha, startAt: at('11:00') }).expect(201);

    const day = (await api().get(`${ctx.base}/clinic/today?date=${DAY}`).set(ctx.as).expect(200)).body.items;
    expect(day).toHaveLength(1);
    expect(day[0].reminders.map((r: { minutes: number; at: string }) => [r.minutes, r.at])).toEqual([
      [1440, new Date(Date.parse(at('11:00')) - 24 * HOUR).toISOString()],
      [120, new Date(Date.parse(at('11:00')) - 2 * HOUR).toISOString()],
    ]);
    await api().patch(`${ctx.base}/appointments/${day[0].id}`).set(ctx.as).send({ status: 'no_show' }).expect(200);
    expect((await api().get(`${ctx.base}/clinic/today?date=${DAY}`).set(ctx.as).expect(200)).body.items[0]).toMatchObject({ status: 'no_show', reminders: [] });

    await api().put(`${ctx.base}/clinic/settings`).set(ctx.as).send({ bookingEnabled: false }).expect(200);
    await api().get(ctx.pub).expect(404);
    const about = (await api().get(`${ctx.pub}/about`).expect(200)).body;
    expect(about.clinic).toMatchObject({ name: 'Bright Classes', panel: 'education' });
    expect(about).not.toHaveProperty('services');
    const other = await setup();
    await api().put(`${other.base}/clinic/settings`).set(other.as).send({ bookingEnabled: false }).expect(200);
    await api().get(`${other.pub}/about`).expect(404);
  });

  it('says free, not zero rupees, on WhatsApp', async () => {
    const ctx = await setup();
    await ctx.staff('Neha');
    await ctx.service('Demo class', 45, { kind: 'demo', price: 0 });
    await ctx.service('Counselling', 30, { price: 200 });
    await ctx.say('BOOK');
    expect(words()).toContain('45 min · free');
    expect(words()).toContain('30 min · ₹200');
  });
});
