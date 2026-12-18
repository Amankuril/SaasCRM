import type { Types } from 'mongoose';
import { Message } from './message.model.js';

/**
 * Outbound message counts for a period, shared by the Dashboard and Analytics so both always
 * show the same numbers. Every attempt counts as sent, failed ones included; rates are shares of attempts.
 */
export interface OutboundStats {
  /** Every outbound message we tried to send (any status, failed included). */
  attempted: number;
  /** Still on the way: queued, submitted or accepted by WhatsApp without a delivery receipt yet. */
  pending: number;
  /** Delivered or read. */
  delivered: number;
  read: number;
  failed: number;
  /** Count per raw status. */
  byStatus: Record<string, number>;
  deliveryRate: number | null;
  readRate: number | null;
  failureRate: number | null;
}

export function summarizeOutbound(byStatus: Record<string, number>): OutboundStats {
  const n = (s: string) => byStatus[s] ?? 0;
  const attempted = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const read = n('read');
  const delivered = n('delivered') + read;
  const failed = n('failed');
  return {
    attempted,
    pending: attempted - delivered - failed,
    delivered,
    read,
    failed,
    byStatus,
    deliveryRate: attempted ? delivered / attempted : null,
    readRate: delivered ? read / delivered : null,
    failureRate: attempted ? failed / attempted : null,
  };
}

export async function outboundStats(workspaceId: Types.ObjectId, since: Date, until?: Date): Promise<OutboundStats> {
  const createdAt = until ? { $gte: since, $lt: until } : { $gte: since };
  const rows = await Message.aggregate<{ _id: string; n: number }>([
    { $match: { workspaceId, direction: 'outbound', createdAt } },
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ]);
  return summarizeOutbound(Object.fromEntries(rows.map((r) => [r._id, r.n])));
}
