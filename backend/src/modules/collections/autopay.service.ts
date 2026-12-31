import { Types } from 'mongoose';
import { AppError, badRequest, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { commerceSettings } from '../commerce/catalog.service.js';
import { formatMoney } from '../commerce/money.js';
import { razorpayKeys } from '../commerce/order.service.js';
import { getPaymentLink, type RazorpayKeys } from '../commerce/payments.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice, type FeeInvoiceDoc } from '../fees/fees.model.js';
import { balanceOf, dayIn, feeLinkPaid, recordAutopay, remind } from '../fees/fees.service.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { addDays, zonedToUtc } from '../reminders/schedule.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { AutopayCharge, CollectionSettings, Mandate, type ChargeDoc, type MandateDoc } from './collections.model.js';
import * as rzp from './razorpayRecurring.js';
import { anchorOf, collectingWorkspace, collectionSettings, isPaused, quietOf } from './reminders.service.js';
import { isQuiet } from './timing.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LOCK_MS = 5 * 60_000;
const MAX_TRIES = 3;
export const MAX_ATTEMPTS = 3;
const duplicate = (err: unknown) => (err as { code?: number }).code === 11000;
const log = (text: string, by: string | null = null) => ({ at: new Date(), text, by });
const changed = (workspaceId: Types.ObjectId) => publish(String(workspaceId), { type: 'panel.changed' });
const across = { skipTenantScope: true };
/** Razorpay said no: asking again would give the same answer. Otherwise it is not known what happened. */
const refused = (err: unknown) => err instanceof AppError && err.code === 'PAYMENT_PROVIDER_ERROR';
const reasonOf = (err: unknown) => (err instanceof AppError ? err.message : 'Something went wrong on our side.').slice(0, 300);

async function keysOf(workspaceId: Types.ObjectId): Promise<RazorpayKeys | null> {
  return razorpayKeys(await commerceSettings(workspaceId));
}
async function requireKeys(workspaceId: Types.ObjectId): Promise<RazorpayKeys> {
  const keys = await keysOf(workspaceId);
  if (!keys) throw conflict('PAYMENT_NOT_SET_UP', 'Add your Razorpay keys in Catalog → Settings first.');
  return keys;
}

// ---- the permission (mandate) ----

/** Makes the approval link for one student or patient and sends it to the payer. */
export async function requestMandate(ws: WorkspaceDoc, invoice: FeeInvoiceDoc, o: { email: string; maxAmount: number; months: number; send: boolean }, by: string): Promise<{ mandate: MandateDoc; result: SendResult | null }> {
  const workspaceId = ws._id;
  if (!(await collectionSettings(workspaceId)).autopay?.enabled) throw conflict('AUTOPAY_OFF', 'UPI AutoPay is switched off in Settings.');
  const keys = await requireKeys(workspaceId);
  if (invoice.currency !== 'INR') throw conflict('AUTOPAY_INR_ONLY', 'UPI AutoPay only works for bills in rupees.');
  const balance = balanceOf(invoice);
  if (!balance) throw conflict('NOTHING_DUE', 'Nothing is due on this bill.');
  const problem = o.maxAmount > rzp.MAX_MANDATE ? `UPI allows at most ${formatMoney(rzp.MAX_MANDATE, 'INR')} for each debit.` : o.maxAmount < balance ? `This bill needs at least ${formatMoney(balance, 'INR')}.` : null;
  if (problem) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { maxAmount: [problem] });
  const contact = invoice.contactId ? await Contact.findOne({ _id: invoice.contactId, workspaceId }) : null;
  if (!contact) throw conflict('CONTACT_MISSING', 'Add a phone number first.');

  const now = new Date();
  const expireAt = new Date(now);
  expireAt.setUTCMonth(expireAt.getUTCMonth() + o.months);
  const linkExpireAt = new Date(now.getTime() + 7 * DAY);
  // Left half way by a crash: that link was never shown to anyone.
  await Mandate.updateMany({ workspaceId, subjectId: invoice.subjectId, status: 'creating', createdAt: { $lt: new Date(now.getTime() - LOCK_MS) } }, { $set: { status: 'failed', liveKey: null, error: 'Interrupted.' } });
  let mandate: MandateDoc;
  try {
    mandate = await Mandate.create({ workspaceId, subjectId: invoice.subjectId, subjectName: invoice.subjectName, contactId: contact._id, firstInvoiceId: invoice._id, coversFrom: dayIn(ws.timezone, now), phone: contact.phoneE164, email: o.email, maxAmount: o.maxAmount, expireAt, linkExpireAt, liveKey: String(invoice.subjectId), createdBy: by, history: [log('AutoPay requested', by)] });
  } catch (err) {
    if (duplicate(err)) throw conflict('AUTOPAY_EXISTS', `${invoice.subjectName} already has an AutoPay request. Cancel it before you make a new one.`);
    throw err;
  }
  const name = contact.name || contact.profileName || invoice.subjectName;
  try {
    const link = await rzp.createApprovalLink(keys, { name, email: o.email, phone: contact.phoneE164, description: `${ws.name}: bills of ${invoice.subjectName}, up to ${formatMoney(o.maxAmount, 'INR')} each`, maxAmount: o.maxAmount, mandateExpireAt: expireAt, linkExpireAt, receipt: mandate.id as string });
    mandate = (await Mandate.findOneAndUpdate({ _id: mandate._id, workspaceId }, { $set: { status: 'link_sent', linkId: link.id, linkUrl: link.url, customerId: link.customerId } }, { new: true }))!;
  } catch (err) {
    await Mandate.updateOne({ _id: mandate._id, workspaceId }, { $set: { status: 'failed', liveKey: null, error: reasonOf(err) } });
    throw err;
  }
  changed(workspaceId);
  const result = o.send ? await sendPanelMessage(ws, contact, 'autopay_link', { name, business: ws.name, person: invoice.subjectName, limit: formatMoney(o.maxAmount, 'INR'), link: mandate.linkUrl! }, `autopay-link:${mandate.id as string}`) : null;
  if (result) await Mandate.updateOne({ _id: mandate._id, workspaceId }, { $push: { history: log(result.sent ? 'Approval link sent on WhatsApp' : `Approval link not sent: ${result.reason}`, by) } });
  return { mandate, result };
}

