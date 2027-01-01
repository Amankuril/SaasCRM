import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CreditCard } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { FreeSlot } from '../../components/booking';
import { Skeleton } from '../../components/feedback';
import { Alert, Button, errorMessage } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { BookingCard, DateChips, PageSkeleton, PhoneCode, Shell, TimeChips, call, openDates, problem, saveKey, savedKey, useLang, type Business } from './shared';
import { money, say, whenText, type Lang } from './text';

interface Mine {
  id: string;
  service: string;
  doctor: string | null;
  startAt: string;
  status: string;
  canChange: boolean;
  tooLate: boolean;
  reminders: { minutes: number; at: string }[];
  history: { at: string; kind: string; from: string | null; to: string | null }[];
  payment: { status: string; amount: number; currency: string; url: string | null } | null;
  calendarUrl: string | null;
}

/** Public: a customer's own bookings, opened by the link in WhatsApp or by a code. */
export function MyBookingPage() {
  const { workspaceId = '', token } = useParams();
  const navigate = useNavigate();
  const about = useQuery({ queryKey: ['book-about', workspaceId], queryFn: () => call<{ clinic: Business }>(`${workspaceId}/about`), retry: false });
  const [lang, setLang] = useLang(about.data?.clinic);
  const [proof, setProof] = useState(() => savedKey(workspaceId));
  const key = token ?? proof?.key ?? null;
  const mine = useQuery({ queryKey: ['book-mine', workspaceId, key], queryFn: () => call<{ bookings: Mine[] }>(`${workspaceId}/mine`, { key }), enabled: !!key, retry: false });
  const locked = mine.error instanceof ApiError && mine.error.status === 401;

  if (about.isPending) return <PageSkeleton />;
  if (about.error || !about.data) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <Alert>{errorMessage(about.error)}</Alert>
      </div>
    );
  }
  const b = about.data.clinic;
  const forget = () => {
    saveKey(workspaceId, null);
    setProof(null);
    void navigate(`/book/${workspaceId}/my`, { replace: true });
  };
  return (
    <Shell workspaceId={workspaceId} business={b} lang={lang} onLang={setLang} tab="mine">
      <div className="space-y-4 pt-2">
        <h2 className="text-lg font-semibold text-ink">{say(lang, 'mine')}</h2>
        {!key || locked ? (
          <>
            {locked && token && <Alert tone="info">{say(lang, 'linkOld')}</Alert>}
            <PhoneCode
              workspaceId={workspaceId}
              lang={lang}
              intro={say(lang, 'askPhone')}
              done={say(lang, 'check')}
              onKey={(v) => {
                setProof(v);
                if (token) void navigate(`/book/${workspaceId}/my`, { replace: true });
              }}
            />
          </>
        ) : mine.isPending ? (
          <Skeleton className="h-36 rounded-2xl" />
        ) : mine.error ? (
          <Alert>{problem(mine.error, lang)}</Alert>
        ) : (
          <>
            {!mine.data.bookings.length && (
              <div className="rounded-2xl border border-slate-200 bg-surface px-4 py-8 text-center text-sm text-slate-600">
                <p>{say(lang, 'none')}</p>
                <Link to={`/book/${workspaceId}`} className="mt-2 inline-block font-medium text-ink underline underline-offset-4">
                  {say(lang, 'book')}
                </Link>
              </div>
            )}
            {mine.data.bookings.map((x) => (
              <One key={x.id} booking={x} workspaceId={workspaceId} business={b} lang={lang} accessKey={key} />
            ))}
            <button type="button" onClick={forget} className="text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink">
              {say(lang, 'otherNumber')}
            </button>
          </>
        )}
      </div>
    </Shell>
  );
}

