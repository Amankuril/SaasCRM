import { randomBytes } from 'node:crypto';
import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { csvCell } from '../../lib/csv.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { storeFile } from '../files/file.service.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { can, type Role } from '../roles.js';
import { MessageTemplate } from '../templates/template.model.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { whatsappProvider, type TemplateComponent } from '../whatsapp/provider/index.js';
import { catalogCredentials, catalogError, commerceSettings, requestCatalogSync } from './catalog.service.js';
import { CommerceSettings, ORDER_STATUSES, Order, Product, UPDATE_KEYS, type CommerceSettingsDoc, type OrderDoc, type ProductDoc } from './commerce.model.js';
import { handleAutopayEvent } from '../collections/autopay.service.js';
import { feeLinkPaid } from '../fees/fees.service.js';
import { currencyDigits, toMinor } from './money.js';
import { bookingLinkPaid } from '../appointments/bookingPayment.service.js';
import { DEFAULT_UPDATES, createOrder, markPaid, orderLabel, sendPaymentLink, setStatus, updateTemplateProblem } from './order.service.js';
import { checkKeys, verifyWebhook } from './payments.js';

const read = requirePermission('workspace:read');
const manage = requirePermission('catalog:manage');
const orders = requirePermission('orders:manage');
const invalid = (details: Record<string, string[]>) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', details);
const major = (minor: number, currency: string) => minor / 10 ** currencyDigits(currency);

// ---- products ----

export const catalogRouter = Router({ mergeParams: true });

const publicProduct = (p: ProductDoc, currency: string) => ({
  id: p.id as string,
  sku: p.sku,
  name: p.name,
  description: p.description,
  category: p.category,
  price: major(p.price, currency),
  salePrice: p.salePrice == null ? null : major(p.salePrice, currency),
  stock: p.stock ?? null,
  images: p.images,
  link: p.link,
  active: p.active,
  sync: { status: p.sync?.status ?? 'pending', error: p.sync?.error ?? null },
  updatedAt: p.updatedAt,
});

const imageUrl = z.string().trim().max(1000).refine((u) => u.startsWith('/api/files/') || /^https:\/\/\S+$/.test(u), 'Use an https:// link or upload a photo.');
const productFields = z.object({
  sku: z.string().trim().min(1, 'Enter a SKU.').max(100).regex(/^[\w.\-/ ]+$/, 'Use letters, numbers, spaces and - _ . / only.').optional(),
  name: z.string().trim().min(1, 'Enter a name.').max(100, 'WhatsApp allows up to 100 characters.'),
  description: z.string().trim().max(5000).default(''),
  category: z.string().trim().max(60).default(''),
  price: z.number({ invalid_type_error: 'Enter a price.' }).positive('Enter a price above zero.').max(1e9),
  salePrice: z.number().positive('Enter a price above zero.').max(1e9).nullable().default(null),
  stock: z.number().int('Use a whole number.').min(0).max(1e9).nullable().default(null),
  images: z.array(imageUrl).max(10, 'Add at most 10 photos.').default([]),
  link: z.string().trim().max(1000).url('Paste the full https:// link.').startsWith('https://', 'Use an https:// link.').or(z.literal('')).default(''),
  active: z.boolean().default(true),
});
const productSchema = productFields.refine((p) => p.salePrice == null || p.salePrice < p.price, { message: 'The sale price must be lower than the price.', path: ['salePrice'] });

const stored = (p: Omit<z.infer<typeof productFields>, 'sku'>, currency: string) => ({ ...p, price: toMinor(p.price, currency), salePrice: p.salePrice == null ? null : toMinor(p.salePrice, currency), sync: { status: 'pending', error: null, at: null } });
const newSku = () => `P-${randomBytes(4).toString('hex').toUpperCase()}`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