/** Over: nothing more is collected with it. Debits that are only announced are dropped. */
async function endMandate(m: MandateDoc, status: 'cancelled' | 'expired' | 'failed', text: string, by: string | null = null): Promise<void> {
  const { workspaceId } = m;
  await Mandate.updateOne({ _id: m._id, workspaceId }, { $set: { status, liveKey: null }, $push: { history: log(text, by) } });
  await dropPlanned(m, text);
  changed(workspaceId);
}
const dropPlanned = (m: MandateDoc, reason: string) => AutopayCharge.updateMany({ workspaceId: m.workspaceId, mandateId: m._id, status: { $in: ['planned', 'notified'] } }, { $set: { status: 'cancelled', activeKey: null, reason } });

/** Stops collecting at once, then tells Razorpay. If Razorpay cannot be reached the job tries again. */
export async function cancelMandate(workspaceId: Types.ObjectId, mandateId: Types.ObjectId, by: string): Promise<MandateDoc> {
  const m = await Mandate.findOneAndUpdate({ _id: mandateId, workspaceId, status: { $in: ['link_sent', 'pending', 'approved', 'paused', 'cancelling'] } }, { $set: { status: 'cancelling' }, $push: { history: log('Cancellation asked', by) } }, { new: true });
  if (!m) throw conflict('AUTOPAY_OVER', 'This AutoPay is already over.');
  await dropPlanned(m, 'AutoPay was cancelled.');
  await finishCancel(m).catch((err) => logger.warn({ err, mandateId: String(m._id) }, 'Razorpay did not take the cancellation yet'));
  changed(workspaceId);
  return (await Mandate.findOne({ _id: m._id, workspaceId }))!;
}

