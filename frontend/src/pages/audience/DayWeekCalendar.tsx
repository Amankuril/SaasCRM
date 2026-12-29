import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button, cn } from '../../components/ui';
import type { Appointment } from '../../lib/api';

const HOUR = 52;
const DAY = 86_400_000;

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Weeks start on Monday. */
export const startOfWeek = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));

interface Placed {
  a: Appointment;
  top: number;
  height: number;
  lane: number;
  lanes: number;
}

/** Appointments that overlap share the width of the day. */
function place(items: Appointment[], day: Date): Placed[] {
  const from = day.getTime();
  const list = items
    .map((a) => ({ a, start: (new Date(a.startAt).getTime() - from) / 60_000, end: 0 }))
    .filter((x) => x.start >= 0 && x.start < DAY / 60_000)
    .map((x) => ({ ...x, end: x.start + Math.max(20, x.a.durationMinutes) }))
    .sort((x, y) => x.start - y.start || y.end - x.end);
  const out: Placed[] = [];
  let group: { item: (typeof list)[number]; lane: number }[] = [];
  let until = -1;
  const flush = () => {
    const lanes = Math.max(0, ...group.map((g) => g.lane)) + 1;
    for (const g of group) out.push({ a: g.item.a, top: (g.item.start / 60) * HOUR, height: ((g.item.end - g.item.start) / 60) * HOUR, lane: g.lane, lanes });
    group = [];
  };
  for (const item of list) {
    if (item.start >= until) flush();
    const taken = new Set(group.filter((g) => g.item.end > item.start).map((g) => g.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    group.push({ item, lane });
    until = Math.max(until, item.end);
  }
  flush();
  return out;
}

const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function DayWeekCalendar({ mode, date, onDate, items, tone, onOpen, onSlot }: { mode: 'day' | 'week'; date: Date; onDate: (d: Date) => void; items: Appointment[]; tone: (a: Appointment) => string; onOpen: (a: Appointment) => void; onSlot?: (d: Date) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const first = mode === 'day' ? startOfDay(date) : startOfWeek(date);
  const days = Array.from({ length: mode === 'day' ? 1 : 7 }, (_, i) => addDays(first, i));
  const step = mode === 'day' ? 1 : 7;
  const today = new Date();
  useEffect(() => {
    scroll.current?.scrollTo({ top: 8 * HOUR });
  }, [mode]);
  const title = mode === 'day' ? first.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : `${first.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${addDays(first, 6).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-card">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <Button variant="ghost" onClick={() => onDate(addDays(first, -step))} aria-label={mode === 'day' ? 'Previous day' : 'Previous week'}>
          <ChevronLeft className="size-4" />
        </Button>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <p className="font-semibold text-ink">{title}</p>
          <Button variant="secondary" onClick={() => onDate(new Date())}>
            Today
          </Button>
        </div>
        <Button variant="ghost" onClick={() => onDate(addDays(first, step))} aria-label={mode === 'day' ? 'Next day' : 'Next week'}>
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <div ref={scroll} className="max-h-[36rem] overflow-auto">
        <div className={cn(mode === 'week' && 'min-w-[760px]')}>
          <div className="sticky top-0 z-20 flex border-b border-slate-200 bg-slate-50 text-center text-xs font-medium text-slate-500">
            <span className="w-14 shrink-0" />
            {days.map((d) => (
              <span key={d.toISOString()} className={cn('flex-1 py-2', d.toDateString() === today.toDateString() && 'font-semibold text-ink')}>
                {d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}
              </span>
            ))}
          </div>
          <div className="flex">
            <div className="relative w-14 shrink-0 text-right text-[11px] text-slate-400" style={{ height: 24 * HOUR }}>
              {Array.from({ length: 23 }, (_, h) => (
                <span key={h} className="absolute right-2 -translate-y-1/2" style={{ top: (h + 1) * HOUR }}>
                  {new Date(2024, 0, 1, h + 1).toLocaleTimeString(undefined, { hour: 'numeric' })}
                </span>
              ))}
            </div>
            {days.map((d) => (
              <div key={d.toISOString()} className="relative min-w-0 flex-1 border-l border-slate-100" style={{ height: 24 * HOUR }}>
                {Array.from({ length: 24 }, (_, h) => {
                  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h);
                  return onSlot ? (
                    <button key={h} type="button" onClick={() => onSlot(at)} aria-label={`Book ${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric' })} ${clock(at)}`} className="absolute inset-x-0 border-b border-slate-100 hover:bg-slate-50" style={{ top: h * HOUR, height: HOUR }} />
                  ) : (
                    <span key={h} className="absolute inset-x-0 border-b border-slate-100" style={{ top: h * HOUR, height: HOUR }} />
                  );
                })}
                {d.toDateString() === today.toDateString() && <span className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-red-400" style={{ top: ((today.getHours() * 60 + today.getMinutes()) / 60) * HOUR }} />}
                {place(items, d).map(({ a, top, height, lane, lanes }) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onOpen(a)}
                    title={`${clock(new Date(a.startAt))} ${a.contact?.name ?? ''} · ${a.service}${a.doctor ? ` · ${a.doctor.name}` : ''}`}
                    className={cn('absolute z-[5] overflow-hidden rounded-lg px-2 py-1 text-left text-xs leading-tight shadow-key ring-1 ring-inset transition hover:z-10 hover:shadow-key-lift', tone(a), a.status === 'cancelled' && 'line-through opacity-60')}
                    style={{ top: top + 1, height: height - 2, left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)` }}
                  >
                    <span className="block truncate font-medium">
                      {clock(new Date(a.startAt))} {a.contact?.name ?? 'Deleted customer'}
                    </span>
                    <span className="block truncate">
                      {a.service}
                      {a.doctor && ` · ${a.doctor.name}`}
                    </span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
