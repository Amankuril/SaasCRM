import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Skeleton } from './feedback';
import { Card, cn } from './ui';

export const num = (n: number) => n.toLocaleString('en-IN');
export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts from the last shown value to the new one. */
export function CountUp({ value, format = num }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(0);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value || reducedMotion()) return setShown(value);
    const whole = Number.isInteger(value) && Number.isInteger(start);
    let frame = 0;
    let t0: number | null = null;
    const tick = (t: number) => {
      t0 ??= t;
      const p = Math.min(1, (t - t0) / 600);
      const v = start + (value - start) * (1 - (1 - p) ** 3);
      setShown(p === 1 ? value : whole ? Math.round(v) : v);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // A hidden tab gets no frames: make sure the real number is there.
    const settle = setTimeout(() => setShown(value), 800);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(settle);
    };
  }, [value]);
  return <span className="tabular-nums">{format(shown)}</span>;
}

export type MetricTone = 'green' | 'sky' | 'indigo' | 'violet' | 'amber' | 'pink' | 'red';
const METRIC_TONE: Record<MetricTone, string> = {
  green: 'bg-emerald-50 text-emerald-700',
  sky: 'bg-sky-50 text-sky-600',
  indigo: 'bg-indigo-50 text-indigo-600',
  violet: 'bg-violet-50 text-violet-600',
  amber: 'bg-amber-50 text-amber-600',
  pink: 'bg-pink-50 text-pink-600',
  red: 'bg-red-50 text-red-600',
};

/** One number with its own icon and colour. With `to` it opens the page behind the number. */
export function MetricCard({ icon: Icon, tone, label, value, format, hint, to, loading, dot }: { icon: LucideIcon; tone: MetricTone; label: string; value: number | null; format?: (n: number) => string; hint?: ReactNode; to?: string; loading?: boolean; /** Coloured dot in front of the label (the four main cards). */ dot?: string }) {
  const body = (
    <Card className={cn('h-full p-3.5 sm:p-5', to && 'transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-card-lift')}>
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-slate-600 sm:gap-2 sm:text-sm">
          {dot && <span className={cn('size-2.5 shrink-0 rounded-full', dot)} aria-hidden />}
          <span className="truncate">{label}</span>
        </p>
        <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full sm:size-9', METRIC_TONE[tone])}>
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </span>
      </div>
      {loading ? <Skeleton className="mt-2 h-8 w-20" /> : <p className="mt-1 truncate text-2xl leading-8 font-semibold text-ink sm:text-[1.75rem] sm:leading-9">{value === null ? '—' : <CountUp value={value} format={format} />}</p>}
      <p className="mt-1 line-clamp-2 text-xs text-slate-500">{loading ? ' ' : hint}</p>
    </Card>
  );
  return to ? (
    <Link to={to} className="block rounded-2xl">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Frame of every chart: title, unit, date range, and what to say when there is nothing to draw. */
export function ChartCard({ title, unit, range, empty, className, action, children }: { title: string; unit?: string; range?: string; /** Shown instead of the chart. */ empty?: string | false | null; className?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className={cn('print-keep flex min-w-0 flex-col p-5', className)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-medium text-ink">{title}</h2>
          {(unit || range) && <p className="text-xs text-slate-500">{[unit, range].filter(Boolean).join(' · ')}</p>}
        </div>
        {action}
      </div>
      {empty ? <p className="flex min-h-32 flex-1 items-center justify-center text-center text-sm text-slate-500">{empty}</p> : children}
    </Card>
  );
}

export interface Slice {
  key: string;
  label: string;
  value: number;
  color: string;
}

const R = 42;
const STROKE = 15;
const CIRC = 2 * Math.PI * R;

/** Shares of a whole. The legend writes out every value, so colour is never the only key. */
export function Donut({ slices, format, centerLabel }: { slices: Slice[]; format: (n: number) => string; centerLabel: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const rows = slices.filter((s) => s.value > 0);
  const total = rows.reduce((n, s) => n + s.value, 0);
  const active = rows.find((s) => s.key === hover);
  // 2px between slices at the drawn size; a full ring has none.
  const gap = rows.length > 1 ? 1.5 : 0;
  let start = 0;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5">
      <div className="relative size-44">
        <svg viewBox="0 0 100 100" className="size-full -rotate-90" role="img" aria-label={`${centerLabel}: ${rows.map((s) => `${s.label} ${format(s.value)}`).join(', ')}`}>
          <circle cx={50} cy={50} r={R} fill="none" stroke="var(--color-slate-100)" strokeWidth={STROKE} />
          {rows.map((s) => {
            const len = (s.value / total) * CIRC;
            const at = start;
            start += len;
            return (
              <circle
                key={s.key}
                cx={50}
                cy={50}
                r={R}
                fill="none"
                stroke={s.color}
                strokeWidth={STROKE}
                strokeDasharray={`${Math.max(0.6, len - gap)} ${CIRC}`}
                strokeDashoffset={-at}
                className={cn('chart-draw transition-opacity', hover && hover !== s.key && 'opacity-40')}
                onPointerEnter={() => setHover(s.key)}
                onPointerLeave={() => setHover(null)}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-8 text-center">
          <span className="text-lg leading-6 font-semibold text-ink tabular-nums">{format(active?.value ?? total)}</span>
          <span className="text-xs text-slate-500">{active ? `${active.label}, ${Math.round((active.value / total) * 100)}%` : centerLabel}</span>
        </div>
      </div>
      <ul className="w-full space-y-1.5 text-sm">
        {rows.map((s) => (
          <li key={s.key} className="flex items-center gap-2 rounded px-1" onPointerEnter={() => setHover(s.key)} onPointerLeave={() => setHover(null)}>
            <span className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
            <span className="min-w-0 flex-1 truncate text-slate-600">{s.label}</span>
            <span className="font-medium text-ink tabular-nums">{format(s.value)}</span>
            <span className="w-10 text-right text-xs text-slate-500 tabular-nums">{Math.round((s.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ranked or ordered bars in one colour, each value written out. */
export function Bars({ rows, format = num, share }: { rows: { key: string; label: string; value: number; note?: string }[]; format?: (n: number) => string; /** Percentages of the first row (a funnel) instead of notes. */ share?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const first = rows[0]?.value ?? 0;
  return (
    <ul className="flex flex-1 flex-col justify-around gap-3">
      {rows.map((r) => (
        <li key={r.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="line-clamp-2 min-w-0 text-slate-600" title={r.label}>
              {r.label}
            </span>
            <span className="shrink-0 font-medium text-ink tabular-nums">
              {format(r.value)}
              {(share || r.note) && <span className="ml-1.5 text-xs font-normal text-slate-500">{share ? `${first ? Math.round((r.value / first) * 100) : 0}%` : r.note}</span>}
            </span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-slate-100">
            <div className="h-full rounded-full chart-grow" style={{ background: 'var(--chart-1)', width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