catalogRouter.get('/products', read, async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().max(100).optional(), category: z.string().max(60).optional(), status: z.enum(['synced', 'error', 'out', 'hidden']).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
  const workspaceId = req.workspace!._id;
  const base = { workspaceId, deletedAt: null };
  const filter: Record<string, unknown> = { ...base };
  if (q.q) filter.$or = [{ name: new RegExp(escapeRe(q.q), 'i') }, { sku: new RegExp(escapeRe(q.q), 'i') }];
  if (q.category) filter.category = q.category;
  if (q.status === 'synced' || q.status === 'error') filter['sync.status'] = q.status;
  if (q.status === 'out') filter.stock = 0;
  if (q.status === 'hidden') filter.active = false;
  const [items, total, all, categories] = await Promise.all([
    Product.find(filter).sort({ createdAt: -1, _id: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    Product.countDocuments(filter),
    Product.countDocuments(base),
    Product.distinct('category', { ...base, category: { $ne: '' } }),
  ]);
  res.json({ products: items.map((p) => publicProduct(p, req.workspace!.currency)), total, all, categories: (categories as string[]).sort(), currency: req.workspace!.currency });
});

catalogRouter.post('/products', manage, async (req, res) => {
  const { sku, ...fields } = parse(productSchema, req.body);
  const workspaceId = req.workspace!._id;
  const code = sku || newSku();
  const taken = await Product.findOne({ workspaceId, sku: code });
  if (taken && !taken.deletedAt) throw invalid({ sku: ['Another product already uses this SKU.'] });
  const set = { ...stored(fields, req.workspace!.currency), deletedAt: null };
  const p = taken ? (await Product.findOneAndUpdate({ _id: taken._id, workspaceId }, { $set: set }, { new: true }))! : await Product.create({ workspaceId, sku: code, ...set });
  await requestCatalogSync(workspaceId);
  res.status(201).json({ product: publicProduct(p, req.workspace!.currency) });
});

catalogRouter.put('/products/:id', manage, async (req, res) => {
  // The SKU is what past orders and sent messages point to, so it stays.
  const { sku: _sku, ...fields } = parse(productSchema, req.body);
  const workspaceId = req.workspace!._id;
  const p = await Product.findOneAndUpdate({ _id: objectId(req.params.id, 'Product'), workspaceId, deletedAt: null }, { $set: stored(fields, req.workspace!.currency) }, { new: true });
  if (!p) throw notFound('Product not found.');
  await requestCatalogSync(workspaceId);
  res.json({ product: publicProduct(p, req.workspace!.currency) });
});

catalogRouter.post('/products/delete', manage, async (req, res) => {
  const { ids } = parse(z.object({ ids: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(200) }), req.body);
  const workspaceId = req.workspace!._id;
  const filter = { workspaceId, _id: { $in: ids.map((i) => new Types.ObjectId(i)) }, deletedAt: null };
  const settings = await commerceSettings(workspaceId);
  // Kept until Meta has removed it from the catalog too.
  const n = settings.catalogId ? (await Product.updateMany(filter, { $set: { deletedAt: new Date(), sync: { status: 'pending' } } })).modifiedCount : (await Product.deleteMany(filter)).deletedCount;
  await requestCatalogSync(workspaceId);
  await audit(req, { workspaceId, action: 'catalog.products_deleted', metadata: { count: n } });
  res.json({ deleted: n });
});

/** Rows of a CSV or Excel file. A known SKU is updated, everything else is added. */
catalogRouter.post('/products/import', manage, async (req, res) => {
  const { rows } = parse(z.object({ rows: z.array(z.record(z.unknown())).min(1, 'The file has no rows.').max(2000, 'Import up to 2,000 products at a time.') }), req.body);
  const workspaceId = req.workspace!._id;
  const currency = req.workspace!.currency;
  const number = (v: unknown) => {
    const s = String(v ?? '').replace(/[^\d.-]/g, '');
    return s === '' ? null : Number(s);
  };
  const errors: { row: number; message: string }[] = [];
  const good = new Map<string, z.infer<typeof productFields>>();
  rows.forEach((r, i) => {
    const text = (k: string) => String(r[k] ?? '').trim();
    const parsed = productSchema.safeParse({ sku: text('sku') || newSku(), name: text('name'), description: text('description'), category: text('category'), price: number(r.price) ?? undefined, salePrice: number(r.salePrice), stock: number(r.stock), images: text('images').split(/[\s,|]+/).filter(Boolean), link: text('link') });
    if (!parsed.success) errors.push({ row: i + 2, message: `${String(parsed.error.issues[0]!.path[0] ?? '')}: ${parsed.error.issues[0]!.message}` });
    else good.set(parsed.data.sku!, parsed.data);
  });
  const known = new Map((await Product.find({ workspaceId, sku: { $in: [...good.keys()] } }).select('sku images deletedAt').lean()).map((p) => [p.sku, p]));
  if (good.size) {
    await Product.bulkWrite(
      [...good].map(([sku, { sku: _s, ...f }]) => ({
        updateOne: {
          filter: { workspaceId, sku },
          // A file without photos keeps the ones already there.
          update: { $set: { ...stored(f, currency), ...(f.images.length ? {} : { images: known.get(sku)?.images ?? [] }), deletedAt: null }, $setOnInsert: { workspaceId, sku } },
          upsert: true,
        },
      })) as Parameters<typeof Product.bulkWrite>[0],
    );
  }
  await requestCatalogSync(workspaceId);
  const updated = [...good.keys()].filter((s) => known.has(s) && !known.get(s)!.deletedAt).length;
  await audit(req, { workspaceId, action: 'catalog.products_imported', metadata: { created: good.size - updated, updated, errors: errors.length } });
  res.json({ created: good.size - updated, updated, errors });
});

catalogRouter.post('/images', manage, express.raw({ type: ['image/jpeg', 'image/png'], limit: '6mb' }), async (req, res) => {
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') throw badRequest('INVALID_FILE', 'Upload a JPG or PNG photo.');
  const { file } = await storeFile(req.workspace!._id, req.user!._id, { data: req.body, mimeType, name: uploadFileName(req.headers['x-file-name'], 'photo') });
  res.status(201).json({ url: `/api/files/${file.id}/${file.token}/${encodeURIComponent(file.name)}` });
});

// ---- settings and Meta catalog ----

async function settingsView(req: Request, s: CommerceSettingsDoc) {
  const workspaceId = req.workspace!._id;
  const manages = can(req.membership!.role as Role, 'catalog:manage');
  const [conn, products, failed, waiting] = await Promise.all([
    getConnection(workspaceId),
    Product.countDocuments({ workspaceId, deletedAt: null }),
    Product.countDocuments({ workspaceId, deletedAt: null, 'sync.status': 'error' }),
    Product.countDocuments({ workspaceId, 'sync.status': { $in: ['pending', 'processing'] } }),
  ]);
  return {
    whatsappConnected: conn?.status === 'connected',
    catalog: s.catalogId ? { id: s.catalogId, name: s.catalogName ?? s.catalogId } : null,
    products,
    sync: { failed, waiting: s.catalogId ? waiting : 0, lastAt: s.lastSyncAt ?? null, error: s.syncError ?? null },
    storeUrl: s.storeUrl,
    codEnabled: s.codEnabled,
    online: s.online,
    paymentLink: s.paymentLink,
    razorpay: { keyId: manages ? s.razorpayKeyId : '', saved: !!s.razorpaySecretEnc, webhookUrl: `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/webhooks/commerce/razorpay/${workspaceId}`, webhookSecret: manages && s.razorpayWebhookSecretEnc ? decryptSecret(s.razorpayWebhookSecretEnc) : null },
    askAddress: s.askAddress,
    updates: Object.fromEntries(UPDATE_KEYS.map((k) => [k, { enabled: s.updates?.[k]?.enabled ?? true, text: s.updates?.[k]?.text || DEFAULT_UPDATES[k], templateId: s.updates?.[k]?.templateId ? String(s.updates[k]!.templateId) : null }])),
    currency: req.workspace!.currency,
  };
}

catalogRouter.get('/settings', read, async (req, res) => {
  res.json(await settingsView(req, await commerceSettings(req.workspace!._id)));
});

const updateSchema = z.object({ enabled: z.boolean(), text: z.string().trim().min(1, 'Write the message.').max(900), templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable() });
const settingsSchema = z.object({
  storeUrl: z.string().trim().max(500).url('Paste the full https:// link.').startsWith('https://', 'Use an https:// link.').or(z.literal('')),
  codEnabled: z.boolean(),
  online: z.enum(['none', 'razorpay', 'link']),
  paymentLink: z.string().trim().max(500).url('Paste the full https:// link.').startsWith('https://', 'Use an https:// link.').or(z.literal('')),
  razorpayKeyId: z.string().trim().max(100),
  razorpaySecret: z.string().trim().max(200).default(''),
  askAddress: z.boolean(),
  updates: z.record(z.enum(UPDATE_KEYS), updateSchema),
});

catalogRouter.patch('/settings', manage, async (req, res) => {
  const body = parse(settingsSchema.partial(), req.body);
  const workspaceId = req.workspace!._id;
  const s = await commerceSettings(workspaceId);
  const { razorpaySecret, updates, ...rest } = body;
  const set: Record<string, unknown> = { ...rest };
  const online = body.online ?? s.online;
  if (online === 'link' && !(body.paymentLink ?? s.paymentLink)) throw invalid({ paymentLink: ['Paste your payment link.'] });
  if (body.razorpayKeyId !== undefined || razorpaySecret || body.online === 'razorpay') {
    // Keys belong to the owner and admins, like every other money setting.
    if (!can(req.membership!.role as Role, 'workspace:update')) throw new AppError(403, 'FORBIDDEN', 'Only the owner or an admin can change payment keys.');
    const keyId = body.razorpayKeyId ?? s.razorpayKeyId;
    const keySecret = razorpaySecret || (s.razorpaySecretEnc ? decryptSecret(s.razorpaySecretEnc) : '');
    if (online === 'razorpay') {
      if (!keyId || !keySecret) throw invalid({ [keyId ? 'razorpaySecret' : 'razorpayKeyId']: ['Enter both Razorpay keys.'] });
      if (razorpaySecret || keyId !== s.razorpayKeyId) await checkKeys({ keyId, keySecret });
      if (!s.razorpayWebhookSecretEnc) set.razorpayWebhookSecretEnc = encryptSecret(randomBytes(20).toString('hex'));
    }
    if (razorpaySecret) set.razorpaySecretEnc = encryptSecret(razorpaySecret);
  }
  for (const [key, u] of Object.entries(updates ?? {})) {
    if (u.templateId) {
      const t = await MessageTemplate.findOne({ _id: u.templateId, workspaceId }).lean();
      const problem = !t ? 'Template not found.' : t.status !== 'APPROVED' ? 'Choose an approved template.' : updateTemplateProblem(t.components as TemplateComponent[]);
      if (problem) throw invalid({ [`updates.${key}`]: [problem] });
    }
    set[`updates.${key}`] = { ...u, templateId: u.templateId ? new Types.ObjectId(u.templateId) : null };
  }
  const next = (await CommerceSettings.findOneAndUpdate({ workspaceId }, { $set: set }, { new: true }))!;
  await audit(req, { workspaceId, action: 'catalog.settings_updated', metadata: { fields: Object.keys(body) } });
  res.json(await settingsView(req, next));
});

/** Catalogs already linked to this WhatsApp account, to pick from. */
catalogRouter.get('/meta-catalogs', manage, async (req, res) => {
  const { creds } = await catalogCredentials(req.workspace!._id);
  try {
    res.json({ catalogs: await whatsappProvider().listCatalogs(creds) });
  } catch (err) {
    throw catalogError(err, 'Could not read your catalogs');
  }
});

catalogRouter.post('/connect', requirePermission('workspace:update'), async (req, res) => {
  const { catalogId } = parse(z.object({ catalogId: z.string().trim().regex(/^\d{5,30}$/, 'The catalog ID is a long number.') }), req.body);
  const workspaceId = req.workspace!._id;
  const { creds } = await catalogCredentials(workspaceId);
  let name = catalogId;
  try {
    await whatsappProvider().connectCatalog(creds, catalogId);
    name = (await whatsappProvider().listCatalogs(creds)).find((c) => c.id === catalogId)?.name ?? catalogId;
  } catch (err) {
    throw catalogError(err, 'Could not connect the catalog');
  }
  await commerceSettings(workspaceId);
  const next = (await CommerceSettings.findOneAndUpdate({ workspaceId }, { $set: { catalogId, catalogName: name, connectedAt: new Date(), syncError: null, batches: [] } }, { new: true }))!;
  await Product.updateMany({ workspaceId }, { $set: { sync: { status: 'pending' } } });
  await requestCatalogSync(workspaceId, 0);
  await audit(req, { workspaceId, action: 'catalog.connected', metadata: { catalogId } });
  res.json(await settingsView(req, next));
});

/** Stops syncing. Products stay both here and at Meta. */
catalogRouter.post('/disconnect', requirePermission('workspace:update'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  await commerceSettings(workspaceId);
  const next = (await CommerceSettings.findOneAndUpdate({ workspaceId }, { $set: { catalogId: null, catalogName: null, batches: [], syncError: null } }, { new: true }))!;
  await Product.deleteMany({ workspaceId, deletedAt: { $ne: null } });
  await audit(req, { workspaceId, action: 'catalog.disconnected' });
  res.json(await settingsView(req, next));
});

catalogRouter.post('/sync', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  if (!(await commerceSettings(workspaceId)).catalogId) throw conflict('CATALOG_NOT_CONNECTED', 'Connect a Meta catalog first.');
  await Product.updateMany({ workspaceId }, { $set: { 'sync.status': 'pending', 'sync.error': null } });
  await requestCatalogSync(workspaceId, 0);
  res.status(202).json({ queued: true });
});

