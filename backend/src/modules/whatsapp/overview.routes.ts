import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { AppError, badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Message } from '../messages/message.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import type { ConnectionDoc } from './connection.model.js';
import { credentialsOf, getConnection, markConnectionAuthError, providerToAppError } from './connection.service.js';
import { whatsappProvider } from './provider/index.js';
import { ProviderError } from './provider/types.js';

const DAY = 86_400_000;
const PHOTO_TYPES = ['image/jpeg', 'image/png'];
const PHOTO_MB = 5;

/** Business-initiated conversations Meta allows per rolling 24 hours (null = unlimited). */
export const TIER_LIMIT: Record<string, number | null> = { TIER_50: 50, TIER_250: 250, TIER_1K: 1_000, TIER_2K: 2_000, TIER_10K: 10_000, TIER_100K: 100_000, TIER_UNLIMITED: null };

/** Meta's own limits per field. */
const profileSchema = z
  .object({
    about: z.string().trim().min(1, 'Meta needs at least one character here.').max(139),
    description: z.string().trim().max(512),
    address: z.string().trim().max(256),
    email: z.union([z.literal(''), z.string().trim().email('Enter a valid email.').max(128)]),
    websites: z.array(z.string().trim().url('Start with https://').regex(/^https?:\/\//i, 'Start with https://').max(256)).max(2, 'WhatsApp shows at most two websites.'),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

async function connectionOf(req: Request): Promise<ConnectionDoc> {
  const conn = await getConnection(req.workspace!._id, true);
  if (!conn) throw new AppError(409, 'WHATSAPP_NOT_CONNECTED', 'Connect a WhatsApp number first.');
  return conn;
}

/** Mounted with the connection routes at /api/workspaces/:workspaceId/whatsapp. */
export const whatsappOverviewRouter = Router({ mergeParams: true });

/** Number health, limits, templates and webhook state for the WhatsApp page. Meta being down never breaks it. */
whatsappOverviewRouter.get('/overview', requirePermission('workspace:read'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const conn = await getConnection(workspaceId, true);
  if (!conn) return void res.json({ overview: null });
  const creds = credentialsOf(conn);
  const provider = whatsappProvider();
  const [health, setup, used, templates, received24h, failed24h] = await Promise.all([
    provider.getAccountHealth(creds).then(
      (value) => ({ value, error: null as unknown }),
      (error: unknown) => ({ value: null, error }),
    ),
    provider.getWebhookSetup ? provider.getWebhookSetup(creds).catch(() => null) : null,
    // Distinct customers sent a template in the last 24 hours, which is what Meta's limit counts.
    Message.distinct('contactId', { workspaceId, direction: 'outbound', type: 'template', status: { $ne: 'failed' }, createdAt: { $gte: new Date(Date.now() - DAY) } }),
    MessageTemplate.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Message.countDocuments({ workspaceId, direction: 'inbound', createdAt: { $gte: new Date(Date.now() - DAY) } }),
    Message.countDocuments({ workspaceId, direction: 'outbound', status: 'failed', createdAt: { $gte: new Date(Date.now() - DAY) } }),
  ]);
  const err = health.error;
  if (err instanceof ProviderError && err.kind === 'auth' && conn.status !== 'error') await markConnectionAuthError(conn, err.message);
  const h = health.value;
  if (h) {
    conn.set({ displayPhoneNumber: h.displayPhoneNumber, verifiedName: h.verifiedName, qualityRating: h.qualityRating, messagingLimitTier: h.messagingLimitTier, lastSyncAt: new Date() });
    await conn.save();
  }
  const tier = conn.messagingLimitTier ?? null;
  const count = (...statuses: string[]) => templates.filter((t) => statuses.includes(t._id)).reduce((n, t) => n + t.n, 0);
  const total = templates.reduce((n, t) => n + t.n, 0);
  const [approved, pending, rejected] = [count('APPROVED'), count('PENDING', 'IN_APPEAL'), count('REJECTED')];
  res.json({
    overview: {
      checkedAt: conn.lastSyncAt,
      error: err ? (err instanceof ProviderError && err.kind === 'auth' ? 'WhatsApp rejected the saved access token. Reconnect the number.' : 'Meta could not be reached. These are the last saved values.') : null,
      wabaName: h?.wabaName ?? null,
      businessVerification: h?.businessVerification ?? null,
      accountReview: h?.accountReview ?? null,
      nameStatus: h?.nameStatus ?? null,
      phoneStatus: h?.phoneStatus ?? null,
      canSendMessage: h?.canSendMessage ?? null,
      issues: h?.issues ?? [],
      limit: { tier, max: tier ? (TIER_LIMIT[tier] ?? null) : null, unlimited: tier === 'TIER_UNLIMITED', used: used.length },
      templates: { total, approved, pending, rejected, other: total - approved - pending - rejected },
      webhook: {
        lastEventAt: conn.lastWebhookAt,
        accountSubscribed: setup?.accountSubscribed ?? null,
        /** null: could not be checked. */
        messagesSubscribed: h?.messagesWebhookMissing ? false : setup?.fields ? setup.fields.includes('messages') : null,
        received24h,
        failed24h,
      },
    },
  });
});

whatsappOverviewRouter.get('/profile', requirePermission('workspace:read'), async (req, res) => {
  const conn = await connectionOf(req);
  try {
    res.json({ profile: await whatsappProvider().getBusinessProfile(credentialsOf(conn)) });
  } catch (err) {
    throw providerToAppError(err, 'Could not read the business profile');
  }
});

whatsappOverviewRouter.put('/profile', requirePermission('provider:manage'), async (req, res) => {
  const input = parse(profileSchema, req.body);
  const conn = await connectionOf(req);
  try {
    await whatsappProvider().updateBusinessProfile(credentialsOf(conn), input);
    await audit(req, { workspaceId: req.workspace!._id, action: 'whatsapp.profile_updated', targetType: 'connection', targetId: conn.id, metadata: { fields: Object.keys(input) } });
    res.json({ profile: await whatsappProvider().getBusinessProfile(credentialsOf(conn)) });
  } catch (err) {
    throw providerToAppError(err, 'Could not save the business profile');
  }
});

/** The picture customers see. Sent as the raw request body. */
whatsappOverviewRouter.post('/profile/photo', requirePermission('provider:manage'), express.raw({ type: PHOTO_TYPES, limit: `${PHOTO_MB + 1}mb` }), async (req, res) => {
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!;
  if (!PHOTO_TYPES.includes(mimeType) || !Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('INVALID_MEDIA', 'Upload a JPG or PNG image.');
  if (req.body.length > PHOTO_MB * 1024 * 1024) throw badRequest('FILE_TOO_LARGE', `The image is larger than ${PHOTO_MB} MB.`);
  const conn = await connectionOf(req);
  const creds = credentialsOf(conn);
  try {
    const photoHandle = await whatsappProvider().uploadTemplateMedia(creds, { data: req.body, mimeType, fileName: mimeType === 'image/png' ? 'profile.png' : 'profile.jpg' });
    await whatsappProvider().updateBusinessProfile(creds, { photoHandle });
    await audit(req, { workspaceId: req.workspace!._id, action: 'whatsapp.profile_updated', targetType: 'connection', targetId: conn.id, metadata: { fields: ['photo'] } });
    res.json({ profile: await whatsappProvider().getBusinessProfile(creds) });
  } catch (err) {
    throw providerToAppError(err, 'Could not change the picture');
  }
});
