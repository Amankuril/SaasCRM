import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { Campaign } from '../campaigns/campaign.model.js';
import { Message } from '../messages/message.model.js';
import { addDays, daysBetween, localDate, zonedToUtc } from '../reminders/schedule.js';
import { MessageTemplate } from '../templates/template.model.js';
import { ProviderConnection, type ConnectionDoc } from '../whatsapp/connection.model.js';
import { credentialsOf, getConnection } from '../whatsapp/connection.service.js';
import { whatsappProvider } from '../whatsapp/provider/index.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { MetaCostDay, MetaCostSync, type MetaCostRow } from './metaCosts.model.js';
import { activeRates, bucketOf, daysBetweenInclusive, rateFor, type Grouping } from './messagePricing.service.js';

interface WorkspaceLike {
  _id: Types.ObjectId;
  timezone: string;
}

/** Meta keeps pricing analytics for one year. */
export const META_LOOKBACK_DAYS = 364;
/** Recent days can still change while receipts arrive. */
const SETTLE_DAYS = 3;
const FRESH_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;
const CHUNK_DAYS = 90;
const DAY = 86_400_000;

/**
 * Meta's day starts at midnight in the account's own timezone, which may differ from
 * the workspace's. Twelve hours after the start always falls on the day Meta means.
 */
const dayOf = (p: { start: Date }) => localDate(new Date(p.start.getTime() + DAY / 2), 'UTC');

async function fetchRange(conn: ConnectionDoc, workspaceId: Types.ObjectId, from: string, to: string): Promise<void> {
  // A day of margin on both sides covers every account timezone; the extra days are dropped.
  const start = new Date(new Date(`${from}T00:00:00Z`).getTime() - DAY);
  const end = new Date(Math.min(new Date(`${to}T00:00:00Z`).getTime() + 2 * DAY, Date.now()));
  const points = await whatsappProvider().getPricingAnalytics(credentialsOf(conn), { start, end });
  const byDay = new Map<string, MetaCostRow[]>(daysBetweenInclusive(from, to).map((d) => [d, []]));
  for (const p of points) byDay.get(dayOf(p))?.push({ phone: p.phone, country: p.country, type: p.type, category: p.category, volume: p.volume, cost: p.cost });
  const syncedAt = new Date();
  await MetaCostDay.bulkWrite(
    [...byDay].map(([day, rows]) => ({ updateOne: { filter: { workspaceId, wabaId: conn.wabaId, day }, update: { $set: { rows: rows as never, syncedAt } }, upsert: true } })),
  );
}

/** Makes sure every day in the range is stored, re-reading recent days. Errors are kept for the page to show. */
export async function syncMetaCosts(ws: WorkspaceLike, conn: ConnectionDoc, from: string, to: string, force = false): Promise<void> {
  const workspaceId = ws._id;
  const key = { workspaceId, wabaId: conn.wabaId };
  const now = Date.now();
  const today = localDate(new Date(now), ws.timezone);
  const first = addDays(today, -META_LOOKBACK_DAYS);
  if (from < first) from = first;
  if (to > today) to = today;
  if (from > to) return;

  const stored = new Map((await MetaCostDay.find({ ...key, day: { $gte: from, $lte: to } }).select('day syncedAt').lean()).map((d) => [d.day, d.syncedAt]));
  const settled = addDays(today, -SETTLE_DAYS);
  const need = daysBetweenInclusive(from, to).filter((day) => {
    const at = stored.get(day);
    return !at || (day >= settled && (force || now - at.getTime() > FRESH_MS));
  });
  if (!need.length) return;

  const state = await MetaCostSync.findOne(key).lean();
  if (!force && state?.lastError && state.lastAttemptAt && now - state.lastAttemptAt.getTime() < RETRY_MS) return;

  try {
    let currency = state?.currency ?? null;
    if (!currency) currency = await whatsappProvider().getAccountCurrency(credentialsOf(conn)).catch(() => null);
    const last = need[need.length - 1]!;
    for (let start = need[0]!; start <= last; start = addDays(start, CHUNK_DAYS)) {
      const end = addDays(start, CHUNK_DAYS - 1);
      await fetchRange(conn, workspaceId, start, end < last ? end : last);
    }
    await MetaCostSync.updateOne(key, { $set: { currency, lastAttemptAt: new Date(), lastSyncedAt: new Date(), lastError: null } }, { upsert: true });
  } catch (err) {
    logger.warn({ err, workspaceId: String(workspaceId) }, 'Reading Meta charges failed');
    await MetaCostSync.updateOne(key, { $set: { lastAttemptAt: new Date(), lastError: err instanceof Error ? err.message : 'Meta did not answer.' } }, { upsert: true });
  }
}

