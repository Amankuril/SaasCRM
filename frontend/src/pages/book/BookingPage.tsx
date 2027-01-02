import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarPlus, CreditCard } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { FreeSlot } from '../../components/booking';
import { Alert, Button, Field, Input, cn, errorMessage, fieldError } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { BookingCard, DateChips, PageSkeleton, PhoneCode, Pill, Question, Shell, TimeChips, call, openDates, problem, savedKey, useLang, type Info } from './shared';
import { leadText, money, say } from './text';

interface Booked {
  service: string;
  doctor: string | null;
  startAt: string;
  status: string;
  calendarUrl: string | null;
  reminders: { minutes: number; at: string }[];
  key: string;
  price: number | null;
  payUrl: string | null;
}
interface Teacher {
  id: string;
  name: string;
  specialty: string;
  children: string[];
}
const EMPTY = { serviceId: '', doctorId: null as string | null, date: '', startAt: '', name: '', phone: '', email: '', note: '', payNow: false };

/** Public: service, person, date and time, details, all on one page. */
export function BookingPage() {
  const { workspaceId = '' } = useParams();
  const info = useQuery({ queryKey: ['book', workspaceId], queryFn: () => call<Info>(workspaceId), retry: false });
  const d = info.data;
  const [lang, setLang] = useLang(d?.clinic);
  const [f, setF] = useState(EMPTY);
  const [more, setMore] = useState(false);
  const [reminders, setReminders] = useState<string[] | null>(null);
  const [proof, setProof] = useState(() => savedKey(workspaceId));
  const dateTouched = useRef(false);

  const tz = d?.clinic.timezone ?? 'Asia/Kolkata';
  // One service: already chosen.
  const service = d?.services.find((s) => s.id === f.serviceId) ?? (d?.services.length === 1 ? d.services[0] : undefined);
  const parents = !!service?.parentsOnly;
  const teachers = useQuery({ queryKey: ['book-teachers', workspaceId, proof?.key], queryFn: () => call<{ teachers: Teacher[] }>(`${workspaceId}/teachers`, { key: proof!.key }), enabled: parents && !!proof, retry: false });
  const expired = teachers.error instanceof ApiError && teachers.error.status === 401;
  const able = (d?.doctors ?? []).filter((x) => !service?.doctorIds.length || service.doctorIds.includes(x.id));
  const people: { id: string; name: string; specialty: string; children?: string[] }[] = parents ? (teachers.data?.teachers ?? []).filter((x) => able.some((a) => a.id === x.id)) : able;
  // null = not chosen yet, '' = anyone. Nobody to choose between: decided.
  const person = f.doctorId ?? (people.length === 1 ? people[0]!.id : !parents && !people.length ? '' : null);
  const dates = d ? openDates(d.clinic) : [];
  const date = f.date || dates[0] || '';
  const slots = useQuery({
    queryKey: ['book-slots', workspaceId, service?.id, person, date],
    queryFn: () => call<{ slots: FreeSlot[] }>(`${workspaceId}/slots?date=${date}&serviceId=${service!.id}${person ? `&doctorId=${person}` : ''}`),
    enabled: !!service && person !== null && !!date,
    staleTime: 0,
  });
  // Opens on the first day that has a free time, until the customer picks a day.
  useEffect(() => {
    if (dateTouched.current || !slots.data || slots.data.slots.length) return;
    const next = dates[dates.indexOf(date) + 1];
    if (next && dates.indexOf(next) < 7) setF((x) => ({ ...x, date: next }));
  }, [slots.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = d?.reminders ?? [];
  const wanted = reminders ?? options.map((o) => o.key);
  const phone = parents && proof ? proof.phone : f.phone;
  const book = useMutation({
    mutationFn: () =>
      call<{ booked: Booked }>(workspaceId, {
        body: { name: f.name, phone, email: f.email, note: f.note, serviceId: service!.id, doctorId: person || null, startAt: f.startAt, language: lang, payNow: f.payNow && !!service!.payOnline, ...(options.length ? { reminders: wanted } : {}) },
        key: proof?.phone === phone ? proof.key : null,
      }),
    onSuccess: () => window.scrollTo({ top: 0 }),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'SLOT_TAKEN') {
        setF((x) => ({ ...x, startAt: '' }));
        void slots.refetch();
      }
      // The code is too old: confirm the number again.
      if (e instanceof ApiError && e.status === 401) setProof(null);
      if (fieldError(e, 'email') || fieldError(e, 'note')) setMore(true);
    },
  });

  if (info.isPending) return <PageSkeleton />;
  if (info.error || !d) {
    return (
      <div className="mx-auto max-w-lg space-y-3 p-6">
        <Alert>{errorMessage(info.error)}</Alert>
        <Link to={`/book/${workspaceId}/my`} className="text-sm font-medium text-slate-700 underline underline-offset-4">
          {say(lang, 'mine')}
        </Link>
      </div>
    );
  }
  const shell = (children: React.ReactNode) => (
    <Shell workspaceId={workspaceId} business={d.clinic} lang={lang} onLang={setLang} tab="book">
      {children}
    </Shell>
  );
  const linkStyle = 'inline-flex min-h-11 items-center gap-1.5 rounded-2xl border border-slate-200 bg-surface px-4 text-sm font-medium text-ink transition-colors hover:border-brand-600';

  if (book.data) {
    const b = book.data.booked;
    return shell(
      <div className="fade-in space-y-3 pt-2" role="status">
        <h2 className="text-lg font-semibold text-ink">{say(lang, b.status === 'requested' ? 'received' : 'confirmed')}</h2>
        <BookingCard startAt={b.startAt} tz={tz} lang={lang} service={b.service} doctor={b.doctor} line={`${f.name.trim()}, ${phone}`} status={b.status} reminders={b.reminders}>
          {b.status === 'requested' && <p className="mt-1 text-sm text-slate-600">{say(lang, 'willConfirm')}</p>}
        </BookingCard>
        <div className="flex flex-wrap gap-2">
          {b.payUrl && b.price != null && (
            <a href={b.payUrl} rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-2xl bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">
              <CreditCard className="size-4" aria-hidden /> {say(lang, 'payLink', { amount: money(b.price) })}
            </a>
          )}
          <Link to={`/book/${workspaceId}/my/${b.key}`} className={linkStyle}>
            {say(lang, 'manage')}
          </Link>
          {b.calendarUrl && (
            <a href={b.calendarUrl} target="_blank" rel="noreferrer" className={linkStyle}>
              <CalendarPlus className="size-4" aria-hidden /> {say(lang, 'calendar')}
            </a>
          )}
          <button
            type="button"
            className={linkStyle}
            onClick={() => {
              dateTouched.current = false;
              book.reset();
              setF({ ...EMPTY, name: f.name, phone: f.phone });
            }}
          >
            {say(lang, 'another')}
          </button>
        </div>
      </div>,
    );
  }
  if (!d.services.length) return shell(<p className="rounded-2xl border border-slate-200 bg-surface px-4 py-10 text-center text-sm text-slate-600">{say(lang, 'nothing')}</p>);

  const detailsOk = f.name.trim().length >= 2 && phone.replace(/\D/g, '').length >= 8;
  const done = [!!service, !!service && person !== null, !!f.startAt, !!f.startAt && detailsOk];
  const steps = (['service', 'person', 'dateTime', 'details'] as const).map((k, i) => ({ name: say(lang, k), done: done[i]!, now: !done[i] && done.slice(0, i).every(Boolean) }));
  const price = (s: Info['services'][number]) => [say(lang, 'minutes', { n: s.durationMinutes }), ...(s.price === 0 ? [say(lang, 'free')] : s.price != null ? [money(s.price)] : [])].join(', ');
  const general = book.error != null && !['phone', 'name', 'email', 'note'].some((k) => fieldError(book.error, k));

  return shell(
    <form
      className="space-y-7"
      onSubmit={(e) => {
        e.preventDefault();
        if (done.every(Boolean)) book.mutate();
      }}
    >
      <ol className="grid grid-cols-4 gap-2 pt-1">
        {steps.map((s) => (
          <li key={s.name} aria-current={s.now ? 'step' : undefined}>
            <span className={cn('block h-1.5 rounded-full transition-colors duration-200', s.done ? 'bg-brand-600' : 'bg-slate-300')} aria-hidden />
            <span className={cn('mt-1.5 block text-xs font-semibold', s.done || s.now ? 'text-ink' : 'text-slate-500')}>{s.name}</span>
          </li>
        ))}
      </ol>

      <Question title={`1. ${say(lang, 'askService')}`}>
        <div className="flex flex-wrap gap-2">
          {d.services.map((s) => (
            <Pill key={s.id} on={service?.id === s.id} onClick={() => (book.reset(), setF({ ...f, serviceId: s.id, doctorId: null, startAt: '', payNow: false }))} hint={price(s)}>
              {s.name}
            </Pill>
          ))}
        </div>
      </Question>

      {service && (parents || people.length > 0) && (
        <Question key={`p-${service.id}`} title={`2. ${say(lang, d.clinic.panel === 'clinic' ? 'askDoctor' : 'askPerson')}`}>
          {parents && (!proof || expired) ? (
            <PhoneCode workspaceId={workspaceId} lang={lang} intro={say(lang, 'parents')} done={say(lang, 'verify')} onKey={setProof} />
          ) : teachers.error && parents ? (
            <Alert>{problem(teachers.error, lang)}</Alert>
          ) : parents && !teachers.isPending && !people.length ? (
            <div className="space-y-2">
              <Alert tone="info">{say(lang, 'noTeachers')}</Alert>
              <button type="button" className="text-sm font-medium text-slate-600 underline underline-offset-4" onClick={() => setProof(null)}>
                {say(lang, 'otherNumber')}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!parents && people.length > 1 && (
                <Pill on={person === ''} onClick={() => setF({ ...f, doctorId: '', startAt: '' })}>
                  {say(lang, 'anyone')}
                </Pill>
              )}
              {people.map((x) => (
                <Pill key={x.id} on={person === x.id} onClick={() => setF({ ...f, doctorId: x.id, startAt: '' })} hint={x.children?.length ? say(lang, 'teacherOf', { names: x.children.join(', ') }) : x.specialty || undefined}>
                  {x.name}
                </Pill>
              ))}
            </div>
          )}
        </Question>
      )}

      {service && person !== null && (
        <>
          <Question title={`3. ${say(lang, 'askDate')}`}>
            <DateChips
              business={d.clinic}
              lang={lang}
              value={date}
              onChange={(day) => {
                dateTouched.current = true;
                setF({ ...f, date: day, startAt: '' });
              }}
            />
          </Question>
          <Question title={say(lang, 'askTime')}>
            {book.error instanceof ApiError && book.error.code === 'SLOT_TAKEN' && !f.startAt && <Alert>{problem(book.error, lang)}</Alert>}
            {slots.error ? <Alert>{problem(slots.error, lang)}</Alert> : <TimeChips slots={slots.data?.slots} loading={slots.isPending} tz={tz} lang={lang} value={f.startAt} onChange={(startAt) => (book.reset(), setF({ ...f, startAt }))} />}
          </Question>
        </>
      )}

      {f.startAt && service && (
        <Question title={`4. ${say(lang, 'details')}`}>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={say(lang, 'name')} htmlFor="nm" error={fieldError(book.error, 'name')}>
                <Input id="nm" className="min-h-11" value={f.name} maxLength={100} onChange={(e) => setF({ ...f, name: e.target.value })} required autoComplete="name" />
              </Field>
              <Field label={say(lang, 'phone')} htmlFor="ph" error={fieldError(book.error, 'phone')}>
                <Input id="ph" className="min-h-11" type="tel" value={phone} disabled={parents} onChange={(e) => setF({ ...f, phone: e.target.value })} required inputMode="tel" autoComplete="tel" />
              </Field>
            </div>
            {more ? (
              <div className="fade-in grid gap-4 sm:grid-cols-2">
                <Field label={say(lang, 'email')} htmlFor="em" error={fieldError(book.error, 'email')}>
                  <Input id="em" className="min-h-11" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" />
                </Field>
                <Field label={say(lang, 'note')} htmlFor="nt" error={fieldError(book.error, 'note')}>
                  <Input id="nt" className="min-h-11" value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
                </Field>
              </div>
            ) : (
              <button type="button" className="text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink" onClick={() => setMore(true)}>
                {say(lang, 'more')}
              </button>
            )}
            {options.length > 0 && (
              <fieldset>
                <legend className="mb-1 text-sm font-medium text-slate-700">{say(lang, 'reminders')}</legend>
                <div className="flex flex-wrap gap-x-5">
                  {options.map((o) => (
                    <label key={o.key} className="flex min-h-11 items-center gap-2 text-sm text-ink">
                      <input type="checkbox" className="size-4" checked={wanted.includes(o.key)} onChange={() => setReminders(wanted.includes(o.key) ? wanted.filter((k) => k !== o.key) : [...wanted, o.key])} />
                      {say(lang, 'before', { lead: leadText(o.minutes, lang) })}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {(service.price ?? 0) > 0 && (
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium text-slate-700">
                  {say(lang, 'payHow')}: {money(service.price!)}
                </legend>
                {service.payOnline ? (
                  <div className="flex flex-wrap gap-2">
                    <Pill on={!f.payNow} onClick={() => setF({ ...f, payNow: false })}>
                      {say(lang, 'payVisit')}
                    </Pill>
                    <Pill on={f.payNow} onClick={() => setF({ ...f, payNow: true })}>
                      {say(lang, 'payNow')}
                    </Pill>
                  </div>
                ) : (
                  <p className="text-sm text-slate-600">{say(lang, 'payVisit')}</p>
                )}
              </fieldset>
            )}
            {general && <Alert>{problem(book.error, lang)}</Alert>}
            <Button type="submit" className="min-h-12 w-full px-6 text-base sm:w-auto" disabled={!done.every(Boolean)} loading={book.isPending}>
              {say(lang, 'confirm')}
            </Button>
          </div>
        </Question>
      )}
    </form>,
  );
}
