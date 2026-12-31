import { call, type RazorpayKeys } from '../commerce/payments.js';

/**
 * Razorpay Recurring Payments for UPI, with the business's own keys. Written from the official
 * documentation (razorpay.com/docs/api/payments/recurring-payments/upi, read on 31 Dec 2026).
 *
 * The "decoupled" flow is used: an order with a `notification` makes Razorpay tell the payer, and
 * the debit is a second request at least 24 hours later. Razorpay does not debit or retry by itself
 * then, so a bill paid in the meantime is never collected twice.
 */

/** What one debit may be under an "as_presented" mandate for most kinds of business (₹25,000). */
export const MAX_MANDATE = 25_000_00;
/** Above this (₹15,000) the payer has to approve each debit with their UPI PIN. */
export const PIN_FREE = 15_000_00;
/** The smallest amount for approving a UPI mandate (₹1). */
export const APPROVAL_AMOUNT = 100;
/** The payer must have had the notice this long before the debit. */
export const NOTICE_MS = 24 * 60 * 60_000;

const id = (v: string) => encodeURIComponent(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

export interface ApprovalLink {
  id: string;
  url: string;
  customerId: string | null;
}
/** The page where the payer approves the mandate in their UPI app. */
export async function createApprovalLink(keys: RazorpayKeys, o: { name: string; email: string; phone: string; description: string; maxAmount: number; mandateExpireAt: Date; linkExpireAt: Date; receipt: string }): Promise<ApprovalLink> {
  const j = await call(keys, 'POST', '/subscription_registration/auth_links', {
    customer: { name: o.name.slice(0, 50), email: o.email, contact: o.phone },
    type: 'link',
    amount: APPROVAL_AMOUNT,
    currency: 'INR',
    description: o.description.slice(0, 2048),
    // The amount and the day differ from bill to bill, so no fixed frequency.
    subscription_registration: { method: 'upi', max_amount: o.maxAmount, expire_at: unix(o.mandateExpireAt), frequency: 'as_presented' },
    receipt: o.receipt.slice(0, 40),
    expire_by: unix(o.linkExpireAt),
    // The link goes out on WhatsApp.
    sms_notify: false,
    email_notify: false,
  });
  return { id: String(j.id), url: String(j.short_url), customerId: text(j.customer_id) };
}

export async function getApprovalLink(keys: RazorpayKeys, linkId: string): Promise<{ status: string; paymentId: string | null; customerId: string | null }> {
  const j = await call(keys, 'GET', `/invoices/${id(linkId)}`);
  return { status: String(j.status), paymentId: text(j.payment_id), customerId: text(j.customer_id) };
}
export const cancelApprovalLink = (keys: RazorpayKeys, linkId: string) => call(keys, 'POST', `/invoices/${id(linkId)}/cancel`);

export async function tokenOfPayment(keys: RazorpayKeys, paymentId: string): Promise<{ tokenId: string | null; customerId: string | null }> {
  const j = await call(keys, 'GET', `/payments/${id(paymentId)}`);
  return { tokenId: text(j.token_id), customerId: text(j.customer_id) };
}

/** initiated, confirmed, rejected, cancelled, paused; null when Razorpay no longer lists it (expired and unused). */
export async function tokenStatus(keys: RazorpayKeys, customerId: string, tokenId: string): Promise<string | null> {
  const j = await call(keys, 'GET', `/customers/${id(customerId)}/tokens`);
  const token = ((j.items ?? []) as { id?: string; recurring_details?: { status?: string } }[]).find((t) => t.id === tokenId);
  return token ? (token.recurring_details?.status ?? 'initiated') : null;
}
export const cancelToken = (keys: RazorpayKeys, customerId: string, tokenId: string) => call(keys, 'PUT', `/customers/${id(customerId)}/tokens/${id(tokenId)}/cancel`);

/** Makes the order for one debit; Razorpay sends the payer the notice. */
export async function announceDebit(keys: RazorpayKeys, o: { amount: number; tokenId: string; after: Date; receipt: string }): Promise<string> {
  const j = await call(keys, 'POST', '/orders', { amount: o.amount, currency: 'INR', payment_capture: true, receipt: o.receipt.slice(0, 40), notification: { token_id: o.tokenId, payment_after: unix(o.after) } });
  return String(j.id);
}

/** When the payer got the notice, or null while Razorpay has not delivered it. */
export async function noticeDelivered(keys: RazorpayKeys, orderId: string): Promise<Date | null> {
  const n = (await call(keys, 'GET', `/orders/${id(orderId)}`)).notification as { delivered_at?: number | null } | null | undefined;
  return n?.delivered_at ? new Date(Number(n.delivered_at) * 1000) : null;
}

export async function debit(keys: RazorpayKeys, o: { amount: number; orderId: string; customerId: string; tokenId: string; email: string; phone: string; description: string }): Promise<string | null> {
  const j = await call(keys, 'POST', '/payments/create/recurring', { email: o.email, contact: o.phone, amount: o.amount, currency: 'INR', order_id: o.orderId, customer_id: o.customerId, token: o.tokenId, method: 'upi', recurring: true, description: o.description.slice(0, 200) });
  return text(j.razorpay_payment_id);
}

export interface OrderPayment {
  id: string;
  status: string;
  amount: number;
  error: string | null;
}
export async function paymentsOfOrder(keys: RazorpayKeys, orderId: string): Promise<OrderPayment[]> {
  const j = await call(keys, 'GET', `/orders/${id(orderId)}/payments`);
  return ((j.items ?? []) as Record<string, unknown>[]).map((p) => ({ id: String(p.id), status: String(p.status), amount: Number(p.amount), error: text(p.error_description) }));
}
