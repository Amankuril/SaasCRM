import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Enrolment, Student } from '../src/modules/education/education.model.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { ParentConsent } from '../src/modules/privacy/privacy.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { as, done, institute, type Institute } from './eduHelpers.js';
import { api, type TestUser } from './helpers.js';

let i: Institute;
let today: string;
beforeEach(async () => {
  i = await institute();
  today = await i.today();
});
afterEach(done);

const fees = (p: string) => `/api/workspaces/${i.ws}/fees${p}`;
const privacy = (p: string) => `/api/workspaces/${i.ws}/privacy${p}`;
const send = (url: string, body: object, who: TestUser = i.owner) => api().post(url).set(as(who)).send(body);
let n = 0;

/** 100 days of course at 1,000 each, in two installments; today is day 31. */
async function joined(payments: number[], more: object = {}) {
  const start = addDays(today, -30);
  const b = await i.batch(null, `Batch ${++n}`, { startDate: start, endDate: addDays(start, 99) });
  const plan = { fee: 10_000_000, discount: 0, installments: [{ amount: 6_000_000, dueDate: start }, { amount: 4_000_000, dueDate: addDays(today, 30) }] };
  const s = await i.student(b, `Asha ${n}`);
  const e = (await Enrolment.findOne({ workspaceId: i.ws, studentId: s.id }))!;
  await Enrolment.updateOne({ _id: e._id, workspaceId: i.ws }, { $set: { startedOn: start } });
  await i.post(`/students/${s.id}/enrolments/${e.id as string}/plan`, { plan }).expect(200);
  const bills = await FeeInvoice.find({ workspaceId: i.ws, subjectId: s.id }).sort({ dueDate: 1 });
  for (const [k, amount] of payments.entries()) if (amount) await send(fees(`/invoices/${bills[k]!.id as string}/payments`), { amount, method: 'cash', key: `pay-${++n}-00000` }).expect(201);
  return { ...s, enrolmentId: e.id as string, start, bills, ...more };
}
const balances = async (studentId: string) => (await FeeInvoice.find({ workspaceId: i.ws, subjectId: studentId }).sort({ dueDate: 1 }).lean()).map((b) => [b.status, b.total, b.paid, b.refunded]);