function One({ booking: x, workspaceId, business: b, lang, accessKey }: { booking: Mine; workspaceId: string; business: Business; lang: Lang; accessKey: string }) {
  const qc = useQueryClient();
  const tz = b.timezone;
  const base = `${workspaceId}/mine/${x.id}`;
  const [mode, setMode] = useState<'view' | 'move' | 'cancel'>('view');
  const [date, setDate] = useState(() => openDates(b)[0] ?? '');
  const [at, setAt] = useState('');
  const slots = useQuery({ queryKey: ['book-move', x.id, x.startAt, date], queryFn: () => call<{ slots: FreeSlot[] }>(`${base}/slots?date=${date}`, { key: accessKey }), enabled: mode === 'move' && !!date, staleTime: 0 });
  const change = useMutation({
    mutationFn: (what: 'reschedule' | 'cancel') => call<{ booking: Mine }>(`${base}/${what}`, { method: 'POST', key: accessKey, body: what === 'reschedule' ? { startAt: at } : {} }),
    onSuccess: (r) => {
      qc.setQueryData<{ bookings: Mine[] }>(['book-mine', workspaceId, accessKey], (old) => (old ? { bookings: old.bookings.map((o) => (o.id === r.booking.id ? r.booking : o)) } : old));
      setMode('view');
      setAt('');
    },
    onError: (e) => {
      setAt('');
      if (e instanceof ApiError && e.code === 'SLOT_TAKEN') void slots.refetch();
      else void qc.invalidateQueries({ queryKey: ['book-mine', workspaceId] });
    },
  });
  const open = (m: 'move' | 'cancel') => (change.reset(), setMode(m));
  const moved = x.history.filter((h) => h.kind === 'rescheduled' && h.from).at(-1);
  const linkStyle = 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-slate-200 bg-surface px-4 text-sm font-medium text-ink transition-colors hover:border-brand-600';
  return (
    <BookingCard startAt={x.startAt} tz={tz} lang={lang} service={x.service} doctor={x.doctor} status={x.status} reminders={x.reminders}>
      <div className="mt-3 space-y-3">
        {moved && <p className="-mt-3 text-sm text-slate-600">{say(lang, 'movedFrom', { when: whenText(moved.from!, tz, lang) })}</p>}
        {x.payment?.status === 'paid' && <p className="text-sm font-medium text-emerald-700">{say(lang, 'paid', { amount: money(x.payment.amount / 100, x.payment.currency) })}</p>}
        {change.isSuccess && mode === 'view' && <Alert tone="success">{say(lang, change.variables === 'cancel' ? 'cancelled' : 'moved')}</Alert>}
        {change.error != null && <Alert>{problem(change.error, lang)}</Alert>}
        {x.tooLate && <p className="text-sm text-slate-600">{say(lang, 'tooLate')}</p>}

        {mode === 'view' && (x.canChange || x.payment?.url || x.calendarUrl) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {x.canChange && (
              <>
                <Button type="button" variant="secondary" className="min-h-11 px-4" onClick={() => open('move')}>
                  {say(lang, 'reschedule')}
                </Button>
                <Button type="button" variant="danger" className="min-h-11 px-4" onClick={() => open('cancel')}>
                  {say(lang, 'cancel')}
                </Button>
              </>
            )}
            {x.payment?.url && (
              <a href={x.payment.url} rel="noreferrer" className={linkStyle}>
                <CreditCard className="size-4" aria-hidden /> {say(lang, 'payLink', { amount: money(x.payment.amount / 100, x.payment.currency) })}
              </a>
            )}
            {x.calendarUrl && (
              <a href={x.calendarUrl} target="_blank" rel="noreferrer" className={linkStyle}>
                <CalendarPlus className="size-4" aria-hidden /> {say(lang, 'calendar')}
              </a>
            )}
          </div>
        )}

        {mode === 'cancel' && (
          <div className="fade-in flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
            <p className="mr-2 text-sm font-medium text-ink">{say(lang, 'sure')}</p>
            <Button type="button" variant="danger" className="min-h-11 px-4" loading={change.isPending} onClick={() => change.mutate('cancel')}>
              {say(lang, 'yesCancel')}
            </Button>
            <Button type="button" variant="secondary" className="min-h-11 px-4" disabled={change.isPending} onClick={() => setMode('view')}>
              {say(lang, 'keep')}
            </Button>
          </div>
        )}

        {mode === 'move' && (
          <div className="fade-in space-y-4 border-t border-slate-200 pt-3">
            <p className="text-sm font-medium text-ink">{say(lang, 'askDate')}</p>
            <DateChips business={b} lang={lang} value={date} onChange={(day) => (setDate(day), setAt(''))} />
            <p className="text-sm font-medium text-ink">{say(lang, 'askTime')}</p>
            {slots.error ? <Alert>{problem(slots.error, lang)}</Alert> : <TimeChips slots={slots.data?.slots} loading={slots.isPending} tz={tz} lang={lang} value={at} onChange={(v) => (change.reset(), setAt(v))} />}
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11 px-4" disabled={!at} loading={change.isPending} onClick={() => change.mutate('reschedule')}>
                {at ? say(lang, 'moveTo', { when: whenText(at, tz, lang) }) : say(lang, 'askTime')}
              </Button>
              <Button type="button" variant="secondary" className="min-h-11 px-4" disabled={change.isPending} onClick={() => setMode('view')}>
                {say(lang, 'back')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </BookingCard>
  );
}
