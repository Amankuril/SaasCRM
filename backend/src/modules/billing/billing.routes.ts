import express, { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { env, isProd } from '../../config/env.js';
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { Flow } from '../flows/flow.model.js';
import { Form } from '../forms/form.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { ACCESS_STATUSES, Invoice, LIMIT_KEYS, Plan, type PlanDoc, type SubscriptionDoc, type SubscriptionStatus } from './billing.model.js';
import { addCycle, applyProviderEvent, getEntitlements, getPlan, planPrice, plansOf, secondPanelDiscount, usageFor } from './billing.service.js';
import { ensurePlans } from './plans.js';
import { metaPaymentStatus } from './metaPayment.js';
import { Wallet, WalletTransaction, type WalletTransactionDoc } from './wallet.model.js';
import { MAX_RECHARGE, MIN_RECHARGE, completeRecharge, getWallet, payPlanFromWallet, startRecharge } from './wallet.service.js';
import { completeUnlock } from '../reminders/unlock.service.js';
import { RazorpayProvider, billingProvider, type BillingCycle } from './provider.js';

/** Razorpay plans are created on first checkout, so any priced plan can be bought once the keys are set. */
const autoPlans = () => billingProvider().name === 'razorpay' && !!env.RAZORPAY_KEY_ID && !!env.RAZORPAY_KEY_SECRET;

export function toPublicPlan(p: PlanDoc) {
  const auto = autoPlans();
  return {
    code: p.code,
    panel: p.panel ?? 'general',
    name: p.name,
    description: p.description,
    currency: p.currency,
    priceMonthly: p.priceMonthly,
    priceYearly: p.priceYearly,
    limits: p.limits,
    features: p.features,
    trialDays: p.trialDays,
    graceDays: p.graceDays,
    isPublic: p.isPublic,
    purchasable: { monthly: !!p.providerPlanIds?.monthly || (auto && p.priceMonthly > 0), yearly: !!p.providerPlanIds?.yearly || (auto && p.priceYearly > 0) },
  };
}

export function toPublicSubscription(s: SubscriptionDoc) {
  return {
    planCode: s.planCode,
    status: s.status,
    access: ACCESS_STATUSES.has(s.status as SubscriptionStatus),
    cycle: s.cycle,
    discountPct: s.discountPct ?? 0,
    currentPeriodStart: s.currentPeriodStart,
    currentPeriodEnd: s.currentPeriodEnd,
    trialEndsAt: s.trialEndsAt,
    graceEndsAt: s.graceEndsAt,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    endedAt: s.endedAt,
    provider: s.provider,
    pending: s.pending?.planCode ? { planCode: s.pending.planCode, cycle: s.pending.cycle, checkoutUrl: s.pending.checkoutUrl, providerSubscriptionId: s.pending.providerSubscriptionId, discountPct: s.pending.discountPct ?? 0, createdAt: s.pending.createdAt } : null,
    lastPaymentAt: s.lastPaymentAt,
  };
}

/** Current counts for every limit, for quota bars. */
export async function usageSummary(workspaceId: Types.ObjectId, periodStart: Date) {
  const [metered, contacts, seats, activeFlows, forms] = await Promise.all([
    usageFor(workspaceId, periodStart),
    Contact.countDocuments({ workspaceId }),
    WorkspaceMember.countDocuments({ workspaceId }),
    Flow.countDocuments({ workspaceId, status: 'active' }),
    Form.countDocuments({ workspaceId }),
  ]);
  return { contacts, seats, monthlyMessages: metered.messages, activeFlows, forms, aiRepliesPerMonth: metered.ai_replies, sequenceContactsPerMonth: metered.sequence_contacts, apiRequests: metered.api_requests };
}

const checkoutSchema = z.object({ planCode: z.string().trim().min(1), cycle: z.enum(['monthly', 'yearly']) });

/** Mounted at /api/workspaces/:workspaceId/billing (workspace already loaded). */
export const billingRouter = Router({ mergeParams: true });

billingRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const e = await getEntitlements(workspaceId);
  await ensurePlans();
  const [plans, invoices, usage, discountPct] = await Promise.all([
    Plan.find({ isPublic: true, ...plansOf(req.workspace!.panel) }).sort({ sortOrder: 1 }),
    Invoice.find({ workspaceId }).sort({ createdAt: -1 }).limit(24).lean(),
    usageSummary(workspaceId, e.subscription.currentPeriodStart),
    secondPanelDiscount(req.workspace!),
  ]);
  res.json({
    subscription: toPublicSubscription(e.subscription),
    plan: toPublicPlan(e.plan),
    usage,
    limitKeys: LIMIT_KEYS,
    plans: plans.map(toPublicPlan),
    // Percent off when a plan is bought now (second industry panel).
    discountPct,
    provider: billingProvider().name,
    // Public key for Razorpay Checkout (test keys start with rzp_test_).
    razorpayKeyId: billingProvider().name === 'razorpay' ? (env.RAZORPAY_KEY_ID ?? null) : null,
    invoices: invoices.map((i) => ({
      id: i._id.toString(),
      number: i.number,
      planCode: i.planCode,
      cycle: i.cycle,
      amount: i.amount,
      currency: i.currency,
      status: i.status,
      periodStart: i.periodStart,
      periodEnd: i.periodEnd,
      failureReason: i.failureReason,
      paidAt: i.paidAt,
      createdAt: i.createdAt,
    })),
  });
});

