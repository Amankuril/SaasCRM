import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, Info, ReceiptIndianRupee, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { TrendChart } from '../../components/TrendChart';
import { Alert, Button, Card, EmptyState, Field, LoadError, PageHeader, Select, Spinner, cn, errorMessage } from '../../components/ui';
import { api, type MessagePricingReport } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { DatePicker } from '../../components/DateTimePicker';
import { MetaChargesReport } from './MetaChargesReport';
import { CATEGORIES, Kpi, LABELS, MAX_DAYS, TYPES, fmtDay, inr, num, pricingLabel, shiftDay, spanDays, todayIn, type Group } from './pricingShared';

type Direction = 'all' | 'incoming' | 'outgoing';
const TABS = [
  ['charges', 'Meta charges'],
  ['activity', 'Message activity'],
] as const;

/** Insights > Message pricing: what Meta charged, and what was sent and received. */
export function MessagePricingPage() {
  const { workspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'activity' ? 'activity' : 'charges';
  return (
    <>
      <PageHeader
        title="Message pricing"
        description="What Meta charges for your WhatsApp messages. This is separate from your plan here."
        actions={
          <Link to={`/w/${workspace.id}/analytics`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900">
            <ArrowLeft className="size-4" strokeWidth={1.5} /> All reports
          </Link>
        }
      />
      <div className="mb-5 flex gap-5 border-b border-slate-200 text-sm" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setParams(key === 'charges' ? {} : { tab: key }, { replace: true })} className={cn('-mb-px border-b-2 pb-2.5 font-medium', tab === key ? 'border-brand-600 text-ink' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'charges' ? <MetaChargesReport /> : <MessageActivity />}
    </>
  );
}

/** Messages counted by this app, with an estimate from the rate card. */
function MessageActivity() {
  const { workspace } = useWorkspace();
  const today = todayIn(workspace.timezone);
  const [from, setFrom] = useState(() => shiftDay(today, -29));
  const [to, setTo] = useState(today);
  const [direction, setDirection] = useState<Direction>('all');
  const [type, setType] = useState('all');
  const [category, setCategory] = useState('all');
  const [group, setGroup] = useState<Group>('daily');
  const [exportError, setExportError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);

  const rangeError = !from || !to ? 'Pick both dates.' : from > to ? 'The start date must be on or before the end date.' : spanDays(from, to) > MAX_DAYS ? `Choose at most ${MAX_DAYS} days.` : null;
  const params = new URLSearchParams({ from, to, direction, type, category, group }).toString();
  const base = `/workspaces/${workspace.id}/reports/message-pricing`;

  const query = useQuery({
    queryKey: ['message-pricing', workspace.id, params],
    queryFn: () => api.get<MessagePricingReport>(`${base}?${params}`),
    enabled: !rangeError,
    placeholderData: keepPreviousData,
  });

  async function exportCsv() {
    setExportError(null);
    setExporting(true);
    try {
      await api.download(`${base}/export?${params}`, `message-pricing-${from}-to-${to}.csv`);
    } catch (err) {
      setExportError(err);
    } finally {
      setExporting(false);
    }
  }

  const pricingFilter = type !== 'all' || category !== 'all';

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button variant="secondary" onClick={() => void exportCsv()} loading={exporting} disabled={!!rangeError || !query.data}>
          {!exporting && <Download className="size-4" strokeWidth={1.5} />} Export CSV
        </Button>
      </div>

      {exportError != null && (
        <div className="mb-4">
          <Alert>{errorMessage(exportError)}</Alert>
        </div>
      )}

      <Card className="mb-5 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
          <Field label="From" htmlFor="mp-from">
            <DatePicker id="mp-from" value={from} max={to || today} onChange={setFrom} />
          </Field>
          <Field label="To" htmlFor="mp-to">
            <DatePicker id="mp-to" value={to} min={from} max={today} onChange={setTo} />
          </Field>
          <Field label="Direction" htmlFor="mp-direction">
            <Select id="mp-direction" value={direction} onChange={(e) => setDirection(e.target.value as Direction)}>
              <option value="all">Incoming and outgoing</option>
              <option value="incoming">Incoming</option>
              <option value="outgoing">Outgoing</option>
            </Select>
          </Field>
          <Field label="Pricing type" htmlFor="mp-type">
            <Select id="mp-type" value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Pricing category" htmlFor="mp-category">
            <Select id="mp-category" value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {rangeError ? (
          <p className="mt-2 text-xs text-red-600">{rangeError}</p>
        ) : (
          <p className="mt-2 text-xs text-slate-500">
            Dates are in {workspace.timezone}.{pricingFilter && ' Pricing filters only apply to outgoing messages, so incoming ones are hidden.'}
          </p>
        )}
      </Card>

      {rangeError ? null : query.isPending ? (
        <Spinner />
      ) : query.error ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} what="the report" />
      ) : (
        <Report data={query.data} group={group} onGroup={setGroup} onRefresh={() => void query.refetch()} refreshing={query.isFetching} />
      )}
    </>
  );
}

