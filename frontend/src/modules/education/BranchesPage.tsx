import { Building2 } from 'lucide-react';
import { num } from '../../components/charts';
import { Card, EmptyState, LinkButton, LoadError, PageHeader, Spinner, cn } from '../../components/ui';
import { useScope } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { feeMoney } from '../fees/shared';
import { RangePicker, useRange } from './dashboard/range';
import { useEdu, useEducation } from './shared';

interface Row {
  id: string;
  name: string;
  active: number | null;
  batches: number;
  filled: number;
  enquiries: number | null;
  admissions: number | null;
  conversion: number | null;
  attendance: number | null;
  collected: number | null;
  refunds: number | null;
  pending: number | null;
  overdue: number | null;
}
interface Answer {
  currency: string;
  money: boolean;
  branches: Row[];
}

/** The branches side by side for the same days. The best of each line is marked. */
export function BranchesPage() {
  const { home } = useEducation();
  const { can } = useWorkspace();
  const { setBranch } = useScope();
  const [range, setRange] = useRange();
  const q = useEdu<Answer>(`/branch-compare?${new URLSearchParams({ from: range.from, to: range.to })}`);
  const money = (n: number | null) => (n === null ? '—' : feeMoney(n, q.data!.currency));
  const count = (n: number | null) => (n === null ? '—' : num(n));
  const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n)}%`);
  /** Name, value, how it is written, and whether more is better. */
  const lines: [string, (b: Row) => number | null, (n: number | null) => string, 'more' | 'less' | null][] = [
    ['Enquiries', (b) => b.enquiries, count, 'more'],
    ['Admissions', (b) => b.admissions, count, 'more'],
    ['Conversion', (b) => b.conversion, pct, 'more'],
    ['Attendance', (b) => b.attendance, pct, 'more'],
    ...((q.data?.money
      ? [
          ['Fees received', (b) => b.collected, money, 'more'],
          ['Refunds', (b) => b.refunds, money, null],
          ['Pending fees now', (b) => b.pending, money, null],
          ['Overdue fees now', (b) => b.overdue, money, 'less'],
        ]
      : []) as [string, (b: Row) => number | null, (n: number | null) => string, 'more' | 'less' | null][]),
    ['Active students now', (b) => b.active, count, null],
    ['Running batches now', (b) => b.batches, count, null],
    ['Seats taken now', (b) => b.filled, count, null],
  ];
  const best = (rows: Row[], of: (b: Row) => number | null, want: 'more' | 'less' | null): number | null => {
    const all = rows.flatMap((b) => of(b) ?? []);
    // Nothing to praise when everybody is the same.
    if (!want || all.length < 2 || new Set(all).size < 2) return null;
    return want === 'more' ? Math.max(...all) : Math.min(...all);
  };
  return (
    <>
      <PageHeader title={tr('Compare branches')} />
      <div className="mb-4">
        <RangePicker value={range} onChange={setRange} />
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the branches')} onRetry={() => void q.refetch()} />
      ) : q.data.branches.length < 2 ? (
        <Card>
          <EmptyState icon={<Building2 className="size-5" />} title={tr('There is only one branch to see')}>
            {can('workspace:update') && <LinkButton to={`${home}/settings?tab=institute`}>{tr('Add a branch')}</LinkButton>}
          </EmptyState>
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{tr('Compare branches')}</caption>
            <thead>
              <tr className="border-b border-slate-200 text-left">
                <th scope="col" className="sticky left-0 bg-surface px-4 py-3 font-medium text-slate-500">
                  {range.label}
                </th>
                {q.data.branches.map((b) => (
                  <th key={b.id} scope="col" className="px-4 py-3 text-right font-semibold whitespace-nowrap text-ink">
                    <button type="button" className="hover:underline" title={tr('Show only this branch everywhere')} onClick={() => setBranch(b.id)}>
                      {b.name}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map(([label, of, show, want]) => {
                const top = best(q.data.branches, of, want);
                return (
                  <tr key={label}>
                    <th scope="row" className="sticky left-0 bg-surface px-4 py-2.5 text-left font-normal text-slate-600">
                      {tr(label)}
                    </th>
                    {q.data.branches.map((b) => {
                      const first = top !== null && of(b) === top;
                      return (
                        <td key={b.id} className={cn('px-4 py-2.5 text-right whitespace-nowrap tabular-nums', first ? 'font-semibold text-emerald-700' : 'text-ink')}>
                          {show(of(b))}
                          {first && <span className="sr-only"> ({tr('best')})</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
