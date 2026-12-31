import { Router } from 'express';
import { z } from 'zod';
import { csvCell } from '../../lib/csv.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission, requirePlanForChanges } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { listStages, stageKeySchema } from '../audience/stage.service.js';
import { currencyDigits, toMinor } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { graphAll } from '../fbads/fbads.graph.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { asAppError, requireConnection } from '../fbads/fbads.service.js';
import { googleAdsClient } from '../googleads/googleads.client.js';
import { GoogleAdsConnection } from '../googleads/googleads.model.js';
import { googleAdsConfigured, withAds } from '../googleads/googleads.service.js';
import { seesOwnOnly, type Role } from '../roles.js';
import type { Panel } from '../workspaces/workspace.model.js';
import { adsReport, filteredLeads } from './adsReport.js';
import { adTestsRouter } from './adTests.routes.js';
import { retargetRouter } from './retarget.routes.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { alertText, overLimit } from './adGuard.js';
import { DATA_MANAGER_SCOPE } from './dataManager.client.js';
import { AdAlert, AdGuard, JUNK_REASONS, LEAD_EVENT_STATUSES, LEAD_STEPS, LeadEvent, LeadSyncSettings, SYNC_PLATFORMS } from './leadsync.model.js';
import { WHATSAPP_STEPS, mappingOf, setJunk } from './leadsync.outbox.js';
import { META_EVENT, eventName, retryEvents, sendTest, whatsappDataset } from './leadsync.send.js';
import { FUNNEL, LEAD_SOURCES, ownerNames } from './onlineLeads.js';

/** Mounted at /api/workspaces/:workspaceId/ads-hub. */
export const adsHubRouter = Router({ mergeParams: true });
adsHubRouter.use(requirePlanForChanges);
adsHubRouter.use('/tests', adTestsRouter);
adsHubRouter.use('/retargeting', retargetRouter);
const view = requirePermission('ads:view');
const manage = requirePermission('ads:manage');

// ---- report ----

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Choose a date.');
const range = {
  from: ymd,
  to: ymd,
  source: z.enum(['all', 'meta', 'google', ...LEAD_SOURCES]).default('all'),
};
const okRange = (v: { from: string; to: string }) => v.from <= v.to && Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000;
const rangeError = { message: 'Choose up to one year.', path: ['from'] };
const reportQuery = z.object(range).refine(okRange, rangeError);
const flag = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const leadQuery = z
  .object({ ...range, step: z.enum(FUNNEL).default('lead'), campaign: z.string().max(300).optional(), junk: flag, duplicate: flag, page: z.coerce.number().int().min(1).default(1) })
  .refine(okRange, rangeError);

adsHubRouter.get('/report', view, async (req, res) => {
  res.json(await adsReport(req.workspace!, parse(reportQuery, req.query)));
});

