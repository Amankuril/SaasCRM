import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FeeInvoice } from '../src/modules/fees/fees.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Admission, Attendance, Batch, Enquiry, Enrolment, Student } from '../src/modules/education/education.model.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider, inboundPayload, sign } from './fakeProvider.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const PHONE_ID = '1112223334446';
const PARENT = '919811112222';
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const url = (p: string, id = ws) => `/api/workspaces/${id}/education${p}`;
const get = (p: string, u = owner) => api().get(url(p)).set(as(u));
const post = (p: string, body: object, u = owner) => api().post(url(p)).set(as(u)).send(body);
const make = async (u: TestUser, panel: string) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
const course = async (name = 'NEET', fee = 60_000_00) => (await post('/courses', { name, fee }).expect(201)).body.course.id as string;
const batch = async (courseId: string, extra: object = {}) => (await post('/batches', { courseId, name: 'Batch A', teacherId: null, room: '', seats: 30, slots: [], startDate: '2026-01-01', endDate: null, ...extra }).expect(201)).body.batch.id as string;
const enquire = async (phone: string, courseId: string | null, extra: object = {}, u = owner) => (await post('/enquiries', { phone, courseId, ...extra }, u)).body;
let form = 0;
const student = async (courseId: string, batchId: string | null, phone = `98111${String(10_000 + form)}`, name = 'Asha') => (await post('/students', { name, phone, courseId, batchId, key: `form-${1000 + ++form}`, welcome: false, startedOn: '2026-01-01' }).expect(201)).body.studentId as string;
const today = async () => (await get('/today').expect(200)).body.day as string;

async function connect() {
  await api().put(`/api/workspaces/${ws}/whatsapp/connection`).set(as(owner)).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
}
async function say(text: string, from = PARENT) {
  const body = JSON.stringify(inboundPayload(PHONE_ID, { id: `wamid.edu.${++form}`, from, text }));
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
}

beforeEach(async () => {
  setWhatsAppProvider((fake = new FakeProvider()));
  owner = await signup();
  ws = await make(owner, 'education');
});
afterEach(() => setWhatsAppProvider(undefined));

