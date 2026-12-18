import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from './ui';

/**
 * Date (calendar pop-up) + time (hour, minute, AM/PM) picker.
 * Values are wall-clock strings in the workspace time zone: "YYYY-MM-DD" and "HH:mm" (24h).
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Today's date ("YYYY-MM-DD") and time ("HH:mm") in a time zone. */
export function nowInZone(timeZone: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Short zone name for labels, e.g. "IST" (falls back to the IANA name). */
export function zoneAbbr(timeZone: string): string {
  try {
    const name = new Intl.DateTimeFormat('en-IN', { timeZone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
    if (timeZone === 'Asia/Kolkata' || timeZone === 'Asia/Calcutta') return 'IST';
    return name ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** "20 Dec 2026" from "2026-12-20". */
export function formatDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return '';
  return `${d} ${MONTHS[m - 1]!.slice(0, 3)} ${y}`;
}

/** "10:30 AM" from "10:30". */
export function formatTime12(time: string): string {
  const [h = 0, min = 0] = time.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${pad(min)} ${h < 12 ? 'AM' : 'PM'}`;
}

export function DatePicker({
  value,
  onChange,
  min,
  max,
  disabled,
  id,
  placeholder = 'Pick a date',
}: {
  value: string;
  onChange: (date: string) => void;
  /** Earliest selectable day ("YYYY-MM-DD"). */
  min?: string;
  /** Latest selectable day ("YYYY-MM-DD"). */
  max?: string;
  disabled?: boolean;
  id?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const initial = (value || min || nowInZone(Intl.DateTimeFormat().resolvedOptions().timeZone).date).split('-').map(Number);
  const [view, setView] = useState({ y: initial[0]!, m: initial[1]! - 1 });
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  const first = new Date(Date.UTC(view.y, view.m, 1)).getUTCDay(); // 0 = Sunday
  const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const shift = (delta: number) => setView((v) => ({ y: v.y + Math.floor((v.m + delta) / 12), m: (((v.m + delta) % 12) + 12) % 12 }));
  const minMonth = min ? min.slice(0, 7) : null;
  const canGoBack = !minMonth || `${view.y}-${pad(view.m + 1)}` > minMonth;

  return (
    <div className="relative" ref={box}>
      <button
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 w-44 items-center gap-2 rounded-lg border border-slate-300 bg-surface px-3 text-left text-sm text-slate-900 shadow-sm hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-60"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <CalendarDays className="size-4 shrink-0 text-slate-500" />
        {value ? formatDay(value) : <span className="text-slate-400">{placeholder}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Choose a date" className="absolute z-30 mt-1 w-72 rounded-xl border border-slate-200 bg-surface p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => shift(-1)} disabled={!canGoBack} className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label="Previous month">
              <ChevronLeft className="size-4" />
            </button>
            <span className="text-sm font-semibold text-ink">
              {MONTHS[view.m]} {view.y}
            </span>
            <button type="button" onClick={() => shift(1)} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Next month">
              <ChevronRight className="size-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-[11px] font-medium text-slate-400">
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => (
              <span key={d} className="py-1">
                {d}
              </span>
            ))}
            {Array.from({ length: first }, (_, i) => (
              <span key={`b${i}`} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const day = ymd(view.y, view.m, i + 1);
              const blocked = (!!min && day < min) || (!!max && day > max);
              const picked = day === value;
              return (
                <button
                  key={day}
                  type="button"
                  disabled={blocked}
                  onClick={() => {
                    onChange(day);
                    setOpen(false);
                  }}
                  className={cn(
                    'rounded-md py-1.5 text-sm',
                    picked ? 'bg-brand-600 font-semibold text-white' : blocked ? 'cursor-not-allowed text-slate-300' : 'text-slate-700 hover:bg-brand-50',
                  )}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const selectCls = 'h-9 rounded-lg border border-slate-300 bg-surface px-2 text-sm text-slate-900 shadow-sm disabled:opacity-60';

/** Hour (1–12), minute (5-minute steps, plus the current value) and AM/PM. */
export function TimePicker({ value, onChange, disabled, idPrefix = 'time' }: { value: string; onChange: (time: string) => void; disabled?: boolean; idPrefix?: string }) {
  const [h24 = 10, minute = 0] = (value || '10:00').split(':').map(Number);
  const pm = h24 >= 12;
  const h12 = ((h24 + 11) % 12) + 1;
  const set = (hour12: number, min: number, isPm: boolean) => onChange(`${pad((hour12 % 12) + (isPm ? 12 : 0))}:${pad(min)}`);
  const minutes = [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), minute])].sort((a, b) => a - b);
  return (
    <div className="flex items-center gap-1">
      <select id={`${idPrefix}-h`} aria-label="Hour" disabled={disabled} className={selectCls} value={h12} onChange={(e) => set(Number(e.target.value), minute, pm)}>
        {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <span className="text-slate-400">:</span>
      <select id={`${idPrefix}-m`} aria-label="Minute" disabled={disabled} className={selectCls} value={minute} onChange={(e) => set(h12, Number(e.target.value), pm)}>
        {minutes.map((m) => (
          <option key={m} value={m}>
            {pad(m)}
          </option>
        ))}
      </select>
      <select id={`${idPrefix}-ap`} aria-label="AM or PM" disabled={disabled} className={selectCls} value={pm ? 'PM' : 'AM'} onChange={(e) => set(h12, minute, e.target.value === 'PM')}>
        <option>AM</option>
        <option>PM</option>
      </select>
    </div>
  );
}