/** Every few hours: recent days of every connected number, so the page opens with fresh figures. */
export async function syncAllMetaCosts(): Promise<void> {
  const conns = await ProviderConnection.find({ status: 'connected' }).setOptions({ skipTenantScope: true }).select('workspaceId').lean();
  for (const c of conns) {
    const ws = await Workspace.findById(c.workspaceId).select('timezone status').lean();
    if (!ws || ws.status === 'suspended') continue;
    const conn = await getConnection(ws._id, true);
    if (!conn) continue;
    const today = localDate(new Date(), ws.timezone);
    await syncMetaCosts(ws, conn, addDays(today, -29), today).catch((err: unknown) => logger.warn({ err, workspaceId: String(ws._id) }, 'Meta charges sync failed'));
  }
}

interface Bucket {
  key: string;
  label: string;
  volume: number;
  cost: number;
}

const money = (n: number) => Math.round(n * 100) / 100;

function add(map: Map<string, Bucket>, key: string, volume: number, cost: number, label = key) {
  const b = map.get(key) ?? { key, label, volume: 0, cost: 0 };
  b.volume += volume;
  b.cost += cost;
  map.set(key, b);
}

const sorted = (map: Map<string, Bucket>) => [...map.values()].map((b) => ({ ...b, cost: money(b.cost) })).sort((a, b) => b.cost - a.cost || b.volume - a.volume);

export async function buildMetaCostReport(ws: WorkspaceLike, q: { from: string; to: string; group: Grouping }, force = false) {
  const conn = await getConnection(ws._id, true);
  const range = { from: q.from, to: q.to, group: q.group, timezone: ws.timezone };
  if (!conn) return { connected: false as const, range };
  await syncMetaCosts(ws, conn, q.from, q.to, force);

  const key = { workspaceId: ws._id, wabaId: conn.wabaId };
  const [days, state] = await Promise.all([MetaCostDay.find({ ...key, day: { $gte: q.from, $lte: q.to } }).lean(), MetaCostSync.findOne(key).lean()]);

  const totals = { cost: 0, volume: 0, paid: 0, free: 0 };
  let withoutCost = 0;
  const category = new Map<string, Bucket>();
  const country = new Map<string, Bucket>();
  const number = new Map<string, Bucket>();
  const series = new Map<string, { date: string; cost: number; volume: number; categories: Record<string, number> }>();
  for (const d of daysBetweenInclusive(q.from, q.to)) {
    const date = bucketOf(d, q.group);
    if (!series.has(date)) series.set(date, { date, cost: 0, volume: 0, categories: {} });
  }
  // Meta's average price per message, for sharing the cost out over templates and campaigns.
  const price = new Map<string, { volume: number; cost: number }>();
  const learn = (k: string, volume: number, cost: number) => {
    const p = price.get(k) ?? { volume: 0, cost: 0 };
    p.volume += volume;
    p.cost += cost;
    price.set(k, p);
  };

  for (const d of days) {
    const point = series.get(bucketOf(d.day, q.group))!;
    for (const r of d.rows) {
      const cost = r.cost ?? 0;
      const cat = r.category ?? 'unknown';
      totals.volume += r.volume;
      totals.cost += cost;
      const free = !!r.type?.startsWith('free');
      if (free) totals.free += r.volume;
      else {
        totals.paid += r.volume;
        if (r.cost == null) withoutCost += r.volume;
        else {
          learn(`${d.day}|${r.country}|${cat}`, r.volume, cost);
          learn(`${r.country}|${cat}`, r.volume, cost);
        }
      }
      point.volume += r.volume;
      point.cost += cost;
      point.categories[cat] = (point.categories[cat] ?? 0) + cost;
      add(category, cat, r.volume, cost);
      add(country, r.country ?? 'unknown', r.volume, cost);
      add(number, r.phone ?? 'unknown', r.volume, cost, r.phone ? `+${r.phone.replace(/^\+/, '')}` : 'Unknown');
    }
  }

  const currency = state?.currency ?? null;
  const shares = await shareOut(ws, q, price, currency);
  const missing = daysBetween(q.from, q.to) + 1 - days.length;
  return {
    connected: true as const,
    range,
    currency,
    /** False when Meta sends volumes but no cost (billed through a partner's credit line). */
    costAvailable: totals.paid === 0 || withoutCost < totals.paid,
    withoutCost,
    syncedAt: state?.lastSyncedAt ?? null,
    error: state?.lastError ?? null,
    missingDays: missing,
    totals: { ...totals, cost: money(totals.cost) },
    series: [...series.values()].map((p) => ({ ...p, cost: money(p.cost), categories: Object.fromEntries(Object.entries(p.categories).map(([k, v]) => [k, money(v)])) })),
    byCategory: sorted(category),
    byCountry: sorted(country),
    byNumber: sorted(number),
    ...shares,
  };
}

