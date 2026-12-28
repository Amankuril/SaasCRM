import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { enqueue } from '../../jobs/queue.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { credentialsOf, getConnection, providerToAppError } from '../whatsapp/connection.service.js';
import { ProviderError, whatsappProvider, type CatalogItem } from '../whatsapp/provider/index.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { CommerceSettings, Product, type CommerceSettingsDoc, type ProductDoc } from './commerce.model.js';
import { metaPrice } from './money.js';

export async function commerceSettings(workspaceId: Types.ObjectId): Promise<CommerceSettingsDoc> {
  return (await CommerceSettings.findOneAndUpdate({ workspaceId }, { $setOnInsert: { workspaceId } }, { upsert: true, new: true, setDefaultsOnInsert: true }))!;
}

export const absoluteUrl = (url: string): string => (url.startsWith('/') ? `${env.PUBLIC_API_URL.replace(/\/+$/, '')}${url}` : url);

/** The business's WhatsApp account, ready to call. */
export async function catalogCredentials(workspaceId: Types.ObjectId) {
  const conn = await getConnection(workspaceId, true);
  if (!conn) throw conflict('WHATSAPP_NOT_CONNECTED', 'Connect a WhatsApp number first.');
  if (conn.status !== 'connected') throw conflict('WHATSAPP_CONNECTION_ERROR', 'The WhatsApp connection needs attention. Reconnect it in WhatsApp settings.');
  return { conn, creds: credentialsOf(conn) };
}

/** Meta's answer about catalogs in words that say what to do. */
export function catalogError(err: unknown, prefix: string): Error {
  if (err instanceof ProviderError && (err.code === '200' || err.code === '10' || err.code === '100' || /permission/i.test(err.message))) {
    return new AppError(409, 'CATALOG_PERMISSION', `${prefix}: Meta did not allow it. In Meta Business Settings, give this app access to the catalog (catalog_management) and check that the catalog and the WhatsApp account belong to the same business. Meta said: ${err.message}`);
  }
  return providerToAppError(err, prefix);
}

/** What stops a product from being shown on WhatsApp, or null. */
export function productProblem(p: Pick<ProductDoc, 'images' | 'price'>): string | null {
  if (!p.images.length) return 'Add a photo. WhatsApp does not show products without one.';
  if (!(p.price > 0)) return 'Add a price above zero.';
  return null;
}

function toItem(p: ProductDoc, currency: string, brand: string, fallbackLink: string): CatalogItem {
  return {
    id: p.sku,
    title: p.name,
    description: p.description || p.name,
    availability: p.active && (p.stock === null || p.stock === undefined || p.stock > 0) ? 'in stock' : 'out of stock',
    condition: 'new',
    price: metaPrice(p.price, currency),
    // Empty clears an earlier sale.
    salePrice: p.salePrice != null ? metaPrice(p.salePrice, currency) : '',
    link: p.link || fallbackLink,
    images: p.images.map(absoluteUrl),
    brand,
    category: p.category,
  };
}

/** Sends every changed product to Meta, a batch at a time. Runs again on its own when something is left. */
export async function processCatalogSync({ workspaceId: id }: { workspaceId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(id);
  const [settings, workspace] = await Promise.all([CommerceSettings.findOne({ workspaceId }), Workspace.findById(workspaceId)]);
  if (!settings?.catalogId || !workspace) return;
  const pending = await Product.find({ workspaceId, 'sync.status': 'pending' }).sort({ updatedAt: 1 }).limit(500);
  if (!pending.length) return;
  const fail = (error: string) => CommerceSettings.updateOne({ workspaceId }, { $set: { syncError: error } });

  let creds;
  let link = settings.storeUrl;
  try {
    const c = await catalogCredentials(workspaceId);
    creds = c.creds;
    link ||= `https://wa.me/${(c.conn.displayPhoneNumber ?? '').replace(/\D/g, '')}`;
  } catch (err) {
    await fail((err as Error).message);
    return;
  }
  const removed = pending.filter((p) => p.deletedAt);
  const live = pending.filter((p) => !p.deletedAt);
  for (const p of live) {
    const problem = productProblem(p);
    if (problem) await Product.updateOne({ _id: p._id, workspaceId }, { $set: { sync: { status: 'error', error: problem, at: new Date() } } });
  }
  const ready = live.filter((p) => !productProblem(p));
  const requests = [
    ...removed.map((p) => ({ method: 'DELETE' as const, id: p.sku })),
    ...ready.map((p) => ({ method: 'UPDATE' as const, item: toItem(p, workspace.currency, workspace.name, link) })),
  ];
  if (requests.length) {
    try {
      const { handles, rejected } = await whatsappProvider().syncProducts(creds, settings.catalogId, requests);
      const bad = new Map(rejected.map((r) => [r.id, r.message]));
      for (const p of ready) {
        const error = bad.get(p.sku);
        // Edited while we were sending: leave it pending so the new version goes out too.
        await Product.updateOne({ _id: p._id, workspaceId, updatedAt: p.updatedAt }, { $set: { sync: { status: error ? 'error' : 'processing', error: error ?? null, at: new Date() } } });
      }
      await Product.deleteMany({ workspaceId, _id: { $in: removed.map((p) => p._id) }, deletedAt: { $ne: null } });
      const skus = ready.filter((p) => !bad.has(p.sku)).map((p) => p.sku);
      await CommerceSettings.updateOne({ workspaceId }, { $set: { lastSyncAt: new Date(), syncError: null }, $push: { batches: { $each: handles.map((handle) => ({ handle, at: new Date(), skus })) } } });
      if (!handles.length) await Product.updateMany({ workspaceId, sku: { $in: skus }, 'sync.status': 'processing' }, { $set: { 'sync.status': 'synced' } });
    } catch (err) {
      logger.warn({ err, workspaceId: id }, 'Catalog sync failed');
      await fail(catalogError(err, 'Products could not be sent to Meta').message);
      if (err instanceof ProviderError && err.retryable) throw err;
      return;
    }
  }
  if (pending.length === 500) await requestCatalogSync(workspaceId, 1000);
}

/** Asks for a sync in a moment, so a run of edits goes out together. */
export async function requestCatalogSync(workspaceId: Types.ObjectId, delayMs = 3000): Promise<void> {
  if (!(await CommerceSettings.exists({ workspaceId, catalogId: { $ne: null } }))) return;
  await enqueue('catalog.sync', { workspaceId: String(workspaceId) }, { delayMs });
}

/** Marks what Meta finished checking: products are live, or carry the reason they are not. */
export async function checkBatches(settings: CommerceSettingsDoc): Promise<void> {
  const workspaceId = settings.workspaceId;
  const { creds } = await catalogCredentials(workspaceId);
  for (const b of settings.batches) {
    if (!b.handle) continue;
    const result = await whatsappProvider().checkProductBatch(creds, settings.catalogId!, b.handle);
    const old = Date.now() - (b.at?.getTime() ?? 0) > 24 * 60 * 60_000;
    if (!result.finished && !old) continue;
    for (const e of result.errors) await Product.updateOne({ workspaceId, sku: e.id, 'sync.status': 'processing' }, { $set: { 'sync.status': 'error', 'sync.error': e.message.slice(0, 500) } });
    await Product.updateMany({ workspaceId, sku: { $in: b.skus }, 'sync.status': 'processing' }, { $set: { 'sync.status': 'synced', 'sync.error': null } });
    await CommerceSettings.updateOne({ workspaceId }, { $pull: { batches: { handle: b.handle } } });
  }
}
