import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { IN_AUDIENCE, Contact } from '../contacts/contact.model.js';

/** Stages and RMDialer statuses that mean the lead became a paying customer. */
const WON_STAGES = ['payment_made', 'converted'];
const WON_RM = ['Won', 'Clinic'];

const SOURCE_LABEL: Record<string, string> = { ad: 'Facebook or Instagram ad', broadcast: 'Broadcast reply', direct: 'Direct message', whatsapp: 'WhatsApp message', manual: 'Added by hand', import: 'File import', api: 'API', booking_page: 'Booking page', rmdialer: 'Calling app', calling: 'Calling' };
const label = (key: string) => SOURCE_LABEL[key] ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/**
 * New contacts in the period and how far each one got. Every step counts the leads that
 * reached it or a later one, so the funnel never grows on the way down.
 */
export async function leadReport(workspaceId: Types.ObjectId, since: Date, until: Date) {
  const inRange = { workspaceId, ...IN_AUDIENCE, createdAt: { $gte: since, $lt: until } };
  // Joined in the database, so a large import never loads into memory.
  const rows = await Contact.aggregate<{ _id: { source: string; step: number }; n: number }>([
    { $match: inRange },
    {
      $lookup: {
        from: Appointment.collection.name,
        let: { contact: '$_id' },
        pipeline: [{ $match: { workspaceId, status: { $ne: 'cancelled' }, $expr: { $eq: ['$contactId', '$$contact'] } } }, { $limit: 1 }, { $project: { _id: 1 } }],
        as: 'booked',
      },
    },
    {
      $project: {
        source: { $ifNull: [{ $cond: [{ $in: ['$attribution.source', ['ad', 'broadcast']] }, '$attribution.source', null] }, '$rm.source', '$source', 'direct'] },
        step: {
          $switch: {
            branches: [
              { case: { $or: [{ $in: ['$lifecycleStage', WON_STAGES] }, { $in: ['$rm.status', WON_RM] }] }, then: 4 },
              { case: { $gt: [{ $size: '$booked' }, 0] }, then: 3 },
              { case: { $or: [{ $gt: ['$lastInboundAt', null] }, { $gt: ['$rm.talkSeconds', 0] }] }, then: 2 },
              { case: { $or: [{ $gt: ['$lastOutboundAt', null] }, { $gt: ['$rm.callCount', 0] }] }, then: 1 },
            ],
            default: 0,
          },
        },
      },
    },
    { $group: { _id: { source: '$source', step: '$step' }, n: { $sum: 1 } } },
  ]);
  const reached = (step: number) => rows.filter((r) => r._id.step >= step).reduce((n, r) => n + r.n, 0);
  const total = reached(0);
  const won = reached(4);
  const sources = new Map<string, { source: string; leads: number; won: number }>();
  for (const r of rows) {
    const name = label(String(r._id.source));
    const s = sources.get(name) ?? { source: name, leads: 0, won: 0 };
    s.leads += r.n;
    if (r._id.step === 4) s.won += r.n;
    sources.set(name, s);
  }
  return {
    total,
    won,
    conversion: total ? won / total : null,
    funnel: ['New leads', 'Contacted', 'Replied or talked', 'Appointment booked', 'Won'].map((step, i) => ({ step, value: reached(i) })),
    bySource: [...sources.values()].sort((a, b) => b.leads - a.leads),
  };
}
