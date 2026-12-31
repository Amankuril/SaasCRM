import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { SheetAccessError, decodeState } from '../integrations/googleSheets.js';
import { DATA_MANAGER_SCOPE } from '../leadsync/dataManager.client.js';
import { googleAdsClient } from './googleads.client.js';
import { GoogleAdsConnection, GoogleAdsLead } from './googleads.model.js';
import { chooseCustomer, completeConnect, connectUrl, googleAdsConfigured, listCustomers, pullLeads, withAds } from './googleads.service.js';

/** Public: Google sends the browser back here. */
export const googleAdsOAuthRouter = Router();
googleAdsOAuthRouter.get('/oauth/callback', async (req, res) => {
  const state = decodeState(String(req.query.state ?? ''));
  const back = (query: string) => res.redirect(`${env.APP_URL}${state?.purpose === 'ads' ? `/w/${state.workspaceId}/ads-manager/google/setup` : '/'}?${query}`);
  if (state?.purpose !== 'ads') return back('google=expired');
  if (req.query.error || !req.query.code) return back('google=cancelled');
  try {
    await completeConnect(new Types.ObjectId(state.workspaceId), new Types.ObjectId(state.userId), String(req.query.code), state.campaignId === 'sync');
    back('google=choose');
  } catch (err) {
    if (!(err instanceof SheetAccessError)) logger.error({ err }, 'Google Ads login failed');
    back(`google=error&message=${encodeURIComponent(err instanceof SheetAccessError ? err.message.slice(0, 200) : 'Something went wrong. Try again.')}`);
  }
});

/** Mounted at /api/workspaces/:workspaceId/google-campaigns: ad blockers stop addresses with "google-ads". */
export const googleAdsRouter = Router({ mergeParams: true });
const view = requirePermission('ads:view');
const manage = requirePermission('ads:manage');

googleAdsRouter.get('/', view, async (req, res) => {
  const c = await GoogleAdsConnection.findOne({ workspaceId: req.workspace!._id }).lean();
  res.json({
    configured: googleAdsConfigured(),
    connection: c && { status: c.status, email: c.email, customerId: c.customerId, customerName: c.customerName, currency: c.currency, timezone: c.timezone, lastError: c.lastError, leadsReadAt: c.leadsReadAt },
  });
});

googleAdsRouter.post('/connect', manage, async (req, res) => {
  const { leadSync } = parse(z.object({ leadSync: z.boolean().default(false) }), req.body ?? {});
  // Logging in again must not lose the lead sync permission.
  const had = await GoogleAdsConnection.exists({ workspaceId: req.workspace!._id, scopes: DATA_MANAGER_SCOPE });
  res.json({ url: connectUrl(String(req.workspace!._id), String(req.user!._id), leadSync || !!had) });
});

googleAdsRouter.get('/accounts', manage, async (req, res) => {
  res.json({ accounts: (await listCustomers(req.workspace!._id)).map(({ managerId: _m, ...a }) => a) });
});

googleAdsRouter.put('/account', manage, async (req, res) => {
  const { customerId } = parse(z.object({ customerId: z.string().regex(/^\d+$/, 'Choose an account.') }), req.body);
  await chooseCustomer(req.workspace!._id, customerId);
  await audit(req, { workspaceId: req.workspace!._id, action: 'googleads.connected', metadata: { customerId } });
  res.status(204).end();
});

/** Leads already read stay in Contacts. */
googleAdsRouter.delete('/connection', manage, async (req, res) => {
  await GoogleAdsConnection.deleteOne({ workspaceId: req.workspace!._id });
  await audit(req, { workspaceId: req.workspace!._id, action: 'googleads.disconnected' });
  res.status(204).end();
});

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Choose a date.');
const rangeSchema = z.object({ from: ymd, to: ymd }).refine((v) => v.from <= v.to && Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000, { message: 'Choose up to one year.', path: ['from'] });

