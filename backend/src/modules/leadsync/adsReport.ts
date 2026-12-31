import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { FUNNEL, campaignSpend, onlineLeads, ownerNames, type CampaignSpend, type LeadSource, type OnlineLead } from './onlineLeads.js';

export type SourceGroup = 'all' | 'meta' | 'google' | LeadSource;
const GROUPS: Record<string, LeadSource[]> = { meta: ['facebook', 'instagram', 'whatsapp_ad'], google: ['google_search', 'google_youtube', 'google_form'] };
export const inSource = (l: Pick<OnlineLead, 'source'>, s: SourceGroup): boolean => s === 'all' || (GROUPS[s] ?? [s]).includes(l.source);

/** The first moment of a calendar day in a time zone. */
export function dayStart(day: string, timezone: string): Date {
  const guess = Date.parse(`${day}T00:00:00Z`);
  const offset = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - at;
  };
  return new Date(guess - offset(guess - offset(guess)));
}
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
export const leadsBetween = (w: WorkspaceDoc, from: string, to: string) => onlineLeads(w, dayStart(from, w.timezone), dayStart(addDays(to, 1), w.timezone));

const share = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);
const per = (money: number | null, n: number) => (money !== null && n ? Math.round(money / n) : null);
const median = (list: number[]) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)]! : null);

function results(leads: OnlineLead[], spend: number | null, sameMoney = true) {
  const at = (step: number) => leads.filter((l) => l.step >= step).length;
  const [qualified, booked, won, paid] = [at(2), at(3), at(4), at(5)];
  const revenue = leads.reduce((n, l) => n + l.revenue, 0);
  return {
    leads: leads.length,
    connected: at(1),
    qualified,
    booked,
    won,
    paid,
    spend,
    costPerLead: per(spend, leads.length),
    costPerQualified: per(spend, qualified),
    costPerWon: per(spend, won),
    revenue,
    /** 2.5 = 2.50 back for every 1 spent. */
    returnOnSpend: spend && sameMoney ? Math.round((revenue / spend) * 100) / 100 : null,
    qualifiedShare: share(qualified, leads.length),
    junk: leads.filter((l) => l.junk).length,
    junkShare: share(leads.filter((l) => l.junk).length, leads.length),
    duplicates: leads.filter((l) => l.duplicate).length,
    duplicateShare: share(leads.filter((l) => l.duplicate).length, leads.length),
    responseMinutes: median(leads.map((l) => l.responseMinutes).filter((n): n is number => n !== null)),
  };
}

const spendIn = (rows: CampaignSpend[], source: SourceGroup): CampaignSpend[] => (source === 'all' ? rows : source === 'website' ? [] : rows.filter((r) => (source === 'meta' || source === 'google' ? r.platform === source : false)));

/** Spend that belongs to these leads. Null when it cannot be known: another currency, or a split Meta does not give us. */
function totalSpend(rows: CampaignSpend[], source: SourceGroup, missing: boolean): { spend: number | null; currency: string | null } {
  const mine = spendIn(rows, source);
  const currencies = [...new Set(mine.map((r) => r.currency))];
  if (missing || !mine.length || currencies.length > 1) return { spend: null, currency: null };
  return { spend: mine.reduce((n, r) => n + r.spend, 0), currency: currencies[0]! };
}

function breakdown(leads: OnlineLead[], key: (l: OnlineLead) => string | null, limit = 12) {
  const m = new Map<string, OnlineLead[]>();
  for (const l of leads) {
    const k = key(l);
    if (k) m.set(k, [...(m.get(k) ?? []), l]);
  }
  return [...m].map(([label, list]) => ({ label, leads: list.length, qualified: list.filter((l) => l.step >= 2).length, won: list.filter((l) => l.step >= 4).length })).sort((a, b) => b.leads - a.leads).slice(0, limit);
}

export interface ReportInput {
  from: string;
  to: string;
  source: SourceGroup;
}