describe('admissions', () => {
  it('joins a repeated enquiry by phone instead of adding a second one', async () => {
    const c = await course();
    const first = await enquire('9811112222', c, { contactName: 'Mrs Rao' });
    const again = await enquire('+91 98111 12222', c, { note: 'Asked again' });
    expect([first.merged, again.merged]).toEqual([false, true]);
    expect(again.enquiry.id).toBe(first.enquiry.id);
    // The same parent, another child: a second enquiry on the same contact.
    await enquire('9811112222', c, { studentName: 'Ravi' });
    const brother = await enquire('9811112222', c, { studentName: 'Kiran' });
    expect(brother.merged).toBe(false);
    expect(await Contact.countDocuments({ workspaceId: ws })).toBe(1);
    const both = await Promise.all([enquire('9822223333', c), enquire('9822223333', c)]);
    expect(both[0].enquiry.id).toBe(both[1].enquiry.id);
  });

  it('makes an enquiry of a new WhatsApp chat, and follows the stage both ways', async () => {
    await connect();
    await say('Hi, NEET course?');
    const [e] = (await get('/enquiries?view=list').expect(200)).body.enquiries;
    expect(e).toMatchObject({ source: 'whatsapp', stage: 'new', status: 'open' });
    await api().patch(url(`/enquiries/${e.id}`)).set(as(owner)).send({ stage: 'counselling' }).expect(200);
    expect((await Contact.findOne({ workspaceId: ws }).lean())!.lifecycleStage).toBe('counselling');
    await api().patch(`/api/workspaces/${ws}/contacts/${e.contact.id}`).set(as(owner)).send({ lifecycleStage: 'negotiation' }).expect(200);
    expect((await Enquiry.findOne({ workspaceId: ws }).lean())!.stage).toBe('negotiation');
    await api().patch(url(`/enquiries/${e.id}`)).set(as(owner)).send({ stage: 'lost' }).expect(400);
    await api().patch(url(`/enquiries/${e.id}`)).set(as(owner)).send({ stage: 'admitted' }).expect(409);
    await api().put(url(`/enquiries/${e.id}/next-action`)).set(as(owner)).send({ action: { note: 'Call', dueAt: new Date().toISOString() } }).expect(200);
    expect((await get('/today')).body.admissions).toMatchObject({ newEnquiries: 1, followUpCount: 1 });
    await api().patch(url(`/enquiries/${e.id}`)).set(as(owner)).send({ stage: 'lost', lostReason: 'Too far' }).expect(200);
    expect(await FollowUp.countDocuments({ workspaceId: ws, status: 'open' })).toBe(0);
  });

  it('admits once, however often the button is pressed', async () => {
    const c = await course();
    const b = await batch(c);
    const { enquiry } = await enquire('9811112222', c);
    const plan = { fee: 60_000_00, discount: 10_000_00, installments: [{ amount: 20_000_00, dueDate: '2027-01-05' }, { amount: 15_000_00, dueDate: '2027-02-05' }, { amount: 15_000_00, dueDate: '2027-03-05' }] };
    const admit = () => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, batchId: b, plan });
    const all = await Promise.all([admit(), admit(), admit()]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(all.map((r) => r.body.studentId)).size).toBe(1);
    // No WhatsApp number is connected, and the answer says so.
    expect(all.find((r) => r.status === 201)!.body.message).toMatchObject({ sent: false });
    expect((await admit().expect(200)).body.already).toBe(true);
    const bills = await FeeInvoice.find({ workspaceId: ws }).sort({ dueDate: 1 }).lean();
    expect(bills.map((i) => i.total)).toEqual([20_000_00, 15_000_00, 15_000_00]);
    expect(bills.reduce((n, i) => n + i.discount, 0)).toBe(10_000_00);
    expect((await Batch.findOne({ workspaceId: ws }).lean())!.seatHolders).toHaveLength(1);
    expect((await get(`/enquiries/${enquiry.id}`)).body.enquiry).toMatchObject({ status: 'admitted', stage: 'admitted' });
  });

  it('continues an admission that stopped half-way', async () => {
    const c = await course();
    const b = await batch(c, { seats: 1 });
    const { enquiry } = await enquire('9811112222', c);
    const plan = { fee: 60_000_00, installments: [{ amount: 30_000_00, dueDate: '2027-01-05' }, { amount: 30_000_00, dueDate: '2027-02-05' }] };
    const admit = () => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, batchId: b, plan });
    const { studentId } = (await admit().expect(201)).body;
    // As if the server had stopped after the first bill.
    const [, second] = await FeeInvoice.find({ workspaceId: ws }).sort({ dueDate: 1 });
    await FeeInvoice.deleteOne({ _id: second!._id, workspaceId: ws });
    await Enrolment.updateOne({ workspaceId: ws }, { $set: { billed: false } });
    await Admission.updateOne({ workspaceId: ws }, { $set: { done: false } });
    await Enquiry.updateOne({ workspaceId: ws }, { $set: { status: 'open', stage: 'demo', studentId: null } });
    expect((await admit().expect(201)).body.studentId).toBe(studentId);
    expect(await FeeInvoice.countDocuments({ workspaceId: ws })).toBe(2);
    expect(await Student.countDocuments({ workspaceId: ws })).toBe(1);
    // A seat left behind by an admission that never finished is given back when the batch looks full.
    await Batch.updateOne({ workspaceId: ws }, { $set: { seats: 2 }, $push: { seatHolders: { studentId: new Types.ObjectId(), at: new Date(Date.now() - 3_600_000) } } });
    await student(c, b);
  });

  it('never gives away more seats than there are', async () => {
    const c = await course();
    const b = await batch(c, { seats: 2 });
    const list = [];
    for (let i = 0; i < 6; i++) list.push((await enquire(`981111220${i}`, c)).enquiry.id);
    const all = await Promise.all(list.map((id, i) => post(`/enquiries/${id}/admit`, { studentName: `S${i}`, courseId: c, batchId: b })));
    expect(all.filter((r) => r.status === 201)).toHaveLength(2);
    expect(all.filter((r) => r.body.error?.code === 'BATCH_FULL')).toHaveLength(4);
    expect(await Student.countDocuments({ workspaceId: ws })).toBe(2);
    expect(await Enrolment.countDocuments({ workspaceId: ws, status: 'active' })).toBe(2);
    // One leaves: the seat is free again.
    const s = (await get('/students')).body.students[0].id as string;
    const e = (await get(`/students/${s}`)).body.enrolments[0].id as string;
    await post(`/students/${s}/enrolments/${e}/end`, { as: 'left', reason: 'Moved' }).expect(200);
    const waiting = list[all.findIndex((r) => r.status === 409)]!;
    await post(`/enquiries/${waiting}/admit`, { studentName: 'Next', courseId: c, batchId: b }).expect(201);
    await api().patch(url(`/batches/${b}`)).set(as(owner)).send({ seats: 1 }).expect(400);
  });
});

