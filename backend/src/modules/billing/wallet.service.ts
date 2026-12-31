import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { sendToAll } from '../../services/mailer.js';
import { appName } from '../admin/admin.service.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Plan, Subscription, type PlanDoc } from './billing.model.js';
import { addCycle, getEntitlements, planPrice, plansOf, recordInvoice, secondPanelDiscount } from './billing.service.js';
import { ownerEmails } from './billing.jobs.js';
import { ensurePlans } from './plans.js';
import { billingProvider, type BillingCycle, type OneTimePayment } from './provider.js';
import { Wallet, WalletTransaction, type WalletTransactionDoc } from './wallet.model.js';

export const MIN_RECHARGE = 100_00;
export const MAX_RECHARGE = 1_00_000_00;
/** An order nobody paid for this long is closed as failed. */
const ABANDONED_MS = 3 * 86_400_000;

const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

export async function getWallet(workspaceId: Types.ObjectId) {
  const found = await Wallet.findOne({ workspaceId });
  if (found) return found;
  await Wallet.create({ workspaceId }).catch((err: unknown) => {
    if (!isDuplicate(err)) throw err;
  });
  return (await Wallet.findOne({ workspaceId }))!;
}

/**
 * Counts a transaction in the balance exactly once and marks it successful. Returns false
 * when a charge is larger than the balance (nothing changes then).
 */
export async function applyTransaction(txn: WalletTransactionDoc): Promise<boolean> {
  const workspaceId = txn.workspaceId as unknown as Types.ObjectId;
  await getWallet(workspaceId);
  await Wallet.updateOne(
    { workspaceId, 'applied.id': { $ne: txn._id }, ...(txn.amount < 0 ? { balance: { $gte: -txn.amount } } : {}) },
    [
      { $set: { balance: { $add: ['$balance', txn.amount] }, updatedAt: '$$NOW' } },
      { $set: { applied: { $slice: [{ $concatArrays: [{ $ifNull: ['$applied', []] }, [{ id: txn._id, balance: '$balance' }]] }, -500] } } },
    ],
  );
  const wallet = await Wallet.findOne({ workspaceId, 'applied.id': txn._id }).select('+applied').lean();
  const entry = wallet?.applied?.find((a) => String(a.id) === String(txn._id));
  if (!entry) return false;
  txn.set({ status: 'success', balanceAfter: entry.balance, completedAt: txn.completedAt ?? new Date() });
  await txn.save();
  return true;
}

// ---- Recharge ----

export async function startRecharge(workspaceId: Types.ObjectId, userId: Types.ObjectId, amount: number) {
  const provider = billingProvider();
  if (!provider.createOrder) throw new AppError(503, 'BILLING_NOT_CONFIGURED', 'Online payments are not set up yet. Contact support.');
  const order = await provider.createOrder({ amount, currency: 'INR', receipt: `wal_${String(workspaceId)}`, notes: { workspace_id: String(workspaceId), feature: 'wallet' } });
  await WalletTransaction.create({ workspaceId, type: 'recharge', amount, description: 'Wallet recharge', provider: provider.name, providerOrderId: order.orderId, createdBy: userId });
  return { ...order, provider: provider.name };
}

/** The browser, the webhook and the hourly check may all report the same payment. */
export async function completeRecharge(payment: OneTimePayment): Promise<WalletTransactionDoc | null> {
  if (payment.captured === false) return null; // authorised only: the money has not arrived
  const txn = await WalletTransaction.findOne({ providerOrderId: payment.orderId, type: 'recharge' }).setOptions({ skipTenantScope: true });
  if (!txn) return null;
  if (txn.status === 'success') return txn;
  if (payment.amount !== txn.amount) {
    logger.error({ orderId: payment.orderId, paid: payment.amount, expected: txn.amount }, 'Wallet recharge paid with a different amount');
    return null;
  }
  txn.providerPaymentId = payment.paymentId;
  await txn.save();
  await applyTransaction(txn);
  const workspaceId = txn.workspaceId as unknown as Types.ObjectId;
  const wallet = await getWallet(workspaceId);
  if (wallet.lowBalanceNotifiedAt && wallet.balance >= (wallet.lowBalanceAt ?? 0)) await Wallet.updateOne({ workspaceId }, { $set: { lowBalanceNotifiedAt: null } });
  return txn;
}