export async function adsReport(workspace: WorkspaceDoc, v: ReportInput) {
  const length = Math.round((Date.parse(v.to) - Date.parse(v.from)) / 86_400_000) + 1;
  const before = { from: addDays(v.from, -length), to: addDays(v.from, -1) };
  const [everything, earlier, spend, spendBefore] = await Promise.all([leadsBetween(workspace, v.from, v.to), leadsBetween(workspace, before.from, before.to), campaignSpend(workspace._id, v.from, v.to), campaignSpend(workspace._id, before.from, before.to)]);
  const leads = everything.filter((l) => inSource(l, v.source));
  const total = totalSpend(spend.rows, v.source, spend.warnings.length > 0);
  const totalBefore = totalSpend(spendBefore.rows, v.source, spendBefore.warnings.length > 0);
  const zone = workspace.timezone;
  const part = (l: OnlineLead, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, ...o }).format(l.at);
  const names = await ownerNames(leads);

  // One line per campaign: what the platform charged next to what became of the leads.
  const spendOf = new Map(spend.rows.map((r) => [r.key, r]));
  const byCampaign = new Map<string, OnlineLead[]>();
  for (const l of leads) {
    const k = l.campaignKey ?? `other:${l.source}:${l.campaign ?? ''}`;
    byCampaign.set(k, [...(byCampaign.get(k) ?? []), l]);
  }
  for (const r of spendIn(spend.rows, v.source)) if (r.spend && !byCampaign.has(r.key)) byCampaign.set(r.key, []);
  const campaigns = [...byCampaign]
    .map(([key, list]) => {
      const s = spendOf.get(key);
      return { key, name: s?.name ?? list[0]?.campaign ?? null, source: s ? s.platform : list[0]!.source, status: s?.status ?? null, currency: s?.currency ?? workspace.currency, ...results(list, s?.spend ?? null, !s || s.currency === workspace.currency) };
    })
    .sort((a, b) => (b.spend ?? 0) - (a.spend ?? 0) || b.leads - a.leads);

  const owners = new Map<string, OnlineLead[]>();
  for (const l of leads) if (l.contactId) owners.set(l.ownerId ?? '', [...(owners.get(l.ownerId ?? '') ?? []), l]);
  const same = total.currency === null || total.currency === workspace.currency;
  return {
    panel: (workspace.panel ?? 'general') as Panel,
    currency: workspace.currency,
    spendCurrency: total.currency ?? workspace.currency,
    totals: results(leads, total.spend, same),
    previous: { ...before, ...results(earlier.filter((l) => inSource(l, v.source)), totalBefore.spend, totalBefore.currency === null || totalBefore.currency === workspace.currency) },
    funnel: FUNNEL.map((step, i) => ({ step, count: leads.filter((l) => l.step >= i).length })),
    sources: breakdown(everything, (l) => l.source),
    campaigns,
    ads: breakdown(leads, (l) => l.ad),
    areas: breakdown(leads, (l) => l.area),
    topics: breakdown(leads, (l) => l.topic),
    weekdays: breakdown(leads, (l) => part(l, { weekday: 'short' }), 7),
    hours: breakdown(leads, (l) => part(l, { hour: '2-digit', hourCycle: 'h23' }), 24),
    lostReasons: breakdown(leads, (l) => l.lostReason),
    owners: [...owners].map(([id, list]) => ({ name: id ? (names.get(id) ?? 'Former member') : 'Nobody', leads: list.length, answered: list.filter((l) => l.responseMinutes !== null).length, responseMinutes: median(list.map((l) => l.responseMinutes).filter((n): n is number => n !== null)) })).sort((a, b) => b.leads - a.leads),
    warnings: spend.warnings,
  };
}
export type AdsReport = Awaited<ReturnType<typeof adsReport>>;

export interface LeadFilter {
  step?: number;
  campaign?: string;
  junk?: boolean;
  duplicate?: boolean;
}
export async function filteredLeads(workspace: WorkspaceDoc, v: ReportInput, f: LeadFilter): Promise<OnlineLead[]> {
  return (await leadsBetween(workspace, v.from, v.to))
    .filter((l) => inSource(l, v.source) && l.step >= (f.step ?? 0) && (!f.campaign || (l.campaignKey ?? `other:${l.source}:${l.campaign ?? ''}`) === f.campaign) && (!f.junk || l.junk) && (!f.duplicate || l.duplicate))
    .reverse();
}