async function finishCancel(m: MandateDoc): Promise<void> {
  const keys = await requireKeys(m.workspaceId);
  let { tokenId, customerId } = m;
  if (!tokenId && m.linkId) {
    const link = await rzp.getApprovalLink(keys, m.linkId);
    if (link.paymentId) {
      // Approved at the same moment.
      const t = await rzp.tokenOfPayment(keys, link.paymentId);
      [tokenId, customerId] = [t.tokenId, t.customerId ?? link.customerId ?? customerId];
      await Mandate.updateOne({ _id: m._id, workspaceId: m.workspaceId }, { $set: { tokenId, customerId, approvalPaymentId: link.paymentId } });
    } else if (link.status === 'issued') await rzp.cancelApprovalLink(keys, m.linkId);
  }
  if (tokenId && customerId) {
    const status = await rzp.tokenStatus(keys, customerId, tokenId);
    if (status && !['cancelled', 'rejected'].includes(status)) await rzp.cancelToken(keys, customerId, tokenId);
  }
  await endMandate(m, 'cancelled', 'AutoPay cancelled');
}

/** Asks Razorpay where a mandate stands. */
async function refreshMandate(m: MandateDoc, keys: RazorpayKeys): Promise<void> {
  const where = { _id: m._id, workspaceId: m.workspaceId };
  await Mandate.updateOne(where, { $set: { checkedAt: new Date() } });
  if (m.status === 'cancelling') return finishCancel(m);
  let { tokenId, customerId } = m;
  if (!tokenId) {
    const link = await rzp.getApprovalLink(keys, m.linkId!);
    if (link.status === 'cancelled' || link.status === 'expired') return endMandate(m, 'expired', 'The approval link ran out without an answer.');
    if (!link.paymentId) return;
    const t = await rzp.tokenOfPayment(keys, link.paymentId);
    [tokenId, customerId] = [t.tokenId, t.customerId ?? link.customerId ?? customerId];
    if (!tokenId || !customerId) return;
    await Mandate.updateOne(where, { $set: { tokenId, customerId, approvalPaymentId: link.paymentId, status: 'pending' } });
  }
  if (!customerId) return;
  await applyTokenStatus(m, await rzp.tokenStatus(keys, customerId, tokenId));
}

async function applyTokenStatus(m: MandateDoc, status: string | null): Promise<void> {
  const move = async (to: 'approved' | 'paused', from: string[], text: string) => {
    const r = await Mandate.updateOne({ _id: m._id, workspaceId: m.workspaceId, status: { $in: from } }, { $set: { status: to, ...(to === 'approved' && !m.approvedAt ? { approvedAt: new Date() } : {}) }, $push: { history: log(text) } });
    if (r.modifiedCount) changed(m.workspaceId);
  };
  if (status === 'confirmed') return move('approved', ['link_sent', 'pending', 'paused'], 'Approved by the payer');
  if (status === 'paused') {
    await move('paused', ['link_sent', 'pending', 'approved'], 'Paused by the payer');
    await dropPlanned(m, 'The payer paused AutoPay.');
    return;
  }
  if (status === 'cancelled') return endMandate(m, 'cancelled', 'Cancelled by the payer or the bank');
  if (status === 'rejected') return endMandate(m, 'failed', 'The bank did not accept the approval');
  if (status === null && m.expireAt < new Date()) return endMandate(m, 'expired', 'AutoPay ran out');
}

// ---- collecting ----