describe('refund when a student leaves', () => {
  it('works out the days used and changes nothing until it is saved', async () => {
    const s = await joined([6_000_000, 0]);
    const r = (await i.post('/settlements/figures', { enrolmentId: s.enrolmentId, leftOn: today }).expect(200)).body;
    expect(r.figures).toMatchObject({ totalDays: 100, usedDays: 31, fee: 10_000_000, paid: 6_000_000, used: 3_100_000, keep: 0, refund: 2_900_000, owed: 0 });
    expect(r.existing).toBeNull();
    // Never came: everything back, but not the registration charge.
    const all = (await i.post('/settlements/figures', { enrolmentId: s.enrolmentId, leftOn: addDays(s.start, -1), keep: 100_000 }).expect(200)).body.figures;
    expect(all).toMatchObject({ usedDays: 0, used: 0, refund: 5_900_000 });
    await i.post('/settlements/figures', { enrolmentId: s.enrolmentId, leftOn: addDays(today, 1) }).expect(400);
    expect((await Enrolment.findOne({ _id: s.enrolmentId, workspaceId: i.ws }))!.status).toBe('active');
    expect(await balances(s.id)).toEqual([['paid', 6_000_000, 6_000_000, 0], ['open', 4_000_000, 0, 0]]);
  });

  it('ends the course, drops the open bill, and records the money given back once', async () => {
    const s = await joined([6_000_000, 1_000_000]);
    const made = (await i.post('/settlements', { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Moved to another city' }).expect(201)).body.settlement;
    expect(made).toMatchObject({ status: 'due', amount: 3_900_000, dueBy: addDays(today, 10), late: false });
    expect((await Enrolment.findOne({ _id: s.enrolmentId, workspaceId: i.ws }))!.status).toBe('left');
    expect((await Student.findOne({ _id: s.id, workspaceId: i.ws }))!.status).toBe('left');
    // What was not paid is not asked for any more.
    expect(await balances(s.id)).toEqual([['paid', 6_000_000, 6_000_000, 0], ['paid', 1_000_000, 1_000_000, 0]]);
    await i.post('/settlements', { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Again' }).expect(409);

    const pay = () => i.post(`/settlements/${made.id}/pay`, { method: 'upi', reference: 'UTR1' });
    const both = await Promise.all([pay(), pay()]);
    expect(both.some((r) => r.status === 200)).toBe(true);
    await pay().expect(409);
    const back = await FeePayment.find({ workspaceId: i.ws, subjectId: s.id, type: 'refund' }).lean();
    expect(back.map((p) => p.amount).sort()).toEqual([1_000_000, 2_900_000]);
    expect(await balances(s.id)).toEqual([['paid', 6_000_000, 6_000_000, 2_900_000], ['refunded', 1_000_000, 1_000_000, 1_000_000]]);
    expect((await i.get('/settlements?status=done').expect(200)).body).toMatchObject({ open: 0, settlements: [{ status: 'paid', paidOn: today, method: 'upi', reference: 'UTR1' }] });
    const pdf = await i.get(`/settlements/${made.id}/account.pdf`).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const told = (await i.post(`/settlements/${made.id}/tell`).expect(200)).body;
    expect(told.message).toEqual({ sent: true });
    expect(i.texts().at(-1)).toMatch(/given back the fees of .*\n\nAmount: ₹39,000/);
  });

  it('leaves only what was used and not paid', async () => {
    const s = await joined([1_000_000, 0]);
    const made = (await i.post('/settlements', { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Left' }).expect(201)).body.settlement;
    expect(made).toMatchObject({ status: 'settled', amount: 0, owed: 2_100_000 });
    expect(await balances(s.id)).toEqual([['partial', 3_100_000, 1_000_000, 0], ['cancelled', 4_000_000, 0, 0]]);
    await i.post(`/settlements/${made.id}/pay`, { method: 'cash' }).expect(409);
  });

  it('needs a reason for another amount, and never more than was paid', async () => {
    const s = await joined([6_000_000, 0]);
    const body = { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Left' };
    await i.post('/settlements', { ...body, amount: 3_500_000 }).expect(400);
    await i.post('/settlements', { ...body, amount: 6_000_001, note: 'x' }).expect(400);
    const made = (await i.post('/settlements', { ...body, amount: 3_500_000, note: 'Illness' }).expect(201)).body.settlement;
    expect(made).toMatchObject({ refund: 2_900_000, amount: 3_500_000 });
    // The family disagreed; another amount was agreed.
    await i.patch(`/settlements/${made.id}`, { amount: 7_000_000, note: 'Too much' }).expect(400);
    await i.patch(`/settlements/${made.id}`, { amount: 4_000_000, note: '' }).expect(400);
    expect((await i.patch(`/settlements/${made.id}`, { amount: 4_000_000, note: 'Agreed on the phone' }).expect(200)).body.settlement).toMatchObject({ amount: 4_000_000, status: 'due' });
    await i.post(`/settlements/${made.id}/pay`, { method: 'bank' }).expect(200);
    await i.patch(`/settlements/${made.id}`, { amount: 1, note: 'Late' }).expect(409);
    expect((await FeePayment.find({ workspaceId: i.ws, type: 'refund' }).lean()).map((p) => p.amount)).toEqual([4_000_000]);
  });

  it('waits for the owner when the institute wants approvals', async () => {
    const s = await joined([6_000_000, 0]);
    await api().patch(fees('/collections/settings')).set(as(i.owner)).send({ approvals: { enabled: true } }).expect(200);
    const accountant = await i.join('accountant');
    const made = (await i.post('/settlements', { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Left' }, accountant).expect(202)).body.settlement;
    expect(made.status).toBe('asked');
    expect((await Enrolment.findOne({ _id: s.enrolmentId, workspaceId: i.ws }))!.status).toBe('active');
    await i.post(`/settlements/${made.id}/decide`, { approve: true }, accountant).expect(403);
    await i.patch(`/settlements/${made.id}`, { amount: 1, note: 'x' }, accountant).expect(403);
    await i.post(`/settlements/${made.id}/pay`, { method: 'cash' }, accountant).expect(409);
    expect((await i.get('/settlements', accountant).expect(200)).body).toMatchObject({ open: 1, mayDecide: false });
    // Turned down: nothing changed, and it can be asked again.
    await i.post(`/settlements/${made.id}/decide`, { approve: false, note: 'Call them first' }).expect(200);
    expect(await balances(s.id)).toEqual([['paid', 6_000_000, 6_000_000, 0], ['open', 4_000_000, 0, 0]]);
    const again = (await i.post('/settlements', { enrolmentId: s.enrolmentId, leftOn: today, reason: 'Left' }, accountant).expect(202)).body.settlement;
    expect((await i.post(`/settlements/${again.id}/decide`, { approve: true }).expect(200)).body.settlement.status).toBe('due');
    await i.post(`/settlements/${again.id}/pay`, { method: 'cash' }, accountant).expect(200);
    const teacher = await i.join('teacher');
    await i.get('/settlements', teacher).expect(403);
    await i.post('/settlements/figures', { enrolmentId: s.enrolmentId, leftOn: today }, teacher).expect(403);
  });
});

describe('age and consent at admission', () => {
  const year = new Date().getFullYear();
  const add = (b: { course: string; id: string }, more: object) => i.post('/students', { name: 'Ravi', guardianName: 'Mrs Rao', phone: `98222${20_000 + ++n}`, courseId: b.course, batchId: b.id, key: `adm-${++n}-0000`, welcome: false, ...more });

  it('asks why when a coaching institute admits somebody under 16; a school does not', async () => {
    const b = await i.batch();
    const young = { birthDate: `${year - 14}-01-01` };
    expect((await add(b, young).expect(409)).body.error.code).toBe('UNDER_AGE');
    const id = (await add(b, { ...young, ageNote: 'Passed class 10' }).expect(201)).body.studentId;
    expect((await Student.findOne({ _id: id, workspaceId: i.ws }))!.events.map((e) => e.text).join()).toContain('Passed class 10');
    await add(b, { birthDate: `${year - 17}-01-01` }).expect(201);
    await add(b, {}).expect(201);
    await i.patch('/institute', { mode: 'school' }).expect(200);
    await add(b, young).expect(201);
    expect((await i.patch('/institute', { admission: { minAge: 12 } }).expect(200)).body.institute.admission).toEqual({ minAge: 12, needConsent: false, refundDays: 10, refundKeep: 0 });
    await add(b, { birthDate: `${year - 11}-12-31` }).expect(409);
  });

  it("admits nobody under 18 without a parent's consent when the institute says so", async () => {
    await i.patch('/institute', { admission: { needConsent: true } }).expect(200);
    const b = await i.batch();
    const minor = { birthDate: `${year - 17}-01-01` };
    await add(b, {}).expect(400);
    expect((await add(b, minor).expect(409)).body.error.code).toBe('CONSENT_NEEDED');
    await add(b, { ...minor, guardianName: '', consent: { method: 'signed_form' } }).expect(400);
    const id = (await add(b, { ...minor, consent: { method: 'signed_form', note: 'File 12' } }).expect(201)).body.studentId;
    expect(await ParentConsent.find({ workspaceId: i.ws, studentId: id }).lean()).toMatchObject([{ given: true, guardianName: 'Mrs Rao', method: 'signed_form', note: 'File 12' }]);
    await add(b, { birthDate: `${year - 20}-01-01` }).expect(201);
  });

  it('lets the parent answer in the portal, but not the student', async () => {
    const s = await i.student(await i.batch());
    await Student.updateOne({ _id: s.id, workspaceId: i.ws }, { $set: { birthDate: `${year - 16}-01-01`, phone: '+919811199999' } });
    await send(privacy('/consents/ask'), { studentIds: [s.id] }).expect(409);
    await i.patch('/institute', { portal: true }).expect(200);
    expect((await send(privacy('/consents/ask'), { studentIds: [s.id] }).expect(200)).body).toEqual({ sent: 1, failed: [] });
    expect(i.texts().at(-1)).toContain(`/portal/${i.ws}?child=${s.id}`);

    const at = (p: string) => `/api/public/portal/${i.ws}${p}`;
    await api().post(at('/code')).send({ phone: s.phone }).expect(200);
    const code = /(\d{6})/.exec(i.texts().at(-1) ?? '')![1];
    const session = (await api().post(at('/login')).send({ phone: s.phone, code }).expect(200)).body.session as string;
    const key = { Authorization: `Portal ${session}` };
    expect((await api().get(at(`/students/${s.id}/consent`)).set(key).expect(200)).body).toMatchObject({ minor: true, mayAnswer: true, answer: null });
    await api().post(at(`/students/${s.id}/consent`)).set(key).send({ given: true, name: '' }).expect(400);
    await api().post(at(`/students/${s.id}/consent`)).set(key).send({ given: true, name: 'Mrs Rao', relation: 'Mother' }).expect(201);
    expect((await api().get(privacy('/consents')).set(as(i.owner)).expect(200)).body.missing).toEqual([]);
    expect(await ParentConsent.find({ workspaceId: i.ws }).lean()).toMatchObject([{ method: 'portal', given: true, guardianName: 'Mrs Rao', byName: null }]);
    // Staff cannot write an answer "from the portal".
    await send(privacy(`/students/${s.id}/consent`), { given: true, guardianName: 'X', method: 'portal' }).expect(400);
    // The student signed in with their own number.
    await Student.updateOne({ _id: s.id, workspaceId: i.ws }, { $set: { phone: s.phone } });
    await api().post(at(`/students/${s.id}/consent`)).set(key).send({ given: true, name: 'Me' }).expect(409);
  });
});

describe('ready-made templates', () => {
  it('shows the texts and sends one to Meta, which then is used for its message', async () => {
    const url = (p = '') => `/api/workspaces/${i.ws}/panel/starter-templates${p}`;
    const list = (await api().get(url('?language=hi')).set(as(i.owner)).expect(200)).body.templates as { key: string; status: string | null; text: string }[];
    expect(list.map((t) => t.key)).toEqual(expect.arrayContaining(['fee_due', 'refund_ready', 'refund_paid', 'consent_ask']));
    expect(list.every((t) => t.status === null && !t.text.includes('{{'))).toBe(true);
    await send(url('/refund_paid/submit'), { language: 'en' }).expect((r) => expect(r.status).toBeLessThan(300));
    const after = (await api().get(url('?language=en')).set(as(i.owner)).expect(200)).body.templates as { key: string; status: string | null }[];
    expect(after.find((t) => t.key === 'refund_paid')!.status).toBe('PENDING');
    await send(url('/nonsense/submit'), { language: 'en' }).expect(400);
  });
});
