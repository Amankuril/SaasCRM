import { type Types } from 'mongoose';
import { AppError, badRequest, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { commerceSettings } from '../commerce/catalog.service.js';
import { formatMoney } from '../commerce/money.js';
import { razorpayKeys } from '../commerce/order.service.js';
import { createPaymentLink, getPaymentLink, type RazorpayKeys } from '../commerce/payments.js';
import { AutopayCharge, CollectionSettings } from '../collections/collections.model.js';
import { Contact } from '../contacts/contact.model.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { Counter } from '../tasks/task.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { FeeInvoice, FeePayment, type FeeInvoiceDoc, type FeeMethod, type FeePaymentDoc } from './fees.model.js';
import { sendReceiptFile } from './receipt.service.js';

const log = (text: string, by: string | null = null) => ({ at: new Date(), text, by });
const duplicate = (err: unknown) => (err as { code?: number }).code === 11000;
const changed = (workspaceId: Types.ObjectId) => publish(String(workspaceId), { type: 'panel.changed' });

/** Calendar day of a moment in a timezone, YYYY-MM-DD. */
export const dayIn = (timezone: string, at = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
/** 2026-12-30 -> 30 Dec 2026. */
export const dayLabel = (day: string): string => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

export async function nextNumber(workspaceId: Types.ObjectId, name: string): Promise<number> {
  const c = await Counter.findOneAndUpdate({ workspaceId, name }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return c.seq;
}

export const balanceOf = (i: Pick<FeeInvoiceDoc, 'status' | 'total' | 'paid'>): number => (i.status === 'cancelled' || i.status === 'refunded' ? 0 : Math.max(0, i.total - i.paid));

/** While Razorpay is collecting a bill by AutoPay nobody may be asked to pay it another way. */
export async function assertNoDebit(workspaceId: Types.ObjectId, invoiceId: Types.ObjectId, what: string): Promise<void> {
  if (await AutopayCharge.exists({ workspaceId, invoiceId, status: 'debiting' })) throw conflict('AUTOPAY_IN_PROGRESS', `AutoPay is collecting this bill now. Wait for the result before you ${what}.`);
}

export interface NewInvoice {
  subjectType: 'student' | 'patient';
  subjectId: Types.ObjectId;
  subjectName: string;
  contactId: Types.ObjectId | null;
  title: string;
  /** Prices in the smallest unit. */
  items: { name: string; quantity: number; price: number }[];
  discount?: number;
  /** YYYY-MM-DD */
  dueDate: string;
  sourceId?: Types.ObjectId | null;
  head?: string;
  batchKey?: string;
  by: string | null;
  userId: Types.ObjectId | null;
}

export async function createInvoice(workspace: WorkspaceDoc, input: NewInvoice): Promise<FeeInvoiceDoc> {
  const subtotal = input.items.reduce((n, i) => n + i.price * i.quantity, 0);
  const discount = input.discount ?? 0;
  if (!input.items.length || !(subtotal > 0)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { items: ['Add at least one item with a price.'] });
  if (discount > subtotal) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { discount: ['The discount is more than the bill.'] });
  const total = subtotal - discount;
  const invoice = await FeeInvoice.create({
    workspaceId: workspace._id,
    number: await nextNumber(workspace._id, 'fee_invoice'),
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    subjectName: input.subjectName,
    contactId: input.contactId,
    title: input.title,
    items: input.items,
    subtotal,
    discount,
    total,
    currency: workspace.currency,
    status: total === 0 ? 'paid' : 'open',
    dueDate: input.dueDate,
    sourceId: input.sourceId ?? null,
    ...(input.head ? { head: input.head } : {}),
    ...(input.batchKey ? { batchKey: input.batchKey } : {}),
    history: [log('Created', input.by)],
    createdBy: input.userId,
  });
  changed(workspace._id);
  return invoice;
}

/** Sets paid, refunded and status from the payments on record. Safe to run any number of times. */
export async function recalculate(workspaceId: Types.ObjectId, invoiceId: Types.ObjectId, note?: { text: string; by: string | null }): Promise<FeeInvoiceDoc> {
  const rows = await FeePayment.aggregate<{ _id: { type: 'payment' | 'refund'; mistake: boolean }; n: number }>([{ $match: { workspaceId, invoiceId } }, { $group: { _id: { type: '$type', mistake: { $eq: ['$mistake', true] } }, n: { $sum: '$amount' } } }]);
  const sum = (type: 'payment' | 'refund', mistake: boolean) => rows.find((r) => r._id.type === type && r._id.mistake === mistake)?.n ?? 0;
  const paid = sum('payment', false) - sum('refund', true);
  const refunded = sum('refund', false);
  const invoice = await FeeInvoice.findOneAndUpdate(
    { _id: invoiceId, workspaceId },
    [
      {
        $set: {
          paid,
          refunded,
          history: { $concatArrays: ['$history', { $literal: note ? [log(note.text, note.by)] : [] }] },
          status: {
            $switch: {
              branches: [
                { case: { $eq: ['$status', 'cancelled'] }, then: 'cancelled' },
                { case: refunded > 0 && refunded >= paid, then: 'refunded' },
                { case: { $gte: [paid, '$total'] }, then: 'paid' },
              ],
              default: paid > 0 ? 'partial' : 'open',
            },
          },
        },
      },
    ],
    { new: true },
  );
  changed(workspaceId);
  return invoice!;
}

export interface MoneyIn {
  amount: number;
  method: FeeMethod;
  reference?: string;
  note?: string;
  /** YYYY-MM-DD; default today. */
  day?: string;
  key: string;
  by: string | null;
  /** No receipt message: for payments of the past. */
  quiet?: boolean;
}

/** Records money taken by staff. Refuses more than the balance; the same key counts once. */
export async function recordPayment(workspace: WorkspaceDoc, invoice: FeeInvoiceDoc, input: MoneyIn): Promise<{ invoice: FeeInvoiceDoc; payment: FeePaymentDoc; receipt: SendResult | null }> {
  const workspaceId = workspace._id;
  const seen = await FeePayment.findOne({ workspaceId, key: input.key });
  if (seen) return { invoice: (await FeeInvoice.findOne({ _id: invoice._id, workspaceId }))!, payment: seen, receipt: null };
  // Reserved on the invoice first, so two people cannot both collect the same balance.
  const held = await FeeInvoice.findOneAndUpdate({ _id: invoice._id, workspaceId, status: { $in: ['open', 'partial'] }, $expr: { $lte: [{ $add: ['$paid', input.amount] }, '$total'] } }, { $inc: { paid: input.amount } }, { new: true });
  if (!held) {
    const now = (await FeeInvoice.findOne({ _id: invoice._id, workspaceId }))!;
    const balance = balanceOf(now);
    throw balance > 0 ? badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { amount: [`Only ${formatMoney(balance, now.currency)} is left to pay.`] }) : conflict('NOTHING_DUE', 'Nothing is due on this bill.');
  }
  return save(workspace, held, input);
}

/** Money that already reached the bank is always recorded, even when it is more than the balance. */
async function save(workspace: WorkspaceDoc, invoice: FeeInvoiceDoc, input: MoneyIn) {
  const workspaceId = workspace._id;
  let payment: FeePaymentDoc;
  try {
    payment = await FeePayment.create({ workspaceId, invoiceId: invoice._id, subjectId: invoice.subjectId, type: 'payment', amount: input.amount, method: input.method, reference: input.reference ?? '', note: input.note ?? '', receipt: await nextNumber(workspaceId, 'fee_receipt'), day: input.day ?? dayIn(workspace.timezone), key: input.key, by: input.by });
  } catch (err) {
    const current = await recalculate(workspaceId, invoice._id);
    if (!duplicate(err)) throw err;
    return { invoice: current, payment: (await FeePayment.findOne({ workspaceId, key: input.key }))!, receipt: null };
  }
  const after = await recalculate(workspaceId, invoice._id, { text: `Received ${formatMoney(input.amount, invoice.currency)} (${input.method})`, by: input.by });
  if (input.quiet) return { invoice: after, payment, receipt: null };
  const contact = after.contactId ? await Contact.findOne({ _id: after.contactId, workspaceId }) : null;
  const receipt = await sendPanelMessage(workspace, contact, 'fee_receipt', { name: contact?.name || contact?.profileName || after.subjectName, amount: formatMoney(payment.amount, after.currency), title: after.title, receipt: String(payment.receipt), balance: formatMoney(balanceOf(after), after.currency) }, `fee-receipt:${payment._id}`);
  if (receipt.sent && contact && (await CollectionSettings.exists({ workspaceId, 'receiptFile.enabled': true }))) await sendReceiptFile(workspace, contact, after, payment, `fee-receipt-file:${payment._id}`);
  return { invoice: after, payment, receipt };
}

/** Records money given back (the business makes the transfer), or undoes a payment entered by mistake: then the amount is due again. */
export async function recordRefund(workspace: WorkspaceDoc, invoice: FeeInvoiceDoc, input: MoneyIn & { mistake?: boolean }): Promise<FeeInvoiceDoc> {
  const workspaceId = workspace._id;
  const mistake = !!input.mistake;
  if (await FeePayment.exists({ workspaceId, key: input.key })) return (await FeeInvoice.findOne({ _id: invoice._id, workspaceId }))!;
  const held = await FeeInvoice.findOneAndUpdate({ _id: invoice._id, workspaceId, $expr: { $lte: [{ $add: ['$refunded', input.amount] }, '$paid'] } }, { $inc: mistake ? { paid: -input.amount } : { refunded: input.amount } }, { new: true });
  if (!held) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { amount: ['You can give back at most what was paid.'] });
  try {
    await FeePayment.create({ workspaceId, invoiceId: invoice._id, subjectId: invoice.subjectId, type: 'refund', mistake, amount: input.amount, method: input.method, reference: input.reference ?? '', note: input.note ?? '', receipt: await nextNumber(workspaceId, 'fee_receipt'), day: input.day ?? dayIn(workspace.timezone), key: input.key, by: input.by });
  } catch (err) {
    const current = await recalculate(workspaceId, invoice._id);
    if (!duplicate(err)) throw err;
    return current;
  }
  return recalculate(workspaceId, invoice._id, { text: `${mistake ? 'Removed a payment entered by mistake:' : 'Refunded'} ${formatMoney(input.amount, invoice.currency)} (${input.method})`, by: input.by });
}