/** Every minute. */
export async function autopayTick(now = new Date()): Promise<void> {
  const each = async <T extends { _id: unknown }>(rows: T[], work: (row: T) => Promise<void>, what: string) => {
    for (const row of rows) await work(row).catch((err: unknown) => logger.warn({ err, id: String(row._id) }, what));
  };
  const waiting = await Mandate.find({ status: { $in: ['link_sent', 'pending', 'cancelling', 'paused'] }, $or: [{ checkedAt: null }, { checkedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }] }).setOptions(across).sort({ checkedAt: 1 }).limit(50);
  await each(
    waiting,
    async (m) => {
      const keys = await keysOf(m.workspaceId);
      if (keys) await refreshMandate(m, keys);
    },
    'Could not check an AutoPay approval',
  );
  // The result of a debit is read whatever the settings are now: the money may be on its way.
  await each(await AutopayCharge.find({ status: 'debiting', $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] }).setOptions(across).sort({ lockUntil: 1 }).limit(100), (c) => checkDebit(c, now), 'Could not check an AutoPay debit');

  const on = await CollectionSettings.find({ 'autopay.enabled': true }).setOptions(across);
  const ids = on.map((s) => s.workspaceId);
  await AutopayCharge.updateMany({ workspaceId: { $nin: ids }, status: { $in: ['planned', 'notified'] } }, { $set: { status: 'cancelled', activeKey: null, replan: true, reason: 'AutoPay was switched off.' } }).setOptions(across);
  for (const s of on) {
    try {
      const ws = await collectingWorkspace(s.workspaceId);
      if (!ws || isQuiet(now, ws.timezone, quietOf(s))) continue;
      const keys = await keysOf(ws._id);
      if (!keys) continue;
      const lock = { $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] };
      await each(await Mandate.find({ workspaceId: ws._id, status: 'approved', expireAt: { $gt: new Date(now.getTime() + 2 * DAY) } }), (m) => planNext(ws, m, now), 'Could not plan an AutoPay debit');
      await each(await AutopayCharge.find({ workspaceId: ws._id, status: 'planned', ...lock }).limit(100), (c) => announce(ws, keys, c, now), 'Could not announce an AutoPay debit');
      await each(await AutopayCharge.find({ workspaceId: ws._id, status: 'notified', debitAfter: { $lte: now }, ...lock }).limit(100), (c) => collect(ws, keys, c, now), 'Could not start an AutoPay debit');
      await each(await AutopayCharge.find({ workspaceId: ws._id, fallback: 'due' }).limit(100), (c) => sendLinkInstead(ws, c), 'Could not send a payment link after AutoPay');
    } catch (err) {
      logger.error({ err, workspaceId: String(s.workspaceId) }, 'AutoPay failed');
    }
  }
}

/** The next bill of this payer, from the day before it is due. One at a time, as Razorpay asks. */
async function planNext(ws: WorkspaceDoc, m: MandateDoc, now: Date): Promise<void> {
  const workspaceId = ws._id;
  if (await AutopayCharge.exists({ workspaceId, activeKey: String(m._id) })) return;
  const today = dayIn(ws.timezone, now);
  const bills = await FeeInvoice.find({ workspaceId, subjectId: m.subjectId, currency: 'INR', status: { $in: ['open', 'partial'] } }).sort({ dueDate: 1, _id: 1 });
  for (const invoice of bills) {
    const anchor = anchorOf(invoice);
    if (anchor > addDays(today, 1) || isPaused(invoice, today) || balanceOf(invoice) < 100) continue;
    if (!invoice._id.equals(m.firstInvoiceId) && anchor < m.coversFrom) continue;
    const last = await AutopayCharge.findOne({ workspaceId, invoiceId: invoice._id, anchor }).sort({ attempt: -1 }).lean();
    // One try for each bill and date. A new one only if the bill changed before the debit, or when staff ask.
    if (last && !(last.status === 'cancelled' && (last.replan || !last.mandateId.equals(m._id)))) continue;
    if (await newCharge(m, invoice, (last?.attempt ?? 0) + 1)) return;
  }
}

async function newCharge(m: MandateDoc, invoice: FeeInvoiceDoc, attempt: number): Promise<ChargeDoc | null> {
  const amount = balanceOf(invoice);
  const over = amount > m.maxAmount;
  try {
    const charge = await AutopayCharge.create({
      workspaceId: m.workspaceId,
      mandateId: m._id,
      invoiceId: invoice._id,
      anchor: anchorOf(invoice),
      attempt,
      amount,
      currency: invoice.currency,
      ...(over ? { status: 'failed', fallback: 'due', reason: `The bill is more than the ${formatMoney(m.maxAmount, 'INR')} the payer allowed.` } : { activeKey: String(m._id) }),
    });
    changed(m.workspaceId);
    return over ? null : charge;
  } catch (err) {
    // Another worker planned it.
    if (duplicate(err)) return null;
    throw err;
  }
}