/** Starts a payment for a plan; the plan switches only when the provider confirms payment. */
billingRouter.post('/checkout', requirePermission('billing:manage'), async (req, res) => {
  const { planCode, cycle } = parse(checkoutSchema, req.body);
  const workspaceId = req.workspace!._id;
  await ensurePlans();
  const plan = await Plan.findOne({ code: planCode, isPublic: true, ...plansOf(req.workspace!.panel) });
  if (!plan) throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { planCode: ['Choose a plan.'] });
  const { subscription: sub } = await getEntitlements(workspaceId);
  if (sub.status === 'active' && sub.planCode === plan.code && sub.cycle === cycle && !sub.cancelAtPeriodEnd) {
    throw conflict('ALREADY_ON_PLAN', `You are already on the ${plan.name} plan.`);
  }

  const discountPct = await secondPanelDiscount(req.workspace!);
  const session = await billingProvider().createCheckout({ workspaceId: workspaceId.toString(), plan, cycle, amount: planPrice(plan, cycle, discountPct), email: req.user!.email });
  sub.set({ pending: { planCode: plan.code, cycle, discountPct, providerSubscriptionId: session.providerSubscriptionId, checkoutUrl: session.checkoutUrl, createdAt: new Date() } });
  await sub.save();
  await audit(req, { workspaceId, action: 'billing.checkout_started', metadata: { plan: plan.code, cycle, provider: billingProvider().name } });
  res.json({ checkoutUrl: session.checkoutUrl, providerSubscriptionId: session.providerSubscriptionId, provider: billingProvider().name });
});

billingRouter.post('/cancel', requirePermission('billing:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { subscription: sub } = await getEntitlements(workspaceId);
  if (sub.status !== 'active' || sub.provider === 'none') throw conflict('NOTHING_TO_CANCEL', 'There is no paid plan to cancel.');
  if (sub.providerSubscriptionId && (sub.provider === 'razorpay' || sub.provider === 'sandbox')) await billingProvider().cancel(sub.providerSubscriptionId, true);
  sub.cancelAtPeriodEnd = true;
  await sub.save();
  await audit(req, { workspaceId, action: 'billing.cancel_scheduled', metadata: { plan: sub.planCode, endsAt: sub.currentPeriodEnd } });
  res.json({ subscription: toPublicSubscription(sub) });
});

billingRouter.post('/checkout/discard', requirePermission('billing:manage'), async (req, res) => {
  const { subscription: sub } = await getEntitlements(req.workspace!._id);
  sub.set({ pending: { planCode: null, cycle: null, discountPct: 0, providerSubscriptionId: null, checkoutUrl: null, createdAt: null } });
  await sub.save();
  res.json({ subscription: toPublicSubscription(sub) });
});

const confirmSchema = z.object({
  razorpay_payment_id: z.string().min(1).max(64),
  razorpay_subscription_id: z.string().min(1).max(64),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
});

