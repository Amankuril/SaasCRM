import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Bars, ChartCard, Donut, type Slice } from '../../components/charts';
import { Alert, LoadError, Spinner, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type CostBucket, type MetaCostReport } from '../../lib/api';
import { CATEGORY_COLORS, CostColumns, colorKey } from './MetaChargesReport';
import { LABELS, fmtDay, pricingLabel, shiftDay, todayIn } from './pricingShared';

/** Money in the currency Meta bills in. */
export const moneyIn = (currency: string | null | undefined) => (n: number) =>
  n.toLocaleString('en-IN', { ...(currency ? { style: 'currency' as const, currency } : {}), minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Slices in the fixed category order, so a colour always means the same category. */
export function categorySlices(rows: CostBucket[]): Slice[] {
  return CATEGORY_COLORS.map(([key, color]) => ({ key, color, label: key === 'other' ? 'Other' : pricingLabel(key), value: rows.filter((r) => colorKey(r.key) === key).reduce((n, r) => n + r.cost, 0) }));
}

export const rangeText = (from: string, to: string) => (from === to ? fmtDay(from) : `${fmtDay(from)} to ${fmtDay(to)}`);

/** Daily Meta spend and where it went, for the WhatsApp page. Same numbers as Message pricing. */
export function SpendSection() {
  const { workspace } = useWorkspace();
  const [days, setDays] = useState(7);
  const to = todayIn(workspace.timezone);
  const from = shiftDay(to, 1 - days);
  const query = useQuery({
    queryKey: ['meta-costs', workspace.id, from, to, 'daily'],
    queryFn: () => api.get<MetaCostReport>(`/workspaces/${workspace.id}/reports/meta-costs?from=${from}&to=${to}&group=daily`),
  });
  const d = query.data;
  const range = rangeText(from, to);
  return (
    <section aria-label="Spend">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-ink">Daily spend and where it went</h2>
        <div className="flex items-center gap-3">
          <Link to={`/w/${workspace.id}/reports/message-pricing`} className="text-sm font-medium text-brand-700 hover:underline">
            Full report
          </Link>
          <div className="flex rounded-lg bg-slate-200/60 p-0.5 text-sm" role="group" aria-label="Spend period">
            {[7, 30].map((n) => (
              <button key={n} type="button" onClick={() => setDays(n)} aria-pressed={days === n} className={cn('rounded-md px-3 py-1 font-medium', days === n ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-500')}>
                {n} days
              </button>
            ))}
          </div>
        </div>
      </div>
      {query.isPending ? (
        <Spinner />
      ) : query.error ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} what="the spend" />
      ) : !d?.connected ? null : (
        <div className="space-y-4">
          {d.error && <Alert>Meta did not answer the last request, so these figures may be old: {d.error}</Alert>}
          {!d.costAvailable ? (
            <Alert tone="info">Meta sends message counts but no cost for this account, so there is no spend to show.</Alert>
          ) : (
            <Spend data={d} range={range} />
          )}
        </div>
      )}
    </section>
  );
}

function Spend({ data: d, range }: { data: Extract<MetaCostReport, { connected: true }>; range: string }) {
  const money = moneyIn(d.currency);
  const unit = `Charged by Meta${d.currency ? `, in ${d.currency}` : ''}`;
  const none = d.totals.cost > 0 ? null : 'Meta charged nothing in this period.';
  const top = (rows: CostBucket[]) => rows.filter((r) => r.cost > 0).slice(0, 6).map((r) => ({ key: r.key, label: r.label, value: r.cost, note: `${r.volume.toLocaleString('en-IN')} msgs` }));
  const [templates, campaigns] = [top(d.byTemplate), top(d.byCampaign)];
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <ChartCard title="Spend per day" unit={unit} range={range} empty={none} className="lg:col-span-2">
        <CostColumns series={d.series} money={money} format={LABELS.daily.format} column="Day" />
      </ChartCard>
      <ChartCard title="By category" unit={unit} range={range} empty={none}>
        <Donut slices={categorySlices(d.byCategory)} format={money} centerLabel="Total" />
      </ChartCard>
      <div className="grid gap-4 lg:col-span-3 lg:grid-cols-2">
        <ChartCard title="By template" unit={`${unit}, estimated per template`} range={range} empty={templates.length ? null : 'No charged template messages in this period.'}>
          <Bars rows={templates} format={money} />
        </ChartCard>
        <ChartCard title="By campaign" unit={`${unit}, estimated per campaign`} range={range} empty={campaigns.length ? null : 'No charged campaign messages in this period.'}>
          <Bars rows={campaigns} format={money} />
        </ChartCard>
      </div>
    </div>
  );
}
