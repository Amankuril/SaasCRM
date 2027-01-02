import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Plan } from '../src/modules/billing/billing.model.js';
import { Attendance, Enquiry, Student } from '../src/modules/education/education.model.js';
import { FeePayment } from '../src/modules/fees/fees.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

/** The sample numbers of the requirements document: today is 31 December 2026 in India. */
const NOW = '2026-12-31T10:00:00Z';
let owner: TestUser;
let ws: string;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
const get = (p: string, u = owner) => api().get(edu(p)).set(as(u));
const post = (p: string, body: object, u = owner) => api().post(edu(p)).set(as(u)).send(body);
const board = async (q = '', u = owner) => (await get(`/dashboard${q}`, u).expect(200)).body;
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
const wid = () => new Types.ObjectId(ws);
const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00+05:30`);

async function enquiries(day: string, n: number, extra: object = {}) {
  for (let i = 0; i < n; i++) await Enquiry.collection.insertOne({ workspaceId: wid(), contactId: new Types.ObjectId(), studentName: `E${i}`, source: 'instagram_ad', stage: 'new', status: 'open', stageAt: at(day), ownerId: null, branchId: null, archivedAt: null, events: [], note: '', createdAt: at(day), updatedAt: at(day), ...extra } as never);
}
let receipt = 0;
const pay = (day: string, amount: number, type: 'payment' | 'refund' = 'payment', mistake = false) => FeePayment.create({ workspaceId: wid(), invoiceId: new Types.ObjectId(), subjectId: new Types.ObjectId(), type, mistake, amount: amount * 100, method: 'upi', receipt: ++receipt, day, key: `k-${receipt}` });
const sent = (day: string, n: number, time = '12:00') => Message.collection.insertMany(Array.from({ length: n }, (_, i) => ({ workspaceId: wid(), contactId: new Types.ObjectId(), direction: 'outbound', type: 'text', status: i % 2 ? 'delivered' : 'sent', content: {}, createdAt: at(day, time), updatedAt: at(day, time) })) as never[]);
let form = 0;
const student = async (course: string, batchId: string | null, startedOn: string, extra: object = {}) => (await post('/students', { name: `Student ${++form}`, phone: `98${String(10_000_000 + form)}`, courseId: course, batchId, key: `form-key-${form}`, welcome: false, startedOn, ...extra }).expect(201)).body.studentId as string;
const course = async () => (await post('/courses', { name: `NEET ${++form}`, fee: 60_000_00 }).expect(201)).body.course.id as string;
const batch = async (courseId: string, extra: object = {}) => (await post('/batches', { courseId, name: `Batch ${++form}`, teacherId: null, room: '', seats: 30, slots: [], startDate: '2026-01-01', endDate: null, ...extra }).expect(201)).body.batch.id as string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  owner = await signup();
  ws = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
  await Plan.updateOne({ code: 'trial' }, { 'limits.seats': 30 });
});
afterEach(() => void vi.useRealTimers());

describe('dashboard dates', () => {
  it('gives the sample numbers for today, the last 7 days and one day', async () => {
    const c = await course();
    await enquiries('2026-12-31', 1);
    await enquiries('2026-12-31', 1, { status: 'admitted', stage: 'admitted', closedAt: at('2026-12-31') });
    await enquiries('2026-12-28', 2);
    await enquiries('2026-12-28', 1, { status: 'admitted', stage: 'admitted', closedAt: at('2026-12-28') });
    await enquiries('2026-12-26', 1);
    await enquiries('2026-12-24', 4);
    await student(c, null, '2026-12-31');
    await student(c, null, '2026-12-28');
    await student(c, null, '2026-12-24');
    await pay('2026-12-31', 3500);
    await pay('2026-12-28', 3000);
    await pay('2026-12-28', 500, 'refund');
    await pay('2026-12-25', 2000);
    await pay('2026-12-24', 9000);
    await sent('2026-12-31', 40);
    await sent('2026-12-28', 25);
    await sent('2026-12-25', 10);
    await sent('2026-12-24', 7);
    const row = (b: { period: Record<string, { now: number }> }) => ['enquiries', 'admissions', 'conversion', 'collected', 'refunds', 'net', 'messages'].map((k) => b.period[k]!.now);
    expect(row(await board())).toEqual([2, 1, 50, 3500_00, 0, 3500_00, 40]);
    const week = await board('?from=2026-12-25&to=2026-12-31');
    expect(row(week)).toEqual([6, 2, 33, 8500_00, 500_00, 8000_00, 75]);
    expect(week.range).toMatchObject({ days: 7, previous: { from: '2026-12-18', to: '2026-12-24' } });
    // The comparison holds the seven days before.
    expect(week.period.enquiries.before).toBe(4);
    expect(week.chart.rows.map((r: { enquiries: number }) => r.enquiries)).toEqual([0, 1, 0, 3, 0, 0, 2]);
    expect(row(await board('?from=2026-12-28&to=2026-12-28'))).toEqual([3, 1, 33, 3000_00, 500_00, 2500_00, 25]);
    expect(row(await board('?from=2026-12-27&to=2026-12-27'))).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(week.admissions.sources).toEqual([{ source: 'instagram_ad', enquiries: 6, admitted: 2 }]);
  });

  it('never shows more than 100% when students join without an enquiry', async () => {
    const c = await course();
    await enquiries('2026-12-31', 1, { status: 'admitted', stage: 'admitted', closedAt: at('2026-12-31') });
    await student(c, null, '2026-12-31');
    await student(c, null, '2026-12-31');
    expect((await board()).period).toMatchObject({ enquiries: { now: 1 }, admissions: { now: 2 }, conversion: { now: 100 } });
  });

  it('refuses days to come and turned-around ranges', async () => {
    await get('/dashboard?from=2027-01-01&to=2027-01-01').expect(400);
    await get('/dashboard?from=2026-12-30&to=2027-01-02').expect(400);
    await get('/dashboard?from=2026-12-30&to=2026-12-20').expect(400);
  });

  it('counts a payment and an enquiry at 11:45 at night for that day in India', async () => {
    const c = await course();
    const s = await student(c, null, '2026-12-01');
    vi.setSystemTime(new Date('2026-12-30T18:15:00Z'));
    const bill = (await api().get(`/api/workspaces/${ws}/fees/invoices?subjectId=${s}`).set(as(owner)).expect(200)).body.invoices[0] as { id: string } | undefined;
    expect(bill).toBeUndefined();
    await post('/enquiries', { phone: '9833334444', courseId: c }).expect(201);
    await post(`/students/${s}/enrolments`, { courseId: await course(), batchId: null, startedOn: '2026-12-30', key: 'late-night-course', welcome: false, plan: { fee: 60_000_00, discount: 0, discountReason: '', installments: [{ amount: 60_000_00, dueDate: '2027-01-05' }] } }).expect((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300));
    const [invoice] = (await api().get(`/api/workspaces/${ws}/fees/invoices?subjectId=${s}`).set(as(owner)).expect(200)).body.invoices;
    await api().post(`/api/workspaces/${ws}/fees/invoices/${invoice.id}/payments`).set(as(owner)).send({ amount: 1_000_00, method: 'cash', key: 'late-night-1' }).expect((r) => expect(r.status).toBeLessThan(300));
    vi.setSystemTime(new Date(NOW));
    const day = await board('?from=2026-12-30&to=2026-12-30');
    expect(day.period.enquiries.now).toBe(1);
    expect(day.period.collected.now).toBe(1_000_00);
    expect((await board()).period).toMatchObject({ enquiries: { now: 0, before: 1 }, collected: { now: 0, before: 1_000_00 } });
  });

  it('takes money entered by mistake out of the collection', async () => {
    await pay('2026-12-31', 3500);
    await pay('2026-12-31', 1000);
    await pay('2026-12-31', 1000, 'refund', true);
    expect((await board()).period).toMatchObject({ collected: { now: 3500_00 }, refunds: { now: 0 }, net: { now: 3500_00 } });
  });

  it('shows the students and the money as they were on the last day', async () => {
    const c = await course();
    const b = await batch(c);
    const s = await student(c, b, '2026-12-10', { plan: { fee: 10_000_00, installments: [{ amount: 4_000_00, dueDate: '2026-12-20' }, { amount: 6_000_00, dueDate: '2027-01-05' }] } });
    await student(c, b, '2026-12-29');
    const bills = (await api().get(`/api/workspaces/${ws}/fees/invoices?subjectId=${s}`).set(as(owner)).expect(200)).body.invoices as { id: string; total: number }[];
    await api().post(`/api/workspaces/${ws}/fees/invoices/${bills.find((x) => x.total === 4_000_00)!.id}/payments`).set(as(owner)).send({ amount: 1_000_00, method: 'cash', key: 'part-payment-1' });
    expect((await board()).status).toMatchObject({ students: 2, active: 2, pendingFees: 9_000_00, overdueFees: 3_000_00, overdueCount: 1, dueSoon: 6_000_00 });
    expect((await board('?from=2026-12-15&to=2026-12-15')).status).toMatchObject({ students: 1, active: 1 });
    expect((await board('?from=2026-12-01&to=2026-12-01')).status).toMatchObject({ students: 0, active: 0 });
    await post(`/students/${s}/status`, { status: 'dropout', reason: 'Moved away' }).expect(200);
    expect((await board()).status).toMatchObject({ students: 2, active: 1 });
  });
});

describe('dashboard filters and roles', () => {
  it('follows the branch and batch filter', async () => {
    const c = await course();
    const branch = (await post('/branches', { name: 'Rohini' }).expect(201)).body.branch.id as string;
    const here = await batch(c, { branchId: branch });
    const there = await batch(c);
    const a = await student(c, here, '2026-12-31');
    const b = await student(c, there, '2026-12-31');
    expect((await Student.findById(a).setOptions({ skipTenantScope: true }).lean())!.branchId?.toString()).toBe(branch);
    await Attendance.create({ workspaceId: wid(), batchId: here, day: '2026-12-31', marks: [{ studentId: a, status: 'absent' }], takenBy: 'x' });
    await Attendance.create({ workspaceId: wid(), batchId: there, day: '2026-12-31', marks: [{ studentId: b, status: 'present' }], takenBy: 'x' });
    await enquiries('2026-12-31', 2, { branchId: new Types.ObjectId(branch) });
    await enquiries('2026-12-31', 1);
    expect((await board()).period).toMatchObject({ admissions: { now: 2 }, attendance: { now: 50 }, absent: { now: 1 }, enquiries: { now: 3 } });
    expect((await board(`?branchId=${branch}`)).period).toMatchObject({ admissions: { now: 1 }, attendance: { now: 0 }, absent: { now: 1 }, enquiries: { now: 2 } });
    expect((await board(`?batchId=${there}`)).period).toMatchObject({ admissions: { now: 1 }, attendance: { now: 100 }, absent: { now: 0 } });
    expect((await board(`?batchId=${there}`)).status).toMatchObject({ students: 1, active: 1 });
  });

  it('gives every role only its own parts', async () => {
    const c = await course();
    const teacher = await staff('teacher');
    const mine = await batch(c, { teacherId: teacher.id });
    await student(c, mine, '2026-12-31');
    await student(c, await batch(c), '2026-12-31');
    const counsellor = await staff('counsellor');
    await enquiries('2026-12-31', 2, { ownerId: new Types.ObjectId(counsellor.id) });
    await enquiries('2026-12-31', 3, { ownerId: new Types.ObjectId(owner.id) });
    await pay('2026-12-31', 3500);

    const t = await board('', teacher);
    expect(t.status).toMatchObject({ students: 1, active: 1, teachers: null, pendingFees: null, pendingAdmissions: null });
    expect(Object.keys(t.period).sort()).toEqual(['absent', 'admissions', 'attendance', 'marked']);
    expect([t.admissions, t.whatsapp]).toEqual([null, null]);
    expect(JSON.stringify(t.feed)).not.toContain('Fee received');

    const k = await board('', counsellor);
    expect(k.period.enquiries.now).toBe(2);
    expect(k.period).not.toHaveProperty('collected');
    expect(k.status.pendingFees).toBeNull();
    expect(k.admissions.counsellors).toBeNull();

    const p = await board('', await staff('principal'));
    expect(p.period).not.toHaveProperty('collected');
    expect(p.status).toMatchObject({ teachers: 1, pendingFees: null });
    const m = await board('', await staff('admission_manager'));
    expect(m.period.enquiries.now).toBe(5);
    expect(m.admissions.counsellors.length).toBeGreaterThan(1);
    expect(m.period).not.toHaveProperty('collected');
    const a = await board('', await staff('accountant'));
    expect(a.period.collected.now).toBe(3500_00);
    expect([a.admissions, a.whatsapp]).toEqual([null, null]);
    const r = await board('', await staff('front_desk'));
    expect(r.period).not.toHaveProperty('collected');
    await get('/dashboard/export', counsellor).expect(403);
  });

  it('saves the layout per person and exports the same numbers', async () => {
    await pay('2026-12-31', 3500);
    await api().put(edu('/dashboard/layout')).set(as(owner)).send({ order: ['money', 'today'], hidden: ['feed'] }).expect(200);
    expect((await board()).layout).toEqual({ order: ['money', 'today'], hidden: ['feed'] });
    const file = await get('/dashboard/export').buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200);
    const { readTable } = await import('../src/lib/sheet.js');
    const table = readTable(file.body as Buffer, 'xlsx', 100);
    expect(table.rows.find((x) => Object.values(x.cells)[0] === 'Fee collected')!.cells).toMatchObject({ '2026-12-31 to 2026-12-31': '3500' });
  });

  it('never shows another institute', async () => {
    await pay('2026-12-31', 3500);
    await enquiries('2026-12-31', 2);
    const other = await signup();
    await get('/dashboard', other).expect(404);
    ws = (await api().post('/api/workspaces').set(as(other)).send({ name: 'Other', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
    expect((await board('', other)).period).toMatchObject({ enquiries: { now: 0 }, collected: { now: 0 } });
  });
});
