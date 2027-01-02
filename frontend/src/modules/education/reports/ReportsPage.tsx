import { useMutation } from '@tanstack/react-query';
import { Building2, Download } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Bars, ChartCard, num } from '../../../components/charts';
import { useToast } from '../../../components/feedback';
import { TrendChart } from '../../../components/TrendChart';
import { Button, Card, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, cn } from '../../../components/ui';
import { useWorkspace } from '../../../layouts/workspaceContext';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, feeMoney } from '../../fees/shared';
import { minutesText } from '../CounsellingPage';
import { ReportsPage as CohortReport } from '../ReportsPage';
import { Columns } from '../dashboard/Columns';
import { RangePicker, useRange } from '../dashboard/range';
import { useBatches, useCourses, useEdu, useEducation } from '../shared';

/** Words of ours in the rows; names of people, courses and campaigns stay as they were typed. */
const WORDS = new Set(['Deleted course', 'Deleted student', 'Deleted template', 'Former member', 'Nobody yet', 'No course', 'Unknown']);
const OURS = ['source', 'method', 'outcome'];
const KINDS = { admission: 'Admissions', student: 'Students', finance: 'Finance', teacher: 'Teachers', communication: 'Communication', counselling: 'Counselling', marketing: 'Marketing' } as const;
type Kind = keyof typeof KINDS;
type CellType = 'text' | 'number' | 'money' | 'pct' | 'day' | 'time' | 'minutes';
interface Table {
  key: string;
  title: string;
  note?: string;
  chart?: { kind: 'bar' | 'line'; x: string; y: string[] };
  columns: { key: string; label: string; type: CellType }[];
  rows: Record<string, string | number | null>[];
}
interface Report {
  kind: Kind;
  from: string;
  to: string;
  currency: string;
  filters: ('branchId' | 'courseId' | 'batchId')[];
  tiles: { key: string; label: string; value: number | null; type: CellType }[];
  tables: Table[];
}

