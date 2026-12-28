import type { Types } from 'mongoose';
import { Message } from '../messages/message.model.js';
import { getConnection } from '../whatsapp/connection.service.js';

/** Meta's error for a missing, failed or inactive payment method on the WhatsApp account. */
const PAYMENT_ERROR = '131042';
const LOOKBACK_MS = 60 * 86_400_000;

/**
 * Whether Meta can charge this business. Meta has no field for "has a payment method", so
 * this reads what happened to real messages: a payment error means a problem, a charged
 * message delivered after it means it works. Card details never pass through this app.
 */
export async function metaPaymentStatus(workspaceId: Types.ObjectId) {
  const conn = await getConnection(workspaceId);
  if (!conn) return { status: 'not_connected' as const, lastChargedAt: null, lastErrorAt: null, manageUrl: null };
  const since = { $gte: new Date(Date.now() - LOOKBACK_MS) };
  const base = { workspaceId, direction: 'outbound', createdAt: since };
  const [charged, failed] = await Promise.all([
    Message.findOne({ ...base, 'pricing.billable': true, status: { $in: ['sent', 'delivered', 'read'] } }).sort({ createdAt: -1 }).select('createdAt').lean(),
    Message.findOne({ ...base, status: 'failed', 'error.code': PAYMENT_ERROR }).sort({ createdAt: -1 }).select('createdAt').lean(),
  ]);
  const lastChargedAt = charged?.createdAt ?? null;
  const lastErrorAt = failed?.createdAt ?? null;
  const status = lastErrorAt && (!lastChargedAt || lastErrorAt > lastChargedAt) ? ('problem' as const) : lastChargedAt ? ('working' as const) : ('unknown' as const);
  return { status, lastChargedAt, lastErrorAt, manageUrl: `https://business.facebook.com/wa/manage/home/?waba_id=${encodeURIComponent(conn.wabaId)}` };
}
