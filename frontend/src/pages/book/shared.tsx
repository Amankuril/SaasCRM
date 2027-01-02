import { useMutation } from '@tanstack/react-query';
import { Languages, MapPin, MessageCircle } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { dayIn, type FreeSlot, type ReminderOption } from '../../components/booking';
import { Skeleton } from '../../components/feedback';
import { Alert, Button, Field, Input, cn, errorMessage, fieldError } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { LANGS, dayText, leadText, say, sayError, sayStatus, timeText, whenText, type Lang } from './text';

export interface Business {
  name: string;
  intro: string;
  address: string;
  timezone: string;
  maxDaysAhead: number;
  /** Weekdays the business is open, Sunday = 0. */
  openDays: number[];
  panel: 'general' | 'education' | 'clinic';
  logoUrl: string | null;
  language: Lang;
  whatsapp: string | null;
}
export interface Info {
  clinic: Business;
  reminders: ReminderOption[];
  doctors: { id: string; name: string; specialty: string }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[]; parentsOnly: boolean; payOnline: boolean }[];
}

export async function call<T>(path: string, init?: { method?: string; body?: unknown; key?: string | null }): Promise<T> {
  const res = await fetch(`/api/public/book/${path}`, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(init?.key ? { Authorization: `Booking ${init.key}` } : {}) },
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Something went wrong.', data?.error?.details);
  return data as T;
}

/** An error in the customer's language where the page knows it. */
export const problem = (err: unknown, lang: Lang): string => (err instanceof ApiError && sayError(lang, err.code)) || errorMessage(err);

const LANG_KEY = 'zc.book.lang';
/** The language the customer chose before, else the one of the business. */
export function useLang(business: Pick<Business, 'language'> | undefined): [Lang, (l: Lang) => void] {
  const [chosen, setChosen] = useState<Lang | null>(() => {
    try {
      const v = localStorage.getItem(LANG_KEY);
      return LANGS.some((l) => l.value === v) ? (v as Lang) : null;
    } catch {
      return null;
    }
  });
  return [
    chosen ?? business?.language ?? 'en',
    (l) => {
      setChosen(l);
      try {
        localStorage.setItem(LANG_KEY, l);
      } catch {
        /* only remembered on this device */
      }
    },
  ];
}

/** A number confirmed with a code, for as long as the tab is open. The server ends it after 20 minutes. */
const keyName = (ws: string) => `zc.book.key.${ws}`;
export function savedKey(ws: string): { key: string; phone: string } | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(keyName(ws)) ?? 'null') as { key: string; phone: string; until: number } | null;
    return v && v.until > Date.now() ? v : null;
  } catch {
    return null;
  }
}
export function saveKey(ws: string, v: { key: string; phone: string; minutes: number } | null): void {
  try {
    if (v) sessionStorage.setItem(keyName(ws), JSON.stringify({ key: v.key, phone: v.phone, until: Date.now() + v.minutes * 60_000 }));
    else sessionStorage.removeItem(keyName(ws));
  } catch {
    /* asks for a new code next time */
  }
}