const csv = (rows: unknown[][]) => `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
const major = (n: number | null, currency: string) => (n === null ? '' : (n / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency)));

adsHubRouter.get('/report.csv', view, async (req, res) => {
  const v = parse(reportQuery, req.query);
  const r = await adsReport(req.workspace!, v);
  const line = (name: string, source: string, status: string, currency: string, x: Omit<typeof r.totals, 'responseMinutes'>) => [name, source, status, x.leads, x.qualified, x.booked, x.won, x.paid, x.junk, x.duplicates, currency, major(x.spend, currency), major(x.costPerLead, currency), major(x.costPerQualified, currency), major(x.costPerWon, currency), major(x.revenue, r.currency), x.returnOnSpend ?? ''];
  const won = r.panel === 'education' ? 'Admissions' : r.panel === 'clinic' ? 'Visits' : 'Converted';
  res.setHeader('Content-Disposition', `attachment; filename="ads-${v.from}-to-${v.to}.csv"`);
  res.type('text/csv').send(
    csv([
      ['Campaign', 'Source', 'Status', 'Leads', 'Qualified', 'Booked', won, 'Paid', 'Junk', 'Duplicates', 'Spend currency', 'Spend', 'Cost per lead', 'Cost per qualified lead', `Cost per ${won.toLowerCase()}`, `Revenue (${r.currency})`, 'Return'],
      ...r.campaigns.map((c) => line(c.name ?? 'Without a campaign', c.source, c.status ?? '', c.currency, c)),
      line('Total', v.source, '', r.spendCurrency, r.totals),
      line(`Before (${r.previous.from} to ${r.previous.to})`, v.source, '', r.spendCurrency, r.previous),
    ]),
  );
});

adsHubRouter.get('/leads', view, async (req, res) => {
  const v = parse(leadQuery, req.query);
  const all = await filteredLeads(req.workspace!, v, { ...v, step: FUNNEL.indexOf(v.step) });
  const page = all.slice((v.page - 1) * 50, v.page * 50);
  const names = await ownerNames(page);
  const stages = new Map((await listStages(req.workspace!._id)).map((s) => [s.key, s.name]));
  res.json({ total: all.length, leads: page.map(({ stage, ownerId, step, ...l }) => ({ ...l, step: FUNNEL[step], stage: stage ? (stages.get(stage) ?? stage) : null, owner: ownerId ? (names.get(ownerId) ?? null) : null })) });
});

/** Names and phone numbers leave the app here, so the export permission applies too. */
adsHubRouter.get('/leads.csv', view, requirePermission('contacts:export'), async (req, res) => {
  const v = parse(leadQuery, req.query);
  const all = await filteredLeads(req.workspace!, v, { ...v, step: FUNNEL.indexOf(v.step) });
  const names = await ownerNames(all);
  await audit(req, { workspaceId: req.workspace!._id, action: 'contacts.exported', metadata: { what: 'online leads', count: all.length, from: v.from, to: v.to } });
  res.setHeader('Content-Disposition', `attachment; filename="online-leads-${v.from}-to-${v.to}.csv"`);
  res.type('text/csv').send(csv([['Received', 'Name', 'Phone', 'Source', 'Campaign', 'Ad', 'Furthest step', 'Owner', 'Junk', 'Duplicate', `Revenue (${req.workspace!.currency})`], ...all.map((l) => [l.at.toISOString(), l.name, l.phone, l.source, l.campaign, l.ad, FUNNEL[l.step], l.ownerId ? names.get(l.ownerId) : '', l.junk ? (l.junkReason ?? 'yes') : '', l.duplicate ? 'yes' : '', major(l.revenue, req.workspace!.currency)])]));
});

adsHubRouter.put('/leads/:contactId/junk', requirePermission('contacts:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const contactId = objectId(req.params.contactId, 'Contact');
  const v = parse(
    z.object({ junk: z.boolean(), reason: z.enum(JUNK_REASONS).nullable().default(null), note: z.string().trim().max(200).default('') }).refine((x) => !x.junk || x.reason, { message: 'Choose a reason.', path: ['reason'] }),
    req.body,
  );
  // Agents mark their own leads only.
  const own = seesOwnOnly(req.membership!.role as Role) ? { ownerId: req.user!._id } : {};
  if (!(await Contact.exists({ _id: contactId, workspaceId, ...own }))) throw notFound('Contact not found.');
  await setJunk(workspaceId, contactId, req.user!._id, v);
  await audit(req, { workspaceId, action: v.junk ? 'contact.marked_junk' : 'contact.unmarked_junk', targetType: 'contact', targetId: String(contactId), metadata: { reason: v.reason } });
  res.status(204).end();
});

// ---- lead sync ----

adsHubRouter.get('/sync', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [s, stages, fb, google, counts, whatsapp] = await Promise.all([
    LeadSyncSettings.findOne({ workspaceId }).lean(),
    listStages(workspaceId),
    FbConnection.findOne({ workspaceId }).lean(),
    GoogleAdsConnection.findOne({ workspaceId }).lean(),
    LeadEvent.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    getConnection(workspaceId),
  ]);
  const panel = (req.workspace!.panel ?? 'general') as Panel;
  res.json({
    meta: { enabled: !!s?.meta?.enabled, datasetId: s?.meta?.datasetId ?? null, datasetName: s?.meta?.datasetName ?? null, connected: fb?.status === 'connected' && !!fb.adAccountId, status: fb?.status ?? null },
    google: { enabled: !!s?.google?.enabled, actions: { qualified: s?.google?.actions?.qualified ?? null, booked: s?.google?.actions?.booked ?? null, converted: s?.google?.actions?.converted ?? null }, configured: googleAdsConfigured(), connected: google?.status === 'connected' && !!google.customerId, allowed: !!google?.scopes?.includes(DATA_MANAGER_SCOPE) },
    whatsapp: { enabled: !!s?.whatsapp?.enabled, connected: whatsapp?.status === 'connected', steps: WHATSAPP_STEPS(panel).map((k) => eventName('whatsapp', k, panel)) },
    formConsent: !!s?.formConsent,
    confirmed: !!s?.confirmedAt,
    mapping: mappingOf(s, panel),
    stages: stages.map((x) => ({ key: x.key, name: x.name })),
    eventNames: Object.fromEntries(LEAD_STEPS.map((k) => [k, META_EVENT[k](panel)])),
    counts: Object.fromEntries(LEAD_EVENT_STATUSES.map((k) => [k, counts.find((c) => c._id === k)?.n ?? 0])),
  });
});

/** Datasets (pixels) of the ad account and Google's conversion actions, read live. */
adsHubRouter.get('/sync/options', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const read = async <T>(fn: () => Promise<T[]>): Promise<{ list: T[]; error: string | null }> => fn().then((list) => ({ list, error: null }), (err: Error & { status?: number }) => {
    if (!err.status) throw err;
    return { list: [], error: err.message };
  });
  const [datasets, actions] = await Promise.all([
    read(async () => {
      const { ctx, account } = await requireConnection(workspaceId);
      const rows = await graphAll<{ id: string; name?: string }>(ctx, `/${account}/adspixels`, { fields: 'id,name' }).catch((err) => asAppError(workspaceId, err, 'Could not read your datasets'));
      return rows.map((r) => ({ id: r.id, name: r.name ?? r.id }));
    }),
    read(() => withAds(workspaceId, (login) => googleAdsClient().conversionActions(login))),
  ]);
  res.json({ datasets: datasets.list, datasetsError: datasets.error, actions: actions.list, actionsError: actions.error });
});

const actionId = z.string().regex(/^\d+$/).nullable().default(null);
const syncSchema = z.object({
  meta: z.object({ enabled: z.boolean(), datasetId: z.string().regex(/^\d+$/).nullable().default(null), datasetName: z.string().trim().max(200).nullable().default(null) }),
  google: z.object({ enabled: z.boolean(), actions: z.object({ qualified: actionId, booked: actionId, converted: actionId }) }),
  whatsapp: z.object({ enabled: z.boolean() }).optional(),
  formConsent: z.boolean(),
  /** People are told that their details may be used to measure ads. */
  confirmed: z.boolean(),
  mapping: z.record(stageKeySchema, z.enum(['qualified', 'booked', 'converted'])),
});

adsHubRouter.put('/sync', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const v = parse(syncSchema, req.body);
  const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });
  if ((v.meta.enabled || v.google.enabled || v.whatsapp?.enabled) && !v.confirmed) throw invalid('confirmed', 'Confirm this first.');
  const known = new Set((await listStages(workspaceId)).map((s) => s.key));
  if (Object.keys(v.mapping).some((k) => !known.has(k))) throw invalid('mapping', 'A stage was removed. Reload the page.');
  if (v.meta.enabled) {
    if (!v.meta.datasetId) throw invalid('datasetId', 'Choose a dataset.');
    await requireConnection(workspaceId);
  }
  if (v.google.enabled) {
    if (!Object.values(v.google.actions).some(Boolean)) throw invalid('actions', 'Choose at least one conversion action.');
    const g = await GoogleAdsConnection.findOne({ workspaceId }).lean();
    if (!g?.customerId || g.status !== 'connected') throw conflict('GOOGLE_ADS_NOT_CONNECTED', 'Connect Google Ads first.');
    if (!g.scopes?.includes(DATA_MANAGER_SCOPE)) throw conflict('GOOGLE_SYNC_NOT_ALLOWED', 'Allow lead sync on Google’s page first.');
  }
  const old = await LeadSyncSettings.findOne({ workspaceId }).lean();
  if (!v.confirmed && !v.whatsapp && old?.whatsapp?.enabled) throw invalid('confirmed', 'Confirm this first.');
  const whatsapp = v.whatsapp && (v.whatsapp.enabled ? { enabled: true, ...(await whatsappDataset(workspaceId)) } : { enabled: false, datasetId: null, wabaId: null });
  await LeadSyncSettings.updateOne({ workspaceId }, { $set: { meta: v.meta, google: v.google, ...(whatsapp ? { whatsapp } : {}), formConsent: v.formConsent, confirmedAt: v.confirmed ? (old?.confirmedAt ?? new Date()) : null, mapping: v.mapping } }, { upsert: true });
  await audit(req, { workspaceId, action: 'fbads.lead_sync_updated', metadata: { meta: v.meta.enabled, google: v.google.enabled, whatsapp: whatsapp?.enabled ?? !!old?.whatsapp?.enabled, formConsent: v.formConsent, confirmed: v.confirmed } });
  res.status(204).end();
});

adsHubRouter.post('/sync/test', manage, async (req, res) => {
  const v = parse(z.object({ platform: z.enum(['meta', 'google']), testCode: z.string().trim().max(60).default('') }).refine((x) => x.platform === 'google' || /^[A-Za-z0-9_-]{3,}$/.test(x.testCode), { message: 'Copy the test code from Events Manager.', path: ['testCode'] }), req.body);
  const s = await LeadSyncSettings.findOne({ workspaceId: req.workspace!._id }).lean();
  if (!s?.confirmedAt) throw conflict('NOT_CONFIRMED', 'Save the settings with the consent confirmation first.');
  res.json(await sendTest(req.workspace!, s, v.platform, v.testCode));
});

adsHubRouter.get('/sync/events', view, async (req, res) => {
  const v = parse(z.object({ status: z.enum(LEAD_EVENT_STATUSES).optional(), platform: z.enum(SYNC_PLATFORMS).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const filter = { workspaceId, ...(v.status ? { status: v.status } : {}), ...(v.platform ? { platform: v.platform } : {}) };
  const [rows, total] = await Promise.all([LeadEvent.find(filter).sort({ createdAt: -1 }).skip((v.page - 1) * 50).limit(50).lean(), LeadEvent.countDocuments(filter)]);
  const contacts = new Map((await Contact.find({ workspaceId, _id: { $in: rows.map((r) => r.contactId) } }).select('name profileName phoneE164').lean()).map((c) => [String(c._id), c.name ?? c.profileName ?? c.phoneE164]));
  const panel = (req.workspace!.panel ?? 'general') as Panel;
  res.json({
    total,
    events: rows.map((e) => ({ id: String(e._id), platform: e.platform, step: e.step, name: eventName(e.platform, e.step, panel), contactId: String(e.contactId), contact: contacts.get(String(e.contactId)) ?? null, status: e.status, reason: e.reason, occurredAt: e.occurredAt, sentAt: e.sentAt, nextAt: e.status === 'waiting' ? e.nextAt : null, attempts: e.attempts, canRetry: !e.unclear && (e.status === 'failed' || e.status === 'skipped'), value: e.value, currency: e.currency })),
  });
});

adsHubRouter.post('/sync/events/retry', manage, async (req, res) => {
  const { id } = parse(z.object({ id: z.string().nullable().default(null) }), req.body);
  const n = await retryEvents(req.workspace!._id, id ? objectId(id, 'Event') : null);
  if (id && !n) throw conflict('NOT_FAILED', 'Only events that were not sent can be tried again.');
  res.json({ queued: n });
});

// ---- cost alerts ----

adsHubRouter.get('/guard', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [g, alerts, fb, google] = await Promise.all([AdGuard.findOne({ workspaceId }).lean(), AdAlert.find({ workspaceId }).sort({ createdAt: -1 }).limit(50).lean(), FbConnection.findOne({ workspaceId }).select('currency').lean(), GoogleAdsConnection.findOne({ workspaceId }).select('currency').lean()]);
  res.json({
    enabled: !!g?.enabled,
    autoPause: !!g?.autoPause,
    limit: g?.limit ?? null,
    days: g?.days ?? 7,
    campaigns: (g?.campaigns ?? []).map((c) => ({ key: c.key, name: c.name, limit: c.limit })),
    currency: fb?.currency ?? google?.currency ?? req.workspace!.currency,
    checkedAt: g?.checkedAt ?? null,
    error: g?.error ?? null,
    alerts: alerts.map((a) => ({ id: String(a._id), name: a.name, platform: a.platform, text: alertText(a, a.days), pause: a.pause, pauseError: a.pauseError, emailed: !!a.emailedAt, at: a.createdAt })),
  });
});

const amount = z.number({ invalid_type_error: 'Enter an amount.' }).positive('Enter an amount.').max(10_000_000);
adsHubRouter.put('/guard', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const v = parse(
    z.object({ enabled: z.boolean(), autoPause: z.boolean(), limit: amount.nullable(), days: z.number().int().min(1).max(30), campaigns: z.array(z.object({ key: z.string().regex(/^(meta|google):\d+$/), name: z.string().trim().max(300), limit: amount })).max(200).default([]) }).refine((x) => !x.enabled || x.limit || x.campaigns.length, { message: 'Enter a limit.', path: ['limit'] }),
    req.body,
  );
  const [fb, google] = await Promise.all([FbConnection.findOne({ workspaceId }).select('currency').lean(), GoogleAdsConnection.findOne({ workspaceId }).select('currency').lean()]);
  const currency = fb?.currency ?? google?.currency ?? req.workspace!.currency;
  await AdGuard.updateOne({ workspaceId }, { $set: { enabled: v.enabled, autoPause: v.enabled && v.autoPause, limit: v.limit === null ? null : toMinor(v.limit, currency), days: v.days, campaigns: v.campaigns.map((c) => ({ ...c, limit: toMinor(c.limit, c.key.startsWith('google') ? (google?.currency ?? currency) : currency) })) } }, { upsert: true });
  await audit(req, { workspaceId, action: 'fbads.cost_alerts_updated', metadata: { enabled: v.enabled, autoPause: v.autoPause, limit: v.limit, days: v.days } });
  res.status(204).end();
});

/** "Check now": shows what is over the limit; it never pauses or emails. */
adsHubRouter.post('/guard/preview', manage, async (req, res) => {
  const g = await AdGuard.findOne({ workspaceId: req.workspace!._id });
  if (!g) throw conflict('NO_LIMIT', 'Save a limit first.');
  const { over, warnings } = await overLimit(req.workspace!, g);
  res.json({ over: over.map((c) => ({ key: c.key, name: c.name, platform: c.platform, text: alertText(c, g.days) })), warnings });
});
