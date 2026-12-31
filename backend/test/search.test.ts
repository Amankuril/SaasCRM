import { beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Batch, Enrolment, Enquiry, Student } from '../src/modules/education/education.model.js';
import { FeeInvoice } from '../src/modules/fees/fees.model.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { Doctor } from '../src/modules/appointments/clinic.model.js';
import { Patient, Visit } from '../src/modules/practice/practice.model.js';
import { addMember, api, signup, type TestUser } from './helpers.js';
import { Types } from 'mongoose';

let owner: TestUser;
let ws: string;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const make = async (panel: string, u = owner) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
interface Hit { kind: string; id: string; name: string; phone: string | null; detail: string; chatId: string | null; contactId: string | null; bill: { id: string; amount: number } | null }
const find = async (q: string, u = owner, id = ws) => (await api().get(`/api/workspaces/${id}/search`).query({ q }).set(as(u)).expect(200)).body.results as Hit[];
const names = (hits: Hit[], kind?: string) => hits.filter((h) => !kind || h.kind === kind).map((h) => h.name);
const contact = (name: string, phoneE164: string, extra: object = {}) => Contact.create({ workspaceId: ws, name, phoneE164, ...extra });
const bill = (subjectType: string, subjectId: Types.ObjectId, number: number) => FeeInvoice.create({ workspaceId: ws, number, subjectType, subjectId, subjectName: 'x', title: 'Fee', items: [{ name: 'Fee', quantity: 1, price: 500 }], subtotal: 500, total: 500, paid: 100, currency: 'INR', dueDate: '2026-01-01', status: 'partial' });

beforeEach(async () => {
  owner = await signup();
});

describe('any business', () => {
  beforeEach(async () => {
    ws = await make('general');
  });
  it('finds people by part of a name or number, best first, and treats symbols as text', async () => {
    await contact('Ravi Kumar', '+919876543210');
    await contact('Gauravi Shah', '+919000000001');
    await contact('Hidden', '+919876500000', { callingOnly: true });
    expect(names(await find('ravi'))).toEqual(['Ravi Kumar', 'Gauravi Shah']);
    expect(names(await find('098765 43210'))).toEqual(['Ravi Kumar']);
    expect(names(await find('98765'))).toEqual(['Ravi Kumar']);
    expect(await find('.*')).toEqual([]);
    await api().get(`/api/workspaces/${ws}/search`).query({ q: 'a' }).set(as(owner)).expect(400);
    const many = Array.from({ length: 30 }, (_, i) => ({ workspaceId: ws, name: `Same ${i}`, phoneE164: `+9170000000${10 + i}` }));
    await Contact.insertMany(many);
    expect(await find('same')).toHaveLength(8);
  });
  it('links a chat only for people who may read it', async () => {
    const c = await contact('Ravi', '+919876543210');
    const [mine, other] = [await staff('agent'), await staff('agent')];
    const chat = await Conversation.create({ workspaceId: ws, contactId: c._id, assigneeId: mine.id });
    expect((await find('ravi', mine))[0]!.chatId).toBe(chat.id);
    expect((await find('ravi', other))[0]).toMatchObject({ name: 'Ravi', chatId: null });
  });
  it('never crosses businesses', async () => {
    await contact('Ravi', '+919876543210');
    const stranger = await signup();
    const theirs = await make('general', stranger);
    expect(await find('ravi', stranger, theirs)).toEqual([]);
    await api().get(`/api/workspaces/${ws}/search`).query({ q: 'ravi' }).set(as(stranger)).expect(404);
  });
});