/**
 * Meta does not report cost per template or campaign here, so each charged message we sent
 * gets Meta's average price for its day, country and category (or, failing that, the rate card).
 */
async function shareOut(ws: WorkspaceLike, q: { from: string; to: string }, price: Map<string, { volume: number; cost: number }>, currency: string | null) {
  const rows = await Message.aggregate<{ _id: { day: string; template: Types.ObjectId | null; campaign: Types.ObjectId | null; category: string | null; market: string | null }; count: number }>([
    { $match: { workspaceId: ws._id, direction: 'outbound', createdAt: { $gte: zonedToUtc(q.from, '00:00', ws.timezone), $lt: zonedToUtc(addDays(q.to, 1), '00:00', ws.timezone) }, 'pricing.billable': true } },
    { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ws.timezone } }, template: '$templateId', campaign: '$campaignId', category: '$pricing.category', market: '$pricing.market' }, count: { $sum: 1 } } },
  ]);
  const rates = currency === 'INR' ? await activeRates() : [];
  const template = new Map<string, Bucket>();
  const campaign = new Map<string, Bucket>();
  let unpriced = 0;
  for (const { _id: k, count } of rows) {
    const p = price.get(`${k.day}|${k.market}|${k.category}`) ?? price.get(`${k.market}|${k.category}`);
    const each = p?.volume ? p.cost / p.volume : rateFor(rates, k.market, k.category, k.day);
    if (each == null) unpriced += count;
    const cost = (each ?? 0) * count;
    add(template, k.template ? String(k.template) : 'none', count, cost);
    add(campaign, k.campaign ? String(k.campaign) : 'none', count, cost);
  }
  const ids = (m: Map<string, Bucket>) => [...m.keys()].filter((id) => id !== 'none');
  const [templates, campaigns] = await Promise.all([
    MessageTemplate.find({ workspaceId: ws._id, _id: { $in: ids(template) } }).select('name language').lean(),
    Campaign.find({ workspaceId: ws._id, _id: { $in: ids(campaign) } }).select('name').lean(),
  ]);
  const templateName = new Map(templates.map((t) => [String(t._id), `${t.name} (${t.language})`]));
  const campaignName = new Map(campaigns.map((c) => [String(c._id), c.name]));
  const named = (list: Bucket[], names: Map<string, string>, none: string, gone: string) => list.map((b) => ({ ...b, label: b.key === 'none' ? none : (names.get(b.key) ?? gone) }));
  return {
    byTemplate: named(sorted(template), templateName, 'Without a template', 'Deleted template'),
    byCampaign: named(sorted(campaign), campaignName, 'Not from a campaign', 'Deleted campaign'),
    unpricedMessages: unpriced,
  };
}

export type MetaCostReport = Awaited<ReturnType<typeof buildMetaCostReport>>;
