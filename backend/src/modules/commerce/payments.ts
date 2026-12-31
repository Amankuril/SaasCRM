import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../lib/errors.js';

/** Razorpay payment links, made with the business's own keys: money goes straight to them. */
export interface RazorpayKeys {
  keyId: string;
  keySecret: string;
}
export interface PaymentLink {
  id: string;
  url: string;
  paid: boolean;
  paymentId: string | null;
}

/** One request to Razorpay with the business's keys. */
export async function call(keys: RazorpayKeys, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new AppError(502, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Razorpay could not be reached. Try again.');
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { description?: string } };
  if (res.status === 401) throw new AppError(422, 'PAYMENT_KEYS_REJECTED', 'Razorpay did not accept these keys. Check the key ID and key secret.');
  if (!res.ok) throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', json.error?.description ?? 'Razorpay rejected the request.');
  return json;
}

function toLink(j: Record<string, unknown>): PaymentLink {
  const payments = (j.payments ?? []) as { payment_id?: string }[];
  return { id: String(j.id), url: String(j.short_url), paid: j.status === 'paid', paymentId: (Array.isArray(payments) && payments[0]?.payment_id) || null };
}

export async function checkKeys(keys: RazorpayKeys): Promise<void> {
  await call(keys, 'GET', '/payment_links?count=1');
}

export async function createPaymentLink(keys: RazorpayKeys, o: { amount: number; currency: string; reference: string; description: string; name: string | null; phone: string }): Promise<PaymentLink> {
  return toLink(
    await call(keys, 'POST', '/payment_links', {
      amount: o.amount,
      currency: o.currency,
      reference_id: o.reference.slice(0, 40),
      description: o.description.slice(0, 2048),
      customer: { ...(o.name ? { name: o.name.slice(0, 50) } : {}), contact: o.phone },
      // The link goes out on WhatsApp, not by SMS or email.
      notify: { sms: false, email: false },
      reminder_enable: false,
    }),
  );
}

export const getPaymentLink = async (keys: RazorpayKeys, id: string): Promise<PaymentLink> => toLink(await call(keys, 'GET', `/payment_links/${encodeURIComponent(id)}`));

/** X-Razorpay-Signature = hex HMAC-SHA256 of the raw body with the webhook secret. */
export function verifyWebhook(raw: Buffer, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(raw).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}