googleAdsRouter.get('/campaigns', view, async (req, res) => {
  const { from, to } = parse(rangeSchema, req.query);
  const workspaceId = req.workspace!._id;
  const out = await withAds(workspaceId, async (login, conn) => {
    const [campaigns, daily, leads] = await Promise.all([
      googleAdsClient().campaigns(login, from, to),
      googleAdsClient().daily(login, from, to),
      GoogleAdsLead.aggregate<{ _id: { c: string | null; d: string }; n: number }>([
        { $match: { workspaceId, customerId: login.customerId } },
        { $group: { _id: { c: '$campaignId', d: { $dateToString: { date: '$submittedAt', format: '%Y-%m-%d', timezone: conn.timezone ?? 'UTC' } } }, n: { $sum: 1 } } },
        { $match: { '_id.d': { $gte: from, $lte: to } } },
      ]),
    ]);
    const cost = (spend: number, n: number) => (n ? spend / n : null);
    const sum = (f: (l: (typeof leads)[number]) => boolean) => leads.filter(f).reduce((n, l) => n + l.n, 0);
    const byDay = new Map(daily.map((d) => [d.date, d]));
    const series: { date: string; spend: number; clicks: number; leads: number }[] = [];
    for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
      const date = new Date(t).toISOString().slice(0, 10);
      series.push({ date, spend: byDay.get(date)?.spend ?? 0, clicks: byDay.get(date)?.clicks ?? 0, leads: sum((l) => l._id.d === date) });
    }
    const spend = series.reduce((n, d) => n + d.spend, 0);
    const total = sum(() => true);
    return {
      currency: conn.currency,
      totals: { impressions: campaigns.reduce((n, c) => n + c.impressions, 0), clicks: series.reduce((n, d) => n + d.clicks, 0), spend, leads: total, costPerLead: cost(spend, total) },
      series,
      campaigns: campaigns.map((c) => {
        const n = sum((l) => l._id.c === c.id);
        return { ...c, leads: n, costPerLead: cost(c.spend, n) };
      }),
    };
  });
  res.json(out);
});

googleAdsRouter.post('/campaigns/:campaignId/status', manage, async (req, res) => {
  const campaignId = parse(z.string().regex(/^\d+$/), req.params.campaignId);
  const { status } = parse(z.object({ status: z.enum(['ENABLED', 'PAUSED']) }), req.body);
  await withAds(req.workspace!._id, (login) => googleAdsClient().setStatus(login, campaignId, status));
  await audit(req, { workspaceId: req.workspace!._id, action: 'googleads.campaign_status', targetType: 'google_campaign', targetId: campaignId, metadata: { status } });
  res.status(204).end();
});

googleAdsRouter.get('/locations', manage, async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2).max(100) }), req.query);
  res.json({ results: await withAds(req.workspace!._id, (login) => googleAdsClient().searchLocations(login, q)) });
});

const line = (max: number) => z.string().trim().min(1).max(max, `Up to ${max} letters each.`);
const unique = (list: string[]) => new Set(list.map((x) => x.toLowerCase())).size === list.length;
const adSchema = z.object({
  name: z.string().trim().min(1, 'Name the campaign.').max(120),
  dailyBudget: z.number({ invalid_type_error: 'Enter the daily budget.' }).positive('Enter the daily budget.').max(10_000_000),
  finalUrl: z.string().trim().url('Paste the full link.').max(2000).startsWith('https://', 'Use an https:// link.'),
  headlines: z.array(line(30)).min(3, 'Write at least 3 headlines.').max(15).refine(unique, 'Each headline must be different.'),
  descriptions: z.array(line(90)).min(2, 'Write at least 2 descriptions.').max(4).refine(unique, 'Each description must be different.'),
  keywords: z.array(z.object({ text: z.string().trim().min(1).max(80), match: z.enum(['BROAD', 'PHRASE', 'EXACT']) })).min(1, 'Add at least one keyword.').max(50),
  geoIds: z.array(z.string().regex(/^\d+$/)).min(1, 'Choose at least one location.').max(50),
  // Google asks every advertiser for this answer.
  notPolitical: z.literal(true, { errorMap: () => ({ message: 'Political ads for the EU cannot be made here.' }) }),
  launch: z.boolean().default(false),
});

googleAdsRouter.post('/campaigns', manage, async (req, res) => {
  const { notPolitical: _n, launch, ...v } = parse(adSchema, req.body);
  const id = await withAds(req.workspace!._id, (login) => googleAdsClient().createSearchAd(login, { ...v, enabled: launch }));
  await audit(req, { workspaceId: req.workspace!._id, action: 'googleads.campaign_created', targetType: 'google_campaign', targetId: id, metadata: { name: v.name, dailyBudget: v.dailyBudget, launched: launch } });
  res.status(201).json({ id });
});

googleAdsRouter.get('/leads', view, async (req, res) => {
  const { page } = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  const filter = { workspaceId: req.workspace!._id };
  const [rows, total] = await Promise.all([GoogleAdsLead.find(filter).sort({ submittedAt: -1 }).skip((page - 1) * 50).limit(50).lean(), GoogleAdsLead.countDocuments(filter)]);
  res.json({ total, leads: rows.map((l) => ({ id: String(l._id), name: l.name, email: l.email, phone: l.phoneE164, campaign: l.campaignName, submittedAt: l.submittedAt, contactId: l.contactId ? String(l.contactId) : null, fields: l.fields.map((f) => ({ name: f.name, value: f.value })) })) });
});

googleAdsRouter.post('/leads/sync', manage, async (req, res) => {
  res.json({ added: await pullLeads(req.workspace!._id) });
});