/** Staff ask to try a failed debit again: with a new notice to the payer. */
export async function retryCharge(ws: WorkspaceDoc, invoice: FeeInvoiceDoc): Promise<void> {
  const workspaceId = ws._id;
  if (!(await collectionSettings(workspaceId)).autopay?.enabled) throw conflict('AUTOPAY_OFF', 'UPI AutoPay is switched off in Settings.');
  if (balanceOf(invoice) < 100) throw conflict('NOTHING_DUE', 'Nothing is due on this bill.');
  const m = await Mandate.findOne({ workspaceId, subjectId: invoice.subjectId, status: 'approved', expireAt: { $gt: new Date(Date.now() + 2 * DAY) } });
  if (!m) throw conflict('AUTOPAY_NOT_APPROVED', 'There is no approved AutoPay for this person.');
  if (balanceOf(invoice) > m.maxAmount) throw conflict('AUTOPAY_LIMIT', `The bill is more than the ${formatMoney(m.maxAmount, 'INR')} the payer allowed. Send a payment link instead.`);
  const past = await AutopayCharge.find({ workspaceId, invoiceId: invoice._id, anchor: anchorOf(invoice) }).sort({ attempt: -1 }).lean();
  if (past.filter((c) => c.status === 'failed').length >= MAX_ATTEMPTS) throw conflict('AUTOPAY_TRIED_ENOUGH', `AutoPay was tried ${MAX_ATTEMPTS} times for this bill. Send a payment link instead.`);
  if (!(await newCharge(m, invoice, (past[0]?.attempt ?? 0) + 1))) throw conflict('AUTOPAY_BUSY', 'Another debit of this payer is still under way. Wait for its result.');
}

const lockCharge = (c: ChargeDoc, status: string, now: Date) =>
  AutopayCharge.findOneAndUpdate({ _id: c._id, workspaceId: c.workspaceId, status, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] }, { $set: { lockUntil: new Date(now.getTime() + LOCK_MS) } }, { new: true });
const setCharge = (c: ChargeDoc, set: Record<string, unknown>, from?: string[]) => AutopayCharge.updateOne({ _id: c._id, workspaceId: c.workspaceId, ...(from ? { status: { $in: from } } : {}) }, { $set: set });

async function chargeFailed(c: ChargeDoc, reason: string): Promise<void> {
  const r = await setCharge(c, { status: 'failed', activeKey: null, lockUntil: null, reason: reason.slice(0, 300), fallback: 'due' }, ['planned', 'notified', 'debiting']);
  if (!r.modifiedCount) return;
  await FeeInvoice.updateOne({ _id: c.invoiceId, workspaceId: c.workspaceId }, { $push: { history: log(`AutoPay did not collect it: ${reason}`) } });
  changed(c.workspaceId);
}

/** Null when the debit may go on; otherwise why it is dropped. */
async function changedSince(ws: WorkspaceDoc, c: ChargeDoc, now: Date): Promise<{ reason: string; replan: boolean } | null> {
  const invoice = await FeeInvoice.findOne({ _id: c.invoiceId, workspaceId: ws._id });
  if (!invoice || !balanceOf(invoice)) return { reason: 'The bill is paid or cancelled.', replan: false };
  if (balanceOf(invoice) !== c.amount) return { reason: 'The amount of the bill changed.', replan: true };
  if (anchorOf(invoice) !== c.anchor) return { reason: 'The date to pay was changed.', replan: true };
  if (isPaused(invoice, dayIn(ws.timezone, now))) return { reason: 'This bill is paused.', replan: true };
  const m = await Mandate.exists({ _id: c.mandateId, workspaceId: ws._id, status: 'approved' });
  return m ? null : { reason: 'AutoPay is no longer approved.', replan: false };
}
const drop = (c: ChargeDoc, why: { reason: string; replan: boolean }) => setCharge(c, { status: 'cancelled', activeKey: null, lockUntil: null, ...why }, ['planned', 'notified', 'debiting']);

