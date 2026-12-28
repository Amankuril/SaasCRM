import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { Invoice, Subscription } from '../src/modules/billing/billing.model.js';
import { getEntitlements } from '../src/modules/billing/billing.service.js';
import { ensurePlans } from '../src/modules/billing/plans.js';
import { RazorpayProvider, SandboxBillingProvider, setBillingProvider } from '../src/modules/billing/provider.js';
import { WalletTransaction } from '../src/modules/billing/wallet.model.js';
import { settlePendingRecharges } from '../src/modules/billing/wallet.service.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { mailer } from '../src/services/mailer.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, createWorkspace, signup } from './helpers.js';

let sandbox: SandboxBillingProvider;
beforeEach(async () => {
  await ensurePlans();
  sandbox = new SandboxBillingProvider();
  setBillingProvider(sandbox);
  setWhatsAppProvider(new FakeProvider());
});
afterEach(() => {
  setBillingProvider(undefined);
  setWhatsAppProvider(undefined);
  vi.restoreAllMocks();
});

async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}/billing`;
  const wallet = async () => (await api().get(`${base}/wallet`).set(as).expect(200)).body;
  const recharge = async (amount: number, outcome = 'success') => {
    const { orderId } = (await api().post(`${base}/wallet/recharge`).set(as).send({ amount }).expect(200)).body;
    await api().post(`${base}/wallet/sandbox/complete`).set(as).send({ orderId, outcome }).expect(200);
    return orderId as string;
  };
  const plans = (await api().get(base).set(as).expect(200)).body.plans as { code: string; name: string; priceMonthly: number }[];
  return { owner, ws, as, base, wallet, recharge, plan: plans.find((p) => p.priceMonthly > 0)! };
}
type Txn = { amount: number; status: string };
const sum = (list: Txn[]) => list.filter((t) => t.status === 'success').reduce((s, t) => s + t.amount, 0);

describe('wallet', () => {
  it('adds money once per payment, and the history always matches the balance', async () => {
    const ctx = await setup();
    expect(await ctx.wallet()).toMatchObject({ balance: 0, transactions: [] });
    await api().post(`${ctx.base}/wallet/recharge`).set(ctx.as).send({ amount: 50 }).expect(400);
    const orderId = await ctx.recharge(500_00);
    // The same payment reported again changes nothing.
    await Promise.all([1, 2, 3].map(() => api().post(`${ctx.base}/wallet/sandbox/complete`).set(ctx.as).send({ orderId, outcome: 'success' }).expect(200)));
    await ctx.recharge(200_00, 'failure');
    const w = await ctx.wallet();
    expect(w.balance).toBe(500_00);
    expect(w.transactions.map((t: Txn) => [t.amount, t.status])).toEqual([[200_00, 'failed'], [500_00, 'success']]);
    expect(sum(w.transactions)).toBe(w.balance);

    const agent = await signup();
    await addMember(ctx.owner, ctx.ws.id, agent, 'agent');
    await api().post(`${ctx.base}/wallet/recharge`).set('Authorization', `Bearer ${agent.token}`).send({ amount: 500_00 }).expect(403);
    const other = await setup();
    await api().post(`${other.base}/wallet/sandbox/complete`).set(other.as).send({ orderId, outcome: 'success' }).expect(404);
  });

  it('pays a plan once, renews it from the balance, and recovers after a missed renewal', async () => {
    const ctx = await setup();
    const price = ctx.plan.priceMonthly;
    const pay = () => api().post(`${ctx.base}/wallet/pay-plan`).set(ctx.as).send({ planCode: ctx.plan.code, cycle: 'monthly' });
    expect((await pay().expect(402)).body.error.code).toBe('LOW_WALLET_BALANCE');
    await ctx.recharge(price * 2);
    // A double click charges once.
    const codes = (await Promise.all([pay(), pay()])).map((r) => r.status);
    expect(codes).toContain(200);
    expect((await ctx.wallet()).balance).toBe(price);

    const id = (await Subscription.findOne({ workspaceId: ctx.ws.id }))!.workspaceId;
    const expire = () => Subscription.updateOne({ workspaceId: ctx.ws.id }, { $set: { currentPeriodEnd: new Date(Date.now() - 60_000) } });
    await expire();
    await Promise.all([getEntitlements(id), getEntitlements(id), getEntitlements(id)]);
    expect((await ctx.wallet()).balance).toBe(0);
    expect(await Invoice.countDocuments({ workspaceId: ctx.ws.id, status: 'paid', provider: 'wallet' })).toBe(2);
    expect((await getEntitlements(id)).subscription).toMatchObject({ status: 'active', provider: 'wallet' });

    await expire();
    expect((await getEntitlements(id)).subscription.status).toBe('past_due');
    await ctx.recharge(price);
    const after = await getEntitlements(id);
    expect(after.subscription.status).toBe('active');
    expect(after.subscription.currentPeriodEnd.getTime()).toBeGreaterThan(Date.now());
    const w = await ctx.wallet();
    expect(w.balance).toBe(0);
    expect(sum(w.transactions)).toBe(0);
  });

  it('stops the old autopay when a plan is paid from the wallet', async () => {
    const ctx = await setup();
    const out = (await api().post(`${ctx.base}/checkout`).set(ctx.as).send({ planCode: ctx.plan.code, cycle: 'yearly' }).expect(200)).body;
    await api().post(`${ctx.base}/sandbox/complete`).set(ctx.as).send({ providerSubscriptionId: out.providerSubscriptionId, outcome: 'success' }).expect(200);
    await ctx.recharge(ctx.plan.priceMonthly);
    const cancel = vi.spyOn(sandbox, 'cancel').mockRejectedValueOnce(new Error('down'));
    await api().post(`${ctx.base}/wallet/pay-plan`).set(ctx.as).send({ planCode: ctx.plan.code, cycle: 'monthly' }).expect(500);
    expect((await ctx.wallet()).balance).toBe(ctx.plan.priceMonthly); // nothing taken
    expect((await Subscription.findOne({ workspaceId: ctx.ws.id }))!.providerSubscriptionId).toBe(out.providerSubscriptionId);
    await api().post(`${ctx.base}/wallet/pay-plan`).set(ctx.as).send({ planCode: ctx.plan.code, cycle: 'monthly' }).expect(200);
    expect(cancel).toHaveBeenLastCalledWith(out.providerSubscriptionId, false);
  });

  it('emails the owner once when the balance is low', async () => {
    const ctx = await setup();
    const sent = vi.spyOn(mailer, 'send').mockResolvedValue(undefined as never);
    await api().patch(`${ctx.base}/wallet`).set(ctx.as).send({ lowBalanceAt: 100_00 }).expect(200);
    await ctx.recharge(ctx.plan.priceMonthly);
    await api().post(`${ctx.base}/wallet/pay-plan`).set(ctx.as).send({ planCode: ctx.plan.code, cycle: 'monthly' }).expect(200);
    expect(sent.mock.calls.filter(([m]) => m.subject.includes('wallet'))).toHaveLength(1);
    expect((await ctx.wallet()).low).toBe(true);
  });

  it('credits a Razorpay payment only when captured, from the browser, the webhook or the hourly check', async () => {
    const ctx = await setup();
    Object.assign(env, { RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 'secret' });
    setBillingProvider(new RazorpayProvider());
    let status = 'authorized';
    let n = 0;
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = String(url);
      if (!u.startsWith('https://api.razorpay.com')) return real(url, init);
      const json = (b: object) => new Response(JSON.stringify(b), { status: 200 });
      if (u.endsWith('/orders')) return json({ id: `order_${++n}`, amount: 300_00, currency: 'INR' });
      if (u.endsWith('/orders/order_2/payments')) return json({ items: [{ id: 'pay_2', amount: 300_00, currency: 'INR', status: 'captured' }] });
      return json({ id: 'pay_1', amount: 300_00, currency: 'INR', status, order_id: 'order_1' });
    });
    try {
      const start = () => api().post(`${ctx.base}/wallet/recharge`).set(ctx.as).send({ amount: 300_00 }).expect(200);
      await start();
      const signature = createHmac('sha256', 'secret').update('order_1|pay_1').digest('hex');
      const confirm = (sig = signature) => api().post(`${ctx.base}/wallet/confirm`).set(ctx.as).send({ razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: sig });
      await confirm('0'.repeat(64)).expect(400);
      expect((await confirm().expect(200)).body).toMatchObject({ completed: false, balance: 0 });
      status = 'captured';
      expect((await confirm().expect(200)).body).toMatchObject({ completed: true, balance: 300_00 });
      const raw = JSON.stringify({ event: 'order.paid', payload: { order: { entity: { id: 'order_1' } }, payment: { entity: { id: 'pay_1', amount: 300_00, currency: 'INR' } } } });
      await api().post('/api/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET!).update(raw).digest('hex')).send(raw).expect(200);
      expect((await ctx.wallet()).balance).toBe(300_00);

      // Paid, but the browser closed and the webhook was lost.
      await start();
      await settlePendingRecharges(new Date(Date.now() + 3_600_000));
      expect((await ctx.wallet()).balance).toBe(600_00);
      expect(await WalletTransaction.countDocuments({ workspaceId: ctx.ws.id, status: 'success' })).toBe(2);
    } finally {
      Object.assign(env, { RAZORPAY_KEY_ID: undefined, RAZORPAY_KEY_SECRET: undefined });
    }
  });
});

describe('Meta payment status', () => {
  it('follows what happened to real messages', async () => {
    const ctx = await setup();
    const status = async () => (await api().get(`${ctx.base}/meta-payment`).set(ctx.as).expect(200)).body;
    expect((await status()).status).toBe('not_connected');
    await api().put(`/api/workspaces/${ctx.ws.id}/whatsapp/connection`).set(ctx.as).send({ wabaId: '9998887776665', phoneNumberId: '1112223334445', accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
    expect(await status()).toMatchObject({ status: 'unknown', manageUrl: expect.stringContaining('9998887776665') });
    const contact = await Contact.create({ workspaceId: ctx.ws.id, phoneE164: '+919811112222' });
    const msg = (extra: object, ago: number) => Message.create({ workspaceId: ctx.ws.id, contactId: contact._id, direction: 'outbound', type: 'template', createdAt: new Date(Date.now() - ago), ...extra });
    await msg({ status: 'failed', error: { code: '131042', title: 'Payment' } }, 60_000);
    expect((await status()).status).toBe('problem');
    await msg({ status: 'delivered', pricing: { billable: true, category: 'marketing' } }, 1_000);
    expect((await status()).status).toBe('working');
  });
});
