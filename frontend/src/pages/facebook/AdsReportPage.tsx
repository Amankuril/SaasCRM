import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { BadgeIndianRupee, CalendarCheck, CircleDollarSign, Copy, Download, Target, ThumbsDown, TrendingUp, UserCheck, UsersRound, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Bars, ChartCard, MetricCard, type MetricTone } from '../../components/charts';
import { formatDay } from '../../components/DateTimePicker';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, LoadError, PageHeader, Select, Spinner, Tabs, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { FbStatus, money } from './shared';
import { RangePicker, sourceLabel, stepLabel, useHubFilter, type Source, type Step } from './hubShared';

interface Results {
  leads: number;
  connected: number;
  qualified: number;
  booked: number;
  won: number;
  paid: number;
  spend: number | null;
  costPerLead: number | null;
  costPerQualified: number | null;
  costPerWon: number | null;
  revenue: number;
  returnOnSpend: number | null;
  qualifiedShare: number | null;
  junk: number;
  junkShare: number | null;
  duplicates: number;
  duplicateShare: number | null;
  responseMinutes: number | null;
}
interface Part {
  label: string;
  leads: number;
  qualified: number;
  won: number;
}
interface Report {
  panel: string;
  currency: string;
  spendCurrency: string;
  totals: Results;
  previous: Results & { from: string; to: string };
  funnel: { step: Step; count: number }[];
  sources: Part[];
  campaigns: (Results & { key: string; name: string | null; source: string; status: string | null; currency: string })[];
  ads: Part[];
  areas: Part[];
  topics: Part[];
  weekdays: Part[];
  hours: Part[];
  lostReasons: Part[];
  owners: { name: string; leads: number; answered: number; responseMinutes: number | null }[];
  warnings: string[];
}

const minutes = (n: number | null) => (n === null ? 'No answer yet' : n < 60 ? `${n} min` : n < 1440 ? `${Math.round(n / 60)} h` : `${Math.round(n / 1440)} d`);
const GROUPS: { value: 'all' | 'meta' | 'google' | 'website'; label: string }[] = [
  { value: 'all', label: 'All online' },
  { value: 'meta', label: 'Meta' },
  { value: 'google', label: 'Google' },
  { value: 'website', label: 'Website' },
];
const INSIDE: Record<string, Source[]> = { meta: ['facebook', 'instagram', 'whatsapp_ad'], google: ['google_search', 'google_youtube', 'google_form'] };

/** Green, amber or red next to the average cost per lead of this list. */
function costTone(cost: number | null, average: number | null): string | undefined {
  if (cost === null || !average) return undefined;
  return cost <= average * 1.1 ? 'text-emerald-700' : cost <= average * 1.6 ? 'text-amber-700' : 'text-red-700';
}