/** Every report a person may read, with the same filters and the same three files. */
export function InstituteReports() {
  const { can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const kinds = useEdu<{ kinds: Kind[] }>('/institute-reports');
  if (kinds.isPending) return <Spinner />;
  if (kinds.error) return <LoadError error={kinds.error} what={tr('the reports')} onRetry={() => void kinds.refetch()} />;
  const cohort = can('batches:manage');
  const tabs: (Kind | 'cohort')[] = [...kinds.data.kinds, ...(cohort ? (['cohort'] as const) : [])];
  const tab = tabs.find((t) => t === params.get('report')) ?? tabs[0];
  return (
    <>
      <PageHeader title={tr('Reports')} />
      <div className="mb-4">
        <Tabs label={tr('Reports')} value={tab ?? 'cohort'} onChange={(t) => setParams({ report: t }, { replace: true })} tabs={tabs.map((t) => ({ value: t, label: t === 'cohort' ? tr('By enquiry date') : tr(KINDS[t]) }))} />
      </div>
      {tab === 'cohort' ? (
        <>
          <p className="mb-3 text-sm text-slate-600">{tr('What became of the enquiries that came in during these days, whenever they were admitted.')}</p>
          <CohortReport />
        </>
      ) : tab ? (
        <ReportView key={tab} kind={tab} />
      ) : (
        <p className="text-sm text-slate-500">{tr('There is no report for your role.')}</p>
      )}
    </>
  );
}

function ReportView({ kind }: { kind: Kind }) {
  const { base, home, branchId: scoped, branches } = useEducation();
  const { can } = useWorkspace();
  const toast = useToast();
  const [range, setRange] = useRange();
  const [f, setF] = useState({ branchId: scoped, courseId: '', batchId: '' });
  const courses = useCourses().data?.courses ?? [];
  const batches = useBatches().data?.batches.filter((b) => !f.courseId || b.course.id === f.courseId) ?? [];
  const search = (extra: Record<string, string> = {}) => new URLSearchParams({ from: range.from, to: range.to, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...extra }).toString();
  const q = useEdu<Report>(`/institute-reports/${kind}?${search()}`);
  const file = useMutation({ mutationFn: (format: 'pdf' | 'xlsx' | 'csv') => api.download(`${base}/institute-reports/${kind}?${search({ format })}`, `${kind}-report.${format}`), onError: toast.error });
  const r = q.data;
  const show = (raw: string | number | null | undefined, type: CellType, key = ''): string => {
    const v = typeof raw === 'string' && type === 'text' && (OURS.includes(key) || WORDS.has(raw)) ? tr(raw) : raw;
    if (v === null || v === undefined || v === '') return '—';
    if (type === 'money') return feeMoney(Number(v), r!.currency);
    if (type === 'pct') return `${v}%`;
    if (type === 'day') return dayLabel(String(v));
    if (type === 'minutes') return minutesText(Number(v));
    return type === 'number' ? num(Number(v)) : String(v);
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <RangePicker value={range} onChange={setRange} />
        {r?.filters.includes('branchId') && branches.length > 1 && (
          <Select className="w-auto max-w-full" aria-label={tr('Branch')} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
            <option value="">{tr('All branches')}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        )}
        {r?.filters.includes('courseId') && (
          <Select className="w-auto max-w-full" aria-label={tr('Course')} value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value, batchId: '' })}>
            <option value="">{tr('All courses')}</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {r?.filters.includes('batchId') && (
          <Select className="w-auto max-w-full" aria-label={tr('Batch')} value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
            <option value="">{tr('All batches')}</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        )}
        <span className="flex flex-wrap gap-2 sm:ml-auto">
          {branches.length > 1 && can('batches:manage') && (
            <LinkButton to={`${home}/education/branches`}>
              <Building2 className="size-4" /> {tr('Compare branches')}
            </LinkButton>
          )}
          {(['pdf', 'xlsx', 'csv'] as const).map((x) => (
            <Button key={x} variant="secondary" disabled={!r} loading={file.isPending && file.variables === x} onClick={() => file.mutate(x)}>
              <Download className="size-4" /> {{ pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' }[x]}
            </Button>
          ))}
        </span>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error || !r ? (
        <LoadError error={q.error} what={tr('the reports')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {r.tiles.map((t) => (
              <Card key={t.key} className="p-4">
                <dt className="text-xs text-slate-500">{tr(t.label)}</dt>
                <dd className="truncate text-xl font-semibold text-ink tabular-nums">{show(t.value, t.type)}</dd>
              </Card>
            ))}
          </dl>
          {r.tables.map((t) => (
            <ReportTable key={t.key} t={t} show={show} range={range.label} />
          ))}
        </>
      )}
    </div>
  );
}

const SHORT = 12;
/** A table, with its chart above it where one helps. */
function ReportTable({ t, show, range }: { t: Table; show: (v: string | number | null | undefined, type: CellType, key?: string) => string; range: string }) {
  const [all, setAll] = useState(false);
  const column = (k: string) => t.columns.find((c) => c.key === k)!;
  const x = t.chart && column(t.chart.x);
  const rows = all ? t.rows : t.rows.slice(0, SHORT);
  const some = (k: string) => t.rows.some((r) => Number(r[k]) > 0);

  return (
    <ChartCard title={tr(t.title)} range={range} empty={!t.rows.length && tr('Nothing in this period.')}>
      <div className="space-y-5">
        {t.chart && x && t.chart.y.some(some) && (
          <div>
            {t.chart.kind === 'line' && column(t.chart.y[0]!).type === 'money' ? (
              <Columns title={tr(t.title)} firstColumn={tr(x.label)} labels={t.rows.map((r) => String(r[x.key]))} series={t.chart.y.map((k, i) => ({ label: tr(column(k).label), color: `var(--chart-${i + 1})`, values: t.rows.map((r) => Math.max(0, Number(r[k] ?? 0))) }))} format={(n) => show(n, 'money')} axis={(n) => new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n / 100)} />
            ) : t.chart.kind === 'line' ? (
              <TrendChart title={tr(t.title)} days={t.rows.map((r) => String(r[x.key]))} formatLabel={(v) => v.replace(/ \d{4}$/, '')} firstColumn={tr(x.label)} series={t.chart.y.map((k, i) => ({ key: k, label: tr(column(k).label), color: `var(--chart-${i + 1})`, values: t.rows.map((r) => Number(r[k] ?? 0)) }))} />
            ) : (
              // One measure per chart: different sizes never share an axis.
              <div className={cn('grid gap-6', t.chart.y.length > 1 && 'md:grid-cols-2')}>
                {t.chart.y.filter(some).map((k) => (
                  <div key={k}>
                    {t.chart!.y.length > 1 && <p className="mb-2 text-xs font-medium text-slate-500">{tr(column(k).label)}</p>}
                    <Bars rows={t.rows.slice(0, 10).map((r, i) => ({ key: String(i), label: show(r[x.key], x.type, x.key), value: Number(r[k] ?? 0) }))} format={(n) => show(n, column(k).type)} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="-mx-5 overflow-x-auto px-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500">
                {t.columns.map((c) => (
                  <th key={c.key} className={cn('px-2 py-2 font-medium whitespace-nowrap', c.type === 'text' || c.type === 'day' ? 'text-left' : 'text-right')}>
                    {tr(c.label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={i}>
                  {t.columns.map((c, j) => (
                    <td key={c.key} className={cn('px-2 py-2', c.type === 'text' || c.type === 'day' ? 'text-left' : 'text-right whitespace-nowrap tabular-nums', j === 0 && 'font-medium text-ink')}>
                      {show(r[c.key], c.type, c.key)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {t.rows.length > SHORT && (
          <Button variant="ghost" onClick={() => setAll(!all)}>
            {all ? tr('Show fewer') : tr('Show all {n}', { n: t.rows.length })}
          </Button>
        )}
        {t.note && <p className="text-xs text-slate-500">{tr(t.note)}</p>}
      </div>
    </ChartCard>
  );
}
