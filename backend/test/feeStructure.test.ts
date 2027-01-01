import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writePdf } from '../src/lib/pdf.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { CollectionSettings } from '../src/modules/collections/collections.model.js';
import { feeRemindersTick } from '../src/modules/collections/reminders.service.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { addMonths } from '../src/modules/education/fee.routes.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
let n = 0;
const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
const fees = (p: string) => `/api/workspaces/${ws}/fees${p}`;
const post = (u: string, body: object = {}, who = owner) => api().post(u).set(as(who)).send(body);
const get = (u: string, who = owner) => api().get(u).set(as(who));
const patch = (u: string, body: object, who = owner) => api().patch(u).set(as(who)).send(body);
const join = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
async function classroom(size = 2) {
  const courseId = (await post(edu('/courses'), { name: `NEET ${++n}`, fee: 0 }).expect(201)).body.course.id as string;
  const batchId = (await post(edu('/batches'), { courseId, name: 'Batch A', teacherId: null, room: '', seats: 30, slots: [{ day: 1, start: '10:00', end: '11:00' }], startDate: '2026-01-01', endDate: null, allowClash: true }).expect(201)).body.batch.id as string;
  const students: string[] = [];
  for (let i = 0; i < size; i++) students.push((await post(edu('/students'), { name: `Student ${i + 1}`, phone: `98111${String(30_000 + ++n)}`, courseId, batchId, key: `form-${1000 + n}`, welcome: false }).expect(201)).body.studentId as string);
  return { courseId, batchId, students };
}
const charge = async (studentId: string, amount = 500_000, dueDate = '2030-01-10') => (await post(edu(`/students/${studentId}/charges`), { title: 'Term 1', amount, dueDate }).expect(201)).body.invoiceId as string;
const askFirst = () => patch(fees('/collections/settings'), { approvals: { enabled: true } }).expect(200);