async function announce(ws: WorkspaceDoc, keys: RazorpayKeys, row: ChargeDoc, now: Date): Promise<void> {
  const c = await lockCharge(row, 'planned', now);
  if (!c) return;
  const why = await changedSince(ws, c, now);
  if (why) return void (await drop(c, why));
  const m = (await Mandate.findOne({ _id: c.mandateId, workspaceId: ws._id }))!;
  // On the due date in the morning, and always more than 24 hours after the notice.
  const soonest = new Date(now.getTime() + 25 * HOUR);
  const wanted = zonedToUtc(c.anchor, '10:00', ws.timezone);
  const debitAfter = wanted > soonest ? wanted : soonest;
  try {
    const orderId = await rzp.announceDebit(keys, { amount: c.amount, tokenId: m.tokenId!, after: debitAfter, receipt: c.id as string });
    await setCharge(c, { status: 'notified', orderId, debitAfter, lockUntil: null, tries: 0 }, ['planned']);
    changed(ws._id);
  } catch (err) {
    // An order whose answer was lost is never debited, so asking again cannot charge twice.
    if (refused(err) || c.tries + 1 >= MAX_TRIES) await chargeFailed(c, reasonOf(err));
    else await setCharge(c, { tries: c.tries + 1, reason: reasonOf(err), lockUntil: new Date(now.getTime() + 30 * 60_000) });
  }
}

async function collect(ws: WorkspaceDoc, keys: RazorpayKeys, row: ChargeDoc, now: Date): Promise<void> {
  const c = await lockCharge(row, 'notified', now);
  if (!c) return;
  const m = await Mandate.findOne({ _id: c.mandateId, workspaceId: ws._id });
  if (!m?.tokenId || !m.customerId) return chargeFailed(c, 'AutoPay is no longer approved.');
  const delivered = await rzp.noticeDelivered(keys, c.orderId!);
  if (!delivered || now.getTime() - delivered.getTime() < rzp.NOTICE_MS) {
    if (!delivered && now.getTime() - c.debitAfter!.getTime() > 3 * DAY) return chargeFailed(c, 'Razorpay could not give the payer the notice that must come before a debit.');
    await setCharge(c, { lockUntil: delivered ? new Date(delivered.getTime() + rzp.NOTICE_MS + 60_000) : new Date(now.getTime() + HOUR) });
    return;
  }
  const status = await rzp.tokenStatus(keys, m.customerId, m.tokenId);
  if (status !== 'confirmed') {
    await applyTokenStatus(m, status);
    return chargeFailed(c, status === 'paused' ? 'The payer paused AutoPay.' : 'AutoPay is no longer approved.');
  }
  await readLinks(ws, keys, c);
  // From here no payment link can be made for this bill; then the balance is read one last time.
  if (!(await setCharge(c, { status: 'debiting', debitAt: now }, ['notified'])).modifiedCount) return;
  const why = await changedSince(ws, c, now);
  if (why) return void (await drop(c, why));
  try {
    const paymentId = await rzp.debit(keys, { amount: c.amount, orderId: c.orderId!, customerId: m.customerId, tokenId: m.tokenId, email: m.email, phone: m.phone, description: ws.name });
    await setCharge(c, { paymentId, lockUntil: new Date(now.getTime() + 15 * 60_000) });
  } catch (err) {
    if (refused(err)) return chargeFailed(c, reasonOf(err));
    // The answer was lost: never sent again, the order says what happened.
    await setCharge(c, { lockUntil: new Date(now.getTime() + 15 * 60_000) });
  }
  changed(ws._id);
}

/** Someone may have paid by an earlier link without Razorpay telling us yet. If it cannot be asked, the debit waits. */
async function readLinks(ws: WorkspaceDoc, keys: RazorpayKeys, c: ChargeDoc): Promise<void> {
  const invoice = await FeeInvoice.findOne({ _id: c.invoiceId, workspaceId: ws._id });
  for (const l of invoice?.links.filter((x) => x.id && !x.settled).slice(-5) ?? []) {
    const link = await getPaymentLink(keys, l.id!);
    if (link.paid) await feeLinkPaid(ws._id, l.id!, link.paymentId);
  }
}

async function checkDebit(row: ChargeDoc, now: Date): Promise<void> {
  const c = await lockCharge(row, 'debiting', now);
  const keys = c && (await keysOf(c.workspaceId));
  if (!c || !keys) return;
  const payments = await rzp.paymentsOfOrder(keys, c.orderId!);
  const age = now.getTime() - c.debitAt!.getTime();
  const paid = payments.find((p) => p.status === 'captured');
  if (paid) return void (await chargePaid(c, paid.id, paid.amount));
  if (payments.length && payments.every((p) => p.status === 'failed')) return chargeFailed(c, payments.at(-1)!.error ?? 'The bank did not allow the debit.');
  if (!payments.length && !c.paymentId && age > DAY) return chargeFailed(c, 'Razorpay has no record of the debit.');
  if (age > 7 * DAY) return chargeFailed(c, 'Razorpay gave no result for 7 days. Check this payment in Razorpay.');
  await setCharge(c, { lockUntil: new Date(now.getTime() + (age > DAY ? 2 * HOUR : 20 * 60_000)) });
}

