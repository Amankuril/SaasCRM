import { useMutation } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Select, Spinner, Toggle, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, todayIn } from '../../fees/shared';
import { BatchChoice, TellBox, TextArea, type Named } from '../academic/parts';
import { shiftDay } from '../dashboard/range';
import { Actions, BranchField, DAYS, timeLabel, useEdu, useEducation, whenLabel } from '../shared';

const TYPES = { event: 'Event', seminar: 'Seminar', workshop: 'Workshop', ptm: 'Parent-teacher meeting', holiday: 'Holiday', annual_function: 'Annual function', sports: 'Sports', exam: 'Exam', admission: 'Admission event', other: 'Other' } as const;
type EventType = keyof typeof TYPES;
export interface EventTold {
  sent: number;
  failed: number;
  reason: string | null;
  at: string;
}
interface EduEvent {
  id: string;
  title: string;
  type: EventType;
  from: string;
  to: string;
  start: string | null;
  end: string | null;
  place: string;
  text: string;
  batches: Named[];
  branchId: string | null;
  families: boolean;
  enquiries: boolean;
  rsvp: boolean;
  status: 'draft' | 'published' | 'cancelled';
  by: string;
  told: EventTold | null;
  guests: { invited: number; yes: number; no: number; came: number };
}
interface CalendarPaper {
  id: string;
  examId: string;
  name: string;
  batch: string;
  day: string;
  start: string | null;
  end: string | null;
  room: string;
  draft: boolean;
}
type Month = { from: string; to: string; today: string; events: EduEvent[]; papers: CalendarPaper[] };

const tone = (e: EduEvent) => (e.status === 'cancelled' ? 'bg-slate-100 text-slate-500 line-through' : e.status === 'draft' ? 'border border-dashed border-slate-300 text-slate-600' : e.type === 'holiday' ? 'bg-amber-50 text-amber-800' : 'bg-indigo-50 text-indigo-700');
export const toldLine = (t: EventTold) => [tr('WhatsApp: {sent} sent, {failed} not sent.', { sent: t.sent, failed: t.failed }), t.reason].filter(Boolean).join(' ');
const daysText = (e: Pick<EduEvent, 'from' | 'to' | 'start' | 'end'>) => [e.from === e.to ? dayLabel(e.from) : `${dayLabel(e.from)} – ${dayLabel(e.to)}`, e.start && (e.end ? `${timeLabel(e.start)}–${timeLabel(e.end)}` : timeLabel(e.start))].filter(Boolean).join(', ');