describe('roles', () => {
  it('lets only people who manage fees charge less', async () => {
    const c = await course();
    const counsellor = await staff('counsellor');
    const { enquiry } = await enquire('9811112222', c, {}, counsellor);
    const admit = (plan: object) => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, plan }, counsellor);
    await admit({ fee: 60_000_00, discount: 1_00, installments: [{ amount: 59_999_00, dueDate: '2027-01-05' }] }).expect(403);
    await admit({ fee: 100, installments: [{ amount: 100, dueDate: '2027-01-05' }] }).expect(403);
    await admit({ fee: 60_000_00, installments: [{ amount: 100, dueDate: '2027-01-05' }] }).expect(400);
    await admit({ fee: 60_000_00, installments: [{ amount: 60_000_00, dueDate: '2027-01-05' }] }).expect(201);
  });

  it('shows a counsellor their own and unassigned enquiries only', async () => {
    const c = await course();
    const [a, b] = [await staff('counsellor'), await staff('counsellor')];
    const mine = (await enquire('9811112222', c, {}, a)).enquiry.id as string;
    await enquire('9822223333', c);
    expect((await get('/enquiries?view=list', a)).body.total).toBe(2);
    expect((await get('/enquiries?view=list', b)).body.total).toBe(1);
    await get(`/enquiries/${mine}`, b).expect(404);
    await post('/enquiries', { phone: '9811112222', courseId: c }, b).expect(409);
    await api().patch(url(`/enquiries/${mine}`)).set(as(a)).send({ ownerId: b.id }).expect(403);
  });

  it('keeps teachers to their batches, without fees, numbers or leads', async () => {
    const teacher = await staff('teacher');
    const c = await course();
    const mine = await batch(c, { teacherId: teacher.id });
    const other = await batch(c, { name: 'Batch B' });
    const [a, b] = [await student(c, mine, '9811112222', 'Asha'), await student(c, other, '9822223333', 'Binu')];
    expect((await get('/students', teacher).expect(200)).body.students).toMatchObject([{ id: a, phone: null, due: null, guardianName: '' }]);
    const view = (await get(`/students/${a}`, teacher).expect(200)).body;
    expect(view).toMatchObject({ student: { contact: null, phone: null }, timeline: null, files: [], referred: null });
    expect((await get('/courses', teacher)).body.courses[0].fee).toBeNull();
    expect((await get('/today', teacher)).body).toMatchObject({ admissions: null, fees: null, fewSeats: null });
    await get(`/students/${b}`, teacher).expect(404);
    await get(`/batches/${other}`, teacher).expect(404);
    await get(`/attendance?batchId=${other}`, teacher).expect(404);
    await get('/enquiries', teacher).expect(403);
    await get('/reports', teacher).expect(403);
    await post(`/students/${a}/notes`, { kind: 'note', text: 'x' }, teacher).expect(403);
  });

  it('lets the accountant see students but not enquiries or attendance', async () => {
    const accountant = await staff('accountant');
    const s = await student(await course(), null);
    await get(`/students/${s}`, accountant).expect(200);
    await get('/enquiries', accountant).expect(403);
    await get('/attendance/low', accountant).expect(403);
    await post(`/students/${s}/charges`, { title: 'Books', amount: 500_00, dueDate: '2027-01-05' }, accountant).expect(201);
    await post(`/students/${s}/charges`, { title: 'Books', amount: 500_00, dueDate: '2027-01-05' }, await staff('counsellor')).expect(403);
  });
});

