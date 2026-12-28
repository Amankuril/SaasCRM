import { Types } from 'mongoose';
import { AppError, conflict } from '../../lib/errors.js';
import { decryptSecret } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/index.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { commerceSettings, requestCatalogSync } from './catalog.service.js';
import { CommerceSettings, Order, Product, type CommerceSettingsDoc, type OrderDoc, type OrderStatus, type UpdateKey } from './commerce.model.js';
import { formatMoney, toMinor } from './money.js';
import { createPaymentLink, getPaymentLink, type RazorpayKeys } from './payments.js';

export const DEFAULT_UPDATES: Record<UpdateKey, string> = {
  new: 'Hi {{name}}, thank you for your order {{order}}.\n\n{{items}}\n\nTotal: {{total}}',
  confirmed: 'Your order {{order}} is confirmed. We will tell you when it is on the way.',
  packed: 'Your order {{order}} is packed and ready to go.',
  shipped: 'Your order {{order}} is on the way. {{tracking}}',
  delivered: 'Your order {{order}} has been delivered. Thank you for shopping with us, {{name}}!',
  cancelled: 'Your order {{order}} has been cancelled. Reply here if you have a question.',
  paid: 'We received your payment of {{total}} for order {{order}}. Thank you!',
};
/** Values for a template's {{1}}, {{2}}…, in this order. */
export const TEMPLATE_VALUES = ['name', 'order', 'total', 'tracking'] as const;

export const orderLabel = (o: { number: number }) => `#${o.number}`;
const nameOf = (c: { name?: string | null; profileName?: string | null }) => c.name || c.profileName || 'there';
const changed = (workspaceId: Types.ObjectId) => publish(String(workspaceId), { type: 'orders.changed' });
const log = (text: string, by: string | null = null) => ({ at: new Date(), text, by });

function valuesFor(order: OrderDoc, contact: ContactDoc): Record<string, string> {
  return {
    name: nameOf(contact),
    order: orderLabel(order),
    total: formatMoney(order.total, order.currency),
    items: order.items.map((i) => `${i.quantity} × ${i.name}: ${formatMoney(i.price * i.quantity, order.currency)}`).join('\n'),
    tracking: order.trackingUrl ? `Track it here: ${order.trackingUrl}` : '',
    payment_link: order.payment?.linkUrl ?? '',
  };
}

const fill = (text: string, v: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => v[k] ?? '').replace(/[ \t]+$/gm, '').trim().slice(0, 4096);

/** Why a template cannot be used for order updates, or null. */
export function updateTemplateProblem(components: TemplateComponent[]): string | null {
  const r = sendRequirements(components);
  if (r.header || r.headerMedia || r.headerLocation || r.buttons.length || r.offer || r.products || r.otp || r.cards.length) return 'Choose a template that only has values in its body text.';
  if (r.body > TEMPLATE_VALUES.length) return `Choose a template with at most ${TEMPLATE_VALUES.length} values: name, order number, total, tracking.`;
  return null;
}

/** Tells the customer about a change. Never blocks the order: the reason it was not sent goes in the history. */
export async function notifyCustomer(workspace: WorkspaceDoc, settings: CommerceSettingsDoc, order: OrderDoc, key: UpdateKey): Promise<void> {
  const workspaceId = workspace._id;
  const rule = settings.updates?.[key];
  if (rule && rule.enabled === false) return;
  const note = (text: string) => Order.updateOne({ _id: order._id, workspaceId }, { $push: { history: log(text) } });
  try {
    const contact = await Contact.findOne({ _id: order.contactId, workspaceId });
    if (!contact) return;
    const values = valuesFor(order, contact);
    const text = fill(rule?.text || DEFAULT_UPDATES[key], values);
    let input: SendInput;
    if (isInServiceWindow(contact)) {
      const buttons = key === 'new' ? paymentChoices(settings, order) : [];
      input = buttons.length ? { to: contact.phoneE164, type: 'buttons', text: `${text.slice(0, 950)}\n\nHow would you like to pay?`, buttons } : { to: contact.phoneE164, type: 'text', text };
    } else {
      const template = rule?.templateId ? await MessageTemplate.findOne({ _id: rule.templateId, workspaceId }) : null;
      if (!template) {
        await note(`Customer not told (${key}): they have not written in the last 24 hours and no template is chosen for this update.`);
        return;
      }
      const need = sendRequirements(template.components as TemplateComponent[]).body;
      input = { to: contact.phoneE164, type: 'template', templateId: String(template._id), bodyParams: TEMPLATE_VALUES.slice(0, need).map((k) => (values[k] || '-').replace(/\s+/g, ' ')) };
    }
    const { message } = await queueOutboundMessage(workspace, null, input, `order:${order._id}:${key}`);
    if (message.status === 'failed') await note(`WhatsApp update (${key}) could not be sent.`);
  } catch (err) {
    await note(`Customer not told (${key}): ${(err as Error).message}`);
    if (!(err instanceof AppError)) logger.error({ err, orderId: String(order._id) }, 'Order update failed');
  }
}