/** From a chat: one product, several, or the whole catalog. */
catalogRouter.post('/send', requirePermission('messages:send'), async (req, res) => {
  const input = parse(z.object({ to: z.string().trim().min(5).max(30), text: z.string().trim().max(1024).default(''), skus: z.array(z.string().min(1).max(100)).max(30, 'WhatsApp shows at most 30 products in one message.').default([]) }), req.body);
  const workspaceId = req.workspace!._id;
  const s = await commerceSettings(workspaceId);
  if (!s.catalogId) throw conflict('CATALOG_NOT_CONNECTED', 'Connect your Meta catalog in Catalog → Settings first.');
  const products = await Product.find({ workspaceId, sku: { $in: input.skus }, deletedAt: null }).select('sku name category').lean();
  const bySku = new Map(products.map((p) => [p.sku, p]));
  const missing = input.skus.filter((x) => !bySku.has(x));
  if (missing.length) throw invalid({ skus: [`Product not found: ${missing.join(', ')}`] });
  const text = input.text || (input.skus.length ? 'Have a look at this.' : 'Have a look at our catalog.');
  let message: SendInput;
  if (!input.skus.length) message = { to: input.to, type: 'catalog', text };
  else if (input.skus.length === 1) message = { to: input.to, type: 'product', text: input.text, catalogId: s.catalogId, productId: input.skus[0]!, productName: bySku.get(input.skus[0]!)!.name };
  else {
    const sections = new Map<string, string[]>();
    for (const sku of input.skus) {
      const title = (bySku.get(sku)!.category || 'Products').slice(0, 24);
      sections.set(title, [...(sections.get(title) ?? []), sku]);
    }
    // WhatsApp allows ten sections.
    const list = sections.size > 10 ? [{ title: 'Products', productIds: input.skus }] : [...sections].map(([title, productIds]) => ({ title, productIds }));
    message = { to: input.to, type: 'products', header: req.workspace!.name.slice(0, 60), text, catalogId: s.catalogId, sections: list };
  }
  const { message: m } = await queueOutboundMessage(req.workspace!, req.user!, message, req.get('idempotency-key')?.trim().slice(0, 200) || null);
  res.status(202).json({ id: m.id as string });
});