beforeEach(async () => {
  setWhatsAppProvider((fake = new FakeProvider()));
  owner = await signup();
  ws = (await post('/api/workspaces', { name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id;
  await api().put(`/api/workspaces/${ws}/whatsapp/connection`).set(as(owner)).send({ wabaId: '9998887776665', phoneNumberId: '1112223334446', accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
});
afterEach(() => setWhatsAppProvider(undefined));

describe('fee heads and bills for a batch', () => {
  it('bills everybody once, however often the button is pressed', async () => {
    const c = await classroom(3);
    const first = (await get(edu('/fee-heads')).expect(200)).body;
    expect(first.heads).toEqual([]);
    expect(first.suggested.map((s: { name: string }) => s.name)).toContain('Transport fee');
    const head = (await post(edu('/fee-heads'), { name: 'Tuition fee', amount: 200_000, frequency: 'monthly' }).expect(201)).body.head.id;
    await post(edu('/fee-heads'), { name: 'tuition FEE' }).expect(400);
    const body = { headId: head, amount: 200_000, dueDate: '2030-01-31', times: 3, batchId: c.batchId, key: 'form-key-1' };
    expect((await post(edu('/fee-bills/preview'), { batchId: c.batchId }).expect(200)).body.count).toBe(3);
    const both = await Promise.all([post(edu('/fee-bills'), body), post(edu('/fee-bills'), body)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both.reduce((s, r) => s + r.body.created, 0)).toBe(9);
    expect((await post(edu('/fee-bills'), body).expect(201)).body).toEqual({ students: 3, created: 0, already: 9 });
    const mine = await FeeInvoice.find({ workspaceId: ws, subjectId: c.students[0] }).sort({ dueDate: 1 }).lean();
    expect(mine.map((i) => [i.title, i.dueDate, i.head])).toEqual([['Tuition fee Jan 2030', '2030-01-31', 'Tuition fee'], ['Tuition fee Feb 2030', '2030-02-28', 'Tuition fee'], ['Tuition fee Mar 2030', '2030-03-31', 'Tuition fee']]);
  });

  it('bills chosen students, and refuses what makes no sense', async () => {
    const c = await classroom(2);
    const head = (await post(edu('/fee-heads'), { name: 'Exam fee' }).expect(201)).body.head.id;
    const body = { headId: head, amount: 50_000, dueDate: '2030-01-31', key: 'form-key-2' };
    await post(edu('/fee-bills'), { ...body, batchId: c.batchId, courseId: c.courseId }).expect(400);
    await post(edu('/fee-bills'), body).expect(400);
    await post(edu('/fee-bills'), { ...body, studentIds: [c.students[0]], times: 2 }).expect(400);
    expect((await post(edu('/fee-bills'), { ...body, studentIds: [c.students[0]] }).expect(201)).body.created).toBe(1);
    const teacher = await join('teacher');
    await post(edu('/fee-bills'), { ...body, batchId: c.batchId }, teacher).expect(403);
    await get(edu('/fee-heads'), teacher).expect(403);
  });

  it('keeps the day of the month where there is one', () => {
    expect([addMonths('2027-01-31', 1), addMonths('2028-01-31', 1), addMonths('2027-11-30', 3), addMonths('2027-12-15', 12)]).toEqual(['2027-02-28', '2028-02-29', '2028-02-29', '2028-12-15']);
  });
});

describe('approvals', () => {
  it('changes nothing while they are off', async () => {
    const { students } = await classroom(1);
    const accountant = await join('accountant');
    const bill = await charge(students[0]!);
    const r = await patch(fees(`/invoices/${bill}`), { discount: 50_000 }, accountant).expect(200);
    expect(r.body).toMatchObject({ invoice: { discount: 50_000 }, needsApproval: false, approvals: [] });
  });

  it('makes an accountant ask, and carries out only what was approved', async () => {
    const { students, courseId, batchId } = await classroom(1);
    const accountant = await join('accountant');
    const manager = await join('manager');
    await askFirst();
    const bill = await charge(students[0]!);
    const url = fees(`/invoices/${bill}`);
    await patch(url, { discount: 50_000 }, accountant).expect(400);
    const asked = await patch(url, { discount: 50_000, reason: 'Scholarship' }, accountant).expect(202);
    expect(asked.body).toMatchObject({ invoice: { discount: 0 }, approvals: [{ kind: 'discount', status: 'pending', amount: 50_000 }] });
    await patch(url, { discount: 60_000, reason: 'Again' }, accountant).expect(409);
    const id = asked.body.approvals[0].id;
    await post(fees(`/approvals/${id}/decide`), { approve: true }, accountant).expect(403);
    const both = await Promise.all([post(fees(`/approvals/${id}/decide`), { approve: true }), post(fees(`/approvals/${id}/decide`), { approve: true })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await get(url).expect(200)).body.invoice).toMatchObject({ discount: 50_000, total: 450_000 });

    await post(`${url}/payments`, { amount: 450_000, method: 'cheque', reference: '00123', key: 'pay-key-1' }, accountant).expect(201);
    const refund = await post(`${url}/refunds`, { amount: 100_000, method: 'cash', note: 'Left early', key: 'ref-key-1' }, accountant).expect(202);
    expect(await FeePayment.countDocuments({ workspaceId: ws, type: 'refund' })).toBe(0);
    await post(fees(`/approvals/${refund.body.approvals[0].id}/decide`), { approve: false, note: 'No' }).expect(200);
    expect(await FeePayment.countDocuments({ workspaceId: ws, type: 'refund' })).toBe(0);
    const again = await post(`${url}/refunds`, { amount: 100_000, method: 'cash', note: 'Left early', key: 'ref-key-2' }, accountant).expect(202);
    await post(fees(`/approvals/${again.body.approvals[0].id}/decide`), { approve: true }).expect(200);
    expect(await FeePayment.find({ workspaceId: ws, type: 'refund' }).lean()).toMatchObject([{ amount: 100_000, by: expect.stringContaining('approved by') }]);

    // An admission cannot be used to get around it.
    const plan = { fee: 100_000, discount: 10_000, discountReason: 'x', installments: [{ amount: 90_000, dueDate: '2030-01-01' }] };
    await patch(edu(`/courses/${courseId}`), { fee: 100_000 }).expect(200);
    await post(edu('/students'), { name: 'New', phone: '9811144444', courseId, batchId, key: 'form-x-1', welcome: false, plan }, manager).expect(403);
    await post(edu('/students'), { name: 'New', phone: '9811144444', courseId, batchId, key: 'form-x-2', welcome: false, plan }).expect(201);
  });

  it('a request about a discount that changed meanwhile is not carried out', async () => {
    const { students } = await classroom(1);
    const accountant = await join('accountant');
    await askFirst();
    const bill = await charge(students[0]!);
    const asked = await patch(fees(`/invoices/${bill}`), { discount: 50_000, reason: 'Sibling' }, accountant).expect(202);
    await patch(fees(`/invoices/${bill}`), { discount: 20_000 }).expect(200);
    await post(fees(`/approvals/${asked.body.approvals[0].id}/decide`), { approve: true }).expect(409);
    expect((await get(fees('/approvals')).expect(200)).body).toMatchObject({ pending: 1, mayDecide: true });
    const cancel = await post(fees(`/invoices/${bill}/cancel`), { reason: 'Made twice' }, accountant).expect(202);
    expect(cancel.body.invoice.status).toBe('open');
  });
});

describe('receipts', () => {
  it('makes a PDF with its own number, and only for those who see fees', async () => {
    const { students } = await classroom(1);
    await patch(fees('/collections/settings'), { receiptFile: { enabled: true } }).expect(200);
    await Contact.updateMany({ workspaceId: ws }, { $set: { lastInboundAt: new Date('2100-01-01T00:00:00Z') } });
    const bill = await charge(students[0]!);
    const pay = (key: string) => post(fees(`/invoices/${bill}/payments`), { amount: 100_000, method: 'upi', key }).expect(201);
    await Promise.all([pay('pay-key-1'), pay('pay-key-2'), pay('pay-key-3'), pay('pay-key-1')]);
    const rows = await FeePayment.find({ workspaceId: ws }).lean();
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.receipt)).size).toBe(3);
    const url = fees(`/payments/${String(rows[0]!._id)}/receipt.pdf`);
    const pdf = await get(url).buffer(true).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = (pdf.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('Rs 1,000');
    expect(text).toContain(`No. ${rows[0]!.receipt}`);
    // The cross-reference table points at the objects.
    const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    await get(url, await join('teacher')).expect(403);
    expect(fake.uploaded.every((u) => u.mimeType === 'application/pdf')).toBe(true);
    expect(fake.uploaded).toHaveLength(3);
  });

  it('writes Hindi in Latin letters and escapes brackets', () => {
    const out = writePdf('x', [{ x: 1, y: 1, text: 'आशा शर्मा (कक्षा) ₹500' }]).toString('latin1');
    expect(out).toContain('(Aasha Sharma \\(Kaksha\\) Rs 500)');
  });
});

describe('reminder steps', () => {
  it('adds a week before and a week after when switched on, and old screens leave them alone', async () => {
    const { students } = await classroom(1);
    await Contact.updateMany({ workspaceId: ws }, { $set: { lastInboundAt: new Date('2100-01-01T00:00:00Z') } });
    const url = fees('/collections/settings');
    const now = (await get(url).expect(200)).body.reminders;
    expect(now.extra).toEqual([{ key: 'early', kind: 'message', enabled: false, days: -7 }, { key: 'late', kind: 'message', enabled: false, days: 7 }]);
    const steps = now.steps.map((s: { key: string; enabled: boolean; days: number }) => ({ key: s.key, enabled: s.enabled, days: s.days }));
    const extra = [{ key: 'early', enabled: true, days: -7 }, { key: 'late', enabled: true, days: 7 }];
    await patch(url, { reminders: { enabled: true, steps, extra: [{ key: 'early', enabled: true, days: -2 }] } }).expect(400);
    await patch(url, { reminders: { enabled: true, steps, extra } }).expect(200);
    const after = await patch(url, { reminders: { enabled: true, steps } }).expect(200);
    expect(after.body.reminders.extra.map((s: { enabled: boolean }) => s.enabled)).toEqual([true, true]);
    await CollectionSettings.updateOne({ workspaceId: ws }, { $set: { 'reminders.steps.$[].since': '2029-01-01' } });
    await charge(students[0]!, 500_000, '2030-01-10');
    for (let d = '2030-01-01'; d <= '2030-01-20'; d = addDays(d, 1)) {
      await feeRemindersTick(zonedToUtc(d, '10:00', 'Asia/Kolkata'));
      await FeeInvoice.updateMany({ workspaceId: ws }, { $set: { remindedAt: null } });
    }
    // -7, -3, 0, +3, +7; the call task of day 7 is made as well.
    expect(fake.sent).toHaveLength(5);
    expect(await FollowUp.countDocuments({ workspaceId: ws })).toBe(1);
  });
});