function paymentChoices(settings: CommerceSettingsDoc, order: OrderDoc): { id: string; title: string }[] {
  if (settings.online === 'none' || !settings.codEnabled || order.payment?.method) return [];
  return [
    { id: `order-pay:${order._id}:online`, title: 'Pay online' },
    { id: `order-pay:${order._id}:cod`, title: 'Cash on delivery' },
  ];
}

/** Takes each item out of stock when there is enough; the rest is flagged for staff. */
async function takeStock(workspaceId: Types.ObjectId, items: { sku: string; quantity: number }[]) {
  const out: { stockTaken: number; short: boolean }[] = [];
  let touched = false;
  for (const i of items) {
    const p = await Product.findOne({ workspaceId, sku: i.sku }).select('stock').lean();
    if (p?.stock == null) {
      out.push({ stockTaken: 0, short: false });
      continue;
    }
    const r = await Product.updateOne({ workspaceId, sku: i.sku, stock: { $gte: i.quantity } }, { $inc: { stock: -i.quantity }, $set: { 'sync.status': 'pending' } });
    touched ||= r.modifiedCount > 0;
    out.push(r.modifiedCount ? { stockTaken: i.quantity, short: false } : { stockTaken: 0, short: true });
  }
  if (touched) await requestCatalogSync(workspaceId);
  return out;
}

export interface NewOrder {
  contact: ContactDoc;
  items: { sku: string; name: string; quantity: number; price: number }[];
  currency: string;
  note?: string;
  address?: string;
  messageId?: Types.ObjectId;
  by?: string | null;
}

export async function createOrder(workspace: WorkspaceDoc, input: NewOrder): Promise<OrderDoc> {
  const workspaceId = workspace._id;
  await commerceSettings(workspaceId);
  const settings = (await CommerceSettings.findOneAndUpdate({ workspaceId }, { $inc: { lastOrderNumber: 1 } }, { new: true }))!;
  // Only one way to pay: nothing to ask.
  const method = settings.online === 'none' ? (settings.codEnabled ? 'cod' : null) : settings.codEnabled ? null : 'online';
  const order = await Order.create({
    workspaceId,
    number: settings.lastOrderNumber,
    contactId: input.contact._id,
    messageId: input.messageId,
    items: input.items,
    currency: input.currency,
    total: input.items.reduce((n, i) => n + i.price * i.quantity, 0),
    customerNote: (input.note ?? '').slice(0, 1000),
    address: input.address ?? '',
    payment: { method },
    history: [log(input.messageId ? 'Order received on WhatsApp' : 'Order added', input.by ?? null)],
  });
  // After the insert, so a redelivered webhook never takes stock twice.
  const taken = await takeStock(workspaceId, input.items);
  await Order.updateOne({ _id: order._id, workspaceId }, { $set: { items: order.toObject().items.map((i, n) => ({ ...i, ...taken[n] })) } });
  changed(workspaceId);
  await notifyCustomer(workspace, settings, order, 'new');
  if (method === 'online') await sendPaymentLink(workspace, settings, order).catch((err) => paymentLinkFailed(order, err));
  if (settings.askAddress && !order.address) await askForAddress(workspace, order);
  return (await Order.findOne({ _id: order._id, workspaceId }))!;
}

const paymentLinkFailed = async (order: OrderDoc, err: unknown) => {
  await Order.updateOne({ _id: order._id, workspaceId: order.workspaceId }, { $push: { history: log(`Payment link not sent: ${(err as Error).message}`) } });
};

async function askForAddress(workspace: WorkspaceDoc, order: OrderDoc): Promise<void> {
  const contact = await Contact.findOne({ _id: order.contactId, workspaceId: workspace._id });
  if (!contact || !isInServiceWindow(contact)) return;
  const text = `Where should we deliver order ${orderLabel(order)}?`;
  // WhatsApp's address form only opens for these countries.
  const country = contact.phoneE164.startsWith('+91') ? 'IN' : contact.phoneE164.startsWith('+65') ? 'SG' : null;
  const input: SendInput = country ? { to: contact.phoneE164, type: 'address_request', text, country } : { to: contact.phoneE164, type: 'text', text: `${text} Please reply with your full address.` };
  await queueOutboundMessage(workspace, null, input, `order:${order._id}:address`).catch((err) => logger.info({ err, orderId: String(order._id) }, 'Could not ask for the address'));
}

