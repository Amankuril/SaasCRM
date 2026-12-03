import type { Types } from 'mongoose';
import { graph, graphAll } from './fbads.graph.js';
import { asAppError, requireConnection } from './fbads.service.js';

export type InsightsLevel = 'campaign' | 'adset' | 'ad';

interface MetaInsight {
  impressions?: string;
  reach?: string;
  clicks?: string;
  spend?: string;
  ctr?: string;
  cpc?: string;
  actions?: { action_type: string; value: string }[];
  date_start?: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
}

export interface InsightMetrics {
  reach: number;
  impressions: number;
  spend: number;
  clicks: number;
  ctr: number; // %
  cpc: number | null;
  leads: number;
  costPerLead: number | null;
}

const FIELDS = 'impressions,reach,clicks,spend,ctr,cpc,actions';
// Meta reports leads under several action types; "lead" already includes Instant Form and pixel leads.
const LEAD_TYPES = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'];

export function leadsFrom(actions: MetaInsight['actions']): number {
  for (const t of LEAD_TYPES) {
    const a = actions?.find((x) => x.action_type === t);
    if (a) return Number(a.value) || 0;
  }
  return 0;
}

export function metrics(r: MetaInsight): InsightMetrics {
  const spend = Number(r.spend ?? 0);
  const clicks = Number(r.clicks ?? 0);
  const impressions = Number(r.impressions ?? 0);
  const leads = leadsFrom(r.actions);
  return {
    reach: Number(r.reach ?? 0),
    impressions,
    spend,
    clicks,
    ctr: r.ctr !== undefined ? Number(r.ctr) : impressions ? (clicks / impressions) * 100 : 0,
    cpc: clicks ? spend / clicks : null,
    leads,
    costPerLead: leads ? spend / leads : null,
  };
}

/**
 * Reach, impressions, spend, clicks, CTR, CPC, leads and cost per lead for a
 * date range (ad account time zone), live from Meta: totals, a daily series for
 * the chart, and one row per campaign, ad set or ad.
 */
export async function fetchInsights(workspaceId: Types.ObjectId, from: string, to: string, level: InsightsLevel) {
  const { ctx, account, conn } = await requireConnection(workspaceId);
  const time_range = { since: from, until: to };
  try {
    const [totalsRes, daily, rows] = await Promise.all([
      graph<{ data?: MetaInsight[] }>(ctx, { method: 'GET', path: `/${account}/insights`, params: { level: 'account', fields: FIELDS, time_range } }),
      graphAll<MetaInsight>(ctx, `/${account}/insights`, { level: 'account', fields: 'impressions,clicks,spend,actions', time_range, time_increment: 1 }),
      graphAll<MetaInsight>(ctx, `/${account}/insights`, { level, fields: `${FIELDS},campaign_name,${level}_id,${level}_name`, time_range }),
    ]);
    const byDay = new Map(daily.map((d) => [d.date_start!, d]));
    const series: { date: string; spend: number; clicks: number; leads: number; impressions: number }[] = [];
    for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
      const key = d.toISOString().slice(0, 10);
      const r = byDay.get(key);
      series.push({ date: key, spend: Number(r?.spend ?? 0), clicks: Number(r?.clicks ?? 0), leads: leadsFrom(r?.actions), impressions: Number(r?.impressions ?? 0) });
    }
    const idKey = `${level}_id` as const;
    const nameKey = `${level}_name` as const;
    return {
      currency: conn.currency ?? 'INR',
      timezone: conn.timezone ?? null,
      totals: metrics(totalsRes.data?.[0] ?? {}),
      series,
      rows: rows
        .map((r) => ({ id: String(r[idKey] ?? ''), name: String(r[nameKey] ?? ''), campaign: level === 'campaign' ? null : (r.campaign_name ?? null), ...metrics(r) }))
        .sort((a, b) => b.spend - a.spend),
    };
  } catch (err) {
    return asAppError(workspaceId, err, 'Could not load insights from Facebook');
  }
}