describe('separate businesses', () => {
  it('never reaches another workspace or the other panel', async () => {
    const c = await course();
    const b = await batch(c);
    const s = await student(c, b);
    const { enquiry } = await enquire('9811112222', c);
    const clinic = await make(owner, 'clinic');
    await api().get(url('/students', clinic)).set(as(owner)).expect(403);

    const stranger = await signup();
    await api().get(url('/students')).set(as(stranger)).expect(404);
    const theirs = await make(stranger, 'education');
    const them = (p: string) => api().get(url(p, theirs)).set(as(stranger));
    for (const p of [`/students/${s}`, `/batches/${b}`, `/enquiries/${enquiry.id}`, `/attendance?batchId=${b}`]) await them(p).expect(404);
    expect((await them('/students').expect(200)).body.total).toBe(0);
    const theirCourse = (await api().post(url('/courses', theirs)).set(as(stranger)).send({ name: 'X', fee: 1 }).expect(201)).body.course.id;
    // Ids of another business are refused inside a request too.
    await api().post(url('/students', theirs)).set(as(stranger)).send({ name: 'A', phone: '9811112222', courseId: theirCourse, batchId: b, key: 'form-xxxx' }).expect(404);
    await api().post(url('/batches', theirs)).set(as(stranger)).send({ courseId: c, name: 'A', teacherId: null, room: '', seats: 1, slots: [], startDate: '2026-01-01', endDate: null }).expect(404);
  });
});

describe('batches', () => {
  it('warns when the teacher or room is taken', async () => {
    const c = await course();
    const teacher = await staff('teacher');
    await batch(c, { teacherId: teacher.id, room: 'R1', slots: [{ day: 1, start: '10:00', end: '11:00' }] });
    const next = { courseId: c, name: 'B', teacherId: teacher.id, room: '', seats: 5, slots: [{ day: 1, start: '10:30', end: '11:30' }], startDate: '2026-01-01', endDate: null };
    expect((await post('/batches', next).expect(409)).body.error.code).toBe('TIMETABLE_CLASH');
    await post('/batches', { ...next, teacherId: null, room: 'r1' }).expect(409);
    await post('/batches', { ...next, slots: [{ day: 1, start: '11:00', end: '12:00' }] }).expect(201);
    await post('/batches', { ...next, allowClash: true }).expect(201);
    await post('/batches', { ...next, teacherId: owner.id.replace(/./g, 'a') }).expect(400);
  });

  it('moves a student, closes a batch and starts the next course', async () => {
    const c = await course();
    const [a, b] = [await batch(c), await batch(c, { name: 'Batch B', seats: 1 })];
    const s = await student(c, a);
    const e = (await get(`/students/${s}`)).body.enrolments[0].id as string;
    await post(`/students/${s}/enrolments/${e}/move`, { batchId: b }).expect(200);
    expect((await Batch.find({ workspaceId: ws }).sort({ name: 1 }).lean()).map((x) => x.seatHolders.length)).toEqual([0, 1]);
    await post(`/students/${s}/enrolments`, { courseId: c, key: 'form-same' }).expect(409);
    expect((await post(`/batches/${b}/close`, {}).expect(200)).body.completed).toBe(1);
    expect((await get(`/students/${s}`)).body.student.status).toBe('completed');
    const next = await course('NEET 2');
    const join = () => post(`/students/${s}/enrolments`, { courseId: next, key: 'form-next', welcome: false });
    await join().expect(201);
    await join().expect(200);
    expect((await get(`/students/${s}`)).body).toMatchObject({ student: { status: 'active' }, enrolments: [{ status: 'active' }, { status: 'completed' }] });
  });
});

