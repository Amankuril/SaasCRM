import mongoose, { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { AuditLog } from '../src/modules/audit/auditLog.model.js';
import { Order } from '../src/modules/commerce/commerce.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Attendance, Enquiry, Enrolment, Student, Test } from '../src/modules/education/education.model.js';
import { FbLead } from '../src/modules/fbads/fbleads.model.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { MessageMedia } from '../src/modules/messages/messageMedia.service.js';
import { Message } from '../src/modules/messages/message.model.js';
import { PrivateFile } from '../src/modules/panel/panel.model.js';
import { storePrivateFile } from '../src/modules/panel/privateFile.service.js';
import { ClinicLead, Patient, Visit } from '../src/modules/practice/practice.model.js';
import { DELETED_WITH_CONTACT, EMPTIED_WITH_CONTACT, HANDLED_ELSEWHERE } from '../src/modules/privacy/erase.service.js';
import { ParentConsent, PrivacyRequest } from '../src/modules/privacy/privacy.model.js';
import { removeOldRecordings } from '../src/modules/privacy/recordings.job.js';
import { RmCall, RmRecording } from '../src/modules/rmdialer/rm.model.js';
import { Testimonial } from '../src/modules/testimonials/testimonial.model.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

let owner: TestUser;
let ws: string;
let id: Types.ObjectId;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const url = (p: string, w = ws) => `/api/workspaces/${w}/privacy${p}`;
const get = (p: string, u = owner) => api().get(url(p)).set(as(u));
const post = (p: string, body: object = {}, u = owner) => api().post(url(p)).set(as(u)).send(body);
const make = async (panel: string, u = owner) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
const start = async (panel: string) => {
  ws = await make(panel);
  id = new Types.ObjectId(ws);
};
const contact = (name = 'Mrs Rao', phoneE164 = '+919811112222') => Contact.create({ workspaceId: id, name, phoneE164 });
const student = (contactId: Types.ObjectId, extra: object = {}) => Student.create({ workspaceId: id, number: 1, name: 'Asha', guardianName: 'Mrs Rao', contactId, joinedOn: '2026-01-01', ...extra });
const patient = (contactId: Types.ObjectId, extra: object = {}) => Patient.create({ workspaceId: id, number: 1, name: 'Meena', contactId, phoneE164: '+919811112222', allergies: 'Penicillin', ...extra });
const bill = (subjectType: string, subjectId: Types.ObjectId, status = 'paid', title = 'Root canal') => FeeInvoice.create({ workspaceId: id, number: 1, subjectType, subjectId, subjectName: 'Asha', title, items: [{ name: title, quantity: 1, price: 500 }], subtotal: 500, total: 500, paid: status === 'paid' ? 500 : 0, currency: 'INR', dueDate: '2026-01-01', status });
const praise = (subjectType: 'student' | 'patient', subjectId: Types.ObjectId, text: string) => Testimonial.create({ workspaceId: id, subjectType, subjectId, text, saidOn: '2026-01-01', permissions: [{ given: true, name: true, at: new Date() }] });
const PDF = Buffer.from('%PDF-1.4 test');
const file = (scope: 'student' | 'clinical', ownerId: Types.ObjectId) => storePrivateFile({ workspaceId: id, userId: new Types.ObjectId(owner.id), scope, ownerId, label: 'Report', name: 'scan.pdf', mimeType: 'application/pdf', data: PDF });
const ask = async (kind: string, subjectId: unknown, u = owner) => (await post('/requests', { kind, subjectId: String(subjectId), reason: 'Asked by phone' }, u).expect(201)).body.request.id as string;

beforeEach(async () => {
  owner = await signup();
});

describe("a parent's consent", () => {
  beforeEach(() => start('education'));
  it('lists active students under 18 without a yes, and records who, when and how', async () => {
    const c = await contact();
    const year = new Date().getFullYear();
    const child = await student(c._id, { birthDate: `${year - 12}-01-01` });
    await student(c._id, { number: 2, name: 'Grown', birthDate: `${year - 25}-01-01` });
    await student(c._id, { number: 3, name: 'Unknown' });
    await student(c._id, { number: 4, name: 'Gone', birthDate: `${year - 12}-01-01`, status: 'left' });
    const gaps = async () => (await get('/consents').expect(200)).body;
    expect(await gaps()).toMatchObject({ minors: 1, noBirthDate: 1, missing: [{ name: 'Asha', refused: false }] });

    const path = `/students/${child.id}/consent`;
    await post(path, { given: true, guardianName: '', method: 'signed_form' }).expect(400);
    await post(path, { given: true, guardianName: 'Mrs Rao', method: 'signed_form', at: new Date(Date.now() + 86_400_000 * 2) }).expect(400);
    await post(path, { given: true, guardianName: 'Mrs Rao', relation: 'Mother', method: 'signed_form', note: 'Form 12' }).expect(201);
    expect((await gaps()).missing).toEqual([]);
    const view = (await get(path).expect(200)).body;
    expect(view).toMatchObject({ minor: true, birthDateKnown: true, consents: [{ given: true, guardianName: 'Mrs Rao', relation: 'Mother', method: 'signed_form', by: expect.any(String) }] });
    // Taking it back is a new line; the first stays.
    await post(path, { given: false, guardianName: 'Mrs Rao', method: 'phone' }).expect(201);
    expect((await gaps()).missing).toMatchObject([{ refused: true }]);
    expect(await ParentConsent.countDocuments({ workspaceId: id })).toBe(2);
    await get('/consents', await staff('teacher')).expect(403);
    await get('/consents', await staff('accountant')).expect(403);
  });
});

describe('export of one person', () => {
  it('holds the contact’s own history, safely escaped, and nothing of others', async () => {
    await start('general');
    const [c, other] = [await contact('<script>alert(1)</script>'), await contact('Other', '+919000000000')];
    await Message.create([{ workspaceId: id, contactId: c._id, direction: 'inbound', type: 'text', content: { text: 'My message' }, status: 'received' }, { workspaceId: id, contactId: other._id, direction: 'inbound', type: 'text', content: { text: 'Not mine' }, status: 'received' }]);
    const r = await get(`/export/contact/${c.id}`).buffer(true).expect(200);
    expect(r.headers['content-disposition']).toContain('attachment');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.text).toContain('My message');
    expect(r.text).not.toContain('Not mine');
    expect(r.text).not.toContain('<script>');
    const json = (await get(`/export/contact/${c.id}?format=json`).expect(200)).body;
    expect(json.sections[0].rows).toContainEqual(['Phone', '+919811112222']);
    expect(await AuditLog.countDocuments({ workspaceId: id, action: 'privacy.exported' })).toBe(2);

    await get(`/export/contact/${c.id}`, await staff('manager')).expect(403);
    const stranger = await signup();
    const theirs = await make('general', stranger);
    await api().get(url(`/export/contact/${c.id}`, theirs)).set(as(stranger)).expect(404);
    await get(`/export/contact/${c.id}`, stranger).expect(404);
  });
  it('leaves treatment out for people who may not see it, and says so', async () => {
    await start('clinic');
    const c = await contact();
    const p = await patient(c._id);
    await Visit.create({ workspaceId: id, patientId: p._id, contactId: c._id, day: '2026-01-01', token: 1, arrivedAt: new Date(), diagnosis: 'Caries', service: 'Root canal' });
    await bill('patient', p._id);
    await file('clinical', p._id);
    await praise('patient', p._id, 'Very kind doctor');
    await praise('patient', new Types.ObjectId(), 'Somebody else said this');
    const full = (await get(`/export/patient/${p.id}`).buffer(true).expect(200)).text;
    for (const word of ['Penicillin', 'Caries', 'Root canal', 'scan.pdf', 'Very kind doctor', 'Words, name']) expect(full).toContain(word);
    expect(full).not.toContain('Somebody else');
    const part = (await get(`/export/patient/${p.id}`, await staff('admin')).buffer(true).expect(200)).text;
    for (const word of ['Penicillin', 'Caries', 'Root canal', 'scan.pdf']) expect(part).not.toContain(word);
    expect(part).toContain('are not in this file');
    await get(`/export/patient/${p.id}`, await staff('doctor')).expect(403);
  });
});

