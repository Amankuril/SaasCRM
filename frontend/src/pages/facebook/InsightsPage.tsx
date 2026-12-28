import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowLeft, BarChart3 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { TrendChart } from '../../components/TrendChart';
import { Alert, Card, EmptyState, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn } from '../../components/ui';
import { api, type FbInsights, type InsightMetrics } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { money } from './shared';

type Level = 'campaign' | 'adset' | 'ad';
type ChartMetric = 'spend' | 'clicks' | 'leads' | 'impressions';

const PRESETS = [
  { value: '7', label: 'Last 7 days' },
  { value: '14', label: 'Last 14 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom range' },
];

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function lastDays(n: number) {
  const to = new Date();
  const from = new Date();
  from.setDate(to.getDate() - (n - 1));
  return { from: ymd(from), to: ymd(to) };
}

export const int = (n: number) => Math.round(n).toLocaleString('en-IN');

/** Ads Manager > Meta Ads > Results: reach, spend, clicks and cost per lead, live from Meta. */
export function InsightsPage() {
  const { workspace } = useWorkspace();
  const [preset, setPreset] = useState('30');
  const [range, setRange] = useState(() => lastDays(30));
  const [level, setLevel] = useState<Level>('campaign');
  const [metric, setMetric] = useState<ChartMetric>('spend');
  const valid = range.from <= range.to;
  const insights = useQuery({
    queryKey: ['fb-insights', workspace.id, range.from, range.to, level],
    queryFn: () => api.get<FbInsights>(`/workspaces/${workspace.id}/facebook-ads/insights?from=${range.from}&to=${range.to}&level=${level}`),
    enabled: valid,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
  const d = insights.data;
  const cur = d?.currency ?? 'INR';

  return (
    <>
      <Link to=".." relative="path" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
        <ArrowLeft className="size-4" /> Back to overview
      </Link>
      <PageHeader title="Results" description={`Live from Meta${d?.timezone ? `, in the ad account's time zone (${d.timezone})` : ''}.`} />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Select
          aria-label="Date range"
          className="w-auto"
          value={preset}
          onChange={(e) => {
            setPreset(e.target.value);
            if (e.target.value !== 'custom') setRange(lastDays(Number(e.target.value)));
          }}
        >
          {PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </Select>
        {preset === 'custom' && (
          <>
            <Input type="date" aria-label="From" className="w-auto" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} />
            <Input type="date" aria-label="To" className="w-auto" value={range.to} min={range.from} max={ymd(new Date())} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} />
          </>
        )}
        {insights.isFetching && !insights.isPending && <span className="pb-2 text-xs text-slate-500">Updating…</span>}
      </div>

      {!valid ? (
        <Alert>The start date must be before the end date.</Alert>
      ) : insights.isPending ? (
        <Spinner label="Asking Meta…" />
      ) : insights.error ? (
        <LoadError error={insights.error} onRetry={() => void insights.refetch()} what="insights" />
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile label="Reach" value={int(d!.totals.reach)} />
            <Tile label="Impressions" value={int(d!.totals.impressions)} />
            <Tile label="Spend" value={money(d!.totals.spend, cur)} />
            <Tile label="Clicks" value={int(d!.totals.clicks)} />
            <Tile label="CTR" value={`${d!.totals.ctr.toFixed(2)}%`} />
            <Tile label="CPC" value={d!.totals.cpc === null ? '—' : money(d!.totals.cpc, cur)} />
            <Tile label="Leads" value={int(d!.totals.leads)} strong />
            <Tile label="Cost per lead" value={d!.totals.costPerLead === null ? '—' : money(d!.totals.costPerLead, cur)} strong />
          </div>

          <Card className="mb-5 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium text-ink">By day</h2>
              <Tabs
                label="Chart metric"
                value={metric}
                onChange={setMetric}
                tabs={[
                  { value: 'spend', label: 'Spend' },
                  { value: 'leads', label: 'Leads' },
                  { value: 'clicks', label: 'Clicks' },
                  { value: 'impressions', label: 'Impressions' },
                ]}
              />
            </div>
            {d!.series.every((p) => p[metric] === 0) ? (
              <p className="py-10 text-center text-sm text-slate-500">Nothing to show for these dates.</p>
            ) : (
              <TrendChart
                title={`${metric[0]!.toUpperCase()}${metric.slice(1)} by day`}
                days={d!.series.map((p) => p.date)}
                series={[{ key: metric, label: metric === 'spend' ? `Spend (${cur})` : metric[0]!.toUpperCase() + metric.slice(1), color: 'var(--chart-1)', values: d!.series.map((p) => Math.round(p[metric] * 100) / 100) }]}
              />
            )}
          </Card>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <h2 className="font-medium text-ink">Breakdown</h2>
              <Tabs
                label="Breakdown level"
                value={level}
                onChange={setLevel}
                tabs={[
                  { value: 'campaign', label: 'Campaigns' },
                  { value: 'adset', label: 'Ad sets' },
                  { value: 'ad', label: 'Ads' },
                ]}
              />
            </div>
            {d!.rows.length === 0 ? (
              <EmptyState icon={<BarChart3 className="size-6" strokeWidth={1.5} />} title="No delivery in this range">
                Nothing ran on these dates. Try a longer range.
              </EmptyState>
            ) : (
              <div className={cn('overflow-x-auto', insights.isFetching && 'opacity-60')}>
                <table className="w-full min-w-[900px] text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-medium">{level === 'campaign' ? 'Campaign' : level === 'adset' ? 'Ad set' : 'Ad'}</th>
                      {['Reach', 'Impressions', 'Spend', 'Clicks', 'CTR', 'CPC', 'Leads', 'Cost per lead'].map((h) => (
                        <th key={h} className="px-4 py-2.5 text-right font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {d!.rows.map((r) => (
                      <Row key={r.id} name={r.name} sub={r.campaign} m={r} cur={cur} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

export function Tile({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold tabular-nums', strong ? 'text-brand-700' : 'text-ink')}>{value}</p>
    </Card>
  );
}

function Row({ name, sub, m, cur }: { name: string; sub: string | null; m: InsightMetrics; cur: string }) {
  return (
    <tr>
      <td className="max-w-72 px-4 py-2.5">
        <span className="block truncate font-medium text-slate-800">{name}</span>
        {sub && <span className="block truncate text-xs text-slate-500">{sub}</span>}
      </td>
      <td className="px-4 py-2.5 text-right">{int(m.reach)}</td>
      <td className="px-4 py-2.5 text-right">{int(m.impressions)}</td>
      <td className="px-4 py-2.5 text-right">{money(m.spend, cur)}</td>
      <td className="px-4 py-2.5 text-right">{int(m.clicks)}</td>
      <td className="px-4 py-2.5 text-right">{m.ctr.toFixed(2)}%</td>
      <td className="px-4 py-2.5 text-right">{m.cpc === null ? '—' : money(m.cpc, cur)}</td>
      <td className="px-4 py-2.5 text-right font-medium">{int(m.leads)}</td>
      <td className="px-4 py-2.5 text-right">{m.costPerLead === null ? '—' : money(m.costPerLead, cur)}</td>
    </tr>
  );
}