/** The money first, then the state: a crash between them is repaired by the next report. */
async function chargePaid(c: ChargeDoc, paymentId: string, amount: number): Promise<void> {
  const ws = await Workspace.findById(c.workspaceId);
  if (!ws) return;
  await recordAutopay(ws, c.invoiceId, { amount, orderId: c.orderId!, paymentId });
  await setCharge(c, { status: 'paid', paymentId, activeKey: null, lockUntil: null, reason: '', fallback: 'none' });
  changed(c.workspaceId);
}

async function sendLinkInstead(ws: WorkspaceDoc, row: ChargeDoc): Promise<void> {
  const c = await AutopayCharge.findOneAndUpdate({ _id: row._id, workspaceId: ws._id, fallback: 'due' }, { $set: { fallback: 'running' }, $inc: { fallbackTries: 1 } }, { new: true });
  if (!c) return;
  const end = (fallback: string, fallbackReason = '') => setCharge(c, { fallback, fallbackReason: fallbackReason.slice(0, 300) });
  const invoice = await FeeInvoice.findOne({ _id: c.invoiceId, workspaceId: ws._id });
  if (!invoice || !balanceOf(invoice)) return void (await end('none'));
  try {
    const r = await remind(ws, invoice, null, `autopay-fallback:${c.id as string}`);
    await end(r.sent ? 'sent' : 'not_sent', r.sent ? '' : r.reason);
  } catch (err) {
    await end(c.fallbackTries < MAX_TRIES ? 'due' : 'not_sent', reasonOf(err));
  }
}

// ---- webhook ----

interface WebhookBody {
  event?: string;
  payload?: {
    token?: { entity?: { id?: string } };
    invoice?: { entity?: { id?: string } };
    order?: { entity?: { id?: string } };
    payment?: { entity?: { id?: string; amount?: number; status?: string; order_id?: string | null; token_id?: string | null; customer_id?: string | null; error_description?: string | null } };
  };
}

/** Razorpay events about AutoPay. The signature is already checked; every event may come again or in any order. */
export async function handleAutopayEvent(workspaceId: Types.ObjectId, body: WebhookBody): Promise<void> {
  const payment = body.payload?.payment?.entity;
  if (body.event?.startsWith('token.')) {
    const tokenId = body.payload?.token?.entity?.id;
    const m = typeof tokenId === 'string' && tokenId ? await Mandate.findOne({ workspaceId, tokenId, status: { $in: ['pending', 'approved', 'paused', 'cancelling'] } }) : null;
    if (!m) return;
    // "approved" and "resumed" can be old news that arrives late: the job asks Razorpay itself.
    if (body.event === 'token.cancelled') await applyTokenStatus(m, 'cancelled');
    else if (body.event === 'token.rejected') await applyTokenStatus(m, 'rejected');
    else if (body.event === 'token.paused') await applyTokenStatus(m, 'paused');
    else await Mandate.updateOne({ _id: m._id, workspaceId }, { $set: { checkedAt: null } });
    return;
  }
  if (body.event === 'invoice.paid') {
    const linkId = body.payload?.invoice?.entity?.id;
    if (typeof linkId === 'string' && linkId) await Mandate.updateOne({ workspaceId, linkId, status: 'link_sent' }, { $set: { checkedAt: null } });
    return;
  }
  if (!payment?.id || typeof payment.order_id !== 'string' || !payment.order_id) return;
  const charge = await AutopayCharge.findOne({ workspaceId, orderId: payment.order_id });
  if (!charge) return;
  if ((body.event === 'order.paid' || body.event === 'payment.captured') && Number.isInteger(payment.amount) && payment.amount! > 0) await chargePaid(charge, payment.id, payment.amount!);
  else if (body.event === 'payment.failed' && charge.status === 'debiting') await chargeFailed(charge, payment.error_description || 'The bank did not allow the debit.');
}
