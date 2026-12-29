import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Info, ReceiptIndianRupee, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DatePicker } from '../../components/DateTimePicker';
import { Alert, Button, Card, EmptyState, Field, LoadError, Spinner, cn, errorMessage } from '../../components/ui';
import { api, type CostBucket, type MetaCostReport } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { LABELS, MAX_DAYS, Kpi, num, pricingLabel, shiftDay, spanDays, todayIn, type Group } from './pricingShared';

type Connected = Extract<MetaCostReport, { connected: true }>;

/** Color follows the category, never its rank. */
export const CATEGORY_COLORS: [string, string][] = [
  ['marketing', 'var(--chart-1)'],
  ['utility', 'var(--chart-2)'],
  ['authentication', 'var(--chart-3)'],
  ['service', 'var(--chart-4)'],
  ['other', 'var(--chart-5)'],
];
export const colorKey = (category: string) => (CATEGORY_COLORS.some(([k]) => k === category) ? category : 'other');

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryLabel = (code: string) => {
  if (!/^[A-Z]{2}$/.test(code)) return code === 'unknown' ? 'Unknown' : code;
  return countryNames.of(code) ?? code;
};

/** What Meta says it charged for WhatsApp messages, by day, category, country, number, template and campaign. */
export function MetaChargesReport() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const today = todayIn(workspace.timezone);
  const [from, setFrom] = useState(() => shiftDay(today, -29));
  const [to, setTo] = useState(today);
  const [group, setGroup] = useState<Group>('daily');
  const rangeError = !from || !to ? 'Pick both dates.' : from > to ? 'The start date must be on or before the end date.' : spanDays(from, to) > MAX_DAYS ? `Choose at most ${MAX_DAYS} days.` : null;
  const params = new URLSearchParams({ from, to, group }).toString();
  const base = `/workspaces/${workspace.id}/reports/meta-costs`;
  const key = ['meta-costs', workspace.id, params];
  const query = useQuery({ queryKey: key, queryFn: () => api.get<MetaCostReport>(`${base}?${params}`), enabled: !rangeError, placeholderData: keepPreviousData });
  const refresh = useMutation({ mutationFn: () => api.post<MetaCostReport>(`${base}/refresh?${params}`), onSuccess: (data) => queryClient.setQueryData(key, data) });
  const exportCsv = useMutation({ mutationFn: () => api.download(`${base}/export?${params}`, `meta-charges-${from}-to-${to}.csv`) });
  const error = refresh.error ?? exportCsv.error;
  const data = query.data;

  return (
    <div className="space-y-5">
      {error != null && <Alert>{errorMessage(error)}</Alert>}
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-44">
            <Field label="From" htmlFor="mc-from">
              <DatePicker id="mc-from" value={from} max={to || today} onChange={setFrom} />
            </Field>
          </div>
          <div className="w-44">
            <Field label="To" htmlFor="mc-to">
              <DatePicker id="mc-to" value={to} min={from} max={today} onChange={setTo} />
            </Field>
          </div>
          <div className="flex rounded-lg bg-slate-200/60 p-0.5 text-sm" role="group" aria-label="Group by">
            {(['daily', 'monthly'] as const).map((g) => (
              <button key={g} type="button" onClick={() => setGroup(g)} aria-pressed={group === g} className={cn('rounded-md px-3 py-1.5 font-medium capitalize', group === g ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-500')}>
                {g}
              </button>
            ))}
          </div>
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" onClick={() => refresh.mutate()} loading={refresh.isPending} disabled={!!rangeError || !data?.connected}>
              {!refresh.isPending && <RefreshCw className="size-4" strokeWidth={1.5} />} Get latest
            </Button>
            <Button variant="secondary" onClick={() => exportCsv.mutate()} loading={exportCsv.isPending} disabled={!!rangeError || !data?.connected}>
              {!exportCsv.isPending && <Download className="size-4" strokeWidth={1.5} />} Export CSV
            </Button>
          </div>
        </div>
        {rangeError && <p className="mt-2 text-xs text-red-600">{rangeError}</p>}
      </Card>

      {rangeError ? null : query.isPending ? (
        <Spinner />
      ) : query.error ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} what="Meta charges" />
      ) : !data!.connected ? (
        <Card>
          <EmptyState icon={<ReceiptIndianRupee className="size-6" strokeWidth={1.5} />} title="Connect WhatsApp first">
            Meta charges appear here once a WhatsApp number is connected.
          </EmptyState>
        </Card>
      ) : (
        <Report data={data as Connected} fetching={query.isFetching} />
      )}
    </div>
  );
}

