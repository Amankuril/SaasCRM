import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { handleReminderReply, sendClinicReminders } from '../src/modules/appointments/clinic.service.js';
import { localTime } from '../src/modules/appointments/slots.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { RmStatusChange } from '../src/modules/rmdialer/rm.model.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let fake: FakeProvider;
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
});
afterEach(() => setWhatsAppProvider(undefined));

const ist = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
/** The next Monday–Saturday date at least 2 days ahead. */
function workday(): string {
  let d = new Date(Date.now() + 2 * 86_400_000);
  while (new Date(`${ist(d)}T12:00:00Z`).getUTCDay() === 0) d = new Date(d.getTime() + 86_400_000);
  return ist(d);
}

let phoneId = 840000000;
async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = auth(owner);
  await api().put(`/api/workspaces/${ws.id}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: String(phoneId++), accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  const base = `/api/workspaces/${ws.id}/clinic`;
  await api().put(`${base}/settings`).set(as).send({ bookingEnabled: true, hours: { days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '13:00', breakStart: '11:00', breakEnd: '11:30' }, slotMinutes: 30 }).expect(200);
  const doc = (await api().post(`${base}/doctors`).set(as).send({ name: 'Dr. Mishra' }).expect(201)).body.id as string;
  const svc = (await api().post(`${base}/services`).set(as).send({ name: 'Cleaning', durationMinutes: 30, doctorIds: [doc] }).expect(201)).body.id as string;
  return { ws, as, base, doc, svc };
}

describe('clinic booking', () => {
  it('offers free slots, books online, and never double-books a doctor', async () => {
    const ctx = await setup();
    const date = workday();
    const pub = `/api/public/book/${ctx.ws.id}`;
    const info = (await api().get(pub).expect(200)).body;
    expect(info.services).toEqual([expect.objectContaining({ name: 'Cleaning', durationMinutes: 30 })]);
    const slots = (await api().get(`${pub}/slots?date=${date}&serviceId=${ctx.svc}`).expect(200)).body.slots;
    // 10:00, 10:30, (11:00 break), 11:30, 12:00, 12:30
    expect(slots.map((s: { label: string }) => s.label.replace(/\s/g, ' ').toLowerCase())).toEqual(['10:00 am', '10:30 am', '11:30 am', '12:00 pm', '12:30 pm']);
    const at = localTime(date, '10:30', 'Asia/Kolkata').toISOString();
    const booked = await api().post(pub).send({ name: 'Asha', phone: '9876511111', serviceId: ctx.svc, startAt: at }).expect(201);
    expect(booked.body.booked).toMatchObject({ service: 'Cleaning', doctor: 'Dr. Mishra', status: 'scheduled' });
    await api().post(pub).send({ name: 'Ravi', phone: '9876522222', serviceId: ctx.svc, startAt: at }).expect(409);
    const after = (await api().get(`${pub}/slots?date=${date}&serviceId=${ctx.svc}`).expect(200)).body.slots;
    expect(after).toHaveLength(4);
    // A holiday blocks the whole day.
    await api().post(`${ctx.base}/blocked`).set(ctx.as).send({ from: localTime(date, '00:00', 'Asia/Kolkata').toISOString(), to: localTime(date, '23:59', 'Asia/Kolkata').toISOString(), reason: 'Holiday' }).expect(201);
    expect((await api().get(`${pub}/slots?date=${date}&serviceId=${ctx.svc}`).expect(200)).body.slots).toEqual([]);
    // Booking closed: page is gone.
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ bookingEnabled: false }).expect(200);
    await api().get(pub).expect(404);
  });

  it('sends the 24-hour reminder once, and a Confirm reply confirms; no-show moves the lead status', async () => {
    const ctx = await setup();
    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'appt_24h', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 'r24', components: [{ type: 'BODY', text: 'Hi {{1}}, your {{2}} is on {{3}} with {{4}}.' }] });
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ reminder24h: { enabled: true, templateId: template.id } }).expect(200);
    const startAt = new Date(Date.now() + 26 * 3_600_000).toISOString();
    const due = new Date(Date.now() + 3 * 3_600_000);
    const appt = (await api().post(`/api/workspaces/${ctx.ws.id}/appointments`).set(ctx.as).send({ phone: '+919876533333', name: 'Priya', service: 'Cleaning', startAt, doctorId: ctx.doc, serviceId: ctx.svc }).expect(201)).body.appointment;
    expect(await sendClinicReminders(due)).toBe(1);
    expect(await sendClinicReminders(due)).toBe(0);
    expect(JSON.stringify(fake.sent.at(-1)!.message)).toContain('Dr. Mishra');

    const contact = await Contact.findOne({ workspaceId: ctx.ws.id, phoneE164: '+919876533333' });
    expect(await handleReminderReply(contact!.workspaceId, contact!._id, 'Confirm')).toBe('confirmed');
    expect((await Appointment.findById(appt.id).setOptions({ skipTenantScope: true }))!.status).toBe('confirmed');

    // Make Priya a calling lead, then mark no-show: status follows the clinic's map.
    await Contact.updateOne({ _id: contact!._id, workspaceId: ctx.ws.id }, { $set: { rm: { status: 'Qualified', origin: 'zeta', products: [], extra: {} } } });
    await api().patch(`/api/workspaces/${ctx.ws.id}/appointments/${appt.id}`).set(ctx.as).send({ status: 'no_show' }).expect(200);
    const fresh = await Contact.findById(contact!._id).setOptions({ skipTenantScope: true });
    expect(fresh!.rm).toMatchObject({ status: 'Follow-Up', noShowCount: 1 });
    expect(await RmStatusChange.findOne({ workspaceId: ctx.ws.id, contactId: contact!._id }).lean()).toMatchObject({ from: 'Qualified', to: 'Follow-Up', source: 'appointment' });
  });
});