export async function cancelInvoice(workspaceId: Types.ObjectId, invoice: FeeInvoiceDoc, by: string | null): Promise<FeeInvoiceDoc> {
  await assertNoDebit(workspaceId, invoice._id, 'cancel it');
  const next = await FeeInvoice.findOneAndUpdate({ _id: invoice._id, workspaceId, status: { $in: ['open', 'partial'] }, $expr: { $eq: ['$paid', '$refunded'] } }, { $set: { status: 'cancelled' }, $push: { history: log('Cancelled', by) } }, { new: true });
  if (!next) throw conflict('HAS_PAYMENTS', 'Money was already received on this bill. Record a refund first.');
  changed(workspaceId);
  return next;
}

/** Changes the discount, late fee, due date or title of an unpaid bill. */
export async function editInvoice(workspaceId: Types.ObjectId, invoice: FeeInvoiceDoc, change: { discount?: number; lateFee?: number; dueDate?: string; title?: string; reason?: string }, by: string | null): Promise<FeeInvoiceDoc> {
  const discount = change.discount ?? invoice.discount;
  const lateFee = change.lateFee ?? invoice.lateFee;
  const total = invoice.subtotal - discount + lateFee;
  if (discount > invoice.subtotal) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { discount: ['The discount is more than the bill.'] });
  const what = [
    discount !== invoice.discount && `discount ${formatMoney(discount, invoice.currency)}`,
    lateFee !== invoice.lateFee && `late fee ${formatMoney(lateFee, invoice.currency)}`,
    change.dueDate && change.dueDate !== invoice.dueDate && `due date ${dayLabel(change.dueDate)}`,
    change.title && change.title !== invoice.title && `title "${change.title}"`,
  ].filter(Boolean);
  if (!what.length) return invoice;
  const next = await FeeInvoice.findOneAndUpdate(
    { _id: invoice._id, workspaceId, status: { $in: ['open', 'partial'] }, discount: invoice.discount, lateFee: invoice.lateFee, paid: { $lte: total } },
    { $set: { discount, lateFee, total, ...(change.dueDate ? { dueDate: change.dueDate } : {}), ...(change.title ? { title: change.title } : {}) }, $push: { history: log(`Changed ${what.join(', ')}${change.reason ? `. ${change.reason}` : ''}`, by) } },
    { new: true },
  );
  if (!next) throw conflict('INVOICE_CHANGED', 'This bill can no longer be changed that way. Reload it and check what was paid.');
  return recalculate(workspaceId, next._id);
}