/** Ads Manager > All online: what became of the leads the ads and the website brought. */
export function AdsReportPage() {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const f = useHubFilter();
  const base = `/workspaces/${workspace.id}/ads-hub`;
  const valid = f.from <= f.to;
  const report = useQuery({ queryKey: ['ads-hub', workspace.id, 'report', f.query], queryFn: () => api.get<Report>(`${base}/report?${f.query}`), enabled: valid, placeholderData: keepPreviousData, staleTime: 60_000 });
  const csv = useMutation({ mutationFn: () => api.download(`${base}/report.csv?${f.query}`, `ads-${f.from}-to-${f.to}.csv`), onError: (e) => toast.error(e) });
  const r = report.data;
  const group = GROUPS.find((g) => g.value === f.source)?.value ?? (Object.entries(INSIDE).find(([, list]) => list.includes(f.source))?.[0] as 'meta' | 'google' | undefined) ?? 'all';
  const won = stepLabel('won', r?.panel);
  // Amounts arrive in the smallest unit.
  const cash = (n: number | null, cur: string) => (n === null ? '—' : money(n / 100, cur));
  const leads = (more = '') => `leads?${f.query}${more}`;

  return (
    <>
      <PageHeader
        title="Online leads"
        description="From the first click to the payment, for every ad and your website."
        actions={
          <Button variant="secondary" onClick={() => csv.mutate()} loading={csv.isPending} disabled={!r}>
            <Download className="size-4" /> Export CSV
          </Button>
        }
      />
      <Tabs label="Where leads come from" value={group} onChange={(v) => f.set({ source: v === 'all' ? null : v })} tabs={GROUPS} />
      <div className="mt-2 mb-4 flex flex-wrap items-end gap-2">
        <RangePicker from={f.from} to={f.to} onChange={(v) => f.set(v)} />
        {INSIDE[group] && (
          <Select aria-label="Source" className="w-auto" value={f.source} onChange={(e) => f.set({ source: e.target.value })}>
            <option value={group}>All of {group === 'meta' ? 'Meta' : 'Google'}</option>
            {INSIDE[group].map((s) => (
              <option key={s} value={s}>
                {sourceLabel(s)}
              </option>
            ))}
          </Select>
        )}
        {report.isFetching && r && <span className="pb-2 text-xs text-slate-500">Updating…</span>}
      </div>

      {!valid ? (
        <Alert>The start date must be before the end date.</Alert>
      ) : report.isPending ? (
        <Spinner label="Adding it up…" />
      ) : report.error ? (
        <LoadError error={report.error} onRetry={() => void report.refetch()} what="the report" />
      ) : (
        <div className={cn('space-y-4', report.isFetching && 'opacity-70')}>
          {r!.warnings.map((w) => (
            <Alert key={w} tone="info">
              {w} Costs are left out until it is back.
            </Alert>
          ))}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric icon={UsersRound} tone="sky" label="Leads" now={r!.totals.leads} before={r!.previous.leads} to={leads()} />
            <Metric icon={UserCheck} tone="indigo" label="Qualified" now={r!.totals.qualified} before={r!.previous.qualified} to={leads('&step=qualified')} />
            <Metric icon={CalendarCheck} tone="green" label={won === 'Converted' ? won : `${won}s`} now={r!.totals.won} before={r!.previous.won} to={leads('&step=won')} />
            <Metric icon={BadgeIndianRupee} tone="green" label="Revenue" now={r!.totals.revenue} before={r!.previous.revenue} format={(n) => cash(n, r!.currency)} to={leads('&step=paid')} />
            <Metric icon={CircleDollarSign} tone="amber" label="Spend" now={r!.totals.spend} before={r!.previous.spend} format={(n) => cash(n, r!.spendCurrency)} neutral />
            <Metric icon={Target} tone="violet" label="Cost per lead" now={r!.totals.costPerLead} before={r!.previous.costPerLead} format={(n) => cash(n, r!.spendCurrency)} lower />
            <Metric icon={Target} tone="violet" label="Cost per qualified lead" now={r!.totals.costPerQualified} before={r!.previous.costPerQualified} format={(n) => cash(n, r!.spendCurrency)} lower />
            <Metric icon={Target} tone="violet" label={won === 'Converted' ? 'Cost per converted lead' : `Cost per ${won.toLowerCase()}`} now={r!.totals.costPerWon} before={r!.previous.costPerWon} format={(n) => cash(n, r!.spendCurrency)} lower />
            <Metric icon={TrendingUp} tone="green" label="Return" now={r!.totals.returnOnSpend} before={r!.previous.returnOnSpend} format={(n) => `${n.toFixed(2)} x`} />
            <Metric icon={ThumbsDown} tone="red" label="Junk" now={r!.totals.junkShare} before={r!.previous.junkShare} format={(n) => `${n.toFixed(1)}%`} lower to={leads('&junk=true')} />
            <Metric icon={Copy} tone="pink" label="Came in twice" now={r!.totals.duplicateShare} before={r!.previous.duplicateShare} format={(n) => `${n.toFixed(1)}%`} lower to={leads('&duplicate=true')} />
          </div>
          <p className="text-xs text-slate-500">
            Compared with {formatDay(r!.previous.from)} to {formatDay(r!.previous.to)}. Money and results count for a person’s first lead only. Press a card to see the people behind it.
          </p>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartCard title="From lead to payment" range={f.range} empty={!r!.totals.leads && 'No online leads in these dates.'}>
              <Bars share rows={r!.funnel.map((x) => ({ key: x.step, label: stepLabel(x.step, r!.panel), value: x.count }))} />
            </ChartCard>
            <ChartCard title="Where they came from" range={f.range} empty={!r!.sources.length && 'No online leads in these dates.'}>
              <Bars rows={r!.sources.map((x) => ({ key: x.label, label: sourceLabel(x.label), value: x.leads, note: `${x.qualified} qualified` }))} />
            </ChartCard>
          </div>

          <Card className="overflow-hidden">
            <h2 className="border-b border-slate-200 px-4 py-3 font-medium text-ink">Campaigns</h2>
            {!r!.campaigns.length ? (
              <EmptyState title="Nothing in these dates">Choose a longer time, or another source.</EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-medium">Campaign</th>
                      {['Spend', 'Leads', 'Cost per lead', 'Qualified', 'Cost per qualified', won, `Cost per ${won.toLowerCase()}`, 'Revenue', 'Return', 'Junk'].map((h) => (
                        <th key={h} className="px-3 py-2.5 text-right font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {r!.campaigns.map((c) => (
                      <tr key={c.key}>
                        <td className="max-w-64 px-4 py-2.5">
                          <Link to={leads(`&campaign=${encodeURIComponent(c.key)}`)} className="block truncate font-medium text-slate-800 hover:underline">
                            {c.name ?? 'Without a campaign'}
                          </Link>
                          <span className="mt-0.5 flex items-center gap-2 text-xs text-slate-500">
                            {sourceLabel(c.source)} {c.status && <FbStatus value={c.status} />}
                          </span>
                        </td>
                        <Num>{cash(c.spend, c.currency)}</Num>
                        <Num>{c.leads}</Num>
                        <Num className={costTone(c.costPerLead, r!.totals.costPerLead)}>{cash(c.costPerLead, c.currency)}</Num>
                        <Num>{c.qualified}</Num>
                        <Num className={costTone(c.costPerQualified, r!.totals.costPerQualified)}>{cash(c.costPerQualified, c.currency)}</Num>
                        <Num>{c.won}</Num>
                        <Num className={costTone(c.costPerWon, r!.totals.costPerWon)}>{cash(c.costPerWon, c.currency)}</Num>
                        <Num>{cash(c.revenue, r!.currency)}</Num>
                        <Num>{c.returnOnSpend === null ? '—' : `${c.returnOnSpend.toFixed(2)} x`}</Num>
                        <Num>{c.junkShare === null ? '—' : `${c.junkShare}%`}</Num>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
            <Parts title="Ads" rows={r!.ads} />
            <Parts title="Areas" rows={r!.areas} empty="Your forms do not ask for a city yet." />
            {r!.panel !== 'general' && <Parts title={r!.panel === 'education' ? 'Courses' : 'Services'} rows={r!.topics} />}
            <Parts title="Why leads were lost" rows={r!.lostReasons} empty="No lost leads in these dates." plain />
            <Parts title="Day of the week" rows={['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].flatMap((d) => r!.weekdays.filter((x) => x.label === d))} />
            <Parts title="Busiest hours" rows={r!.hours.slice(0, 8).map((h) => ({ ...h, label: `${h.label}:00` }))} />
            <ChartCard title="How fast your team answers" unit="Half of the leads were answered within this time" empty={!r!.owners.length && 'No leads with a phone number.'}>
              <ul className="space-y-2.5 text-sm">
                {r!.owners.map((o) => (
                  <li key={o.name} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-slate-600">{o.name}</span>
                    <span className="shrink-0 font-medium text-ink">
                      {minutes(o.responseMinutes)} <span className="text-xs font-normal text-slate-500">{o.answered} of {o.leads} answered</span>
                    </span>
                  </li>
                ))}
              </ul>
            </ChartCard>
          </div>
        </div>
      )}
    </>
  );
}

const Num = ({ children, className }: { children: ReactNode; className?: string }) => <td className={cn('px-3 py-2.5 text-right', className)}>{children}</td>;

function Parts({ title, rows, empty = 'Nothing to show yet.', plain }: { title: string; rows: Part[]; empty?: string; plain?: boolean }) {
  return (
    <ChartCard title={title} empty={!rows.length && empty}>
      <Bars rows={rows.map((x) => ({ key: x.label, label: x.label, value: x.leads, note: plain ? undefined : `${x.qualified} qualified` }))} />
    </ChartCard>
  );
}

function Metric({ icon, tone, label, now, before, format, lower, neutral, to }: { icon: LucideIcon; tone: MetricTone; label: string; now: number | null; before: number | null; format?: (n: number) => string; /** Less is better. */ lower?: boolean; neutral?: boolean; to?: string }) {
  const change = now !== null && before ? Math.round(((now - before) / before) * 100) : null;
  const good = change !== null && (lower ? change < 0 : change > 0);
  return (
    <MetricCard
      icon={icon}
      tone={tone}
      label={label}
      value={now}
      format={format}
      to={to}
      hint={change === null ? 'Nothing to compare with' : change === 0 ? 'Same as before' : <span className={neutral ? undefined : good ? 'text-emerald-700' : 'text-red-700'}>{Math.abs(change)}% {change > 0 ? 'more' : 'less'} than before</span>}
    />
  );
}