export function CalendarTab() {
  const { tz, home, batches: manage } = useEducation();
  const today = todayIn(tz);
  const [params, setParams] = useSearchParams();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [adding, setAdding] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const openId = params.get('event');
  const open = (id: string | null) => (setMore(null), setParams(id ? { event: id } : {}, { replace: true }));
  const first = `${month}-01`;
  const next = shiftDay(`${month}-28`, 7).slice(0, 7);
  const last = shiftDay(`${next}-01`, -1);
  // Weeks start on Monday.
  const gridFrom = shiftDay(first, -((new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7));
  const gridTo = shiftDay(last, (7 - new Date(`${last}T00:00:00Z`).getUTCDay()) % 7);
  const q = useEdu<Month>(`/events?${new URLSearchParams({ from: gridFrom, to: gridTo })}`);
  const days: string[] = [];
  for (let d = gridFrom; d <= gridTo; d = shiftDay(d, 1)) days.push(d);
  const on = (d: string) => q.data?.events.filter((e) => e.from <= d && e.to >= d) ?? [];
  const papers = (d: string) => q.data?.papers.filter((p) => p.day === d) ?? [];
  const inMonth = days.filter((d) => d >= first && d <= last && (on(d).length || papers(d).length));
  const item = (e: EduEvent, long = false) => (
    <button key={e.id} type="button" onClick={() => open(e.id)} className={cn('block w-full truncate rounded-md px-1.5 py-1 text-left text-xs font-medium', long && 'px-3 py-2 text-sm', tone(e))}>
      {e.start && <span className="font-normal">{timeLabel(e.start)} </span>}
      {e.title}
    </button>
  );
  const paper = (p: CalendarPaper, long = false) => (
    <Link key={p.id} to={`${home}/education/exams/${p.examId}`} className={cn('block truncate rounded-md px-1.5 py-1 text-xs font-medium', long && 'px-3 py-2 text-sm', p.draft ? 'border border-dashed border-slate-300 text-slate-600' : 'bg-violet-50 text-violet-700')}>
      {p.start && <span className="font-normal">{timeLabel(p.start)} </span>}
      {`${p.name}, ${p.batch}`}
    </Link>
  );
  const all = (d: string, long = false) => [...on(d).map((e) => item(e, long)), ...papers(d).map((p) => paper(p, long))];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" className="px-2" aria-label={tr('Month before')} onClick={() => setMonth(shiftDay(first, -1).slice(0, 7))}>
          <ChevronLeft className="size-4" />
        </Button>
        <h2 className="min-w-36 text-center text-base font-semibold text-ink">{new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2>
        <Button variant="secondary" className="px-2" aria-label={tr('Next month')} onClick={() => setMonth(next)}>
          <ChevronRight className="size-4" />
        </Button>
        {month !== today.slice(0, 7) && (
          <Button variant="ghost" onClick={() => setMonth(today.slice(0, 7))}>
            {tr('Today')}
          </Button>
        )}
        {manage && (
          <Button className="ml-auto" onClick={() => setAdding(today)}>
            <Plus className="size-4" /> {tr('New event')}
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the calendar')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-2xl border border-slate-200 bg-surface md:block">
            <div className="grid grid-cols-7 border-b border-slate-200 text-center text-xs font-medium text-slate-500">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <span key={d} className="py-2">
                  {tr(DAYS[d]!)}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {days.map((d, i) => {
                const list = all(d);
                const other = d < first || d > last;
                return (
                  <div key={d} className={cn('min-h-28 min-w-0 space-y-1 border-slate-100 p-1.5', i % 7 < 6 && 'border-r', i < days.length - 7 && 'border-b', other && 'bg-slate-50')}>
                    <div className="flex items-center justify-between">
                      <span className={cn('grid size-6 place-items-center rounded-full text-xs tabular-nums', d === today ? 'bg-brand-600 font-semibold text-white' : other ? 'text-slate-500' : 'text-slate-700')}>{Number(d.slice(8))}</span>
                      {manage && (
                        <button type="button" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-ink" aria-label={tr('New event on {date}', { date: dayLabel(d) })} onClick={() => setAdding(d)}>
                          <Plus className="size-3.5" />
                        </button>
                      )}
                    </div>
                    {list.slice(0, 4)}
                    {list.length > 4 && (
                      <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setMore(d)}>
                        {tr('{n} more', { n: list.length - 4 })}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <ul className="space-y-3 md:hidden">
            {inMonth.map((d) => (
              <li key={d}>
                <p className="mb-1 text-sm font-semibold text-ink">{new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</p>
                <div className="space-y-1.5">{all(d, true)}</div>
              </li>
            ))}
            {!inMonth.length && (
              <li className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-slate-300 py-10 text-sm text-slate-500">
                <CalendarDays className="size-5" aria-hidden /> {tr('Nothing planned this month.')}
              </li>
            )}
          </ul>
        </>
      )}
      {more && (
        <Modal title={dayLabel(more)} onClose={() => setMore(null)}>
          <div className="space-y-1.5">{all(more, true)}</div>
        </Modal>
      )}
      {adding && <EventForm event={null} day={adding} onClose={() => setAdding(null)} onSaved={(e) => (setAdding(null), open(e.id))} />}
      {openId && !adding && <EventView key={openId} id={openId} onClose={() => open(null)} />}
    </>
  );
}

function EventForm({ event: e, day = '', onClose, onSaved }: { event: EduEvent | null; day?: string; onClose: () => void; onSaved: (e: EduEvent) => void }) {
  const { base, refresh } = useEducation();
  const [f, setF] = useState({ title: e?.title ?? '', type: e?.type ?? ('event' as EventType), from: e?.from ?? day, to: e?.to ?? day, start: e?.start ?? '', end: e?.end ?? '', place: e?.place ?? '', text: e?.text ?? '', batchIds: e?.batches.map((b) => b.id) ?? [], branchId: e?.branchId ?? '', families: e?.families ?? true, enquiries: e?.enquiries ?? false, rsvp: e?.rsvp ?? false });
  const holiday = f.type === 'holiday';
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, start: holiday ? null : f.start || null, end: holiday ? null : f.end || null, branchId: f.branchId || null, rsvp: !holiday && f.rsvp };
      return e ? api.patch<{ event: EduEvent }>(`${base}/events/${e.id}`, body) : api.post<{ event: EduEvent }>(`${base}/events`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r.event)),
  });
  const err = (k: string) => fieldError(save.error, k);
  const fields = ['title', 'from', 'to', 'start', 'end', 'place', 'batchIds', 'branchId', 'families', 'rsvp'];
  const row = (k: 'families' | 'enquiries' | 'rsvp', label: string, hint: string) => (
    <div className="flex items-start gap-3 text-sm">
      <Toggle label={label} checked={f[k]} onChange={(v) => setF({ ...f, [k]: v })} />
      <span>
        <span className="block font-medium text-ink">{label}</span>
        <span className="block text-slate-500">{hint}</span>
      </span>
    </div>
  );
  return (
    <Modal title={e ? tr('Edit event') : tr('New event')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
          <Field label={tr('Title')} htmlFor="ev-title" error={err('title')}>
            <Input id="ev-title" required autoFocus maxLength={120} value={f.title} onChange={(ev) => setF({ ...f, title: ev.target.value })} />
          </Field>
          <Field label={tr('Kind')} htmlFor="ev-type">
            <Select id="ev-type" value={f.type} onChange={(ev) => setF({ ...f, type: ev.target.value as EventType })}>
              {Object.entries(TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label={tr('First day')} htmlFor="ev-from" error={err('from')}>
            <Input id="ev-from" type="date" required value={f.from} onChange={(ev) => setF({ ...f, from: ev.target.value, to: f.to < ev.target.value ? ev.target.value : f.to })} />
          </Field>
          <Field label={tr('Last day')} htmlFor="ev-to" error={err('to')}>
            <Input id="ev-to" type="date" required min={f.from} value={f.to} onChange={(ev) => setF({ ...f, to: ev.target.value })} />
          </Field>
          {!holiday && (
            <>
              <Field label={tr('From')} htmlFor="ev-start" error={err('start')}>
                <Input id="ev-start" type="time" value={f.start} onChange={(ev) => setF({ ...f, start: ev.target.value })} />
              </Field>
              <Field label={tr('To')} htmlFor="ev-end" error={err('end')}>
                <Input id="ev-end" type="time" value={f.end} onChange={(ev) => setF({ ...f, end: ev.target.value })} />
              </Field>
            </>
          )}
        </div>
        {holiday ? (
          <p className="text-sm text-slate-600">{tr('There are no classes on a published holiday: the timetable shows it by itself.')}</p>
        ) : (
          <Field label={tr('Place')} htmlFor="ev-place" error={err('place')}>
            <Input id="ev-place" maxLength={160} value={f.place} onChange={(ev) => setF({ ...f, place: ev.target.value })} />
          </Field>
        )}
        <Field label={tr('Details')} htmlFor="ev-text">
          <TextArea id="ev-text" rows={3} maxLength={2000} value={f.text} onChange={(ev) => setF({ ...f, text: ev.target.value })} />
        </Field>
        <div className="space-y-3">
          {row('families', tr('For families of students'), tr('Shown in the portal once it is published.'))}
          {f.families && (
            <>
              <BatchChoice label={tr('Only these batches')} value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />
              <p className="text-xs text-slate-500">{tr('Choose none for the whole institute.')}</p>
            </>
          )}
          {!holiday && row('enquiries', tr('For open enquiries'), tr('People who asked about a course but are not admitted yet.'))}
          {!holiday && row('rsvp', tr('Ask who will come'), tr('Families answer YES or NO on WhatsApp or in the portal, and you note who came.'))}
        </div>
        <BranchField value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} error={err('branchId')} />
        {save.error != null && <Alert>{fields.map(err).find(Boolean) ?? errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function EventView({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, tz, batches: manage, staff, refresh } = useEducation();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [tell, setTell] = useState(false);
  const url = `${base}/events/${id}`;
  const q = useEdu<{ event: EduEvent; audience: { families: number; enquiries: number } | null }>(`/events/${id}`);
  const act = useMutation({
    mutationFn: (what: 'publish' | 'cancel') => api.post<{ event: EduEvent }>(`${url}/${what}`, { tell }),
    onSuccess: (_r, what) => {
      toast.success([what === 'publish' ? tr('Published.') : tr('The event is cancelled.'), tell && tr('The messages are being sent. The result appears here in a moment.')].filter(Boolean).join(' '));
      setTell(false);
      refresh();
      // Messages go out in the background.
      if (tell) window.setTimeout(refresh, 4000);
    },
    onError: toast.error,
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(url), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  const e = q.data?.event;
  const people = q.data?.audience;
  if (edit && e) return <EventForm event={e} onClose={() => setEdit(false)} onSaved={() => setEdit(false)} />;
  const past = !!e && e.to < todayIn(tz);
  return (
    <Modal title={e?.title ?? tr('Event')} onClose={onClose} wide>
      {!e ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this event')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-4">
          <div className="space-y-1 text-sm text-slate-700">
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone="blue">{tr(TYPES[e.type])}</Badge>
              {e.status === 'draft' ? <Badge tone="amber">{tr('Draft')}</Badge> : e.status === 'cancelled' ? <Badge tone="red">{tr('Cancelled')}</Badge> : <Badge tone="green">{tr('Published')}</Badge>}
            </p>
            <p className="font-medium text-ink">{daysText(e)}</p>
            {e.place && <p>{e.place}</p>}
            {e.text && <p className="break-words whitespace-pre-wrap">{e.text}</p>}
            <p className="text-xs text-slate-500">{[e.families && (e.batches.length ? tr('Families of {x}', { x: e.batches.map((b) => b.name).join(', ') }) : tr('All families')), e.enquiries && tr('Open enquiries'), tr('by {name}', { name: e.by })].filter(Boolean).join(' · ')}</p>
            {e.told && <p className="text-xs text-slate-500">{`${whenLabel(e.told.at, tz)}: ${toldLine(e.told)}`}</p>}
          </div>
          {e.rsvp && e.status === 'published' && (staff ? <Guests event={e} url={`${url}/guests`} /> : <p className="text-sm text-slate-700">{tr('{yes} will come, {no} will not.', { yes: e.guests.yes, no: e.guests.no })}</p>)}
          {manage && (
            <>
              {e.status !== 'cancelled' && !past && people && (
                <TellBox checked={tell} onChange={setTell} label={tr('Send a WhatsApp message to {x}', { x: [e.families && tr('{n} families', { n: people.families }), e.enquiries && tr('{n} enquiries', { n: people.enquiries })].filter(Boolean).join(', ') })} />
              )}
              <Actions>
                {e.status === 'draft' && (
                  <Button variant="ghost" className="mr-auto" aria-label={tr('Delete event')} onClick={() => confirmThen(tr('Delete {name}?', { name: e.title }), () => remove.mutate())}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
                {e.status !== 'cancelled' && (
                  <Button variant="secondary" onClick={() => setEdit(true)}>
                    {tr('Edit')}
                  </Button>
                )}
                {e.status === 'published' && !past && (
                  <Button variant="danger" loading={act.isPending && act.variables === 'cancel'} onClick={() => confirmThen(tell ? tr('Cancel {name} and tell everybody on WhatsApp?', { name: e.title }) : tr('Cancel {name}? Nobody gets a message.', { name: e.title }), () => act.mutate('cancel'), 'Cancel event')}>
                    {tr('Cancel event')}
                  </Button>
                )}
                {(e.status === 'draft' || (e.status === 'published' && tell && !past)) && (
                  <Button loading={act.isPending && act.variables === 'publish'} onClick={() => act.mutate('publish')}>
                    {e.status === 'draft' ? tr('Publish') : tr('Send')}
                  </Button>
                )}
              </Actions>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

interface Guest {
  contactId: string;
  name: string;
  phone: string;
  students: string[];
  answer: 'yes' | 'no' | null;
  via: string | null;
  came: boolean | null;
}
/** Who was invited, what they answered, and who came. */
function Guests({ event: e, url }: { event: EduEvent; url: string }) {
  const { tz, manage, refresh } = useEducation();
  const toast = useToast();
  const [f, setF] = useState({ name: '', phone: '' });
  const q = useEdu<{ guests: Guest[] }>(`/events/${e.id}/guests`);
  const add = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.post(url, f), onSuccess: () => (setF({ name: '', phone: '' }), refresh()) });
  const set = useMutation({ mutationFn: ({ id, ...c }: { id: string; answer?: 'yes' | 'no'; came?: boolean }) => api.patch(`${url}/${id}`, c), onSuccess: refresh, onError: toast.error });
  const begun = e.from <= todayIn(tz);
  const chip = (on: boolean, label: string, go: () => void) => (
    <button type="button" aria-pressed={on} disabled={!manage || set.isPending} onClick={go} className={cn('min-h-8 rounded-full border px-3 text-xs font-medium disabled:opacity-60', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 text-slate-600 hover:border-slate-400')}>
      {label}
    </button>
  );
  return (
    <section aria-label={tr('Guests')}>
      <h3 className="mb-1.5 text-sm font-medium text-slate-700">
        {tr('Guests')} <span className="font-normal text-slate-500">{tr('{yes} will come, {no} will not, {came} came', { yes: e.guests.yes, no: e.guests.no, came: e.guests.came })}</span>
      </h3>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the guests')} onRetry={() => void q.refetch()} />
      ) : (
        <ul className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 text-sm">
          {q.data.guests.map((g) => (
            <li key={g.contactId} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate text-slate-800">{g.name}</span>
                <span className="block truncate text-xs text-slate-500">{[g.students.join(', '), g.phone].filter(Boolean).join(' · ')}</span>
              </span>
              {chip(g.answer === 'yes', tr('Yes'), () => set.mutate({ id: g.contactId, answer: 'yes' }))}
              {chip(g.answer === 'no', tr('No'), () => set.mutate({ id: g.contactId, answer: 'no' }))}
              {begun && chip(!!g.came, tr('Came'), () => set.mutate({ id: g.contactId, came: !g.came }))}
            </li>
          ))}
          {!q.data.guests.length && <li className="px-3 py-3 text-slate-500">{tr('Nobody is on the list yet.')}</li>}
        </ul>
      )}
      {manage && (
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(ev) => (ev.preventDefault(), add.mutate())}>
          <Input className="w-full sm:w-44" required maxLength={120} aria-label={tr('Name')} placeholder={tr('Name')} value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} />
          <Input className="w-full sm:w-44" required type="tel" aria-label={tr('Phone')} placeholder={tr('Phone')} value={f.phone} onChange={(ev) => setF({ ...f, phone: ev.target.value })} />
          <Button type="submit" variant="secondary" loading={add.isPending}>
            {tr('Add guest')}
          </Button>
          {add.error != null && <p className="w-full text-xs text-red-600">{fieldError(add.error, 'phone') ?? errorMessage(add.error)}</p>}
        </form>
      )}
    </section>
  );
}
