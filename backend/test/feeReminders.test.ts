import { createHmac } from 'node:crypto';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { getMailer, setMailer, type MailMessage } from '../src/lib/mailer.js';
import { autopayTick } from '../src/modules/collections/autopay.service.js';
import { AutopayCharge, CollectionSettings, DEFAULT_STEPS, Mandate, ReminderRun } from '../src/modules/collections/collections.model.js';
import { feeRemindersTick } from '../src/modules/collections/reminders.service.js';
import { afterQuiet, isQuiet } from '../src/modules/collections/timing.js';
import { CommerceSettings } from '../src/modules/commerce/commerce.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { createInvoice, dayIn } from '../src/modules/fees/fees.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { FakeProvider } from './fakeProvider.js';
import { api, signup, type TestUser } from './helpers.js';

const TZ = 'Asia/Kolkata';
const FAR = new Date('2100-01-01T00:00:00Z');
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const at = (day: string, time = '10:00', tz = TZ) => zonedToUtc(day, time, tz);
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
let phones = 0;

const make = async (u: TestUser, panel = 'education', timezone = TZ) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone, country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const connect = (id: string, u: TestUser, phone: string) => api().put(`/api/workspaces/${id}/whatsapp/connection`).set(as(u)).send({ wabaId: `99${phone}`, phoneNumberId: phone, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
const url = (p: string, id = ws) => `/api/workspaces/${id}/fees${p}`;
async function bill(dueDate: string, o: { id?: string; price?: number; subjectId?: Types.ObjectId; name?: string } = {}) {
  const w = (await Workspace.findById(o.id ?? ws))!;
  const contact = await Contact.create({ workspaceId: w._id, phoneE164: `+9198${String(10_000_000 + ++phones)}`, name: 'Mrs Rao', source: 'admission', lastInboundAt: FAR });
  return createInvoice(w, { subjectType: 'student', subjectId: o.subjectId ?? new Types.ObjectId(), subjectName: o.name ?? 'Asha', contactId: contact._id, title: 'Term 1', items: [{ name: 'Fee', quantity: 1, price: o.price ?? 500_000 }], dueDate, by: null, userId: null });
}
/** Reminders on since a day, with the standard steps. */
const turnOn = (since: string, id = ws, extra: object = {}) => CollectionSettings.updateOne({ workspaceId: id }, { $set: { reminders: { enabled: true, steps: DEFAULT_STEPS.map((s) => ({ key: s.key, days: s.days, enabled: true, since })) }, quiet: { start: '20:00', end: '09:00' }, ...extra } }, { upsert: true });
const runs = (id = ws) => ReminderRun.find({ workspaceId: id }).sort({ createdAt: 1 }).lean();
const texts = () => fake.sent.map((s) => (s.message as { text?: string }).text ?? '');

beforeEach(async () => {
  setWhatsAppProvider((fake = new FakeProvider()));
  owner = await signup();
  ws = await make(owner);
  await connect(ws, owner, '1112223334446');
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  vi.restoreAllMocks();
});

describe('quiet hours', () => {
  it('runs over midnight in the local timezone', () => {
    const q = { start: '20:00', end: '09:00' };
    expect([isQuiet(at('2027-03-01', '08:59'), TZ, q), isQuiet(at('2027-03-01', '09:00'), TZ, q), isQuiet(at('2027-03-01', '20:00'), TZ, q)]).toEqual([true, false, true]);
    expect(isQuiet(at('2027-03-01', '02:00'), TZ, { start: '09:00', end: '09:00' })).toBe(false);
    expect(afterQuiet(at('2027-03-01', '22:00'), TZ, q)).toEqual(at('2027-03-02', '09:00'));
    expect(afterQuiet(at('2027-03-01', '03:00'), TZ, q)).toEqual(at('2027-03-01', '09:00'));
  });
});

describe('fee reminders', () => {
  it('goes through every step on its day, and stops when the bill is paid', async () => {
    const mails: MailMessage[] = [];
    const before = getMailer();
    setMailer({ send: async (m) => void mails.push(m) });
    try {
      await turnOn('2027-03-01');
      const b = await bill('2027-03-10');
      for (const d of ['2027-03-06', '2027-03-07', '2027-03-08', '2027-03-10', '2027-03-13', '2027-03-17']) await feeRemindersTick(at(d));
      expect(texts()).toHaveLength(3);
      expect(texts()[0]).toContain('₹5,000 for Term 1 is due on 10 Mar 2027');
      const task = await FollowUp.findOne({ workspaceId: ws }).lean();
      expect(task).toMatchObject({ status: 'open', source: 'automation', note: expect.stringContaining('₹5,000') });
      await feeRemindersTick(at('2027-03-25'));
      expect(mails).toHaveLength(1);
      expect(mails[0]!.text).toContain('Asha, Term 1: ₹5,000, 15 days late');
      expect((await runs()).map((r) => [r.step, r.status])).toEqual([['before', 'done'], ['due', 'done'], ['after', 'done'], ['call', 'done'], ['owner', 'done']]);

      await api().post(url(`/invoices/${b.id as string}/payments`)).set(as(owner)).send({ amount: 500_000, method: 'cash', key: 'form-0001' }).expect(201);
      await feeRemindersTick(at('2027-03-25'));
      expect((await FollowUp.findOne({ workspaceId: ws }).lean())!.status).toBe('done');
    } finally {
      setMailer(before);
    }
  });

  it('sends each step once, also with two workers', async () => {
    await turnOn('2027-03-01');
    for (let i = 0; i < 4; i++) await bill('2027-03-10');
    await Promise.all([feeRemindersTick(at('2027-03-10')), feeRemindersTick(at('2027-03-10')), feeRemindersTick(at('2027-03-10'))]);
    await feeRemindersTick(at('2027-03-10', '11:00'));
    expect(texts()).toHaveLength(4);
    expect(await ReminderRun.countDocuments({ workspaceId: ws })).toBe(4);
  });

  it('never reminds about paid, cancelled or paused bills, and says why nothing went out', async () => {
    await turnOn('2027-03-01');
    const [paid, cancelled, paused, blocked] = [await bill('2027-03-10'), await bill('2027-03-10'), await bill('2027-03-10'), await bill('2027-03-10')];
    await api().post(url(`/invoices/${paid.id as string}/payments`)).set(as(owner)).send({ amount: 500_000, method: 'cash', key: 'form-0001' }).expect(201);
    await api().post(url(`/invoices/${cancelled.id as string}/cancel`)).set(as(owner)).expect(200);
    await api().put(url(`/collections/bills/${paused.id as string}/hold`)).set(as(owner)).send({ paused: true }).expect(200);
    await Contact.updateOne({ _id: blocked.contactId, workspaceId: ws }, { $set: { 'consent.status': 'opted_out' } });
    fake.sent = [];
    await feeRemindersTick(at('2027-03-10'));
    expect(texts()).toEqual([]);
    expect(await runs()).toMatchObject([{ status: 'skipped', reason: 'This person asked not to get messages.' }]);
  });

  it('counts from the promised day, and then once', async () => {
    await turnOn('2027-03-01');
    const b = await bill('2027-03-10');
    await api().put(url(`/collections/bills/${b.id as string}/hold`)).set(as(owner)).send({ promise: '2027-03-20', note: 'Salary day' }).expect(200);
    for (const d of ['2027-03-10', '2027-03-13', '2027-03-17']) await feeRemindersTick(at(d));
    expect(texts()).toEqual([]);
    await feeRemindersTick(at('2027-03-20'));
    expect(texts()).toHaveLength(1);
  });

  it('waits for the end of quiet hours in the timezone of each business', async () => {
    const other = await signup();
    const dubai = await make(other, 'clinic', 'Asia/Dubai');
    await connect(dubai, other, '1112223334447');
    for (const id of [ws, dubai]) {
      await turnOn('2027-03-01', id);
      await bill('2027-03-10', { id });
    }
    await feeRemindersTick(at('2027-03-10', '08:59'));
    expect(texts()).toHaveLength(0);
    // 09:00 in India is 07:30 in Dubai.
    await feeRemindersTick(at('2027-03-10', '09:00'));
    expect([(await runs()).length, (await runs(dubai)).length]).toEqual([1, 0]);
    await feeRemindersTick(at('2027-03-10', '09:00', 'Asia/Dubai'));
    expect((await runs(dubai)).length).toBe(1);
  });

  it('does not send old steps when it is switched on, or after downtime', async () => {
    const day = dayIn(TZ);
    for (const n of [-40, -15, -7, -3, -1]) await bill(addDays(day, n));
    const steps = DEFAULT_STEPS.map((s) => ({ key: s.key, days: s.days, enabled: true }));
    const patch = (body: object) => api().patch(url('/collections/settings')).set(as(owner)).send(body);
    expect((await api().get(url('/collections/settings')).set(as(owner)).expect(200)).body).toMatchObject({ reminders: { enabled: false }, autopay: { enabled: false } });
    await patch({ reminders: { enabled: true, steps } }).expect(200);
    await feeRemindersTick(at(day));
    // Only the bills whose turn is today: +15, +7 and +3. Nothing for 40 days late or yesterday.
    expect((await runs()).map((r) => r.step).sort()).toEqual(['after', 'call', 'owner']);
    await ReminderRun.deleteMany({ workspaceId: ws });
    // Down for six days: the +3 step of the bill due yesterday is long past.
    await FeeInvoice.deleteMany({ workspaceId: ws });
    await bill(addDays(day, -1));
    await feeRemindersTick(at(addDays(day, 8)));
    expect(await runs()).toEqual([]);
    await patch({ reminders: { enabled: true, steps: steps.map((s) => (s.key === 'after' ? { ...s, days: 9 } : s)) } }).expect(400);
  });

  it('tries again when Razorpay cannot be reached, a few times only', async () => {
    await turnOn('2027-03-01');
    await api().patch(`/api/workspaces/${ws}/catalog/settings`).set(as(owner)).send({ online: 'link', paymentLink: 'https://pay.example.com/x' }).expect(200);
    await CommerceSettings.updateOne({ workspaceId: ws }, { $set: { online: 'razorpay', razorpayKeyId: 'k', razorpaySecretEnc: (await import('../src/lib/crypto.js')).encryptSecret('s') } });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    await bill('2027-03-10');
    for (const t of ['10:00', '10:10', '10:31', '11:05', '12:00', '13:00']) await feeRemindersTick(at('2027-03-10', t));
    expect(await runs()).toMatchObject([{ status: 'failed', attempts: 3, reason: expect.stringContaining('could not be reached') }]);
    expect(texts()).toEqual([]);
  });

  it('keeps settings for owner and admins, and bills inside their workspace', async () => {
    const b = await bill('2027-03-10');
    const manager = await signup();
    await WorkspaceMember.create({ workspaceId: ws, userId: manager.id, role: 'manager' });
    await api().get(url('/collections/settings')).set(as(manager)).expect(403);
    await api().get(url('/collections/recovery')).set(as(manager)).expect(200);
    const other = await signup();
    const theirs = await make(other);
    await api().get(url(`/collections/bills/${b.id as string}`)).set(as(other)).expect(404);
    await api().get(url(`/collections/bills/${b.id as string}`, theirs)).set(as(other)).expect(404);
    await api().put(url(`/collections/bills/${b.id as string}/hold`, theirs)).set(as(other)).send({ paused: true }).expect(404);
    await api().post(url(`/collections/bills/${b.id as string}/autopay`, theirs)).set(as(other)).send({ email: 'a@example.com', maxAmount: 500_000 }).expect(404);
    expect((await api().get(url('/collections/recovery', theirs)).set(as(other)).expect(200)).body).toMatchObject({ dueToday: [], held: [], reminders: { runs: [] } });
  });

  it('shows a message WhatsApp could not deliver as not sent', async () => {
    await turnOn('2027-03-01');
    await bill('2027-03-10');
    await feeRemindersTick(at('2027-03-10'));
    const { Message } = await import('../src/modules/messages/message.model.js');
    const view = async () => (await api().get(url('/collections/recovery')).set(as(owner)).expect(200)).body.reminders;
    expect(await view()).toMatchObject({ sent: 1, notSent: 0, runs: [{ status: 'done' }] });
    await Message.updateMany({ workspaceId: ws }, { $set: { status: 'failed' } });
    expect(await view()).toMatchObject({ sent: 0, notSent: 1, runs: [{ status: 'failed' }] });
  });
});

/** Enough of Razorpay to go through approval, notice and debit. */
class FakeRazorpay {
  calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  approved = false;
  token = 'confirmed';
  deliveredAt: number | null = null;
  payments: Record<string, unknown>[] = [];
  down = new Set<string>();
  orders = 0;
  links: Record<string, string> = {};
  of = (path: string) => this.calls.filter((c) => c.path === path);
  handle = async (input: unknown, init?: RequestInit) => {
    const path = String(input).replace('https://api.razorpay.com/v1', '');
    const method = init?.method ?? 'GET';
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    this.calls.push({ method, path, body });
    if (this.down.has(path)) throw new Error('timeout');
    const json = (j: object, status = 200) => new Response(JSON.stringify(j), { status });
    if (/^\/(payments|orders|payment_links)\?/.test(path)) return json({ items: [] });
    if (path === '/subscription_registration/auth_links') return json({ id: 'inv_1', short_url: 'https://rzp.io/i/ok', customer_id: 'cust_1', status: 'issued' });
    if (path === '/invoices/inv_1') return json({ id: 'inv_1', status: this.approved ? 'paid' : 'issued', payment_id: this.approved ? 'pay_ok' : null, customer_id: 'cust_1' });
    if (path === '/payments/pay_ok') return json({ id: 'pay_ok', token_id: 'token_1', customer_id: 'cust_1' });
    if (path === '/customers/cust_1/tokens') return json({ items: [{ id: 'token_1', recurring_details: { status: this.token } }] });
    if (path === '/customers/cust_1/tokens/token_1/cancel') return json({ status: 'cancellation_initiated' });
    if (path === '/orders') return json({ id: `order_${++this.orders}`, status: 'created' });
    if (/^\/orders\/order_\d+$/.test(path)) return json({ notification: { delivered_at: this.deliveredAt } });
    if (path === '/payments/create/recurring') return json({ razorpay_payment_id: 'pay_1' });
    if (/^\/orders\/order_\d+\/payments$/.test(path)) return json({ items: this.payments });
    if (path === '/payment_links') return json({ id: 'plink_1', short_url: 'https://rzp.io/i/link', status: 'created' });
    if (path === '/payment_links/plink_1') return json({ id: 'plink_1', short_url: 'https://rzp.io/i/link', status: this.links.plink_1 ?? 'created', payments: [{ payment_id: 'pay_link' }] });
    return json({ error: { description: `Unknown ${path}` } }, 400);
  };
}

describe('UPI AutoPay', () => {
  let rzp: FakeRazorpay;
  let hookSecret: string;
  const today = () => dayIn(TZ);
  const due = () => addDays(today(), 3);
  const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

  beforeEach(async () => {
    rzp = new FakeRazorpay();
    vi.spyOn(globalThis, 'fetch').mockImplementation(rzp.handle as typeof fetch);
    hookSecret = (await api().patch(`/api/workspaces/${ws}/catalog/settings`).set(as(owner)).send({ online: 'razorpay', razorpayKeyId: 'rzp_test_1', razorpaySecret: 'very-secret' }).expect(200)).body.razorpay.webhookSecret as string;
    rzp.calls = [];
  });
  const enable = () => api().patch(url('/collections/settings')).set(as(owner)).send({ autopay: { enabled: true } }).expect(200);
  const ask = (id: string, extra: object = {}) => api().post(url(`/collections/bills/${id}/autopay`)).set(as(owner)).send({ email: 'rao@example.com', maxAmount: 600_000, ...extra });
  async function approvedBill(dueDate = due()) {
    await enable();
    const b = await bill(dueDate);
    await ask(b.id as string).expect(201);
    rzp.approved = true;
    await autopayTick();
    expect(await Mandate.findOne({ workspaceId: ws }).lean()).toMatchObject({ status: 'approved', tokenId: 'token_1' });
    return b;
  }
  /** Announced the day before, notice delivered, now it is time. */
  async function upToDebit(dueDate = due()) {
    const b = await approvedBill(dueDate);
    const notice = at(addDays(dueDate, -1), '09:30');
    await autopayTick(notice);
    rzp.deliveredAt = seconds(notice);
    return { b, time: at(dueDate, '11:00') };
  }
  const hook = (event: object, secret = hookSecret) => {
    const body = JSON.stringify(event);
    return api().post(`/api/webhooks/commerce/razorpay/${ws}`).set('Content-Type', 'application/json').set('X-Razorpay-Signature', createHmac('sha256', secret).update(body).digest('hex')).send(body);
  };
  const captured = (order: string, amount = 500_000) => ({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: order, amount, status: 'captured' } } } });

  it('is off until the owner turns it on, and asks within the limits', async () => {
    const b = await bill(due());
    expect((await ask(b.id as string).expect(409)).body.error.code).toBe('AUTOPAY_OFF');
    await enable();
    await ask(b.id as string, { maxAmount: 400_000 }).expect(400);
    await ask(b.id as string, { maxAmount: 26_000_00 }).expect(400);
    expect(rzp.calls).toEqual([]);
    const both = await Promise.all([ask(b.id as string), ask(b.id as string)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(rzp.of('/subscription_registration/auth_links')).toMatchObject([{ body: { amount: 100, currency: 'INR', type: 'link', subscription_registration: { method: 'upi', max_amount: 600_000, frequency: 'as_presented' }, sms_notify: false } }]);
    expect(texts().at(-1)).toContain('https://rzp.io/i/ok');
    // Not approved: nothing is collected.
    await autopayTick(at(due()));
    expect(await AutopayCharge.countDocuments({ workspaceId: ws })).toBe(0);
  });

  it('gives 24 hours notice, debits once and records the money once', async () => {
    const { b, time } = await upToDebit();
    expect(rzp.of('/orders')).toMatchObject([{ body: { amount: 500_000, payment_capture: true, notification: { token_id: 'token_1' } } }]);
    // Too early: the payer had the notice for less than 24 hours.
    await autopayTick(at(due(), '09:10'));
    expect(rzp.of('/payments/create/recurring')).toHaveLength(0);
    await Promise.all([autopayTick(time), autopayTick(time)]);
    await autopayTick(new Date(time.getTime() + 60_000));
    expect(rzp.of('/payments/create/recurring')).toMatchObject([{ body: { amount: 500_000, order_id: 'order_1', token: 'token_1', customer_id: 'cust_1', recurring: true, method: 'upi' } }]);
    // While the bank works on it nobody is asked to pay by link.
    expect((await api().post(url(`/invoices/${b.id as string}/remind`)).set(as(owner)).expect(409)).body.error.code).toBe('AUTOPAY_IN_PROGRESS');

    await hook(captured('order_1'), 'wrong').expect(401);
    expect(await FeePayment.countDocuments({ workspaceId: ws })).toBe(0);
    await Promise.all([hook(captured('order_1')).expect(200), hook(captured('order_1')).expect(200)]);
    await hook({ ...captured('order_1'), event: 'order.paid' }).expect(200);
    expect(await FeePayment.find({ workspaceId: ws }).lean()).toMatchObject([{ amount: 500_000, method: 'online', reference: 'pay_1', key: 'autopay:order_1' }]);
    expect(await FeeInvoice.findById(b._id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ status: 'paid', paid: 500_000 });
    // An old failure that arrives late changes nothing.
    await hook({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', error_description: 'x' } } } }).expect(200);
    await autopayTick(at(addDays(due(), 1), '11:00'));
    expect(await AutopayCharge.find({ workspaceId: ws }).lean()).toMatchObject([{ status: 'paid', activeKey: null }]);
    expect(rzp.of('/payments/create/recurring')).toHaveLength(1);
  });

  it('does not debit a bill that was paid or changed after the notice', async () => {
    const { b, time } = await upToDebit();
    await api().post(url(`/invoices/${b.id as string}/payments`)).set(as(owner)).send({ amount: 200_000, method: 'cash', key: 'form-0001' }).expect(201);
    await autopayTick(time);
    expect(rzp.of('/payments/create/recurring')).toHaveLength(0);
    // The rest gets a new notice with the new amount.
    await autopayTick(new Date(time.getTime() + 60_000));
    expect(rzp.of('/orders').map((c) => c.body.amount)).toEqual([500_000, 300_000]);
    await api().post(url(`/invoices/${b.id as string}/payments`)).set(as(owner)).send({ amount: 300_000, method: 'cash', key: 'form-0002' }).expect(201);
    rzp.deliveredAt = seconds(time);
    await autopayTick(new Date(time.getTime() + 48 * 3_600_000));
    expect(rzp.of('/payments/create/recurring')).toHaveLength(0);
    expect((await AutopayCharge.find({ workspaceId: ws }).sort({ attempt: 1 }).lean()).map((c) => c.status)).toEqual(['cancelled', 'cancelled']);
  });

  it('notices a payment by link that nobody reported', async () => {
    const { b, time } = await upToDebit();
    await FeeInvoice.updateOne({ _id: b._id, workspaceId: ws }, { $push: { links: { id: 'plink_1', url: 'https://rzp.io/i/link', amount: 500_000, at: new Date() } } });
    rzp.links.plink_1 = 'paid';
    await autopayTick(time);
    expect(rzp.of('/payments/create/recurring')).toHaveLength(0);
    expect((await FeeInvoice.findOne({ _id: b._id, workspaceId: ws }).lean())!.status).toBe('paid');
  });

  it('sends a payment link once when the debit fails, and no reminder while AutoPay is on it', async () => {
    const { b, time } = await upToDebit();
    await turnOn(today(), ws, { autopay: { enabled: true } });
    fake.sent = [];
    await feeRemindersTick(at(due(), '09:30'));
    expect(await runs()).toMatchObject([{ step: 'due', status: 'skipped', reason: 'AutoPay collects this bill.' }]);
    await autopayTick(time);
    const failed = { event: 'payment.failed', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', error_description: 'Not enough money in the account.' } } } };
    await hook(failed).expect(200);
    await hook(failed).expect(200);
    await Promise.all([autopayTick(time), autopayTick(time)]);
    expect(texts().filter((t) => t.includes('https://rzp.io/i/link'))).toHaveLength(1);
    const r = (await api().get(url('/collections/recovery')).set(as(owner)).expect(200)).body.autopay;
    expect(r).toMatchObject({ approved: 1, underWay: 0, failed: [{ reason: 'Not enough money in the account.', fallback: 'sent', bill: { id: b.id } }] });
    // Only staff can ask for another try.
    await autopayTick(new Date(time.getTime() + 60_000));
    expect(rzp.of('/orders')).toHaveLength(1);
    await api().post(url(`/collections/bills/${b.id as string}/autopay/retry`)).set(as(owner)).expect(200);
    await autopayTick(new Date(time.getTime() + 120_000));
    expect(rzp.of('/orders')).toHaveLength(2);
  });

  it('never repeats a debit whose answer was lost', async () => {
    const { time } = await upToDebit();
    rzp.down.add('/payments/create/recurring');
    await autopayTick(time);
    rzp.down.clear();
    for (const m of [6, 20, 40]) await autopayTick(new Date(time.getTime() + m * 60_000));
    expect(rzp.of('/payments/create/recurring')).toHaveLength(1);
    rzp.payments = [{ id: 'pay_9', status: 'captured', amount: 500_000 }];
    await autopayTick(new Date(time.getTime() + 90 * 60_000));
    expect(await FeePayment.find({ workspaceId: ws }).lean()).toMatchObject([{ reference: 'pay_9' }]);
  });

  it('stops at once when it is cancelled here or by the payer', async () => {
    const { time } = await upToDebit();
    const m = (await Mandate.findOne({ workspaceId: ws }).lean())!;
    const other = await signup();
    await api().post(url(`/collections/mandates/${String(m._id)}/cancel`, await make(other))).set(as(other)).expect(404);
    expect((await api().post(url(`/collections/mandates/${String(m._id)}/cancel`)).set(as(owner)).expect(200)).body.mandate.status).toBe('cancelled');
    expect(rzp.of('/customers/cust_1/tokens/token_1/cancel')).toHaveLength(1);
    await autopayTick(time);
    expect(rzp.of('/payments/create/recurring')).toHaveLength(0);

    await Mandate.updateOne({ _id: m._id, workspaceId: ws }, { $set: { status: 'approved', liveKey: String(m.subjectId) } });
    await hook({ event: 'token.cancelled', payload: { token: { entity: { id: 'token_1' } } } }).expect(200);
    expect((await Mandate.findOne({ workspaceId: ws }).lean())!.status).toBe('cancelled');
  });
});