/** Called by the browser after Razorpay Checkout succeeds: verifies the payment and switches the plan. */
billingRouter.post('/razorpay/confirm', requirePermission('billing:manage'), async (req, res) => {
  const provider = billingProvider();
  if (!(provider instanceof RazorpayProvider)) throw notFound();
  const input = parse(confirmSchema, req.body);
  const workspaceId = req.workspace!._id;
  const { subscription: sub } = await getEntitlements(workspaceId);
  // Only this workspace's own checkout (or its already-confirmed subscription) is accepted.
  if (sub.pending?.providerSubscriptionId !== input.razorpay_subscription_id && sub.providerSubscriptionId !== input.razorpay_subscription_id) {
    throw conflict('CHECKOUT_NOT_FOUND', 'This checkout is no longer open.');
  }
  const event = await provider.confirmCheckout(
    { paymentId: input.razorpay_payment_id, subscriptionId: input.razorpay_subscription_id, signature: input.razorpay_signature },
    workspaceId.toString(),
  );
  await applyProviderEvent('razorpay', event);
  await audit(req, { workspaceId, action: 'billing.payment_confirmed', metadata: { paymentId: input.razorpay_payment_id } });
  const fresh = await getEntitlements(workspaceId);
  res.json({ subscription: toPublicSubscription(fresh.subscription), plan: toPublicPlan(fresh.plan) });
});

const sandboxSchema = z.object({ providerSubscriptionId: z.string().min(1), outcome: z.enum(['success', 'failure']) });

/**
 * Sandbox only: completes a fake checkout the way a Razorpay webhook would
 * (development/demos, never in production).
 */
billingRouter.post('/sandbox/complete', requirePermission('billing:manage'), async (req, res) => {
  if (isProd || billingProvider().name !== 'sandbox') throw notFound();
  const { providerSubscriptionId, outcome } = parse(sandboxSchema, req.body);
  const workspaceId = req.workspace!._id;
  const { subscription: sub } = await getEntitlements(workspaceId);
  if (sub.pending?.providerSubscriptionId !== providerSubscriptionId) throw conflict('CHECKOUT_NOT_FOUND', 'This checkout is no longer open.');
  const plan = await getPlan(sub.pending.planCode!);
  const cycle = sub.pending.cycle as BillingCycle;
  const now = new Date();
  const base = { providerSubscriptionId, workspaceId: workspaceId.toString(), customerId: null };
  if (outcome === 'success') {
    await applyProviderEvent('sandbox', {
      ...base,
      eventId: `sandbox:${providerSubscriptionId}:charged`,
      type: 'charged',
      periodStart: now,
      periodEnd: addCycle(now, cycle),
      payment: { id: `sandbox_pay_${providerSubscriptionId}`, amount: planPrice(plan, cycle, sub.pending.discountPct ?? 0), currency: plan.currency, invoiceId: null, failureReason: null },
    });
  } else {
    // A declined first payment leaves the current plan untouched.
    sub.set({ pending: { planCode: null, cycle: null, discountPct: 0, providerSubscriptionId: null, checkoutUrl: null, createdAt: null } });
    await sub.save();
  }
  const fresh = await getEntitlements(workspaceId);
  res.json({ subscription: toPublicSubscription(fresh.subscription), plan: toPublicPlan(fresh.plan) });
});

// ---- Meta payment method (status only) and the platform wallet ----

billingRouter.get('/meta-payment', requirePermission('workspace:read'), async (req, res) => {
  res.json(await metaPaymentStatus(req.workspace!._id));
});

const toPublicTransaction = (t: WalletTransactionDoc) => ({
  id: t.id as string,
  type: t.type,
  amount: t.amount,
  status: t.status,
  balanceAfter: t.balanceAfter ?? null,
  description: t.description,
  reference: t.providerPaymentId ?? t.providerOrderId ?? null,
  createdAt: t.createdAt,
});

