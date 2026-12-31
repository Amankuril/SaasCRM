import { beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/modules/audit/auditLog.model.js';
import { ClinicLead } from '../src/modules/practice/practice.model.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { api, signup, type TestUser } from './helpers.js';

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let owner: TestUser;
let ws: string;
let phone = 9_812_000_000;
const make = async (u: TestUser, panel: string) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const call = (m: 'get' | 'post' | 'put' | 'patch', p: string, body?: object, u = owner, id = ws) => api()[m](`/api/workspaces/${id}${p}`).set(as(u)).send(body);
const join = async (role: string) => {
  const u = await signup();
  await WorkspaceMember.create({ workspaceId: ws, userId: u.id, role });
  return u;
};
const patient = async (name: string, body: object = { phone: String(++phone) }) => (await call('post', '/practice/patients', { name, ...body }).expect(201)).body.patient as { id: string; contactId: string };
const report = async () => (await call('get', '/panel/referrals/report').expect(200)).body.referrers;

beforeEach(async () => {
  owner = await signup();
});

describe('referrals', () => {
  it('clinic: counts leads, visits and money for the patient who sent them', async () => {
    ws = await make(owner, 'clinic');
    const [asha, ravi] = [await patient('Asha'), await patient('Ravi')];
    const leads: string[] = [];
    for (const name of ['One', 'Two']) leads.push((await call('post', '/contacts', { phone: String(++phone), name }).expect(201)).body.contact.id);
    for (const l of leads) await call('put', `/panel/referrals/leads/${l}`, { referredBy: asha.id }).expect(200);
    await call('put', `/panel/referrals/patients/${ravi.id}`, { referredBy: asha.id }).expect(200);
    await call('put', `/panel/referrals/patients/${asha.id}`, { referredBy: asha.id }).expect(400);
    await call('put', `/panel/referrals/patients/${asha.id}`, { referredBy: ravi.id }).expect(400);
    expect((await call('get', '/practice/leads')).body.leads.find((l: { id: string }) => l.id === leads[0]).referredBy).toMatchObject({ name: 'Asha' });

    // The first patient made from the lead keeps the referral, and is counted once.
    const one = await patient('One', { contactId: leads[0] });
    expect((await call('get', `/panel/referrals/patients/${one.id}`).expect(200)).body.referredBy).toMatchObject({ id: asha.id });
    expect((await call('get', `/panel/referrals/patients/${asha.id}`).expect(200)).body).toMatchObject({ referredBy: null, leads: 1 });
    await call('post', '/practice/queue/walkin', { patientId: one.id }).expect(201);
    const bill = (await call('post', '/practice/bills', { patientId: one.id, items: [{ name: 'X-ray', price: 50_000 }] }).expect(201)).body.invoice.id;
    const paid = await call('post', `/fees/invoices/${bill}/payments`, { amount: 50_000, method: 'cash', key: 'form-0001' }).expect(201);
    expect(paid.body.invoice.status).toBe('paid');
    await call('post', `/fees/invoices/${bill}/refunds`, { amount: 10_000, method: 'cash', key: 'form-0002' }).expect(201);
    expect(await report()).toEqual([{ id: asha.id, name: 'Asha', people: 3, joined: 1, received: 40_000 }]);
    await call('put', `/panel/referrals/patients/${ravi.id}`, { referredBy: null }).expect(200);
    expect((await report())[0].people).toBe(2);
  });

  it('education: counts one person once and what they paid', async () => {
    ws = await make(owner, 'education');
    const course = (await call('post', '/education/courses', { name: 'NEET', fee: 60_000_00 }).expect(201)).body.course.id;
    const by = (await call('post', '/education/students', { name: 'Asha', phone: String(++phone), courseId: course, key: 'form-0001', welcome: false }).expect(201)).body.studentId;
    const lead = String(++phone);
    const first = (await call('post', '/education/enquiries', { phone: lead, studentName: 'Kiran', courseId: course, referredBy: by }).expect(201)).body.enquiry.id;
    await call('post', '/education/enquiries', { phone: String(++phone), studentName: 'Tara', courseId: course, referredBy: by }).expect(201);
    await call('post', `/education/enquiries/${first}/admit`, { studentName: 'Kiran', courseId: course, plan: { fee: 60_000_00, installments: [{ amount: 60_000_00, dueDate: '2027-01-05' }] }, welcome: false }).expect(201);
    const bill = (await call('get', '/fees/invoices')).body.invoices[0].id;
    await call('post', `/fees/invoices/${bill}/payments`, { amount: 20_000_00, method: 'upi', key: 'form-0002' }).expect(201);
    expect(await report()).toEqual([{ id: by, name: 'Asha', people: 2, joined: 1, received: 20_000_00 }]);
  });

  it('follows the roles and never crosses workspaces', async () => {
    ws = await make(owner, 'clinic');
    const p = await patient('Asha');
    const mine = (await call('post', '/contacts', { phone: String(++phone), name: 'Taken' }).expect(201)).body.contact.id;
    await call('patch', `/practice/leads/${mine}`, { ownerId: owner.id }).expect(200);
    const desk = await join('receptionist');
    await call('get', '/panel/referrals/report', undefined, desk).expect(403);
    await call('put', `/panel/referrals/leads/${mine}`, { referredBy: p.id }, desk).expect(404);
    for (const role of ['doctor', 'accountant']) {
      const u = await join(role);
      await call('get', `/panel/referrals/patients/${p.id}`, undefined, u).expect(403);
      await call('get', '/panel/referrals/report', undefined, u).expect(403);
      await call('get', `/panel/testimonials/patients/${p.id}`, undefined, u).expect(403);
    }
    const other = await signup();
    const theirs = await make(other, 'clinic');
    const foreign = (await call('post', '/practice/patients', { name: 'Zoya', phone: String(++phone) }, other, theirs).expect(201)).body.patient.id;
    await call('put', `/panel/referrals/patients/${p.id}`, { referredBy: foreign }).expect(400);
    await call('put', `/panel/referrals/patients/${p.id}`, { referredBy: null }, other, theirs).expect(404);
    await call('get', `/panel/testimonials/patients/${p.id}`, undefined, other, theirs).expect(404);
    expect(await ClinicLead.countDocuments({ workspaceId: theirs })).toBe(0);
  });
});

describe('testimonials', () => {
  it('keeps every answer about permission, and gives none for name or photo without the first', async () => {
    ws = await make(owner, 'clinic');
    const p = await patient('Asha');
    const path = `/panel/testimonials/patients/${p.id}`;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    await call('post', path, { text: ' ', saidOn: today, permission: { given: true } }).expect(400);
    await call('post', path, { text: 'Kind staff', saidOn: '2099-01-01', permission: { given: true } }).expect(400);
    const no = (await call('post', path, { text: 'Kind staff', saidOn: today, permission: { given: false, name: true, photo: true } }).expect(201)).body.testimonial;
    expect(no).toMatchObject({ permission: { given: false, name: false, photo: false }, withdrawn: false, recordedBy: expect.any(String) });
    await call('put', `${path}/${no.id}/permission`, { given: true, name: true }).expect(200);
    const gone = (await call('put', `${path}/${no.id}/permission`, { given: false, name: true }).expect(200)).body.testimonial;
    expect(gone).toMatchObject({ permission: { given: false, name: false, photo: false }, withdrawn: true });
    expect((await call('get', path).expect(200)).body.testimonials).toHaveLength(1);
    // The words themselves are never in the audit log.
    expect(JSON.stringify(await AuditLog.find({ workspaceId: ws }).lean())).not.toContain('Kind staff');
    await call('get', `/panel/testimonials/students/${p.id}`).expect(404);
    const q = (await patient('Ravi')).id;
    await call('put', `/panel/testimonials/patients/${q}/${no.id}/permission`, { given: true }).expect(404);
  });
});