describe('delete requests', () => {
  it('knows what to do with every collection that belongs to a contact', () => {
    const lists = [...DELETED_WITH_CONTACT, ...Object.keys(EMPTIED_WITH_CONTACT), ...HANDLED_ELSEWHERE];
    const unknown = Object.values(mongoose.models).filter((m) => m.schema.path('contactId') && m.schema.path('workspaceId') && !lists.includes(m.modelName)).map((m) => m.modelName);
    expect(unknown).toEqual([]);
  });

  it('deletes a contact after approval, keeps orders, and leaves others alone', async () => {
    await start('general');
    const [c, other] = [await contact(), await contact('Other', '+919000000000')];
    const q = { workspaceId: id, contactId: c._id };
    for (const x of [c, other]) {
      await Message.create({ workspaceId: id, contactId: x._id, direction: 'inbound', type: 'text', content: { text: 'Hi' }, status: 'received' });
      await Conversation.create({ workspaceId: id, contactId: x._id });
      await MessageMedia.create({ workspaceId: id, messageId: new mongoose.Types.ObjectId(), contactId: x._id, gridId: new mongoose.Types.ObjectId(), mimeType: 'image/png', size: 1 });
    }
    await RmCall.create({ ...q, rmCallId: 'a', phoneE164: c.phoneE164, contactName: 'Mrs Rao', callAt: new Date(), durationSeconds: 60, recordingUrl: 'https://x/1', raw: { n: c.phoneE164 } });
    await RmRecording.create({ ...q, rmRecordingId: 'r', phoneE164: c.phoneE164 });
    await FbLead.create({ ...q, leadgenId: 'l', name: 'Mrs Rao', normalizedPhone: c.phoneE164, fieldData: [{ name: 'phone', values: [c.phoneE164] }] });
    await Order.create({ ...q, number: 1, items: [{ sku: 'a', name: 'Kit', quantity: 1, price: 100 }], currency: 'INR', total: 100, status: 'delivered' });

    const [admin, agent] = [await staff('admin'), await staff('agent')];
    const req = await ask('contact', c.id, agent);
    expect((await post('/requests', { kind: 'contact', subjectId: c.id }).expect(409)).body.error.code).toBe('ALREADY_REQUESTED');
    await post(`/requests/${req}/approve`, {}, agent).expect(403);
    const plan = (await get(`/requests/${req}/preview`).expect(200)).body;
    expect(plan.blockers).toEqual([]);
    expect(plan.keeps.join(' ')).toContain('1 order');
    expect(await Contact.exists({ _id: c._id, workspaceId: id })).toBeTruthy();

    const done = (await post(`/requests/${req}/approve`, {}, admin).expect(200)).body.request;
    expect((await MessageMedia.find({ workspaceId: id }).lean()).map((x) => String(x.contactId))).toEqual([other.id]);
    expect(done).toMatchObject({ status: 'done', label: 'Contact', reason: '' });
    expect(await Contact.distinct('name', { workspaceId: id })).toEqual(['Other']);
    for (const m of [Message, Conversation]) expect(await m.countDocuments({ workspaceId: id })).toBe(1);
    expect(await RmRecording.countDocuments({ workspaceId: id })).toBe(0);
    expect(await Order.countDocuments({ workspaceId: id })).toBe(1);
    expect(await RmCall.findOne({ workspaceId: id }).lean()).toMatchObject({ durationSeconds: 60, phoneE164: null, contactName: null, recordingUrl: null, raw: null });
    expect(JSON.stringify(await FbLead.findOne({ workspaceId: id }).lean())).not.toMatch(/Rao|9811112222/);
    // Neither the request nor the activity log keeps the person.
    expect(JSON.stringify([await PrivacyRequest.find({ workspaceId: id }).lean(), await AuditLog.find({ workspaceId: id, action: /^privacy/ }).lean()])).not.toMatch(/Rao|9811112222/);
    await post(`/requests/${req}/approve`, {}, admin).expect(409);
  });

  it('an admin cannot approve their own, a refusal needs a reason, and a request can be taken back', async () => {
    await start('general');
    const c = await contact();
    const [admin, agent] = [await staff('admin'), await staff('agent')];
    const a = await ask('contact', c.id, admin);
    await post(`/requests/${a}/approve`, {}, admin).expect(403);
    await post(`/requests/${a}/reject`, {}).expect(400);
    await post(`/requests/${a}/reject`, { reason: 'Open complaint' }).expect(200);
    const b = await ask('contact', c.id, admin);
    expect((await get('/requests', agent).expect(200)).body.requests).toEqual([]);
    await post(`/requests/${b}/cancel`, {}, agent).expect(404);
    await post(`/requests/${b}/cancel`, {}, admin).expect(200);
    await post(`/requests/${b}/approve`).expect(409);
    expect(await Contact.countDocuments({ workspaceId: id })).toBe(1);
    const stranger = await signup();
    const theirs = await make('general', stranger);
    await api().post(url('/requests', theirs)).set(as(stranger)).send({ kind: 'contact', subjectId: c.id }).expect(404);
    await api().post(url(`/requests/${a}/approve`, theirs)).set(as(stranger)).send({}).expect(404);
  });

  it('student: waits for open bills and courses, then keeps only the money', async () => {
    await start('education');
    const c = await contact();
    const s = await student(c._id);
    const friend = await student(c._id, { number: 2, name: 'Friend', referredBy: s._id });
    const ids = { workspaceId: id, batchId: new Types.ObjectId(), day: '2026-01-02' };
    const e = await Enrolment.create({ workspaceId: id, studentId: s._id, courseId: new Types.ObjectId(), startedOn: '2026-01-01' });
    await Attendance.create({ ...ids, marks: [{ studentId: s._id, status: 'present' }, { studentId: friend._id, status: 'absent' }] });
    await Test.create({ ...ids, name: 'T', maxMarks: 10, results: [{ studentId: s._id, marks: 5 }, { studentId: friend._id, marks: 6 }] });
    await Enquiry.create({ workspaceId: id, contactId: c._id, studentName: 'Asha', studentId: s._id, status: 'admitted' });
    const inv = await bill('student', s._id, 'open', 'Fees');
    await FeePayment.create({ workspaceId: id, invoiceId: inv._id, subjectId: s._id, type: 'payment', amount: 100, method: 'cash', receipt: 1, day: '2026-01-01', key: 'k' });
    await file('student', s._id);
    await praise('student', s._id, 'Good teachers');
    await praise('student', friend._id, 'I passed');

    const contactRequest = await ask('contact', c.id);
    expect((await post(`/requests/${contactRequest}/approve`).expect(409)).body.error.code).toBe('DELETE_BLOCKED');
    const req = await ask('student', s.id, await staff('counsellor'));
    expect((await get(`/requests/${req}/preview`).expect(200)).body.blockers).toHaveLength(2);
    expect((await post(`/requests/${req}/approve`).expect(409)).body.error.code).toBe('DELETE_BLOCKED');
    expect(await Student.countDocuments({ workspaceId: id })).toBe(2);

    await Enrolment.updateOne({ _id: e._id, workspaceId: id }, { status: 'completed' });
    await FeeInvoice.updateOne({ _id: inv._id, workspaceId: id }, { status: 'paid', paid: 500 });
    expect((await post(`/requests/${req}/approve`).expect(200)).body.request.label).toBe('Student #1');
    expect(await Student.find({ workspaceId: id }).lean()).toMatchObject([{ name: 'Friend', referredBy: null }]);
    expect((await Attendance.findOne({ workspaceId: id }).lean())!.marks).toMatchObject([{ status: 'absent' }]);
    expect((await Test.findOne({ workspaceId: id }).lean())!.results).toMatchObject([{ marks: 6 }]);
    for (const [m, left] of [[Enrolment, 0], [PrivateFile, 0], [FeeInvoice, 1], [FeePayment, 1], [Contact, 1]] as const) expect([m.modelName, await (m as typeof Contact).countDocuments({ workspaceId: id })]).toEqual([m.modelName, left]);
    expect(await Enquiry.countDocuments({ workspaceId: id, studentId: s._id })).toBe(0);
    expect((await Testimonial.find({ workspaceId: id }).lean()).map((t) => t.text)).toEqual(['I passed']);
    expect(await mongoose.connection.db!.collection('privateFiles.files').countDocuments()).toBe(0);
  });

  it('patient: treatment records stay for the set years', async () => {
    await start('clinic');
    const c = await contact();
    const p = await patient(c._id);
    const now = new Date();
    await Visit.create({ workspaceId: id, patientId: p._id, contactId: c._id, day: '2024-01-01', token: 1, arrivedAt: new Date(now.getTime() - 2 * 365 * 86_400_000) });
    await Appointment.create({ workspaceId: id, contactId: c._id, patientId: p._id, service: 'Check', startAt: new Date(now.getTime() - 86_400_000) });
    await bill('patient', p._id);
    await praise('patient', p._id, 'Thank you');
    const other = await contact('Ravi', '+919811113333');
    const sent = await patient(other._id, { number: 2, name: 'Ravi', phoneE164: '+919811113333', referredBy: p._id, referredAt: now });
    await ClinicLead.create({ workspaceId: id, contactId: other._id, referredBy: p._id, referredAt: now });
    const req = await ask('patient', p.id, await staff('receptionist'));
    const blocked = (await post(`/requests/${req}/approve`).expect(409)).body.error;
    expect(blocked.message).toContain('Treatment records are kept until');
    await api().put(url('/settings')).set(as(owner)).send({ medicalYears: 1 }).expect(200);
    await post(`/requests/${req}/approve`).expect(200);
    expect([await Patient.countDocuments({ workspaceId: id }), await Visit.countDocuments({ workspaceId: id }), await Appointment.countDocuments({ workspaceId: id }), await FeeInvoice.countDocuments({ workspaceId: id }), await Testimonial.countDocuments({ workspaceId: id })]).toEqual([1, 0, 0, 1, 0]);
    expect((await Patient.findOne({ _id: sent._id, workspaceId: id }))!.referredBy).toBeNull();
    expect((await ClinicLead.findOne({ workspaceId: id }))!.referredBy).toBeNull();
  });
});