async function walletView(workspaceId: Types.ObjectId, page = 1) {
  const limit = 20;
  const [wallet, items, total] = await Promise.all([
    getWallet(workspaceId),
    WalletTransaction.find({ workspaceId }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    WalletTransaction.countDocuments({ workspaceId }),
  ]);
  return {
    balance: wallet.balance,
    currency: wallet.currency,
    lowBalanceAt: wallet.lowBalanceAt ?? null,
    low: wallet.lowBalanceAt != null && wallet.balance < wallet.lowBalanceAt,
    minRecharge: MIN_RECHARGE,
    maxRecharge: MAX_RECHARGE,
    transactions: items.map(toPublicTransaction),
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  };
}

billingRouter.get('/wallet', requirePermission('workspace:read'), async (req, res) => {
  const { page } = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  res.json(await walletView(req.workspace!._id, page));
});

billingRouter.patch('/wallet', requirePermission('billing:manage'), async (req, res) => {
  const { lowBalanceAt } = parse(z.object({ lowBalanceAt: z.number().int().min(0).max(MAX_RECHARGE).nullable() }), req.body);
  const workspaceId = req.workspace!._id;
  await getWallet(workspaceId);
  await Wallet.updateOne({ workspaceId }, { $set: { lowBalanceAt, lowBalanceNotifiedAt: null } });
  res.json(await walletView(workspaceId));
});

billingRouter.post('/wallet/recharge', requirePermission('billing:manage'), async (req, res) => {
  const { amount } = parse(z.object({ amount: z.number().int().min(MIN_RECHARGE, `Add at least ₹${MIN_RECHARGE / 100}.`).max(MAX_RECHARGE, `Add at most ₹${(MAX_RECHARGE / 100).toLocaleString('en-IN')} at a time.`) }), req.body);
  const workspaceId = req.workspace!._id;
  const order = await startRecharge(workspaceId, req.user!._id, amount);
  await audit(req, { workspaceId, action: 'billing.wallet_recharge_started', metadata: { amount } });
  res.json({ ...order, razorpayKeyId: order.provider === 'razorpay' ? (env.RAZORPAY_KEY_ID ?? null) : null });
});

/** Only this workspace's own order is accepted. */
async function ownRecharge(workspaceId: Types.ObjectId, orderId: string) {
  const txn = await WalletTransaction.findOne({ workspaceId, type: 'recharge', providerOrderId: orderId });
  if (!txn) throw notFound('Recharge not found.');
  return txn;
}

billingRouter.post('/wallet/confirm', requirePermission('billing:manage'), async (req, res) => {
  const provider = billingProvider();
  if (!provider.confirmOrder) throw notFound();
  const input = parse(z.object({ razorpay_order_id: z.string().min(1).max(64), razorpay_payment_id: z.string().min(1).max(64), razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i) }), req.body);
  const workspaceId = req.workspace!._id;
  await ownRecharge(workspaceId, input.razorpay_order_id);
  const payment = await provider.confirmOrder({ orderId: input.razorpay_order_id, paymentId: input.razorpay_payment_id, signature: input.razorpay_signature });
  const done = await completeRecharge(payment);
  // Money added after a missed renewal: renew right away.
  await getEntitlements(workspaceId);
  res.json({ completed: !!done, ...(await walletView(workspaceId)) });
});

billingRouter.post('/wallet/sandbox/complete', requirePermission('billing:manage'), async (req, res) => {
  if (isProd || billingProvider().name !== 'sandbox') throw notFound();
  const { orderId, outcome } = parse(z.object({ orderId: z.string().min(1), outcome: z.enum(['success', 'failure']) }), req.body);
  const workspaceId = req.workspace!._id;
  const txn = await ownRecharge(workspaceId, orderId);
  if (outcome === 'success') await completeRecharge({ orderId, paymentId: `sandbox_pay_${orderId}`, amount: txn.amount, currency: 'INR' });
  else await WalletTransaction.updateOne({ _id: txn._id, workspaceId, status: 'pending' }, { $set: { status: 'failed', completedAt: new Date() } });
  await getEntitlements(workspaceId);
  res.json({ completed: outcome === 'success', ...(await walletView(workspaceId)) });
});

billingRouter.post('/wallet/pay-plan', requirePermission('billing:manage'), async (req, res) => {
  const { planCode, cycle } = parse(checkoutSchema, req.body);
  const workspaceId = req.workspace!._id;
  const sub = await payPlanFromWallet(req.workspace!, req.user!._id, planCode, cycle);
  await audit(req, { workspaceId, action: 'billing.plan_paid_from_wallet', metadata: { plan: planCode, cycle } });
  res.json({ subscription: toPublicSubscription(sub) });
});

/** Razorpay webhook. Mounted under /api/webhooks (raw body, before the JSON parser). */
export const billingWebhookRouter = Router();

billingWebhookRouter.post('/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const provider = billingProvider();
  if (provider.name !== 'razorpay') throw notFound();
  const events = provider.parseWebhook(raw, {
    'x-razorpay-signature': req.get('x-razorpay-signature'),
    'x-razorpay-event-id': req.get('x-razorpay-event-id'),
  });
  for (const event of events) {
    const matched = await applyProviderEvent('razorpay', event);
    if (!matched) logger.warn({ eventId: event.eventId }, 'Unmatched Razorpay event');
  }
  // Wallet recharges and one-time feature unlocks (safe to receive more than once).
  for (const payment of provider.parseOrderPayments?.(raw) ?? []) {
    if (!(await completeRecharge(payment))) await completeUnlock(payment);
  }
  res.json({ ok: true });
});