export function razorpayKeys(s: CommerceSettingsDoc): RazorpayKeys | null {
  return s.razorpayKeyId && s.razorpaySecretEnc ? { keyId: s.razorpayKeyId, keySecret: decryptSecret(s.razorpaySecretEnc) } : null;
}

/** Makes the payment link (once per order) and sends it in the chat. */
export async function sendPaymentLink(workspace: WorkspaceDoc, settings: CommerceSettingsDoc, order: OrderDoc): Promise<string> {
  const workspaceId = workspace._id;
  if (order.payment?.status === 'paid') throw conflict('ORDER_PAID', 'This order is already paid.');
  if (order.status === 'cancelled') throw conflict('ORDER_CANCELLED', 'This order is cancelled.');
  const contact = await Contact.findOne({ _id: order.contactId, workspaceId });
  if (!contact) throw conflict('CONTACT_MISSING', 'The customer of this order no longer exists.');
  let url = order.payment?.linkUrl ?? null;
  if (!url) {
    if (settings.online === 'link' && settings.paymentLink) url = settings.paymentLink;
    else {
      const keys = settings.online === 'razorpay' ? razorpayKeys(settings) : null;
      if (!keys) throw conflict('PAYMENT_NOT_SET_UP', 'Set up online payment in Catalog → Settings first.');
      const link = await createPaymentLink(keys, { amount: order.total, currency: order.currency, reference: `${order._id}`, description: `${workspace.name} order ${orderLabel(order)}`, name: contact.name ?? contact.profileName ?? null, phone: contact.phoneE164 });
      url = link.url;
      order.payment!.linkId = link.id;
    }
    await Order.updateOne({ _id: order._id, workspaceId }, { $set: { 'payment.linkUrl': url, 'payment.linkId': order.payment!.linkId ?? null, 'payment.method': 'online' }, $push: { history: log('Payment link made') } });
  }
  const text = `Pay ${formatMoney(order.total, order.currency)} for order ${orderLabel(order)} here.`;
  await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'cta_url', text, buttonText: 'Pay now', url }, null);
  changed(workspaceId);
  return url;
}

/** Records a payment once, whoever reports it first (webhook, our check, or staff). */
export async function markPaid(workspaceId: Types.ObjectId, orderId: Types.ObjectId, paymentId: string | null, by: string | null): Promise<boolean> {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, workspaceId, 'payment.status': { $ne: 'paid' } },
    { $set: { 'payment.status': 'paid', 'payment.paidAt': new Date(), 'payment.paymentId': paymentId }, $push: { history: log(by ? 'Marked as paid' : 'Payment received', by) } },
    { new: true },
  );
  if (!order) return false;
  changed(workspaceId);
  const [workspace, settings] = await Promise.all([Workspace.findById(workspaceId), commerceSettings(workspaceId)]);
  if (workspace) await notifyCustomer(workspace, settings, order, 'paid');
  return true;
}

export async function setStatus(workspace: WorkspaceDoc, order: OrderDoc, status: OrderStatus, by: string, opts: { notify: boolean }): Promise<void> {
  const workspaceId = workspace._id;
  if (order.status === status) return;
  if (order.status === 'cancelled') throw conflict('ORDER_CANCELLED', 'A cancelled order cannot be reopened. Add a new order instead.');
  const next = await Order.findOneAndUpdate(
    { _id: order._id, workspaceId, status: order.status },
    { $set: { status, ...(status === 'delivered' ? { deliveredAt: new Date() } : {}) }, $push: { history: log(`Status changed to ${status}`, by) } },
    { new: true },
  );
  if (!next) throw conflict('ORDER_CHANGED', 'Someone else just changed this order. Reload it and try again.');
  if (status === 'cancelled') {
    for (const i of next.items.filter((x) => x.stockTaken > 0)) await Product.updateOne({ workspaceId, sku: i.sku, stock: { $ne: null } }, { $inc: { stock: i.stockTaken }, $set: { 'sync.status': 'pending' } });
    await requestCatalogSync(workspaceId);
  }
  changed(workspaceId);
  if (opts.notify) await notifyCustomer(workspace, await commerceSettings(workspaceId), next, status);
}

// ---- what customers send ----

interface CartItem {
  product_retailer_id?: string;
  quantity?: number | string;
  item_price?: number | string;
  currency?: string;
}

/**
 * Carts, payment choices and addresses. True when the message was fully handled
 * here, so chatbots and auto replies do not answer it as well.
 */
