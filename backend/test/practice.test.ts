import { beforeEach, describe, expect, it } from 'vitest';
import { clearPlatformSettingsCache } from '../src/modules/admin/admin.service.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { AuditLog } from '../src/modules/audit/auditLog.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { Visit } from '../src/modules/practice/practice.model.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { api, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const make = async (u: TestUser, panel: string) => (await api().post('/api/workspaces').set(auth(u)).send({ name: 'Smile Clinic', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const PDF = Buffer.from('%PDF-1.4 test');
const SECRET = /penicillin|Root canal|caries/;

let owner: TestUser;
let ws: string;
const at = (p: string, id = ws) => `/api/workspaces/${id}${p}`;
const post = (u: TestUser, p: string, body: object = {}) => api().post(at(p)).set(auth(u)).send(body);
const get = (u: TestUser, p: string) => api().get(at(p)).set(auth(u));
const patch = (u: TestUser, p: string, body: object) => api().patch(at(p)).set(auth(u)).send(body);
const join = async (role: string) => {
  const u = await signup();
  // Straight into the team: the trial has fewer seats than this test has roles.
  await WorkspaceMember.create({ workspaceId: ws, userId: u.id, role });
  return u;
};
const doctor = async (name: string, user?: TestUser) => {
  const id = (await post(owner, '/clinic/doctors', { name }).expect(201)).body.id as string;
  if (user) await api().put(at(`/clinic/doctors/${id}/login`)).set(auth(owner)).send({ userId: user.id }).expect(200);
  return id;
};
const patient = async (name: string, phone = '9812345678') => (await post(owner, '/practice/patients', { name, phone, consent: true }).expect(201)).body.patient as { id: string; contactId: string; number: number };
const upload = (u: TestUser, id: string, scope: string, visitId?: string) =>
  api().post(at(`/practice/patients/${id}/files?scope=${scope}&label=Report${visitId ? `&visitId=${visitId}` : ''}`)).set(auth(u)).set('Content-Type', 'application/pdf').set('X-File-Name', 'report.pdf').send(PDF);