describe('Education', () => {
  let asha: Types.ObjectId;
  let teacher: TestUser;
  beforeEach(async () => {
    ws = await make('education');
    teacher = await staff('teacher');
    const parent = await contact('Mrs Rao', '+919811112222');
    asha = (await Student.create({ workspaceId: ws, number: 1, name: 'Asha', guardianName: 'Mrs Rao', contactId: parent._id, joinedOn: '2026-01-01' }))._id;
    const kiran = await Student.create({ workspaceId: ws, number: 2, name: 'Ashok', guardianName: 'Mr Das', contactId: parent._id, joinedOn: '2026-01-01' });
    const courseId = new Types.ObjectId();
    const mine = await Batch.create({ workspaceId: ws, courseId, name: 'A', teacherId: teacher.id, seats: 5, startDate: '2026-01-01' });
    const other = await Batch.create({ workspaceId: ws, courseId, name: 'B', seats: 5, startDate: '2026-01-01' });
    await Enrolment.create([{ workspaceId: ws, studentId: asha, courseId, batchId: mine._id, startedOn: '2026-01-01' }, { workspaceId: ws, studentId: kiran._id, courseId, batchId: other._id, startedOn: '2026-01-01' }]);
    await bill('student', asha, 1);
  });
  it('finds students by name, parent, phone or number, with the unpaid bill', async () => {
    expect(names(await find('ash'), 'student')).toEqual(['Asha', 'Ashok']);
    expect(names(await find('rao'), 'student')).toEqual(['Asha']);
    const [hit] = (await find('9811112222')).filter((h) => h.name === 'Asha');
    expect(hit).toMatchObject({ phone: '+919811112222', detail: 'Mrs Rao', bill: { amount: 400 } });
  });
  it('shows a teacher only their own students, without phone, parent or bill', async () => {
    const hits = await find('ash', teacher);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ name: 'Asha', phone: null, detail: '', contactId: null, chatId: null, bill: null });
    expect(await find('rao', teacher)).toEqual([]);
    expect(await find('9811112222', teacher)).toEqual([]);
  });
  it('shows a counsellor their own and free enquiries, and an accountant no contacts or enquiries', async () => {
    const [a, b, acc] = [await staff('counsellor'), await staff('counsellor'), await staff('accountant')];
    const c = await contact('Neha', '+919822223333');
    // The panel makes an enquiry of every new contact.
    await Enquiry.deleteMany({ workspaceId: ws });
    await Enquiry.create([{ workspaceId: ws, contactId: c._id, studentName: 'Neha One', ownerId: a.id }, { workspaceId: ws, contactId: c._id, studentName: 'Neha Two', ownerId: b.id }, { workspaceId: ws, contactId: c._id, studentName: 'Neha Free' }]);
    expect(names(await find('neha', a), 'enquiry')).toEqual(['Neha Free', 'Neha One']);
    expect(names(await find('neha'), 'enquiry')).toHaveLength(3);
    expect(await find('neha', acc)).toEqual([]);
    expect(names(await find('asha', acc))).toEqual(['Asha']);
  });
});

describe('Clinic', () => {
  it('shows a doctor only their own patients, and nobody anything clinical', async () => {
    ws = await make('clinic');
    const [doctor, desk, accountant] = [await staff('doctor'), await staff('receptionist'), await staff('accountant')];
    const d = await Doctor.create({ workspaceId: ws, name: 'Dr A', userId: doctor.id });
    const c = await contact('Meena Family', '+919833334444');
    const base = { workspaceId: ws, contactId: c._id, phoneE164: c.phoneE164, allergies: 'Penicillin', clinicalNotes: 'Diabetes' };
    const [seen] = await Patient.create([{ ...base, number: 1, name: 'Meena' }, { ...base, number: 2, name: 'Meenal' }, { ...base, number: 3, name: 'Meena Old', archived: true }], { ordered: true });
    await Visit.create({ workspaceId: ws, patientId: seen!._id, contactId: c._id, doctorId: d._id, day: '2026-01-01', token: 1, arrivedAt: new Date(), diagnosis: 'Meena-secret', service: 'Root canal' });
    await bill('patient', seen!._id, 1);
    expect(names(await find('meena'), 'patient')).toEqual(['Meena', 'Meenal']);
    expect(names(await find('meena', desk), 'patient')).toEqual(['Meena', 'Meenal']);
    const own = await find('meena', doctor);
    expect(own.map((h) => [h.kind, h.name, h.bill])).toEqual([['patient', 'Meena', null]]);
    expect((await find('9833334444', accountant)).map((h) => h.kind)).toEqual(['patient', 'patient']);
    for (const q of ['penicillin', 'diabetes', 'meena-secret', 'root canal']) expect(await find(q)).toEqual([]);
    expect(JSON.stringify(await find('meena'))).not.toMatch(/Penicillin|Diabetes|Root canal/);
  });
});