export async function handleCommerceMessage(workspaceId: Types.ObjectId, contact: ContactDoc, message: { id: string; type: string; content: Record<string, unknown> }): Promise<boolean> {
  if (message.type === 'order') {
    const workspace = await Workspace.findById(workspaceId);
    const cart = (Array.isArray(message.content.items) ? message.content.items : []) as CartItem[];
    if (!workspace || !cart.length) return false;
    const currency = String(cart[0]!.currency ?? workspace.currency).toUpperCase();
    const products = new Map((await Product.find({ workspaceId, sku: { $in: cart.map((c) => String(c.product_retailer_id)) } }).select('sku name').lean()).map((p) => [p.sku, p.name]));
    const items = cart.map((c) => {
      const sku = String(c.product_retailer_id ?? '');
      // The price is the one WhatsApp showed the customer.
      return { sku: sku || 'unknown', name: products.get(sku) ?? (sku || 'Product'), quantity: Math.max(1, Math.min(9999, Math.round(Number(c.quantity) || 1))), price: toMinor(Math.max(0, Number(c.item_price) || 0), currency) };
    });
    await createOrder(workspace, { contact, items, currency, note: String(message.content.text ?? ''), messageId: new Types.ObjectId(message.id) });
    return (await commerceSettings(workspaceId)).updates?.new?.enabled !== false;
  }
  if (message.type !== 'interactive') return false;

  const choice = /^order-pay:([a-f0-9]{24}):(online|cod)$/.exec(String(message.content.replyId ?? ''));
  if (choice) {
    const method = choice[2] as 'online' | 'cod';
    const order = await Order.findOneAndUpdate({ _id: choice[1], workspaceId, contactId: contact._id, 'payment.status': 'unpaid', status: { $ne: 'cancelled' } }, { $set: { 'payment.method': method }, $push: { history: log(method === 'cod' ? 'Customer chose cash on delivery' : 'Customer chose to pay online') } }, { new: true });
    const workspace = order && (await Workspace.findById(workspaceId));
    if (order && workspace) {
      if (method === 'online') await sendPaymentLink(workspace, await commerceSettings(workspaceId), order).catch((err) => paymentLinkFailed(order, err));
      else await queueOutboundMessage(workspace, null, { to: contact.phoneE164, type: 'text', text: `Done. Please keep ${formatMoney(order.total, order.currency)} ready when order ${orderLabel(order)} arrives.` }, `order:${order._id}:cod`).catch(() => undefined);
      changed(workspaceId);
    }
    return true;
  }

  if (message.content.interactiveType === 'nfm_reply') {
    const address = addressFrom(message.content.response);
    if (address) {
      const order = await Order.findOneAndUpdate({ workspaceId, contactId: contact._id, address: '', status: { $in: ['new', 'confirmed', 'packed'] }, createdAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60_000) } }, { $set: { address }, $push: { history: log('Customer sent the delivery address') } }, { sort: { createdAt: -1 } });
      if (order) changed(workspaceId);
    }
  }
  // A chatbot may be waiting for the same address.
  return false;
}

function addressFrom(response: unknown): string | null {
  try {
    const parsed = JSON.parse(String(response ?? '{}')) as { values?: Record<string, unknown> };
    const v = parsed.values;
    if (!v || !(v.address || v.in_pin_code || v.sg_post_code || v.house_number)) return null;
    return ['name', 'phone_number', 'house_number', 'floor_number', 'tower_number', 'building_name', 'address', 'landmark_area', 'city', 'state', 'in_pin_code', 'sg_post_code'].map((k) => (v[k] ? String(v[k]).slice(0, 300) : '')).filter(Boolean).join(', ').slice(0, 1000);
  } catch {
    return null;
  }
}

/** Every five minutes: asks Razorpay about links nobody has reported as paid. */
export async function checkPaymentLinks(): Promise<void> {
  const open = await Order.find({ 'payment.linkId': { $ne: null }, 'payment.status': 'unpaid', status: { $ne: 'cancelled' }, createdAt: { $gte: new Date(Date.now() - 14 * 24 * 60 * 60_000) } }).setOptions({ skipTenantScope: true }).sort({ updatedAt: -1 }).limit(100);
  const keysOf = new Map<string, RazorpayKeys | null>();
  for (const o of open) {
    const ws = String(o.workspaceId);
    try {
      if (!keysOf.has(ws)) keysOf.set(ws, razorpayKeys(await commerceSettings(o.workspaceId)));
      const keys = keysOf.get(ws);
      if (!keys) continue;
      const link = await getPaymentLink(keys, o.payment!.linkId!);
      if (link.paid) await markPaid(o.workspaceId, o._id, link.paymentId, null);
    } catch (err) {
      logger.warn({ err, orderId: String(o._id) }, 'Could not check a payment link');
      if ((err as AppError).code === 'PAYMENT_KEYS_REJECTED') keysOf.set(ws, null);
    }
  }
}