function Report({ data, group, onGroup, onRefresh, refreshing }: { data: MessagePricingReport; group: Group; onGroup: (g: Group) => void; onRefresh: () => void; refreshing: boolean }) {
  const t = data.totals;
  const labels = LABELS[group];
  return (
    <div className={cn('space-y-5 transition-opacity', refreshing && 'opacity-70')}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Total messages" value={num(t.total)} hint="In this range" />
        <Kpi label="Incoming" value={num(t.incoming)} hint="From customers" />
        <Kpi label="Outgoing" value={num(t.outgoing)} hint="Sent by you" />
        <Kpi label="Billable outgoing" value={num(t.billable)} hint="Charged by Meta" />
        <Kpi
          label="Estimated cost"
          value={inr(t.estCost)}
          accent
          hint={t.unpricedBillable ? `${num(t.unpricedBillable)} billable without a rate` : data.markupPct ? `Includes ${data.markupPct}% service fee` : 'Billable × Meta rate'}
          className="col-span-2 lg:col-span-1"
        />
      </div>

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-ink">Messages over time</h2>
            <p className="text-xs text-slate-500">
              {fmtDay(data.range.from)} – {fmtDay(data.range.to)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-slate-100 p-0.5 text-sm" role="group" aria-label="Group by">
              {(['daily', 'weekly', 'monthly'] as const).map((g) => (
                <button key={g} onClick={() => onGroup(g)} aria-pressed={group === g} className={cn('rounded-md px-3 py-1 font-medium capitalize', group === g ? 'bg-surface shadow-sm' : 'text-slate-500')}>
                  {g}
                </button>
              ))}
            </div>
            <button onClick={onRefresh} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Refresh">
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} strokeWidth={1.5} />
            </button>
          </div>
        </div>
        {t.total === 0 ? (
          <EmptyState icon={<ReceiptIndianRupee className="size-6" strokeWidth={1.5} />} title="No messages in this range">
            Try a wider date range or clear the filters.
          </EmptyState>
        ) : (
          <TrendChart
            title="Messages over time"
            days={data.series.map((p) => p.date)}
            formatLabel={labels.format}
            firstColumn={labels.column}
            series={[
              { key: 'incoming', label: 'Incoming', color: 'var(--chart-1)', values: data.series.map((p) => p.incoming) },
              { key: 'outgoing', label: 'Outgoing', color: 'var(--chart-2)', values: data.series.map((p) => p.outgoing) },
            ]}
          />
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-sm font-semibold text-ink">Outgoing pricing breakdown</h2>
          <p className="text-xs text-slate-500">Outgoing messages grouped by how Meta priced them.</p>
        </div>
        {data.breakdown.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">No outgoing messages in this range.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-5 py-2 font-medium">Pricing type</th>
                  <th className="px-5 py-2 font-medium">Pricing category</th>
                  <th className="px-5 py-2 text-right font-medium">Total messages</th>
                  <th className="px-5 py-2 text-right font-medium">Billable</th>
                  <th className="px-5 py-2 text-right font-medium">Est. cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.breakdown.map((b) => (
                  <tr key={`${b.type}|${b.category}`}>
                    <td className="px-5 py-2.5 text-slate-800">{pricingLabel(b.type)}</td>
                    <td className="px-5 py-2.5 text-slate-600">{pricingLabel(b.category)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums">{num(b.total)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums">{num(b.billable)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums">
                      {b.unpricedBillable ? <span title={`${num(b.unpricedBillable)} billable messages have no rate set`}>{inr(b.estCost)}*</span> : b.billable ? inr(b.estCost) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="flex items-start gap-1.5 border-t border-slate-200 px-5 py-3 text-xs text-slate-500">
          <Info className="mt-px size-3.5 shrink-0" strokeWidth={1.5} />
          <span>
            Estimate. Actual charges come from your Meta invoice. “Not available” means WhatsApp sent no pricing for the message, which is usual for free replies inside the 24-hour window.
            {t.unpricedBillable > 0 && ' * Some billable messages have no rate set yet, so their cost is not included.'}
          </span>
        </p>
      </Card>
    </div>
  );
}
