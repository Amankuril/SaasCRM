import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { AppError } from '../../lib/errors.js';
import { toMinor } from '../commerce/money.js';
import { fetchInsights } from '../fbads/fbads.insights.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { dayIn } from '../fees/fees.service.js';
import { leadsBetween } from './adsReport.js';
import type { AdTestDoc } from './leadsync.model.js';

/** Below this nothing is said about who leads. */
export const MIN_DAYS = 7;
export const MIN_LEADS = 20;
/** Results each ad should have by now if all were equally good: the usual floor for this kind of comparison. */
export const MIN_EXPECTED = 5;

export type Verdict = { state: 'not_enough'; needs: string[] } | { state: 'close' } | { state: 'leading'; adId: string };
interface Side {
  id: string;
  name: string;
  spend: number;
  leads: number;
  results: number;
}

/**
 * Who gets more results for the same money, and is that more than chance? With equal ads the
 * results split like the spend, so the best ad is compared with each other one (95% sure, and
 * stricter with three ads because there are two comparisons).
 */
export function compare(ads: Side[], days: number, what: string): Verdict {
  const needs: string[] = [];
  if (days < MIN_DAYS) needs.push(`${MIN_DAYS - days} more day(s)`);
  for (const a of ads) if (a.leads < MIN_LEADS) needs.push(`${MIN_LEADS - a.leads} more lead(s) for ${a.name}`);
  const spend = ads.reduce((n, a) => n + a.spend, 0);
  const results = ads.reduce((n, a) => n + a.results, 0);
  const least = Math.min(...ads.map((a) => a.spend));
  if (!least) needs.push('spend on every ad');
  else {
    const total = Math.ceil((MIN_EXPECTED * spend) / least);
    if (results < total) needs.push(`about ${total - results} more ${what}`);
  }
  if (needs.length) return { state: 'not_enough', needs };
  const [best, ...rest] = [...ads].sort((a, b) => b.results / b.spend - a.results / a.spend) as [Side, ...Side[]];
  const sure = rest.every((o) => {
    const n = best.results + o.results;
    const p = best.spend / (best.spend + o.spend);
    // Half a result is taken off, so small numbers do not look surer than they are.
    return (best.results - n * p - 0.5) / Math.sqrt(n * p * (1 - p)) >= (rest.length > 1 ? 2.24 : 1.96);
  });
  return sure ? { state: 'leading', adId: best.id } : { state: 'close' };
}

export async function adTestResult(workspace: WorkspaceDoc, t: AdTestDoc) {
  const today = dayIn(workspace.timezone);
  const to = t.to && t.to < today ? t.to : today;
  const days = Math.round((Date.parse(to) - Date.parse(t.from)) / 86_400_000) + (to === today ? 0 : 1);
  const conn = await FbConnection.findOne({ workspaceId: workspace._id }).select('adAccountId').lean();
  const leads = await leadsBetween(workspace, t.from, to);
  let spend: Map<string, number> | null = null;
  let currency = workspace.currency;
  let warning: string | null = null;
  try {
    if (conn?.adAccountId !== t.adAccountId) throw new AppError(409, 'OTHER_ACCOUNT', 'These ads belong to another ad account than the one connected now.');
    const r = await fetchInsights(workspace._id, t.from, to, 'ad');
    currency = r.currency;
    spend = new Map(r.rows.map((x) => [x.id, toMinor(x.spend, r.currency)]));
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    warning = `The spend is missing: ${err.message}`;
  }
  // Meta names the ad of nearly every lead. Without an id a name counts only when no other ad of the test has it.
  const idOf = (name: string | null) => {
    const same = t.ads.filter((a) => a.name === name);
    return same.length === 1 ? same[0]!.id : null;
  };
  const ads = t.ads.map((a) => {
    const mine = leads.filter((l) => l.campaignKey === `meta:${t.campaignId}` && !l.duplicate && (l.adId ?? idOf(l.ad)) === a.id);
    const money = spend ? (spend.get(a.id) ?? 0) : null;
    const qualified = mine.filter((l) => l.step >= 2 && !l.junk).length;
    const won = mine.filter((l) => l.step >= 4 && !l.junk).length;
    const per = (n: number) => (money !== null && n ? Math.round(money / n) : null);
    return { id: a.id, name: a.name, spend: money, leads: mine.length, junk: mine.filter((l) => l.junk).length, qualified, won, costPerLead: per(mine.length), costPerQualified: per(qualified), costPerWon: per(won) };
  });
  const verdict = (key: 'qualified' | 'won', what: string): Verdict => (spend ? compare(ads.map((a) => ({ id: a.id, name: a.name, spend: a.spend!, leads: a.leads, results: a[key] })), days, what) : { state: 'not_enough', needs: ['the spend from Meta'] });
  return {
    id: t.id as string,
    name: t.name,
    campaign: t.campaignName,
    from: t.from,
    to: t.to ?? null,
    days,
    currency,
    warning,
    ads,
    qualified: verdict('qualified', 'qualified leads'),
    won: verdict('won', workspace.panel === 'education' ? 'admissions' : workspace.panel === 'clinic' ? 'visits' : 'converted leads'),
  };
}
