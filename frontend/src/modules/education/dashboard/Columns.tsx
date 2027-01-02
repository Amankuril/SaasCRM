import { useState } from 'react';
import { num } from '../../../components/charts';
import { cn } from '../../../components/ui';
import { t as tr } from '../../../lib/i18n';

export interface ColumnSeries {
  label: string;
  color: string;
  values: number[];
}

/** A round number above the highest value, divisible in two whole halves. */
function top(max: number): number {
  if (max <= 2) return 2;
  const pow = 10 ** Math.floor(Math.log10(max));
  return [2, 4, 6, 8, 10, 20].map((m) => m * pow).find((v) => v >= max)!;
}

/** Columns next to each other for every month: one axis, values on hover and focus, and the same numbers as a table. */
export function Columns({ title, labels, series, format = num, axis = format, firstColumn }: { /** Heading of the first column of the table; "Month" if left out. */ firstColumn?: string; title: string; labels: string[]; series: ColumnSeries[]; format?: (n: number) => string; /** Shorter numbers for the axis. */ axis?: (n: number) => string }) {
  const [table, setTable] = useState(false);
  const max = top(Math.max(0, ...series.flatMap((s) => s.values)));
  return (
    <div className="flex flex-1 flex-col">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <div className="flex flex-wrap gap-4">
          {series.length > 1 &&
            series.map((s) => (
              <span key={s.label} className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm" style={{ background: s.color }} aria-hidden />
                {s.label}
              </span>
            ))}
        </div>
        <button type="button" onClick={() => setTable(!table)} className="font-medium text-brand-700 hover:underline">
          {table ? tr('Show chart') : tr('Show table')}
        </button>
      </div>
      {table ? (
        <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-1.5 font-medium">{firstColumn ?? tr('Month')}</th>
                {series.map((s) => (
                  <th key={s.label} className="px-3 py-1.5 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {labels.map((l, i) => (
                <tr key={l}>
                  <td className="px-3 py-1">{l}</td>
                  {series.map((s) => (
                    <td key={s.label} className="px-3 py-1 text-right tabular-nums">
                      {format(s.values[i] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative flex h-52 flex-1 gap-2" role="group" aria-label={title}>
          <div className="flex w-9 shrink-0 flex-col justify-between pb-6 text-right text-[11px] leading-none text-slate-500 tabular-nums" aria-hidden>
            {[max, max / 2, 0].map((v) => (
              <span key={v}>{axis(v)}</span>
            ))}
          </div>
          <div className="relative flex min-w-0 flex-1">
            <div className="pointer-events-none absolute inset-x-0 top-1 bottom-6 flex flex-col justify-between" aria-hidden>
              {[0, 1, 2].map((v) => (
                <span key={v} className="h-px bg-slate-100" />
              ))}
            </div>
            {labels.map((l, i) => {
              const text = `${l}: ${series.map((s) => `${series.length > 1 ? `${s.label} ` : ''}${format(s.values[i] ?? 0)}`).join(', ')}`;
              return (
                <div key={l} tabIndex={0} role="img" aria-label={text} data-tip={text} className="group relative flex min-w-0 flex-1 flex-col rounded-md hover:bg-slate-100/60">
                  <div className="flex flex-1 items-end justify-center gap-0.5 px-[12%] pt-1">
                    {series.map((s) => (
                      <span key={s.label} className="zc-grow w-full max-w-4 rounded-t-[4px]" style={{ background: s.color, height: `${((s.values[i] ?? 0) / max) * 100}%`, animationDelay: `${i * 25}ms` }} />
                    ))}
                  </div>
                  <span className={cn('h-6 truncate pt-1.5 text-center text-[11px] leading-none text-slate-500', i % 2 === labels.length % 2 && 'max-sm:invisible')}>{l.split(' ')[0]}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