describe('attendance and tests', () => {
  it('keeps one record a day and tells a parent once', async () => {
    await connect();
    await say('hello');
    const c = await course();
    const b = await batch(c);
    const s = await student(c, b, `+${PARENT}`);
    const quiet = await student(c, b, '9822223333', 'Binu');
    const day = await today();
    const save = (status: string, u = owner) => api().put(url('/attendance')).set(as(u)).send({ batchId: b, day, marks: [{ studentId: s, status }, { studentId: quiet, status: 'present' }] });
    const before = fake.sent.length;
    const both = await Promise.all([save('absent'), save('absent')]);
    expect(both.flatMap((r) => r.body.messages)).toEqual([{ sent: true, studentId: s, name: 'Asha' }]);
    expect((await save('absent').expect(200)).body.messages).toEqual([]);
    await save('present').expect(200);
    expect((await save('absent').expect(200)).body.messages).toEqual([]);
    // The absence once, and one correction when it was changed to present.
    expect(fake.sent.length).toBe(before + 2);
    expect(await Attendance.countDocuments({ workspaceId: ws })).toBe(1);

    // This parent never wrote and no template is chosen: the answer says why nothing went out, and it can be tried again.
    const r = await api().put(url('/attendance')).set(as(owner)).send({ batchId: b, day, marks: [{ studentId: quiet, status: 'absent' }] }).expect(200);
    expect(r.body.messages).toMatchObject([{ sent: false, name: 'Binu', reason: expect.stringContaining('24 hours') }]);
    await api().put(url('/attendance')).set(as(owner)).send({ batchId: b, day: '2099-01-01', marks: [{ studentId: s, status: 'absent' }] }).expect(400);
    const past = await api().put(url('/attendance')).set(as(owner)).send({ batchId: b, day: '2026-02-01', marks: [{ studentId: s, status: 'absent' }] }).expect(200);
    expect(past.body).toMatchObject({ messages: [], alertsSkipped: true });
  });

  it('sends marks once, and a corrected mark again', async () => {
    await connect();
    await say('hello');
    const c = await course();
    const b = await batch(c);
    const s = await student(c, b, `+${PARENT}`);
    const t = (await post('/tests', { batchId: b, name: 'Unit 1', day: '2026-02-01', maxMarks: 50 }).expect(201)).body.test.id as string;
    const mark = (marks: number | null) => api().put(url(`/tests/${t}/marks`)).set(as(owner)).send({ results: [{ studentId: s, marks }] });
    const send = async () => (await post(`/tests/${t}/send`, {}).expect(200)).body.messages.length as number;
    await mark(51).expect(400);
    await mark(40).expect(200);
    expect([await send(), await send()]).toEqual([1, 0]);
    await mark(42).expect(200);
    expect(await send()).toBe(1);
  });
});

it('reports the way from enquiry to admission, and says when ad spend is missing', async () => {
  const c = await course();
  const { enquiry } = await enquire('9811112222', c, { source: 'referral' });
  await enquire('9822223333', c, { source: 'walk_in' });
  await api().post(`/api/workspaces/${ws}/appointments`).set(as(owner)).send({ contactId: enquiry.contact.id, service: 'Demo class', startAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(201);
  expect((await get(`/enquiries/${enquiry.id}`)).body.enquiry.demo).toMatchObject({ service: 'Demo class' });
  await post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, plan: { fee: 60_000_00, installments: [{ amount: 60_000_00, dueDate: '2020-01-05' }] } }).expect(201);
  const r = (await get('/reports').expect(200)).body;
  expect(r.totals).toMatchObject({ enquiries: 2, demos: 1, admissions: 1 });
  expect(r.bySource).toEqual(expect.arrayContaining([{ source: 'referral', enquiries: 1, demos: 1, admissions: 1, lost: 0 }]));
  expect(r.collection).toMatchObject({ total: 0, due: 60_000_00, overdue: 60_000_00 });
  expect(r.ads).toEqual({ unavailable: 'Connect Facebook Ads to see the cost per admission.' });
});

it('keeps documents private and opens a ticket for a complaint', async () => {
  const s = await student(await course(), null);
  const file = (await api().post(url(`/students/${s}/files?label=ID`)).set(as(owner)).set('Content-Type', 'application/pdf').set('X-File-Name', 'id.pdf').send(Buffer.from('%PDF-1.4 test')).expect(201)).body.file;
  await api().get(`/api/workspaces/${ws}/private-files/${file.id}`).set(as(owner)).expect(200);
  await api().get(`/api/workspaces/${ws}/private-files/${file.id}`).set(as(await staff('teacher'))).expect(403);
  const r = await post(`/students/${s}/notes`, { kind: 'complaint', text: 'The fan is broken' }).expect(201);
  expect(r.body.ticket).toBe(1);
  expect(r.body.timeline[0]).toMatchObject({ kind: 'complaint', text: 'The fan is broken (ticket #1)' });
});
