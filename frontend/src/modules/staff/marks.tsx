import { Card, EmptyState, cn } from '../../components/ui';
import { t as tr } from '../../lib/i18n';

/** Attendance of students and staff uses the same five marks. */
export const MARKS = {
  present: { label: 'Present', short: 'P', cell: 'bg-emerald-50 text-emerald-700', solid: 'bg-emerald-600' },
  late: { label: 'Late', short: 'L', cell: 'bg-amber-50 text-amber-800', solid: 'bg-amber-500' },
  half_day: { label: 'Half day', short: 'H', cell: 'bg-sky-50 text-sky-800', solid: 'bg-sky-600' },
  absent: { label: 'Absent', short: 'A', cell: 'bg-red-50 text-red-700', solid: 'bg-red-600' },
  leave: { label: 'Leave', short: 'LV', cell: 'bg-slate-100 text-slate-700', solid: 'bg-slate-500' },
} as const;
export type Mark = keyof typeof MARKS;
export const MARK_KEYS = Object.keys(MARKS) as Mark[];
export const markLabel = (m: Mark): string => tr(MARKS[m].label);

/** The month before or after, as YYYY-MM. */
export const monthOf = (day: string): string => day.slice(0, 7);
export const monthLabel = (month: string): string => new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));

export interface MonthRow {
  id: string;
  name: string;
  /** By day, YYYY-MM-DD. */
  marks: Partial<Record<string, Mark>>;
  totals: string;
}

/** A month at a glance: a letter for every marked day. */
export function MonthGrid({ days, rows, totals }: { days: string[]; rows: MonthRow[]; totals: string }) {
  if (!days.length || !rows.length)
    return (
      <Card>
        <EmptyState title={tr('Nothing was marked in this month')} />
      </Card>
    );
  return (
    <>
      <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {MARK_KEYS.map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <span className={cn('grid size-5 place-items-center rounded text-[10px] font-semibold', MARKS[k].cell)}>{MARKS[k].short}</span>
            {markLabel(k)}
          </span>
        ))}
      </p>
      <Card className="overflow-x-auto">
        <table className="text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500">
              <th className="sticky left-0 z-10 min-w-36 bg-surface px-3 py-2 text-left font-medium">{tr('Name')}</th>
              {days.map((d) => (
                <th key={d} className="w-8 px-0.5 py-2 text-center font-medium tabular-nums">
                  {Number(d.slice(8))}
                </th>
              ))}
              <th className="px-3 py-2 text-right font-medium whitespace-nowrap">{totals}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.id}>
                <th scope="row" className="sticky left-0 z-10 max-w-40 truncate bg-surface px-3 py-1.5 text-left font-medium text-ink">
                  {r.name}
                </th>
                {days.map((d) => {
                  const m = r.marks[d];
                  return (
                    <td key={d} className="px-0.5 py-1.5 text-center">
                      {m ? (
                        <span title={markLabel(m)} className={cn('mx-auto grid size-6 place-items-center rounded text-[10px] font-semibold', MARKS[m].cell)}>
                          {MARKS[m].short}
                        </span>
                      ) : (
                        <span className="text-slate-300">·</span>
                      )}
                    </td>
                  );
                })}
                <td className="px-3 py-1.5 text-right text-xs whitespace-nowrap text-slate-600 tabular-nums">{r.totals}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