/** Banner, Book / My booking and the language. The colour follows the kind of business. */
export function Shell({ workspaceId, business: b, lang, onLang, tab, children }: { workspaceId: string; business: Business; lang: Lang; onLang: (l: Lang) => void; tab: 'book' | 'mine'; children: ReactNode }) {
  useEffect(() => {
    const root = document.documentElement;
    const title = document.title;
    root.dataset.book = b.panel;
    document.title = `${say(lang, tab === 'book' ? 'book' : 'mine')} · ${b.name}`;
    return () => {
      delete root.dataset.book;
      document.title = title;
    };
  }, [b.panel, b.name, lang, tab]);
  const title = say(lang, b.panel === 'education' ? 'titleEducation' : b.panel === 'clinic' ? 'titleClinic' : 'titleGeneral');
  const item = (on: boolean) => cn('flex min-h-11 flex-1 items-center justify-center rounded-xl px-3 text-sm font-medium transition-colors', on ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100');
  return (
    <div className="min-h-dvh bg-canvas" lang={lang === 'hi' ? 'hi' : 'en'}>
      <div className="mx-auto max-w-3xl space-y-4 p-4 pb-12 sm:py-8">
        <header className="rounded-3xl bg-brand-600 px-5 py-6 text-white sm:px-8 sm:py-8">
          <div className="flex items-center justify-between gap-3">
            <p className="flex min-w-0 items-center gap-2.5 text-sm font-medium">
              {b.logoUrl && <img src={b.logoUrl} alt="" className="size-8 shrink-0 rounded-lg bg-white object-contain p-0.5" />}
              <span className="truncate">{b.name}</span>
            </p>
            <label className="flex shrink-0 items-center gap-1.5 rounded-full bg-white/15 py-1 pr-2 pl-3 text-sm focus-within:ring-2 focus-within:ring-white">
              <Languages className="size-4" aria-hidden />
              <span className="sr-only">{say(lang, 'language')}</span>
              <select value={lang} onChange={(e) => onLang(e.target.value as Lang)} className="bg-transparent py-1 outline-none [&>option]:text-black">
                {LANGS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-balance sm:text-3xl">{title}</h1>
          {b.intro && <p className="mt-1.5 max-w-prose text-sm opacity-90">{b.intro}</p>}
        </header>
        <nav className="flex gap-1 rounded-2xl border border-slate-200 bg-surface p-1.5" aria-label={b.name}>
          <Link to={`/book/${workspaceId}`} className={item(tab === 'book')} aria-current={tab === 'book' ? 'page' : undefined}>
            {say(lang, 'book')}
          </Link>
          <Link to={`/book/${workspaceId}/my`} className={item(tab === 'mine')} aria-current={tab === 'mine' ? 'page' : undefined}>
            {say(lang, 'mine')}
          </Link>
        </nav>
        {children}
        {(b.address || b.whatsapp) && (
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4 text-sm text-slate-600">
            {b.address && (
              <p className="flex items-start gap-1.5">
                <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden /> {b.address}
              </p>
            )}
            {b.whatsapp && (
              <a href={`https://wa.me/${b.whatsapp.replace(/\D/g, '')}?text=BOOK`} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 font-medium text-slate-800 underline-offset-4 hover:underline">
                <MessageCircle className="size-4" aria-hidden /> {say(lang, 'onWhatsApp')}
              </a>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:py-8" aria-busy>
      <Skeleton className="h-32 rounded-3xl" />
      <Skeleton className="h-14 rounded-2xl" />
      <div className="flex flex-wrap gap-2 pt-4">
        {[1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-16 w-36 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

/** One choice of a question. */
export function Pill({ on, onClick, children, hint }: { on: boolean; onClick: () => void; children: ReactNode; hint?: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn('min-h-11 rounded-2xl border px-4 py-2.5 text-center text-sm font-medium transition-[background-color,border-color,color,translate]', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-surface text-ink hover:-translate-y-px hover:border-brand-600')}
    >
      {children}
      {hint && <span className={cn('block text-xs font-normal', on ? 'opacity-85' : 'text-slate-500')}>{hint}</span>}
    </button>
  );
}

export function Question({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="fade-in scroll-mt-4 space-y-3" aria-label={title}>
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

/** The next days the business is open. */
export function openDates(b: Business): string[] {
  const start = new Date(`${dayIn(b.timezone)}T12:00:00Z`).getTime();
  return Array.from({ length: b.maxDaysAhead + 1 }, (_, i) => new Date(start + i * 86_400_000)).filter((d) => b.openDays.includes(d.getUTCDay())).map((d) => d.toISOString().slice(0, 10));
}

export function DateChips({ business, lang, value, onChange }: { business: Business; lang: Lang; value: string; onChange: (day: string) => void }) {
  const [shown, setShown] = useState(7);
  const all = openDates(business);
  const today = dayIn(business.timezone);
  const tomorrow = new Date(new Date(`${today}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  const count = Math.max(shown, all.indexOf(value) + 1);
  return (
    <div className="flex flex-wrap gap-2">
      {all.slice(0, count).map((day) => (
        <Pill key={day} on={day === value} onClick={() => onChange(day)}>
          {day === today ? say(lang, 'today') : day === tomorrow ? say(lang, 'tomorrow') : dayText(day, lang)}
        </Pill>
      ))}
      {all.length > count && (
        <button type="button" onClick={() => setShown(count + 7)} className="min-h-11 rounded-2xl border border-dashed border-slate-300 px-4 text-sm font-medium text-slate-600 hover:border-brand-600 hover:text-ink">
          {say(lang, 'moreDates')}
        </button>
      )}
    </div>
  );
}

export function TimeChips({ slots, loading, tz, lang, value, onChange }: { slots: FreeSlot[] | undefined; loading: boolean; tz: string; lang: Lang; value: string; onChange: (startAt: string) => void }) {
  if (loading || !slots) {
    return (
      <div className="flex flex-wrap gap-2" aria-busy>
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-24 rounded-2xl" />
        ))}
      </div>
    );
  }
  if (!slots.length) return <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-5 text-sm text-slate-600">{say(lang, 'noTimes')}</p>;
  return (
    <div className="flex flex-wrap gap-2 tabular-nums">
      {slots.map((s) => (
        <Pill key={s.startAt} on={value === s.startAt} onClick={() => onChange(s.startAt)}>
          {timeText(s.startAt, tz, lang)}
        </Pill>
      ))}
    </div>
  );
}

/** One booking: time, what, status and its reminders. */
export function BookingCard({ startAt, tz, lang, service, doctor, line, status, reminders, children }: { startAt: string; tz: string; lang: Lang; service: string; doctor: string | null; line?: string; status: string; reminders: { minutes: number; at: string }[]; children?: ReactNode }) {
  const off = status === 'cancelled' || status === 'no_show';
  return (
    <article className={cn('rounded-2xl border border-l-8 bg-surface p-4 sm:p-5', off ? 'border-slate-300' : 'border-brand-600')}>
      <p className={cn('text-lg font-semibold text-ink', status === 'cancelled' && 'line-through decoration-slate-400')}>{whenText(startAt, tz, lang)}</p>
      <p className="text-slate-800">{doctor ? say(lang, 'with', { service, name: doctor }) : service}</p>
      <div className="mt-1 space-y-0.5 text-sm text-slate-600">
        <p>
          {line && `${line}. `}
          {say(lang, 'status', { status: sayStatus(lang, status) })}
        </p>
        {reminders.map((r) => (
          <p key={r.minutes}>{say(lang, 'reminderAt', { lead: leadText(r.minutes, lang), when: whenText(r.at, tz, lang) })}</p>
        ))}
      </div>
      {children}
    </article>
  );
}

/** Confirms a WhatsApp number with a 6-digit code. */
export function PhoneCode({ workspaceId, lang, intro, done, onKey }: { workspaceId: string; lang: Lang; intro: string; done: string; onKey: (v: { key: string; phone: string }) => void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const send = useMutation({ mutationFn: () => call(`${workspaceId}/code`, { body: { phone, language: lang } }) });
  const check = useMutation({
    mutationFn: () => call<{ key: string; minutes: number }>(`${workspaceId}/verify`, { body: { phone, code } }),
    onSuccess: (r) => {
      saveKey(workspaceId, { key: r.key, phone, minutes: r.minutes });
      onKey({ key: r.key, phone });
    },
  });
  const sent = send.isSuccess || check.isError;
  const error = check.error ?? send.error;
  return (
    <form
      className="fade-in max-w-md space-y-4 rounded-2xl border border-slate-200 bg-surface p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (sent) check.mutate();
        else send.mutate();
      }}
    >
      <p className="text-sm text-slate-600">{sent ? say(lang, 'codeSent') : intro}</p>
      {error != null && !fieldError(error, 'phone') && <Alert>{problem(error, lang)}</Alert>}
      {!sent ? (
        <Field label={say(lang, 'phone')} htmlFor="code-phone" error={fieldError(error, 'phone')}>
          <Input id="code-phone" className="min-h-11" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required />
        </Field>
      ) : (
        <Field label={say(lang, 'code')} htmlFor="code-digits" hint={say(lang, 'noCode')}>
          <Input id="code-digits" className="min-h-11 text-lg tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" className="min-h-11 px-5" loading={send.isPending || check.isPending} disabled={sent ? code.length !== 6 : phone.replace(/\D/g, '').length < 8}>
          {sent ? done : say(lang, 'sendCode')}
        </Button>
        {sent && (
          <>
            <button type="button" className="text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink" onClick={() => (check.reset(), setCode(''), send.mutate())}>
              {say(lang, 'newCode')}
            </button>
            <button type="button" className="text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink" onClick={() => (check.reset(), send.reset(), setCode(''))}>
              {say(lang, 'otherNumber')}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