/** Tomorrow at 11:00 in India. */
const slot = () => new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + 86_400_000)}T11:00:00+05:30`).toISOString();

beforeEach(async () => {
  clearPlatformSettingsCache();
  owner = await signup();
  ws = await make(owner, 'clinic');
});

describe('patients', () => {
  it('keeps a family on one phone, with own numbers and consent', async () => {
    const a = await patient('Asha');
    await post(owner, '/practice/patients', { name: 'asha', phone: '9812345678' }).expect(409);
    const b = await patient('Ravi');
    expect(b.contactId).toBe(a.contactId);
    expect([a.number, b.number]).toEqual([1, 2]);
    const open = (await get(owner, `/practice/patients/${a.id}`).expect(200)).body;
    expect(open.family).toMatchObject([{ name: 'Ravi' }]);
    expect(open.patient.consent).toMatchObject({ given: true, by: expect.any(String) });
    expect((await post(owner, `/practice/patients/${a.id}/consent`, { given: false }).expect(200)).body.patient.consent.given).toBe(false);
  });

  it('takes open bills and bookings along to a new phone number', async () => {
    const p = await patient('Asha');
    const bill = (await post(owner, '/practice/bills', { patientId: p.id, items: [{ name: 'X-ray', price: 50_000 }] }).expect(201)).body.invoice.id as string;
    await post(owner, '/appointments', { patientId: p.id, service: 'Cleaning', startAt: slot() }).expect(201);
    await patch(owner, `/practice/patients/${p.id}`, { phone: '9898989898' }).expect(200);
    const moved = (await get(owner, `/practice/patients/${p.id}`).expect(200)).body.patient.contactId as string;
    expect(moved).not.toBe(p.contactId);
    expect((await get(owner, `/fees/invoices/${bill}`).expect(200)).body.invoice.contactId).toBe(moved);
    expect((await Appointment.findOne({ workspaceId: ws, patientId: p.id }))!.contactId.toString()).toBe(moved);
  });

  it('is closed to other workspaces and other panels', async () => {
    const p = await patient('Asha');
    const v = (await post(owner, '/practice/queue/walkin', { patientId: p.id }).expect(201)).body.visit.id;
    const other = await signup();
    const theirs = await make(other, 'clinic');
    await get(other, '/practice/patients').expect(404);
    const as = (path: string) => at(path, theirs);
    expect((await api().get(as('/practice/patients')).set(auth(other)).expect(200)).body.patients).toEqual([]);
    await api().get(as(`/practice/patients/${p.id}`)).set(auth(other)).expect(404);
    for (const [path, body] of [['/practice/queue/walkin', { patientId: p.id }], ['/practice/bills', { patientId: p.id, items: [{ name: 'X', price: 100 }] }], [`/practice/visits/${v}/status`, { status: 'done' }], [`/practice/visits/${v}/message`, { kind: 'report_ready' }], ['/appointments', { patientId: p.id, service: 'X', startAt: slot() }]] as const)
      await api().post(as(path)).set(auth(other)).send(body).expect(404);
    await api().patch(as(`/practice/leads/${p.contactId}`)).set(auth(other)).send({ stage: 'contacted' }).expect(404);
    const u = await signup();
    for (const panel of ['education', 'general']) await api().get(at('/practice/patients', await make(u, panel))).set(auth(u)).expect(403);
  });
});

describe('roles', () => {
  it('leaves clinical fields and files out for everyone but the owner and the own doctor', async () => {
    const [drA, drB, desk, books, manager] = [await join('doctor'), await join('doctor'), await join('receptionist'), await join('accountant'), await join('manager')];
    const a = await doctor('Dr A', drA);
    await doctor('Dr B', drB);
    const p = await patient('Asha');
    await get(drA, `/practice/patients/${p.id}`).expect(404);
    const visit = (await post(desk, '/practice/queue/walkin', { patientId: p.id, doctorId: a }).expect(201)).body.visit.id;
    await patch(drA, `/practice/patients/${p.id}/clinical`, { allergies: 'penicillin' }).expect(200);
    await patch(drA, `/practice/visits/${visit}`, { notes: 'caries', plan: 'Root canal', nextVisit: '2020-01-01' }).expect(200);
    const file = (await upload(drA, p.id, 'clinical', visit).expect(201)).body.file.id;
    const paper = (await upload(desk, p.id, 'patient').expect(201)).body.file.id;

    for (const u of [owner, drA]) {
      const body = (await get(u, `/practice/patients/${p.id}`).expect(200)).body;
      expect(body.patient.allergies).toBe('penicillin');
      expect(body.visits[0]).toMatchObject({ notes: 'caries', plan: 'Root canal' });
      await get(u, `/private-files/${file}`).expect(200);
    }
    for (const u of [desk, manager, books]) {
      const body = (await get(u, `/practice/patients/${p.id}`).expect(200)).body;
      expect(JSON.stringify(body)).not.toMatch(SECRET);
      expect(body.patient).not.toHaveProperty('allergies');
      for (const v of body.visits) for (const k of ['notes', 'diagnosis', 'plan']) expect(v).not.toHaveProperty(k);
      expect(body.files.map((f: { id: string }) => f.id)).not.toContain(file);
      await get(u, `/private-files/${file}`).expect(403);
      await patch(u, `/practice/patients/${p.id}/clinical`, { allergies: 'x' }).expect(403);
      await patch(u, `/practice/visits/${visit}`, { notes: 'x' }).expect(403);
      expect(JSON.stringify([(await get(u, '/practice/queue')).body, (await get(u, '/practice/recall')).body, (await get(u, '/practice/patients')).body])).not.toMatch(SECRET);
    }
    expect((await get(books, `/practice/patients/${p.id}`)).body.visits).toEqual([]);
    await get(books, '/practice/queue').expect(403);
    await upload(desk, p.id, 'clinical').expect(403);
    await get(desk, `/private-files/${paper}`).expect(200);

    // The other doctor sees nothing of this patient.
    expect((await get(drB, '/practice/patients')).body.patients).toEqual([]);
    expect((await get(drB, '/practice/queue')).body.entries).toEqual([]);
    await get(drB, `/practice/patients/${p.id}`).expect(404);
    for (const f of [file, paper]) await get(drB, `/private-files/${f}`).expect(403);
    await patch(drB, `/practice/visits/${visit}`, { notes: 'x' }).expect(404);
    await post(drB, `/practice/visits/${visit}/status`, { status: 'done' }).expect(404);

    // Doctors get no money, no leads and no phone numbers of leads.
    for (const path of ['/practice/leads', '/practice/packages', '/practice/recall', '/practice/reports', '/fees/invoices', '/contacts']) await get(drA, path).expect(403);
    expect((await get(drA, '/practice/today').expect(200)).body).not.toHaveProperty('money');
    expect((await get(drA, '/practice/queue')).body.entries[0]).not.toHaveProperty('contactId');
    expect((await get(books, '/practice/today').expect(200)).body).not.toHaveProperty('care');

    const log = await AuditLog.find({ workspaceId: ws }).lean();
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(['clinical.record_opened', 'clinical.record_changed', 'clinical.visit_changed', 'clinical.file_opened', 'clinical.file_added']));
    expect(JSON.stringify(log)).not.toMatch(SECRET);
  });

  it('links a doctor only to a member with the Doctor role', async () => {
    const id = await doctor('Dr A');
    const link = (u: TestUser, userId: string) => api().put(at(`/clinic/doctors/${id}/login`)).set(auth(u)).send({ userId });
    await link(owner, (await signup()).id).expect(400);
    const desk = await join('receptionist');
    await link(owner, desk.id).expect(400);
    await link(desk, desk.id).expect(403);
  });
});

describe('queue and bookings', () => {
  it('gives every arrival its own token, per doctor', async () => {
    const a = await doctor('Dr A');
    const b = await doctor('Dr B');
    const people = [];
    for (let i = 0; i < 8; i++) people.push(await patient(`P${i}`, `98123456${10 + i}`));
    const got = await Promise.all(people.map((p) => post(owner, '/practice/queue/walkin', { patientId: p.id, doctorId: a })));
    expect(got.map((r) => r.body.visit.token).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    await post(owner, '/practice/queue/walkin', { patientId: people[0]!.id, doctorId: a }).expect(409);
    expect((await post(owner, '/practice/queue/walkin', { patientId: people[0]!.id, doctorId: b }).expect(201)).body.visit.token).toBe(1);
    await post(owner, '/practice/queue/walkin', { patientId: people[0]!.id }).expect(400);
  });

  it('checks a booking in once and closes it with the visit', async () => {
    const a = await doctor('Dr A');
    const p = await patient('Asha');
    // Late in the evening the slot would fall on tomorrow, so the booking is a minute old.
    const appt = (await post(owner, '/appointments', { contactId: p.contactId, service: 'Checkup', startAt: new Date().toISOString(), doctorId: a }).expect(201)).body.appointment.id;
    await post(owner, '/practice/queue/checkin', { appointmentId: appt }).expect(409);
    const both = await Promise.all([0, 1].map(() => post(owner, '/practice/queue/checkin', { appointmentId: appt, patientId: p.id })));
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0]!.body.visit.id).toBe(both[1]!.body.visit.id);
    const id = both[0]!.body.visit.id;
    expect((await get(owner, '/practice/queue')).body.entries).toMatchObject([{ status: 'waiting', name: 'Asha' }]);
    await post(owner, `/practice/visits/${id}/status`, { status: 'with_doctor' }).expect(200);
    await post(owner, `/practice/visits/${id}/status`, { status: 'left' }).expect(409);
    await post(owner, `/practice/visits/${id}/status`, { status: 'done' }).expect(200);
    expect((await get(owner, '/appointments')).body.appointments[0].status).toBe('completed');
    expect((await Contact.findById(p.contactId).setOptions({ skipTenantScope: true }))!.lifecycleStage).toBe('visited');
    const report = (await get(owner, '/practice/reports').expect(200)).body;
    expect(report).toMatchObject({ visits: 1, walkIns: 0, bySource: [{ source: 'Front desk', visits: 1 }], byDoctor: [{ doctor: 'Dr A', visits: 1, seen: 1 }] });
  });

  it('never books a doctor twice at one time', async () => {
    const a = await doctor('Dr A');
    const p = await patient('Asha');
    const book = (body: object = {}) => post(owner, '/appointments', { patientId: p.id, service: 'Checkup', startAt: slot(), doctorId: a, ...body });
    const got = await Promise.all(Array.from({ length: 6 }, () => book({ allowOverlap: true })));
    expect(got.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    // "Anyone free" takes the free doctor, and there is only one.
    const b = await doctor('Dr B');
    const any = await Promise.all([book({ doctorId: null }), book({ doctorId: null })]);
    expect(any.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(any.find((r) => r.status === 201)!.body.appointment.doctor.id).toBe(b);
    // A freed time that was given away cannot be taken back.
    const first = got.find((r) => r.status === 201)!.body.appointment.id;
    await patch(owner, `/appointments/${first}`, { status: 'no_show' }).expect(200);
    await book().expect(201);
    await patch(owner, `/appointments/${first}`, { status: 'scheduled' }).expect(409);
  });
});

describe('bills and packages', () => {
  it('keeps prices and discounts to the people who manage money', async () => {
    const desk = await join('receptionist');
    const p = await patient('Asha');
    const service = (await post(owner, '/clinic/services', { name: 'Cleaning', price: 1200 }).expect(201)).body.id;
    const bill = (u: TestUser, body: object) => post(u, '/practice/bills', { patientId: p.id, ...body });
    const line = { serviceId: service, quantity: 2 };
    expect((await bill(desk, { items: [line] }).expect(201)).body.invoice).toMatchObject({ total: 240_000, balance: 240_000, subjectId: p.id });
    await bill(desk, { items: [line], discount: 100 }).expect(403);
    await bill(desk, { items: [{ ...line, price: 1 }] }).expect(400);
    await bill(desk, { items: [{ name: 'Free text', price: 1 }] }).expect(400);
    expect((await bill(owner, { items: [line, { name: 'X-ray', price: 50_000 }], discount: 40_000 }).expect(201)).body.invoice.total).toBe(250_000);
  });

  it('uses each package session once and never more than were sold', async () => {
    const p = await patient('Asha');
    const plan = (await post(owner, '/practice/packages/plans', { name: 'Laser', sessions: 3, price: 900_000 }).expect(201)).body.plan.id;
    const sold = (await post(owner, '/practice/packages/sell', { patientId: p.id, planId: plan }).expect(201)).body;
    expect((await get(owner, `/fees/invoices/${sold.invoiceId}`)).body.invoice.total).toBe(900_000);
    const use = (key: string, visitId?: string) => post(owner, `/practice/packages/${sold.package.id}/use`, { key, visitId: visitId ?? null });
    const visit = (await post(owner, '/practice/queue/walkin', { patientId: p.id }).expect(201)).body.visit.id;
    expect((await Promise.all([use('visit-one', visit), use('visit-two', visit)])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Promise.all([use('same-key'), use('same-key')])).map((r) => r.body.package.used)).toEqual([2, 2]);
    const rest = await Promise.all(['key-aaaa', 'key-bbbb', 'key-cccc', 'key-dddd'].map((k) => use(k)));
    expect(rest.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    const now = (await get(owner, `/practice/patients/${p.id}`)).body.packages[0];
    expect(now).toMatchObject({ used: 3, left: 0 });
    expect((await post(owner, `/practice/packages/${sold.package.id}/undo`, { useId: now.uses[0].id }).expect(200)).body.package.left).toBe(1);
  });
});

describe('recall and leads', () => {
  it('lists who is due, says when a message was not sent, and sends once', async () => {
    const p = await patient('Asha');
    const visit = (await post(owner, '/practice/queue/walkin', { patientId: p.id }).expect(201)).body.visit.id;
    await post(owner, `/practice/visits/${visit}/status`, { status: 'done' }).expect(200);
    await patch(owner, `/practice/visits/${visit}`, { nextVisit: '2020-01-01' }).expect(200);
    expect((await get(owner, '/practice/recall').expect(200)).body).toMatchObject({ due: [{ visitId: visit, overdue: true }], recent: [{ visitId: visit }] });
    const send = (kind: string) => post(owner, `/practice/visits/${visit}/message`, { kind });
    for (const kind of ['recall', 'review']) expect((await send(kind).expect(200)).body).toMatchObject({ sent: false, reason: expect.any(String) });
    // Nothing went out, so it may be tried again; and nothing claims it was sent.
    expect((await Visit.findById(visit).setOptions({ skipTenantScope: true }))!.messages).toHaveLength(0);
    expect(await Message.countDocuments({ workspaceId: ws })).toBe(0);
    await Visit.updateOne({ _id: visit, workspaceId: ws }, { $push: { messages: { key: 'recall', at: new Date() } } });
    await send('recall').expect(409);
    // Coming back answers the recall.
    await post(owner, '/practice/queue/walkin', { patientId: p.id }).expect(201);
    expect((await get(owner, '/practice/recall')).body.due).toEqual([]);
  });

  it('shows the front desk their own and unassigned leads, and asks why one was lost', async () => {
    const desk = await join('receptionist');
    const add = async (phone: string, name: string) => (await post(owner, '/contacts', { phone, name }).expect(201)).body.contact.id as string;
    const [mine, taken] = [await add('9812345601', 'Free'), await add('9812345602', 'Taken')];
    await Contact.updateOne({ _id: mine, workspaceId: ws }, { $set: { 'attribution.source': 'ad' } });
    await patch(owner, `/practice/leads/${taken}`, { ownerId: owner.id }).expect(200);
    expect((await get(desk, '/practice/leads').expect(200)).body.leads.map((l: { id: string }) => l.id)).toEqual([mine]);
    expect((await get(owner, '/practice/leads?ads=true')).body.leads).toMatchObject([{ id: mine, source: 'Ad' }]);
    await patch(desk, `/practice/leads/${taken}`, { stage: 'contacted' }).expect(404);
    await patch(desk, `/practice/leads/${mine}`, { stage: 'lost' }).expect(400);
    await patch(desk, `/practice/leads/${mine}`, { stage: 'lost', lostReason: 'Too far' }).expect(200);
    expect((await get(desk, '/practice/leads?stage=lost')).body.leads).toMatchObject([{ lostReason: 'Too far' }]);
    await post(desk, '/appointments', { contactId: mine, service: 'Checkup', startAt: slot() }).expect(201);
    expect((await get(desk, '/practice/leads?stage=booked')).body.total).toBe(1);
  });
});