// ---- orders ----

export const orderRouter = Router({ mergeParams: true });

const publicOrder = (o: OrderDoc, contact?: { _id: unknown; name?: string | null; profileName?: string | null; phoneE164: string } | null) => ({
  id: o.id as string,
  number: orderLabel(o),
  contact: contact ? { id: String(contact._id), name: contact.name || contact.profileName || contact.phoneE164, phone: contact.phoneE164 } : null,
  items: o.items.map((i) => ({ sku: i.sku, name: i.name, quantity: i.quantity, price: major(i.price, o.currency), short: i.short })),
  currency: o.currency,
  total: major(o.total, o.currency),
  status: o.status,
  customerNote: o.customerNote,
  address: o.address,
  trackingUrl: o.trackingUrl,
  payment: { method: o.payment?.method ?? null, status: o.payment?.status ?? 'unpaid', linkUrl: o.payment?.linkUrl ?? null, paidAt: o.payment?.paidAt ?? null },
  fromWhatsApp: !!o.messageId,
  history: o.history.map((h) => ({ at: h.at, text: h.text, by: h.by })),
  createdAt: o.createdAt,
});

const orderQuery = z.object({ status: z.enum(ORDER_STATUSES).optional(), payment: z.enum(['paid', 'unpaid']).optional(), q: z.string().trim().max(100).optional(), contactId: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });
async function orderFilter(req: Request, q: z.infer<typeof orderQuery>): Promise<Record<string, unknown>> {
  const workspaceId = req.workspace!._id;
  const f: Record<string, unknown> = { workspaceId };
  if (q.status) f.status = q.status;
  if (q.payment) f['payment.status'] = q.payment;
  if (q.contactId) f.contactId = objectId(q.contactId, 'Contact');
  if (q.q) {
    const n = Number(q.q.replace(/^#/, ''));
    const digits = q.q.replace(/\D/g, '');
    const contacts = await Contact.find({ workspaceId, $or: [{ name: new RegExp(escapeRe(q.q), 'i') }, { profileName: new RegExp(escapeRe(q.q), 'i') }, ...(digits.length >= 4 ? [{ phoneE164: new RegExp(digits) }] : [])] }).select('_id').limit(200).lean();
    f.$or = [{ contactId: { $in: contacts.map((c) => c._id) } }, ...(Number.isInteger(n) ? [{ number: n }] : [])];
  }
  return f;
}
const contactsOf = async (workspaceId: Types.ObjectId, list: OrderDoc[]) => new Map((await Contact.find({ workspaceId, _id: { $in: list.map((o) => o.contactId) } }).select('name profileName phoneE164').lean()).map((c) => [String(c._id), c]));

orderRouter.get('/', read, async (req, res) => {
  const q = parse(orderQuery, req.query);
  const workspaceId = req.workspace!._id;
  const filter = await orderFilter(req, q);
  const [list, total, counts] = await Promise.all([Order.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * 50).limit(50), Order.countDocuments(filter), Order.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$status', n: { $sum: 1 } } }])]);
  const contacts = await contactsOf(workspaceId, list);
  res.json({ orders: list.map((o) => publicOrder(o, contacts.get(String(o.contactId)))), total, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
});

orderRouter.get('/export', requirePermission('contacts:export'), async (req, res) => {
  const list = await Order.find(await orderFilter(req, parse(orderQuery, req.query))).sort({ createdAt: -1 }).limit(20_000);
  const contacts = await contactsOf(req.workspace!._id, list);
  const rows = list.map((o) => {
    const c = contacts.get(String(o.contactId));
    return [orderLabel(o), o.createdAt.toISOString(), c?.name ?? c?.profileName ?? '', c?.phoneE164 ?? '', o.items.map((i) => `${i.quantity} x ${i.name}`).join('; '), major(o.total, o.currency), o.currency, o.status, o.payment?.method ?? '', o.payment?.status ?? '', o.address, o.trackingUrl];
  });
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="orders.csv"' });
  res.send('﻿' + [['Order', 'Date', 'Customer', 'Phone', 'Items', 'Total', 'Currency', 'Status', 'Payment method', 'Payment', 'Address', 'Tracking'], ...rows].map((r) => r.map(csvCell).join(',')).join('\n'));
});

const newOrder = z.object({ phone: z.string().trim().min(5).max(30), name: z.string().trim().max(200).default(''), items: z.array(z.object({ productId: z.string(), quantity: z.number().int().min(1).max(9999) })).min(1, 'Add at least one product.').max(50), address: z.string().trim().max(1000).default(''), note: z.string().trim().max(1000).default('') });

orderRouter.post('/', orders, async (req, res) => {
  const b = parse(newOrder, req.body);
  const workspaceId = req.workspace!._id;
  const phone = normalizePhone(b.phone, req.workspace!.country);
  if (!phone) throw invalid({ phone: ['Enter a valid phone number.'] });
  const products = new Map((await Product.find({ workspaceId, _id: { $in: b.items.map((i) => objectId(i.productId, 'Product')) }, deletedAt: null })).map((p) => [p.id as string, p]));
  if (b.items.some((i) => !products.has(i.productId))) throw invalid({ items: ['One of these products no longer exists.'] });
  const contact = await findOrCreateContact(workspaceId, phone, 'manual');
  if (b.name && !contact.name) {
    contact.name = b.name;
    await contact.save();
  }
  const o = await createOrder(req.workspace!, { contact, items: b.items.map((i) => ({ sku: products.get(i.productId)!.sku, name: products.get(i.productId)!.name, quantity: i.quantity, price: products.get(i.productId)!.salePrice ?? products.get(i.productId)!.price })), currency: req.workspace!.currency, note: b.note, address: b.address, by: req.user!.name });
  res.status(201).json({ order: publicOrder(o, contact) });
});

async function loadOrder(req: Request): Promise<OrderDoc> {
  const o = await Order.findOne({ _id: objectId(req.params.id, 'Order'), workspaceId: req.workspace!._id });
  if (!o) throw notFound('Order not found.');
  return o;
}
async function sendOrder(req: Request, res: express.Response) {
  const o = await loadOrder(req);
  res.json({ order: publicOrder(o, await Contact.findOne({ _id: o.contactId, workspaceId: o.workspaceId }).select('name profileName phoneE164').lean()) });
}

orderRouter.get('/:id', read, sendOrder);

orderRouter.patch('/:id', orders, async (req, res) => {
  const b = parse(z.object({ status: z.enum(ORDER_STATUSES).optional(), notify: z.boolean().default(true), address: z.string().trim().max(1000).optional(), trackingUrl: z.string().trim().max(500).url('Paste the full link.').regex(/^https?:\/\//, 'Paste the full link.').or(z.literal('')).optional(), paymentMethod: z.enum(['cod', 'online']).optional(), paymentStatus: z.enum(['paid', 'unpaid', 'refunded']).optional() }), req.body);
  const o = await loadOrder(req);
  const set: Record<string, unknown> = {};
  if (b.address !== undefined) set.address = b.address;
  if (b.trackingUrl !== undefined) set.trackingUrl = b.trackingUrl;
  if (b.paymentMethod) set['payment.method'] = b.paymentMethod;
  if (b.paymentStatus && b.paymentStatus !== 'paid') Object.assign(set, { 'payment.status': b.paymentStatus, ...(b.paymentStatus === 'unpaid' ? { 'payment.paidAt': null } : {}) });
  if (Object.keys(set).length) await Order.updateOne({ _id: o._id, workspaceId: o.workspaceId }, { $set: set, ...(b.paymentStatus && b.paymentStatus !== 'paid' ? { $push: { history: { at: new Date(), text: `Payment marked as ${b.paymentStatus}`, by: req.user!.name } } } : {}) });
  if (b.paymentStatus === 'paid') await markPaid(o.workspaceId, o._id, null, req.user!.name);
  if (b.status) await setStatus(req.workspace!, await loadOrder(req), b.status, req.user!.name, { notify: b.notify });
  await sendOrder(req, res);
});

orderRouter.post('/:id/payment-link', orders, async (req, res) => {
  await sendPaymentLink(req.workspace!, await commerceSettings(req.workspace!._id), await loadOrder(req));
  await sendOrder(req, res);
});

/** Mounted at /api/webhooks before the JSON parser (the signature covers the raw body). */
export const commerceWebhookRouter = Router();
commerceWebhookRouter.post('/commerce/razorpay/:workspaceId', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
  if (!Types.ObjectId.isValid(req.params.workspaceId!)) throw notFound();
  const workspaceId = new Types.ObjectId(req.params.workspaceId);
  const s = await CommerceSettings.findOne({ workspaceId });
  if (!s?.razorpayWebhookSecretEnc || !Buffer.isBuffer(req.body) || !verifyWebhook(req.body, req.get('x-razorpay-signature') ?? '', decryptSecret(s.razorpayWebhookSecretEnc))) {
    res.status(401).json({ ok: false });
    return;
  }
  const body = JSON.parse(req.body.toString('utf8')) as { event?: string; payload?: { payment_link?: { entity?: { id?: string } }; payment?: { entity?: { id?: string } } } };
  const linkId = body.payload?.payment_link?.entity?.id;
  if (body.event === 'payment_link.paid' && linkId) {
    const order = await Order.findOne({ workspaceId, 'payment.linkId': linkId }).select('_id').lean();
    if (order) await markPaid(workspaceId, order._id, body.payload?.payment?.entity?.id ?? null, null);
    else if (!(await feeLinkPaid(workspaceId, linkId, body.payload?.payment?.entity?.id ?? null))) await bookingLinkPaid(workspaceId, linkId, body.payload?.payment?.entity?.id ?? null);
  } else await handleAutopayEvent(workspaceId, body);
  res.json({ ok: true });
});

