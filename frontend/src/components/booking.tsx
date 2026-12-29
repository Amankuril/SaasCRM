import { Bell, CalendarDays, Check, Clock } from 'lucide-react';
import type { ReactNode } from 'react';
import { Skeleton } from './feedback';
import { Input, cn } from './ui';

/** Pieces shared by the staff booking dialog and the public booking page, so both read the same way. */

export function Steps({ steps, at, onGo }: { steps: string[]; at: number; /** Going back to a finished step. */ onGo: (i: number) => void }) {
  return (
    <ol className="@container flex items-center gap-1" aria-label="Booking steps">
      {steps.map((label, i) => {
        const done = i < at;
        const now = i === at;
        return (
          <li key={label} className={cn('flex min-w-0 items-center gap-1', i > 0 && 'flex-1')}>
            {i > 0 && <span className={cn('h-0.5 min-w-2 flex-1 rounded-full transition-colors', done || now ? 'bg-brand-600' : 'bg-slate-200')} aria-hidden />}
            <button
              type="button"
              disabled={!done}
              onClick={() => onGo(i)}
              aria-current={now ? 'step' : undefined}
              title={done ? `Back to ${label.toLowerCase()}` : undefined}
              className={cn('flex shrink-0 items-center gap-1.5 rounded-full text-xs font-medium', now ? 'text-ink' : done ? 'text-slate-600 hover:text-ink' : 'text-slate-500')}
            >
              <span className={cn('flex size-7 items-center justify-center rounded-full text-xs font-semibold transition-colors', now ? 'bg-brand-600 text-white shadow-key' : done ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600')}>{done ? <Check className="size-3.5" aria-hidden /> : i + 1}</span>
              <span className={now ? 'inline' : 'hidden @xl:inline'}>{label}</span>
              {done && <span className="sr-only">done</span>}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** One thing to pick. Selected: black border, tick and light fill, never colour alone. */
export function Choice({ on, onClick, title, hint, aside }: { on: boolean; onClick: () => void; title: ReactNode; hint?: ReactNode; aside?: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cn('flex w-full items-center gap-3 rounded-xl border bg-surface px-3.5 py-3 text-left transition', on ? 'border-brand-600 shadow-key ring-1 ring-brand-600' : 'border-slate-200 hover:-translate-y-px hover:border-slate-400 hover:shadow-key')}
    >
      <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full border', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-400')} aria-hidden>
        {on && <Check className="size-3" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-ink">{title}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
      {aside && <span className="shrink-0 text-sm font-medium text-slate-700">{aside}</span>}
    </button>
  );
}

/** YYYY-MM-DD of a moment in a timezone. */
export const dayIn = (tz: string, at = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(at));
const DAY = 86_400_000;
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const shortDay = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { ...o, timeZone: 'UTC' }).format(noon(day));

/** Today, Tomorrow, the next days, or any date. */
export function DayPicker({ tz, value, onChange, max }: { tz: string; value: string; onChange: (day: string) => void; /** Days ahead that can be booked. */ max: number }) {
  const today = dayIn(tz);
  const days = Array.from({ length: Math.min(7, max + 1) }, (_, i) => new Date(noon(today).getTime() + i * DAY).toISOString().slice(0, 10));
  const last = new Date(noon(today).getTime() + max * DAY).toISOString().slice(0, 10);
  const other = !!value && !days.includes(value);
  const chip = (on: boolean) => cn('shrink-0 rounded-xl border px-3 py-2 text-center text-sm transition', on ? 'border-brand-600 bg-brand-600 font-medium text-white shadow-key' : 'border-slate-200 bg-surface text-slate-700 hover:border-slate-400');
  return (
    <div className="space-y-2.5">
      <div className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label="Preferred date">
        {days.map((day, i) => (
          <button key={day} type="button" aria-pressed={day === value} onClick={() => onChange(day)} className={chip(day === value)}>
            <span className={cn('block text-xs', day === value ? 'opacity-80' : 'text-slate-500')}>{i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : shortDay(day, { weekday: 'short' })}</span>
            {shortDay(day, { day: 'numeric', month: 'short' })}
          </button>
        ))}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <CalendarDays className="size-4" aria-hidden /> Pick another date
        <Input type="date" aria-label="Pick a date" min={today} max={last} value={other ? value : ''} onChange={(e) => e.target.value && onChange(e.target.value)} className={cn('w-40', other && 'border-brand-600 ring-1 ring-brand-600')} />
      </label>
    </div>
  );
}

export interface FreeSlot {
  startAt: string;
}
const hourIn = (iso: string, tz: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
export const clockIn = (iso: string, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
export const whenIn = (iso: string, tz: string) => new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

/** Free times only, by part of the day. */
export function TimePicker({ slots, tz, value, onChange, loading }: { slots: FreeSlot[] | undefined; tz: string; value: string; onChange: (startAt: string) => void; loading: boolean }) {
  if (loading || !slots) {
    return (
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-busy>
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-10 rounded-xl" />
        ))}
      </div>
    );
  }
  if (!slots.length) return <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-600">No free time on this day. Please try another date.</p>;
  const parts = [
    { name: 'Morning', list: slots.filter((s) => hourIn(s.startAt, tz) < 12) },
    { name: 'Afternoon', list: slots.filter((s) => hourIn(s.startAt, tz) >= 12 && hourIn(s.startAt, tz) < 17) },
    { name: 'Evening', list: slots.filter((s) => hourIn(s.startAt, tz) >= 17) },
  ].filter((p) => p.list.length);
  return (
    <div className="space-y-3">
      {parts.map((p) => (
        <div key={p.name}>
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-500">
            <Clock className="size-3.5" aria-hidden /> {p.name}
          </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {p.list.map((s) => (
              <button
                key={s.startAt}
                type="button"
                aria-pressed={value === s.startAt}
                onClick={() => onChange(s.startAt)}
                className={cn('rounded-xl border py-2 text-sm whitespace-nowrap transition', value === s.startAt ? 'border-brand-600 bg-brand-600 font-medium text-white shadow-key' : 'border-slate-200 bg-surface text-slate-700 hover:-translate-y-px hover:border-slate-400 hover:shadow-key')}
              >
                {clockIn(s.startAt, tz)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** "1 day", "2 hours", "45 minutes". */
export function leadLabel(minutes: number): string {
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`;
  if (minutes >= 1440 && minutes % 1440 === 0) return unit(minutes / 1440, 'day');
  if (minutes >= 60 && minutes % 60 === 0) return unit(minutes / 60, 'hour');
  return unit(minutes, 'minute');
}

export interface ReminderOption {
  key: string;
  minutes: number;
}

/** Reminders, each with its own tick. */
export function ReminderPicker({ options, value, onChange, extra }: { options: ReminderOption[]; value: string[]; onChange: (keys: string[]) => void; extra?: (o: ReminderOption) => ReactNode }) {
  return (
    <div className="space-y-2">
      {options.map((o) => {
        const on = value.includes(o.key);
        return (
          <div key={o.key} className={cn('rounded-xl border bg-surface transition', on ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200')}>
            <label className="flex cursor-pointer items-center gap-3 px-3.5 py-3">
              <input type="checkbox" className="size-4" checked={on} onChange={() => onChange(on ? value.filter((k) => k !== o.key) : [...value, o.key])} />
              <Bell className="size-4 text-slate-500" aria-hidden />
              <span className="flex-1 text-sm font-medium text-ink">{leadLabel(o.minutes)} before</span>
              <span className={cn('text-xs font-semibold', on ? 'text-emerald-600' : 'text-slate-500')}>{on ? 'ON' : 'OFF'}</span>
            </label>
            {on && extra && <div className="border-t border-slate-100 px-3.5 py-2.5">{extra(o)}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** What is about to be booked, line by line. */
export function Summary({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-surface">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-4 px-4 py-2.5 text-sm">
          <dt className="w-24 shrink-0 text-slate-500">{k}</dt>
          <dd className="min-w-0 flex-1 font-medium break-words text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
