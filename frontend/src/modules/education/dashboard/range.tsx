import { CalendarDays } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, Field, Input, cn } from '../../../components/ui';
import { useSaved, useScope } from '../../../layouts/institute/scope';
import { useEscape } from '../../../layouts/parts';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, todayIn } from '../../fees/shared';
import { useEducation } from '../shared';

const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: 'month', label: 'This month' },
] as const;

export const shiftDay = (day: string, by: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export interface Range {
  from: string;
  to: string;
  /** A preset, 'year', or 'custom'. */
  key: string;
  /** "Today", "Last 7 days", "1 Dec 2026 – 7 Dec 2026". */
  label: string;
}

/** The days a saved or linked choice means now. Days to come are never part of it. */
function resolve(choice: string, today: string, year: { name: string; start: string; end: string } | null): Range {
  const preset = (key: string, from: string, to: string): Range => ({ key, from, to, label: tr(PRESETS.find((p) => p.key === key)!.label) });
  if (choice === 'yesterday') return preset(choice, shiftDay(today, -1), shiftDay(today, -1));
  if (choice === '7d') return preset(choice, shiftDay(today, -6), today);
  if (choice === '30d') return preset(choice, shiftDay(today, -29), today);
  if (choice === 'month') return preset(choice, `${today.slice(0, 8)}01`, today);
  if (choice === 'year' && year && year.start <= today) return { key: 'year', from: year.start, to: year.end < today ? year.end : today, label: year.name };
  const [from = '', to = ''] = choice.split('_');
  if (isDay(from) && isDay(to) && from <= to && to <= today) return { key: 'custom', from, to, label: from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}` };
  return preset('today', today, today);
}

/** The chosen days: from the address, else the last choice in this browser, else today. */
export function useRange(): [Range, (choice: string) => void] {
  const { tz, workspace } = useEducation();
  const { year } = useScope();
  const [params, setParams] = useSearchParams();
  const [saved, save] = useSaved(`zc.range.${workspace.id}`);
  const linked = params.get('range');
  useEffect(() => {
    if (linked && linked !== saved) save(linked);
  });
  return [
    resolve(linked ?? saved, todayIn(tz), year),
    (choice) => {
      save(choice);
      if (linked) setParams((p) => (p.delete('range'), p), { replace: true });
    },
  ];
}

const pill = (on: boolean) => cn('inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-surface text-slate-700 hover:border-brand-500');

export function RangePicker({ value, onChange }: { value: Range; onChange: (choice: string) => void }) {
  const { tz } = useEducation();
  const today = todayIn(tz);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const button = useRef<HTMLButtonElement>(null);
  useEscape(open, () => (setOpen(false), button.current?.focus()));
  const own = value.key === 'custom' || value.key === 'year';
  const last = to || from;
  const problem = !from ? '' : from > today || last > today ? tr('Choose days up to today.') : last < from ? tr('The first day must be before the last day.') : Date.parse(last) - Date.parse(from) > 366 * 86_400_000 ? tr('Choose at most one year.') : '';
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="no-scrollbar -my-1 flex min-w-0 gap-2 overflow-x-auto py-1" role="group" aria-label={tr('Period')}>
        {PRESETS.map((p) => (
          <button key={p.key} type="button" aria-pressed={value.key === p.key} onClick={() => onChange(p.key)} className={pill(value.key === p.key)}>
            {tr(p.label)}
          </button>
        ))}
      </div>
      <div className="relative shrink-0">
        <button ref={button} type="button" aria-expanded={open} aria-haspopup="dialog" aria-label={own ? value.label : tr('Choose dates')} onClick={() => (setFrom(value.from), setTo(value.to), setOpen(!open))} className={pill(own)}>
          <CalendarDays className="size-4" /> <span className={cn(!own && 'hidden sm:inline')}>{own ? value.label : tr('Date or range')}</span>
        </button>
        {open && (
          <>
            <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
            <form
              role="dialog"
              aria-label={tr('Choose dates')}
              className="sheet-in absolute right-0 z-30 mt-2 w-72 space-y-3 rounded-xl border border-slate-200 bg-surface p-4 shadow-xl"
              onSubmit={(e) => {
                e.preventDefault();
                if (!from || problem) return;
                onChange(`${from}_${last}`);
                setOpen(false);
              }}
            >
              <Field label={tr('From')} htmlFor="rg-from">
                <Input id="rg-from" type="date" required autoFocus max={today} value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label={tr('To')} htmlFor="rg-to" hint={tr('The same day for a single date.')} error={problem || undefined}>
                <Input id="rg-to" type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} />
              </Field>
              <Button type="submit" className="w-full" disabled={!from || !!problem}>
                {tr('Show')}
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