function Report({ data, fetching }: { data: Connected; fetching: boolean }) {
  const t = data.totals;
  const money = (n: number) => (data.currency ? n.toLocaleString('en-IN', { style: 'currency', currency: data.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }) : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const cost = (n: number) => (data.costAvailable ? money(n) : '—');
  const labels = LABELS[data.range.group];
  return (
    <div className={cn('space-y-5 transition-opacity', fetching && 'opacity-70')}>
      {data.error && <Alert>Meta did not answer the last request, so these figures may be old: {data.error}</Alert>}
      {!data.error && data.missingDays > 0 && <Alert tone="info">Figures for {num(data.missingDays)} {data.missingDays === 1 ? 'day are' : 'days are'} not loaded yet. Click &ldquo;Get latest&rdquo;.</Alert>}
      {!data.costAvailable && <Alert tone="info">Meta sends message counts but no cost for this account. This happens when a partner&apos;s credit line pays Meta. Ask that partner for the charges.</Alert>}
      {data.costAvailable && data.withoutCost > 0 && <Alert tone="info">Meta sent no cost for {num(data.withoutCost)} paid messages, so the total is lower than the real charge.</Alert>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Meta charges" value={cost(t.cost)} accent hint="Approximate" />
        <Kpi label="Messages" value={num(t.volume)} hint="Delivered, as counted by Meta" />
        <Kpi label="Paid messages" value={num(t.paid)} hint={t.paid && data.costAvailable ? `${money(t.cost / t.paid)} on average` : undefined} />
        <Kpi label="Free messages" value={num(t.free)} hint="Not charged by Meta" />
      </div>

      <Card className="p-5">
        <h2 className="mb-3 text-sm font-semibold text-ink">Charges over time</h2>
        {t.volume === 0 ? (
          <EmptyState icon={<ReceiptIndianRupee className="size-6" strokeWidth={1.5} />} title="No messages in this range">
            Try a wider date range.
          </EmptyState>
        ) : !data.costAvailable ? (
          <p className="text-sm text-slate-500">There is no cost to show for this account.</p>
        ) : (
          <CostColumns series={data.series} money={money} format={labels.format} column={labels.column} />
        )}
      </Card>

      {t.volume > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Breakdown title="By category" rows={data.byCategory.map((b) => ({ ...b, label: pricingLabel(b.key) }))} cost={cost} byCost={data.costAvailable} />
          <Breakdown title="By country" rows={data.byCountry.map((b) => ({ ...b, label: countryLabel(b.key) }))} cost={cost} byCost={data.costAvailable} />
          <Breakdown title="By number" rows={data.byNumber} cost={cost} byCost={data.costAvailable} />
          <Breakdown title="By template" note="Worked out from Meta's average price" rows={data.byTemplate} cost={cost} byCost={data.costAvailable} />
          <Breakdown title="By campaign" note="Worked out from Meta's average price" rows={data.byCampaign} cost={cost} byCost={data.costAvailable} />
        </div>
      )}

      <p className="flex items-start gap-1.5 text-xs text-slate-500">
        <Info className="mt-px size-3.5 shrink-0" strokeWidth={1.5} />
        <span>
          These figures come from Meta and are approximate. Your Meta invoice is final. They are charged by Meta to your WhatsApp account and do not include your plan here.
          {data.unpricedMessages > 0 && ` ${num(data.unpricedMessages)} messages have no known price, so their template and campaign cost is missing.`}
          {data.syncedAt && ` Last updated ${new Date(data.syncedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.`}
        </span>
      </p>
    </div>
  );
}

const H = 220;

/** Stacked columns per day or month, one colour per message category. */
export function CostColumns({ series, money, format, column }: { series: Connected['series']; money: (n: number) => string; format: (d: string) => string; column: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const rows = series.map((p) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(p.categories)) parts[colorKey(k)] = (parts[colorKey(k)] ?? 0) + v;
    return { ...p, parts };
  });
  const used = CATEGORY_COLORS.filter(([k]) => rows.some((r) => (r.parts[k] ?? 0) > 0));
  const label = (k: string) => (k === 'other' ? 'Other' : pricingLabel(k));
  const top = Math.max(...rows.map((r) => r.cost), 0);
  const step = (() => {
    const raw = (top || 1) / 4;
    const pow = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  })();
  const max = step * 4;
  const every = Math.ceil(rows.length / 8);
  const point = hover === null ? null : rows[hover];

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-4 text-xs text-slate-600">
          {used.map(([k, color]) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm" style={{ background: color }} />
              {label(k)}
            </span>
          ))}
        </div>
        <button type="button" onClick={() => setAsTable(!asTable)} className="text-xs font-medium text-brand-700 hover:underline">
          {asTable ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {asTable ? (
        <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-1.5 font-medium">{column}</th>
                {used.map(([k]) => (
                  <th key={k} className="px-3 py-1.5 text-right font-medium">
                    {label(k)}
                  </th>
                ))}
                <th className="px-3 py-1.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.date}>
                  <td className="px-3 py-1">{format(r.date)}</td>
                  {used.map(([k]) => (
                    <td key={k} className="px-3 py-1 text-right tabular-nums">
                      {money(r.parts[k] ?? 0)}
                    </td>
                  ))}
                  <td className="px-3 py-1 text-right font-medium tabular-nums">{money(r.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative flex" role="img" aria-label="Meta charges over time">
          <div className="relative mr-2 w-12 shrink-0 text-right text-[11px] text-slate-400" style={{ height: H }} aria-hidden>
            {[4, 3, 2, 1, 0].map((n) => (
              <span key={n} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - n * 25}%` }}>
                {(n * step).toLocaleString('en-IN', { maximumFractionDigits: 2 })}
              </span>
            ))}
          </div>
          <div className="relative min-w-0 flex-1" onPointerLeave={() => setHover(null)}>
            <div className="relative" style={{ height: H }}>
              {[0, 1, 2, 3, 4].map((n) => (
                <span key={n} className="absolute inset-x-0 border-t border-slate-100" style={{ top: `${n * 25}%` }} />
              ))}
              <div className="absolute inset-0 flex">
                {rows.map((r, i) => (
                  <div key={r.date} onPointerEnter={() => setHover(i)} className={cn('flex h-full min-w-0 flex-1 items-end justify-center px-px', hover === i && 'bg-slate-50')}>
                    <div className="flex w-full max-w-6 origin-bottom animate-grow-up flex-col gap-0.5 overflow-hidden rounded-t motion-reduce:animate-none" style={{ height: `${(r.cost / max) * 100}%`, animationDelay: `${Math.min(i * 12, 300)}ms` }}>
                      {used.filter(([k]) => (r.parts[k] ?? 0) > 0).map(([k, color]) => (
                        <span key={k} style={{ background: color, flexGrow: r.parts[k], flexBasis: 0 }} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-1.5 flex h-4 text-[11px] text-slate-400">
              {rows.map((r, i) => (
                <span key={r.date} className="relative min-w-0 flex-1">
                  {(rows.length - 1 - i) % every === 0 && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{format(r.date)}</span>}
                </span>
              ))}
            </div>
            {point && hover !== null && (
              <div className="pointer-events-none absolute top-1 z-10 rounded-lg border border-slate-200 bg-surface px-3 py-2 text-xs whitespace-nowrap shadow-md" style={hover > rows.length / 2 ? { right: `${((rows.length - hover) / rows.length) * 100}%` } : { left: `${((hover + 1) / rows.length) * 100}%` }}>
                <p className="mb-1 font-medium text-slate-800">{format(point.date)}</p>
                {used.map(([k, color]) => (
                  <p key={k} className="flex items-center gap-1.5 text-slate-600">
                    <span className="size-2 rounded-sm" style={{ background: color }} />
                    {label(k)}: <span className="font-medium text-slate-800 tabular-nums">{money(point.parts[k] ?? 0)}</span>
                  </p>
                ))}
                <p className="mt-1 text-slate-600">
                  Total: <span className="font-medium text-slate-800 tabular-nums">{money(point.cost)}</span> · {num(point.volume)} messages
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Ranked list with one bar per row; every value is written out. */
export function Breakdown({ title, note, rows, cost, byCost }: { title: string; note?: string; rows: CostBucket[]; cost: (n: number) => string; byCost: boolean }) {
  const [all, setAll] = useState(false);
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setGrown(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const size = (r: CostBucket) => (byCost ? r.cost : r.volume);
  const max = Math.max(...rows.map(size), 0) || 1;
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <Card className="p-5">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {note && <p className="text-xs text-slate-500">{note}</p>}
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No charged messages in this range.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {shown.map((r) => (
            <li key={r.key}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-slate-700" title={r.label}>
                  {r.label}
                </span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-medium text-slate-800">{cost(r.cost)}</span> <span className="text-xs text-slate-500">· {num(r.volume)}</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-brand-600 transition-[width] duration-500 ease-out motion-reduce:transition-none" style={{ width: grown ? `${(size(r) / max) * 100}%` : 0 }} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 6 && (
        <button type="button" onClick={() => setAll(!all)} className="mt-3 text-xs font-medium text-brand-700 hover:underline">
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </Card>
  );
}