/** A link for the balance. Reused while the balance is the same. */
export async function paymentLinkFor(workspace: WorkspaceDoc, invoice: FeeInvoiceDoc): Promise<string> {
  const balance = balanceOf(invoice);
  if (!balance) throw conflict('NOTHING_DUE', 'Nothing is due on this bill.');
  await assertNoDebit(workspace._id, invoice._id, 'send a payment link');
  const settings = await commerceSettings(workspace._id);
  if (settings.online === 'link' && settings.paymentLink) return settings.paymentLink;
  const last = invoice.links.at(-1);
  if (last?.id && last.amount === balance && !last.settled) return last.url;
  const keys = settings.online === 'razorpay' ? razorpayKeys(settings) : null;
  if (!keys) throw conflict('PAYMENT_NOT_SET_UP', 'Set up online payment in Catalog → Settings first.');
  const contact = invoice.contactId ? await Contact.findOne({ _id: invoice.contactId, workspaceId: workspace._id }) : null;
  if (!contact) throw conflict('CONTACT_MISSING', 'Add a phone number first: the payment link needs one.');
  const link = await createPaymentLink(keys, { amount: balance, currency: invoice.currency, reference: `${invoice._id}-${invoice.links.length + 1}`, description: `${workspace.name}: ${invoice.title}`, name: contact.name ?? contact.profileName ?? null, phone: contact.phoneE164 });
  await FeeInvoice.updateOne({ _id: invoice._id, workspaceId: workspace._id }, { $push: { links: { id: link.id, url: link.url, amount: balance, at: new Date(), settled: false }, history: log('Payment link made') } });
  return link.url;
}