/** Hourly: payments that were made but never confirmed to us, and orders nobody paid. */
export async function settlePendingRecharges(now = new Date()): Promise<void> {
  const provider = billingProvider();
  const pending = await WalletTransaction.find({ type: 'recharge', status: 'pending', createdAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }).setOptions({ skipTenantScope: true }).limit(500);
  for (const txn of pending) {
    try {
      if (txn.providerPaymentId) {
        await applyTransaction(txn); // interrupted halfway
        continue;
      }
      const paid = txn.provider === provider.name && provider.findOrderPayment ? await provider.findOrderPayment(txn.providerOrderId!) : null;
      if (paid) await completeRecharge(paid);
      else if (now.getTime() - txn.createdAt.getTime() > ABANDONED_MS) await WalletTransaction.updateOne({ _id: txn._id, workspaceId: txn.workspaceId, status: 'pending' }, { $set: { status: 'failed', completedAt: now } });
    } catch (err) {
      logger.warn({ err, orderId: txn.providerOrderId }, 'Could not check a wallet recharge');
    }
  }
}

// ---- Paying for the plan ----

/** Takes a plan payment once per key. Null when the balance is too low. */
async function charge(workspaceId: Types.ObjectId, amount: number, description: string, key: string, userId: Types.ObjectId | null): Promise<WalletTransactionDoc | null> {
  let txn = await WalletTransaction.findOne({ workspaceId, key });
  if (txn?.status === 'success') return txn;
  if (!txn) {
    if ((await getWallet(workspaceId)).balance < amount) return null;
    try {
      txn = await WalletTransaction.create({ workspaceId, type: 'plan_payment', amount: -amount, description, key, createdBy: userId });
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      txn = (await WalletTransaction.findOne({ workspaceId, key }))!;
    }
  }
  if (await applyTransaction(txn)) return txn;
  await WalletTransaction.deleteOne({ _id: txn._id, workspaceId, status: 'pending' }); // spent elsewhere in the meantime
  return null;
}

/**
 * Renews a wallet-paid plan when its period has ended. Safe to call at the same time from
 * several requests: the charge is keyed by the period it pays for.
 */
export async function renewFromWallet(sub: { _id: Types.ObjectId; workspaceId: Types.ObjectId; planCode: string; cycle: string; status: string; currentPeriodEnd: Date; discountPct?: number | null }, plan: PlanDoc, now: Date) {
  const cycle = sub.cycle as BillingCycle;
  const price = planPrice(plan, cycle, sub.discountPct ?? 0);
  const txn = await charge(sub.workspaceId, price, `${plan.name} plan renewal (${cycle})`, `renew:${String(sub._id)}:${sub.currentPeriodEnd.toISOString()}`, null);
  if (!txn) return null;
  // A paused plan starts again from the day it is paid; otherwise the periods follow each other.
  const start = sub.status === 'suspended' ? now : sub.currentPeriodEnd;
  return { start, end: addCycle(start, cycle), paymentId: `wallet_${txn.id as string}`, amount: price };
}

