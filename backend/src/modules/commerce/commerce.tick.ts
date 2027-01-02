import { logger } from '../../lib/logger.js';
import { checkBatches, requestCatalogSync } from './catalog.service.js';
import { CommerceSettings, Product } from './commerce.model.js';
import { checkFeeLinks } from '../fees/fees.service.js';
import { checkBookingLinks } from '../appointments/bookingPayment.service.js';
import { checkPaymentLinks } from './order.service.js';

export async function commerceTick(): Promise<void> {
  const waiting = await CommerceSettings.find({ 'batches.0': { $exists: true }, catalogId: { $ne: null } }).setOptions({ skipTenantScope: true }).limit(200);
  for (const s of waiting) await checkBatches(s).catch((err) => logger.warn({ err, workspaceId: String(s.workspaceId) }, 'Could not check a product batch'));
  // Changes whose sync was lost (a restart, or WhatsApp was disconnected at the time).
  const pending = await Product.distinct('workspaceId', { 'sync.status': 'pending', updatedAt: { $lt: new Date(Date.now() - 60_000) } }).setOptions({ skipTenantScope: true });
  for (const id of pending) await requestCatalogSync(id, 0);
  await checkPaymentLinks();
  await checkFeeLinks();
  await checkBookingLinks();
}
