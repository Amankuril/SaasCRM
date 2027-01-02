import type { Types } from 'mongoose';
import type { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { commerceSettings } from '../commerce/catalog.service.js';
import { razorpayKeys } from '../commerce/order.service.js';
import { createPaymentLink, getPaymentLink, type RazorpayKeys } from '../commerce/payments.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';

/**
 * Paying for a booking online, with the business's own Razorpay keys. A booking is only "paid" when
 * Razorpay says so (signed webhook, or our own check), never because the customer came back.
 */
async function keysFor(workspaceId: Types.ObjectId): Promise<RazorpayKeys | null> {
  const s = await commerceSettings(workspaceId);
  // A fixed link ("link") cannot tell us who paid, so it is not offered here.
  return s.online === 'razorpay' ? razorpayKeys(s) : null;
}

export const canPayOnline = async (workspaceId: Types.ObjectId): Promise<boolean> => !!(await keysFor(workspaceId));

/** Makes the payment link. Null when it could not be made: the booking stands and is paid at the visit. */
export async function startPayment(ws: WorkspaceDoc, appt: AppointmentDoc, contact: Pick<ContactDoc, 'phoneE164'> & { name?: string | null }, price: number): Promise<string | null> {
  const amount = Math.round(price * 100);
  if (amount < 100) return null;
  try {
    const keys = await keysFor(ws._id);
    if (!keys) return null;
    const link = await createPaymentLink(keys, { amount, currency: ws.currency, reference: `booking-${appt.id as string}`, description: `${ws.name}: booking`, name: contact.name ?? null, phone: contact.phoneE164 });
    appt.set('payment', { status: 'pending', amount, currency: ws.currency, linkId: link.id, linkUrl: link.url });
    await Appointment.updateOne({ _id: appt._id, workspaceId: ws._id }, { $set: { payment: appt.payment } });
    return link.url;
  } catch (err) {
    logger.warn({ err, appointmentId: appt.id as string }, 'The payment link for a booking could not be made');
    return null;
  }
}

/** Counts once, whoever reports it first. */
export async function bookingLinkPaid(workspaceId: Types.ObjectId, linkId: string, paymentId: string | null): Promise<boolean> {
  const r = await Appointment.updateOne({ workspaceId, 'payment.linkId': linkId, 'payment.status': 'pending' }, { $set: { 'payment.status': 'paid', 'payment.paymentId': paymentId, 'payment.paidAt': new Date() } });
  if (r.modifiedCount) publish(String(workspaceId), { type: 'appointments.changed' });
  return r.modifiedCount > 0 || !!(await Appointment.exists({ workspaceId, 'payment.linkId': linkId }));
}

/** Every five minutes: asks Razorpay about links nobody has reported as paid. */
export async function checkBookingLinks(): Promise<void> {
  const open = await Appointment.find({ 'payment.status': 'pending', 'payment.linkId': { $type: 'string' }, createdAt: { $gte: new Date(Date.now() - 14 * 86_400_000) } })
    .setOptions({ skipTenantScope: true })
    .sort({ createdAt: -1 })
    .limit(100);
  const keysOf = new Map<string, RazorpayKeys | null>();
  for (const a of open) {
    const ws = String(a.workspaceId);
    try {
      if (!keysOf.has(ws)) keysOf.set(ws, await keysFor(a.workspaceId));
      const keys = keysOf.get(ws);
      if (!keys) continue;
      const link = await getPaymentLink(keys, a.payment!.linkId!);
      if (link.paid) await bookingLinkPaid(a.workspaceId, link.id, link.paymentId);
    } catch (err) {
      logger.warn({ err, appointmentId: a.id as string }, 'Could not check the payment of a booking');
      if ((err as AppError).code === 'PAYMENT_KEYS_REJECTED') keysOf.set(ws, null);
    }
  }
}