export async function payPlanFromWallet(workspace: WorkspaceDoc, userId: Types.ObjectId, planCode: string, cycle: BillingCycle) {
  const workspaceId = workspace._id;
  await ensurePlans();
  const plan = await Plan.findOne({ code: planCode, isPublic: true, ...plansOf(workspace.panel) });
  const discountPct = await secondPanelDiscount(workspace);
  const amount = plan ? planPrice(plan, cycle, discountPct) : 0;
  if (!plan || !(amount > 0)) throw new AppError(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { planCode: ['Choose a plan.'] });
  const { subscription: sub } = await getEntitlements(workspaceId);
  if (sub.status === 'active' && sub.planCode === plan.code && sub.cycle === cycle && !sub.cancelAtPeriodEnd) throw conflict('ALREADY_ON_PLAN', `You are already on the ${plan.name} plan.`);
  const wallet = await getWallet(workspaceId);
  if (wallet.balance < amount) throw new AppError(402, 'LOW_WALLET_BALANCE', `Your wallet has ${rupees(wallet.balance)}, and this plan costs ${rupees(amount)}. Add money first.`);

  // Stop autopay on the old plan first, so nobody pays twice. If that fails, no money is taken.
  const old = ['razorpay', 'sandbox'].includes(sub.provider) ? sub.providerSubscriptionId : null;
  if (old) {
    await Subscription.updateOne({ _id: sub._id, workspaceId }, { $set: { providerSubscriptionId: null } });
    try {
      await billingProvider().cancel(old, false);
    } catch (err) {
      await Subscription.updateOne({ _id: sub._id, workspaceId }, { $set: { providerSubscriptionId: old } });
      throw err;
    }
  }
  // Keyed by the state being replaced: a double click pays once.
  const txn = await charge(workspaceId, amount, `${plan.name} plan (${cycle})`, `plan:${plan.code}:${cycle}:${sub.currentPeriodStart.toISOString()}:${sub.status}`, userId);
  if (!txn) {
    if (old) await Subscription.updateOne({ _id: sub._id, workspaceId }, { $set: { cancelAtPeriodEnd: true } });
    throw new AppError(402, 'LOW_WALLET_BALANCE', 'Your wallet balance is too low for this plan. Add money first.');
  }
  const start = new Date();
  const updated = await Subscription.findOneAndUpdate(
    { _id: sub._id, workspaceId },
    {
      $set: {
        planCode: plan.code,
        cycle,
        discountPct,
        provider: 'wallet',
        providerSubscriptionId: null,
        status: 'active',
        currentPeriodStart: start,
        currentPeriodEnd: addCycle(start, cycle),
        trialEndsAt: null,
        graceEndsAt: null,
        endedAt: null,
        cancelAtPeriodEnd: false,
        lastPaymentAt: start,
        pending: { planCode: null, cycle: null, discountPct: 0, providerSubscriptionId: null, checkoutUrl: null, createdAt: null },
      },
    },
    { new: true },
  );
  await recordInvoice(updated!, plan, { status: 'paid', provider: 'wallet', paymentId: `wallet_${txn.id as string}`, amount });
  await notifyLowBalance(workspaceId);
  return updated!;
}

/** One email each time the balance drops below the owner's limit. */
export async function notifyLowBalance(workspaceId: Types.ObjectId): Promise<void> {
  try {
    const wallet = await getWallet(workspaceId);
    if (wallet.lowBalanceAt == null || wallet.balance >= wallet.lowBalanceAt) return;
    const claimed = await Wallet.updateOne({ workspaceId, lowBalanceNotifiedAt: null }, { $set: { lowBalanceNotifiedAt: new Date() } });
    if (!claimed.modifiedCount) return;
    const [ws, app] = await Promise.all([Workspace.findById(workspaceId).select('name').lean(), appName()]);
    const sent = await sendToAll(await ownerEmails(workspaceId), { subject: `Low ${app} wallet balance (${ws?.name ?? ''})`, text: `Your ${app} wallet has ${rupees(wallet.balance)} left. Add money so your plan renews on time: ${env.APP_URL}/w/${String(workspaceId)}/billing\n\nThis wallet pays for ${app} only. WhatsApp message charges are billed by Meta separately.` });
    // Nobody got it: the next time the balance changes it is tried again.
    if (!sent) await Wallet.updateOne({ workspaceId }, { $set: { lowBalanceNotifiedAt: null } });
  } catch (err) {
    logger.warn({ err, workspaceId: String(workspaceId) }, 'Low balance email failed');
  }
}