/**
 * Sends the reminder with a payment link (when online payment is set up). `dedupeKey` is for
 * automatic reminders: the same key never sends a second message.
 */
export async function remind(workspace: WorkspaceDoc, invoice: FeeInvoiceDoc, by: string | null, dedupeKey: string | null = null): Promise<SendResult & { link: string | null }> {
  if (!balanceOf(invoice)) throw conflict('NOTHING_DUE', 'Nothing is due on this bill.');
  let link: string | null = null;
  try {
    link = await paymentLinkFor(workspace, invoice);
  } catch (err) {
    if (!(err instanceof AppError) || !['PAYMENT_NOT_SET_UP', 'CONTACT_MISSING'].includes(err.code)) throw err;
  }
  // Making the link takes a moment: the bill may have been paid or changed meanwhile.
  const now = await FeeInvoice.findOne({ _id: invoice._id, workspaceId: workspace._id });
  if (!now || balanceOf(now) !== balanceOf(invoice)) return { sent: false, reason: 'The bill was paid or changed at the same moment.', link: null };
  const contact = now.contactId ? await Contact.findOne({ _id: now.contactId, workspaceId: workspace._id }) : null;
  const result = await sendPanelMessage(workspace, contact, 'fee_due', { name: contact?.name || contact?.profileName || now.subjectName, amount: formatMoney(balanceOf(now), now.currency), title: now.title, date: dayLabel(now.dueDate), link: link ?? `contact ${workspace.name}` }, dedupeKey);
  await FeeInvoice.updateOne({ _id: now._id, workspaceId: workspace._id }, { ...(result.sent ? { $set: { remindedAt: new Date() } } : {}), $push: { history: log(result.sent ? 'Reminder sent' : `Reminder not sent: ${result.reason}`, by) } });
  return { ...result, link };
}

/** Money Razorpay collected by AutoPay. The key counts once, however often it is reported. */
export async function recordAutopay(workspace: WorkspaceDoc, invoiceId: Types.ObjectId, o: { amount: number; orderId: string; paymentId: string }): Promise<FeeInvoiceDoc | null> {
  const invoice = await FeeInvoice.findOne({ _id: invoiceId, workspaceId: workspace._id });
  if (!invoice) return null;
  return (await save(workspace, invoice, { amount: o.amount, method: 'online', reference: o.paymentId, note: 'UPI AutoPay', key: `autopay:${o.orderId}`, by: null })).invoice;
}

/** A payment link was paid (webhook or our own check). Counts once per link. */
export async function feeLinkPaid(workspaceId: Types.ObjectId, linkId: string, paymentId: string | null): Promise<boolean> {
  const [invoice, workspace] = await Promise.all([FeeInvoice.findOne({ workspaceId, 'links.id': linkId }), Workspace.findById(workspaceId)]);
  const link = invoice?.links.find((l) => l.id === linkId);
  if (!invoice || !link || !workspace) return false;
  await save(workspace, invoice, { amount: link.amount, method: 'online', reference: paymentId ?? linkId, key: `link:${linkId}`, by: null });
  await FeeInvoice.updateOne({ _id: invoice._id, workspaceId, 'links.id': linkId }, { $set: { 'links.$.settled': true } });
  return true;
}

/** Every five minutes: asks Razorpay about recent links nobody has reported as paid. */
export async function checkFeeLinks(): Promise<void> {
  const since = new Date(Date.now() - 14 * 86_400_000);
  const open = await FeeInvoice.find({ links: { $elemMatch: { id: { $ne: null }, settled: false, at: { $gte: since } } } }).setOptions({ skipTenantScope: true }).sort({ updatedAt: -1 }).limit(100);
  const keysOf = new Map<string, RazorpayKeys | null>();
  for (const i of open) {
    const ws = String(i.workspaceId);
    for (const l of i.links.filter((x) => x.id && !x.settled && x.at >= since)) {
      try {
        if (!keysOf.has(ws)) keysOf.set(ws, razorpayKeys(await commerceSettings(i.workspaceId)));
        const keys = keysOf.get(ws);
        if (!keys) continue;
        const link = await getPaymentLink(keys, l.id!);
        if (link.paid) await feeLinkPaid(i.workspaceId, l.id!, link.paymentId);
      } catch (err) {
        logger.warn({ err, invoiceId: String(i._id) }, 'Could not check a fee payment link');
        if ((err as AppError).code === 'PAYMENT_KEYS_REJECTED') keysOf.set(ws, null);
      }
    }
  }
}