describe('call recordings', () => {
  it('stay until a business sets a limit, and then only links older than it go', async () => {
    await start('general');
    const other = await signup();
    const theirs = new Types.ObjectId(await make('general', other));
    const old = new Date(Date.now() - 100 * 86_400_000);
    for (const [w, n] of [[id, 'a'], [theirs, 'b']] as const) {
      await RmCall.create([{ workspaceId: w, rmCallId: `${n}1`, callAt: old, recordingUrl: 'https://x/1' }, { workspaceId: w, rmCallId: `${n}2`, callAt: new Date(), recordingUrl: 'https://x/2' }]);
      await RmRecording.create([{ workspaceId: w, rmRecordingId: `${n}1`, recordedAt: old }, { workspaceId: w, rmRecordingId: `${n}2`, recordedAt: new Date() }]);
    }
    await removeOldRecordings();
    expect(await RmRecording.countDocuments({ workspaceId: id })).toBe(2);
    await api().put(url('/settings')).set(as(await staff('manager'))).send({ recordingDays: 90 }).expect(403);
    await api().put(url('/settings')).set(as(owner)).send({ recordingDays: 5 }).expect(400);
    expect((await api().put(url('/settings')).set(as(owner)).send({ recordingDays: 90 }).expect(200)).body.settings).toEqual({ recordingDays: 90, medicalYears: 3 });
    await removeOldRecordings();
    const links = async (w: Types.ObjectId) => [await RmRecording.countDocuments({ workspaceId: w }), await RmCall.countDocuments({ workspaceId: w, recordingUrl: { $ne: null } }), await RmCall.countDocuments({ workspaceId: w })];
    expect(await links(id)).toEqual([1, 1, 2]);
    expect(await links(theirs)).toEqual([2, 2, 2]);
  });
});
