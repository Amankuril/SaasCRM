import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { TrendChart } from '../../components/TrendChart';
import { Badge, Button, Card, EmptyState, LoadError, PageHeader, Select, Spinner, Tabs, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { money } from '../facebook/shared';
import { Tile, int, lastDays } from '../facebook/InsightsPage';
import { WhenConnected, googleBase } from './shared';

interface Campaign {
  id: string;
  name: string;
  status: 'ENABLED' | 'PAUSED';
  type: string;
  budget: number | null;
  impressions: number;
  clicks: number;
  spend: number;
  leads: number;
  costPerLead: number | null;
}
interface Report {
  currency: string;
  totals: { impressions: number; clicks: number; spend: number; leads: number; costPerLead: number | null };
  series: { date: string; spend: number; clicks: number; leads: number }[];
  campaigns: Campaign[];
}
type Metric = 'spend' | 'leads' | 'clicks';
const TYPES: Record<string, string> = { SEARCH: 'Search', DISPLAY: 'Display', VIDEO: 'Video', SHOPPING: 'Shopping', PERFORMANCE_MAX: 'Performance Max', DEMAND_GEN: 'Demand Gen' };

export function GoogleCampaignsPage() {
  return (
    <WhenConnected>
      <Campaigns />
    </WhenConnected>
  );
}

function Campaigns() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('ads:manage');
  const [days, setDays] = useState('30');
  const [metric, setMetric] = useState<Metric>('spend');
  const [starting, setStarting] = useState<Campaign | null>(null);
  const range = lastDays(Number(days));
  const report = useQuery({
    queryKey: ['google-campaigns', workspace.id, range.from, range.to],
    queryFn: () => api.get<Report>(`${googleBase(workspace.id)}/campaigns?from=${range.from}&to=${range.to}`),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  const status = useMutation({
    mutationFn: (v: { c: Campaign; status: 'ENABLED' | 'PAUSED' }) => api.post(`${googleBase(workspace.id)}/campaigns/${v.c.id}/status`, { status: v.status }),
    onSuccess: (_r, v) => {
      setStarting(null);
      void queryClient.invalidateQueries({ queryKey: ['google-campaigns', workspace.id] });
      toast.success(v.status === 'PAUSED' ? 'Campaign paused on Google.' : 'Campaign started on Google.');
    },
    onError: (e) => toast.error(e),
  });
  const d = report.data;
  const cur = d?.currency ?? 'INR';
  return (
    <>
      <PageHeader
        title="Google campaigns"
        description="Live from Google Ads."
        actions={
          <>
            <Select aria-label="Dates" className="w-auto" value={days} onChange={(e) => setDays(e.target.value)}>
              {['7', '14', '30', '90'].map((n) => (
                <option key={n} value={n}>
                  Last {n} days
                </option>
              ))}
            </Select>
            {manage && (
              <Link to="new" className="inline-flex min-h-9 items-center rounded-lg bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700">
                Create ad
              </Link>
            )}
          </>
        }
      />
      {report.isPending ? (
        <Spinner label="Asking Google…" />
      ) : report.error ? (
        <LoadError error={report.error} onRetry={() => void report.refetch()} what="campaigns" />
      ) : (
        <div className={cn(report.isFetching && 'opacity-70')}>
          <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Spend" value={money(d!.totals.spend, cur)} />
            <Tile label="Clicks" value={int(d!.totals.clicks)} />
            <Tile label="Leads" value={int(d!.totals.leads)} strong />
            <Tile label="Cost per lead" value={money(d!.totals.costPerLead, cur)} strong />
          </div>
          <Card className="mb-5 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-medium text-ink">By day</h2>
              <Tabs label="Chart metric" value={metric} onChange={setMetric} tabs={[{ value: 'spend', label: 'Spend' }, { value: 'leads', label: 'Leads' }, { value: 'clicks', label: 'Clicks' }]} />
            </div>
            {d!.series.every((p) => !p[metric]) ? (
              <p className="py-10 text-center text-sm text-slate-500">Nothing to show for these dates.</p>
            ) : (
              <TrendChart title={`${metric} by day`} days={d!.series.map((p) => p.date)} series={[{ key: metric, label: metric === 'spend' ? `Spend (${cur})` : metric === 'leads' ? 'Leads' : 'Clicks', color: 'var(--chart-1)', values: d!.series.map((p) => Math.round(p[metric] * 100) / 100) }]} />
            )}
          </Card>
          <Card className="overflow-hidden">
            {!d!.campaigns.length ? (
              <EmptyState icon={<Megaphone className="size-6" strokeWidth={1.5} />} title="No campaigns yet">
                Create your first search ad here.
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 text-left font-medium">Campaign</th>
                      <th className="px-4 py-2.5 text-left font-medium">Status</th>
                      {['Budget per day', 'Impressions', 'Clicks', 'Spend', 'Leads', 'Cost per lead', ''].map((h) => (
                        <th key={h} className="px-4 py-2.5 text-right font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {d!.campaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="max-w-72 px-4 py-2.5">
                          <span className="block truncate font-medium text-slate-800">{c.name}</span>
                          <span className="text-xs text-slate-500">{TYPES[c.type] ?? 'Other'}</span>
                        </td>
                        <td className="px-4 py-2.5">{c.status === 'ENABLED' ? <Badge tone="green">On</Badge> : <Badge tone="amber">Paused</Badge>}</td>
                        <td className="px-4 py-2.5 text-right">{money(c.budget, cur)}</td>
                        <td className="px-4 py-2.5 text-right">{int(c.impressions)}</td>
                        <td className="px-4 py-2.5 text-right">{int(c.clicks)}</td>
                        <td className="px-4 py-2.5 text-right">{money(c.spend, cur)}</td>
                        <td className="px-4 py-2.5 text-right font-medium">{int(c.leads)}</td>
                        <td className="px-4 py-2.5 text-right">{money(c.costPerLead, cur)}</td>
                        <td className="px-4 py-2.5 text-right">
                          {manage && (
                            <Button variant="ghost" loading={status.isPending && status.variables?.c.id === c.id} onClick={() => (c.status === 'ENABLED' ? status.mutate({ c, status: 'PAUSED' }) : setStarting(c))}>
                              {c.status === 'ENABLED' ? 'Pause' : 'Start'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <p className="mt-3 text-xs text-slate-500">Leads are the lead forms filled in on your Google ads since you connected (and the week before).</p>
        </div>
      )}
      {starting && (
        <ConfirmDialog title={`Start "${starting.name}"?`} confirmLabel="Start" loading={status.isPending} onConfirm={() => status.mutate({ c: starting, status: 'ENABLED' })} onClose={() => setStarting(null)}>
          Google starts spending{starting.budget ? ` about ${money(starting.budget, cur)} a day` : ''} from your ad account.
        </ConfirmDialog>
      )}
    </>
  );
}
