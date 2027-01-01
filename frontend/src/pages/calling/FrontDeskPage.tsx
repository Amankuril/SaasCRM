import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CalendarClock, CalendarPlus, Check, CircleCheck, Footprints, Search, UserCheck, UserX } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { clockIn, dayIn, leadLabel, whenIn } from '../../components/booking';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Select, cn, errorMessage, fieldError, segment } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type Appointment, type BookingSetup } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { AppointmentDialog } from '../audience/AppointmentDialog';
import { LeadDrawer } from './LeadDrawer';
import { StatusPill, useRmSettings } from './shared';

interface Item {
  id: string;
  name: string;
  phone: string | null;
  contactId: string;
  leadStatus: string | null;
  service: string;
  startAt: string;
  durationMinutes: number;
  status: string;
  source: string;
  reply: string | null;
  doctorId: string | null;
  doctor: string | null;
  payment: { status: string; amount: number; currency: string } | null;
  rescheduledFrom: string | null;
  reminders: { minutes: number; at: string }[];
}

type Tone = 'gray' | 'green' | 'amber' | 'red' | 'blue';
const STATUS: Record<string, { label: string; tone: Tone }> = {
  requested: { label: 'Requested', tone: 'amber' },
  scheduled: { label: 'Booked', tone: 'blue' },
  confirmed: { label: 'Confirmed', tone: 'green' },
  checked_in: { label: 'Arrived', tone: 'green' },
  completed: { label: 'Attended', tone: 'gray' },
  cancelled: { label: 'Cancelled', tone: 'red' },
  no_show: { label: 'No-show', tone: 'red' },
};
/** The four counts on top; each one also filters the list. */
const GROUPS = [
  { key: 'booked', label: 'Booked', of: ['requested', 'scheduled', 'confirmed', 'checked_in'] },
  { key: 'attended', label: 'Attended', of: ['completed'] },
  { key: 'no_show', label: 'No-show', of: ['no_show'] },
  { key: 'cancelled', label: 'Cancelled', of: ['cancelled'] },
] as const;
const WORDS = {
  clinic: { who: 'patients', person: 'Doctor', any: 'Any doctor' },
  education: { who: 'students and parents', person: 'Counsellor or teacher', any: 'Anyone' },
  general: { who: 'customers', person: 'Staff', any: 'Anyone' },
};

/** The day's bookings: who is coming, who came, who did not. */
export function FrontDeskPage() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const tz = workspace.timezone;
  const words = WORDS[workspace.panel];
  const inCalling = useLocation().pathname.includes('/calling/');
  const today = dayIn(tz);
  const tomorrow = dayIn(tz, Date.now() + 86_400_000);
  const [date, setDate] = useState(today);
  const [find, setFind] = useState('');
  const [group, setGroup] = useState<(typeof GROUPS)[number]['key'] | null>(null);
  const [lead, setLead] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'new' | 'walkin' | Appointment | null>(null);
  const statuses = useRmSettings().data?.integration.statuses;
  const q = useQuery({ queryKey: ['front-desk', workspace.id, date], queryFn: () => api.get<{ date: string; items: Item[] }>(`/workspaces/${workspace.id}/clinic/today?date=${date}`), refetchInterval: 30_000 });
  const refresh = () => {
    for (const key of ['front-desk', 'appointments', 'dashboard']) void qc.invalidateQueries({ queryKey: [key, workspace.id] });
  };
  const set = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; status: string }) => api.patch(`/workspaces/${workspace.id}/appointments/${p.id}`, { status: p.status }), onSuccess: refresh });
  const open = useMutation({
    mutationFn: async (a: Item) => {
      const r = await api.get<{ appointments: Appointment[] }>(`/workspaces/${workspace.id}/appointments?${new URLSearchParams({ from: a.startAt, to: a.startAt, limit: '200' })}`);
      return r.appointments.find((x) => x.id === a.id) ?? null;
    },
    onSuccess: (a) => (a ? setDialog(a) : refresh()),
  });
  const offer = useMutation({
    mutationFn: (a: Item) => api.post<{ results: { sent: boolean; reason?: string }[] }>(`/workspaces/${workspace.id}/clinic/offers`, { ids: [a.id], why: 'no_show' }),
    onSuccess: (r, a) => (r.results[0]?.sent ? toast.success(`${a.name} was asked on WhatsApp to choose a new time`) : toast.error(`Not sent to ${a.name}. ${r.results[0]?.reason ?? ''}`)),
  });

  const all = q.data?.items ?? [];
  const text = find.trim().toLowerCase();
  const digits = text.replace(/\D/g, '');
  const found = all.filter((a) => !text || [a.name, a.service, a.doctor ?? ''].some((v) => v.toLowerCase().includes(text)) || (digits.length >= 3 && !!a.phone?.includes(digits)));
  const inGroup = (key: (typeof GROUPS)[number]['key']) => found.filter((a) => (GROUPS.find((g) => g.key === key)!.of as readonly string[]).includes(a.status));
  const items = group ? inGroup(group) : found;
  const waiting = found.filter((a) => a.status === 'requested').length;
  const edit = can('contacts:manage') && workspace.status !== 'suspended';
  const error = set.error ?? open.error ?? offer.error;

  return (
    <div className={cn(!inCalling && 'min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-6')}>
      <PageHeader
        title="Front desk"
        description={`The ${words.who} of the day. Mark who came and who did not.`}
        actions={
          edit && (
            <>
              {/* A clinic gives walk-ins a token in its OPD queue. */}
              {workspace.panel === 'clinic' ? (
                <LinkButton to={`/w/${workspace.id}/practice/queue`}>
                  <Footprints className="size-4" /> Walk-in
                </LinkButton>
              ) : (
                <Button variant="secondary" onClick={() => setDialog('walkin')}>
                  <Footprints className="size-4" /> Walk-in
                </Button>
              )}
              <Button onClick={() => setDialog('new')}>
                <CalendarPlus className="size-4" /> Book
              </Button>
            </>
          )
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl border border-slate-200 bg-surface p-1" role="group" aria-label="Day">
          {(
            [
              [today, 'Today'],
              [tomorrow, 'Tomorrow'],
            ] as const
          ).map(([day, label]) => (
            <button key={label} type="button" aria-pressed={date === day} onClick={() => setDate(day)} className={cn('min-h-8 px-3.5 py-1.5 text-sm', segment(date === day))}>
              {label}
            </button>
          ))}
        </div>
        <Input type="date" className={cn('w-40', date !== today && date !== tomorrow && 'border-brand-600 ring-1 ring-brand-600')} value={date} onChange={(e) => setDate(e.target.value || today)} aria-label="Another date" />
        <div className="relative w-full sm:ml-auto sm:w-72">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
          <Input aria-label="Search the day" placeholder="Name, phone or service" value={find} onChange={(e) => setFind(e.target.value)} className="pl-9" />
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {GROUPS.map((g) => {
          const on = group === g.key;
          return (
            <button
              key={g.key}
              type="button"
              aria-pressed={on}
              onClick={() => setGroup(on ? null : g.key)}
              className={cn('rounded-2xl border bg-surface px-4 py-3.5 text-left transition-[border-color,box-shadow,translate] hover:-translate-y-0.5 hover:shadow-card-lift', on ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200')}
            >
              <span className="block text-2xl font-semibold text-ink tabular-nums">{q.data ? inGroup(g.key).length : '–'}</span>
              <span className="text-sm font-medium text-slate-600">{g.label}</span>
            </button>
          );
        })}
      </div>

      {waiting > 0 && (
        <div className="mb-4">
          <Alert tone="info">
            {waiting} {waiting === 1 ? 'booking is' : 'bookings are'} waiting for you to accept.
          </Alert>
        </div>
      )}
      {error != null && (
        <div className="mb-4">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}

      {q.isPending ? (
        <Card className="p-4">
          <SkeletonRows />
        </Card>
      ) : q.error ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : !items.length ? (
        <Card>
          <EmptyState icon={<CalendarCheck className="size-5" />} title={all.length ? 'Nobody matches' : 'No bookings on this day'}>
            {all.length ? 'Clear the search or the selected count.' : 'Bookings from your link, WhatsApp and your team appear here.'}
          </EmptyState>
        </Card>
      ) : (
        <ul className="grid gap-3 xl:grid-cols-2">
          {items.map((a) => (
            <li key={a.id}>
              <BookingRow
                item={a}
                tz={tz}
                pill={a.leadStatus ? <StatusPill status={a.leadStatus} statuses={statuses} /> : null}
                name={
                  inCalling ? (
                    <button type="button" className="text-left font-medium text-ink hover:underline" onClick={() => setLead(a.contactId)}>
                      {a.name}
                    </button>
                  ) : (
                    <Link to={`/w/${workspace.id}/contacts/${a.contactId}`} className="font-medium text-ink hover:underline">
                      {a.name}
                    </Link>
                  )
                }
              >
                {edit && (
                  <Actions
                    item={a}
                    busy={(set.isPending && set.variables.id === a.id) || (offer.isPending && offer.variables.id === a.id)}
                    onStatus={(status) => set.mutate({ id: a.id, status })}
                    onOffer={() => confirmThen(`Ask ${a.name} on WhatsApp to choose a new time?`, () => offer.mutate(a), 'Yes, send it')}
                    onOpen={() => open.mutate(a)}
                  />
                )}
              </BookingRow>
            </li>
          ))}
        </ul>
      )}

      {lead && <LeadDrawer id={lead} onClose={() => setLead(null)} />}
      {dialog === 'walkin' && <WalkIn onClose={() => setDialog(null)} onDone={() => (setDialog(null), setDate(today), refresh())} />}
      {dialog !== null && dialog !== 'walkin' && <AppointmentDialog appointment={dialog === 'new' ? null : dialog} defaultAt={new Date(`${date}T12:00:00Z`)} onClose={() => (setDialog(null), refresh())} />}
    </div>
  );
}

function BookingRow({ item: a, tz, name, pill, children }: { item: Item; tz: string; name: ReactNode; pill: ReactNode; children?: ReactNode }) {
  const over = ['cancelled', 'no_show', 'completed'].includes(a.status);
  return (
    <article className={cn('h-full rounded-2xl border border-l-8 bg-surface p-4', over ? 'border-slate-200' : 'border-slate-200 border-l-brand-600')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-base font-semibold text-ink tabular-nums">
          {clockIn(a.startAt, tz)} <span className="text-sm font-normal text-slate-500">{a.durationMinutes} min</span>
        </p>
        <span className="flex flex-wrap items-center gap-1.5">
          {pill}
          <Badge tone={STATUS[a.status]?.tone}>{STATUS[a.status]?.label ?? a.status}</Badge>
        </span>
      </div>
      <p className="mt-1 text-sm">
        {name} <span className="text-slate-600 tabular-nums">{formatPhone(a.phone)}</span>
      </p>
      <p className="text-sm text-slate-700">
        {a.service}
        {a.doctor && ` with ${a.doctor}`}
      </p>
      <div className="mt-1 space-y-0.5 text-xs text-slate-500">
        {a.reply === 'reschedule' && !over && <p className="font-medium text-amber-700">Wants another time</p>}
        {a.reply === 'confirmed' && !over && <p className="font-medium text-emerald-700">Said on WhatsApp they are coming</p>}
        {a.rescheduledFrom && <p>Moved from {whenIn(a.rescheduledFrom, tz)}</p>}
        {a.payment && <p>{a.payment.status === 'paid' ? 'Paid online' : 'Online payment not received, collect at visit'}: {new Intl.NumberFormat('en-IN', { style: 'currency', currency: a.payment.currency }).format(a.payment.amount / 100)}</p>}
        {a.reminders.map((r) => (
          <p key={r.minutes}>
            WhatsApp reminder {leadLabel(r.minutes)} before: {whenIn(r.at, tz)}
          </p>
        ))}
      </div>
      {children}
    </article>
  );
}

function Actions({ item: a, busy, onStatus, onOffer, onOpen }: { item: Item; busy: boolean; onStatus: (s: string) => void; onOffer: () => void; onOpen: () => void }) {
  const coming = ['scheduled', 'confirmed'].includes(a.status);
  const early = new Date(a.startAt).getTime() > Date.now();
  const noShow = () => (early ? confirmThen(`${a.name}'s time has not come yet. Mark as no-show anyway?`, () => onStatus('no_show'), 'Yes, no-show') : onStatus('no_show'));
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {a.status === 'requested' && (
        <Button disabled={busy} onClick={() => onStatus('scheduled')}>
          <Check className="size-4" /> Accept
        </Button>
      )}
      {coming && (
        <Button variant="secondary" disabled={busy} onClick={() => onStatus('checked_in')}>
          <UserCheck className="size-4" /> Arrived
        </Button>
      )}
      {(coming || a.status === 'checked_in') && (
        <Button variant="secondary" disabled={busy} onClick={() => onStatus('completed')}>
          <CircleCheck className="size-4" /> Mark attended
        </Button>
      )}
      {(coming || a.status === 'requested') && (
        <Button variant="secondary" disabled={busy} onClick={noShow}>
          <UserX className="size-4" /> Mark no-show
        </Button>
      )}
      {a.status === 'no_show' && (
        <Button variant="secondary" disabled={busy} onClick={onOffer}>
          <CalendarClock className="size-4" /> Offer a new time
        </Button>
      )}
      <Button variant="ghost" disabled={busy} onClick={onOpen}>
        {coming || a.status === 'requested' ? 'Reschedule or cancel' : 'Details'}
      </Button>
    </div>
  );
}

/** Someone who came without a booking: booked for now and marked as arrived. */
function WalkIn({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const words = WORDS[workspace.panel];
  const setup = useQuery({ queryKey: ['clinic', workspace.id], queryFn: () => api.get<BookingSetup>(`/workspaces/${workspace.id}/clinic`) });
  const services = (setup.data?.services ?? []).filter((s) => s.active);
  const [f, setF] = useState({ name: '', phone: '', serviceId: '', service: '', doctorId: '' });
  const svc = services.find((s) => s.id === f.serviceId) ?? services[0];
  const people = (setup.data?.doctors ?? []).filter((d) => d.active && (!svc?.doctorIds.length || svc.doctorIds.includes(d.id)));
  const save = useMutation({
    meta: { done: 'Walk-in added' },
    mutationFn: async () => {
      const r = await api.post<{ appointment: { id: string } }>(`/workspaces/${workspace.id}/appointments`, { phone: f.phone, name: f.name, service: svc?.name ?? f.service, serviceId: svc?.id ?? null, doctorId: f.doctorId || null, startAt: new Date().toISOString(), durationMinutes: svc?.durationMinutes ?? 30, allowOverlap: true });
      await api.patch(`/workspaces/${workspace.id}/appointments/${r.appointment.id}`, { status: 'checked_in' });
    },
    onSuccess: onDone,
  });
  return (
    <Modal title="Walk-in" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">Booked for now and marked as arrived.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor="w-name" error={fieldError(save.error, 'name')}>
            <Input id="w-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus />
          </Field>
          <Field label="Mobile" htmlFor="w-phone" error={fieldError(save.error, 'phone')}>
            <Input id="w-phone" type="tel" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required />
          </Field>
          <Field label="Service" htmlFor="w-service" error={fieldError(save.error, 'service')}>
            {services.length ? (
              <Select id="w-service" value={svc?.id} onChange={(e) => setF({ ...f, serviceId: e.target.value, doctorId: '' })}>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.durationMinutes} min)
                  </option>
                ))}
              </Select>
            ) : (
              <Input id="w-service" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} required />
            )}
          </Field>
          {people.length > 0 && (
            <Field label={words.person} htmlFor="w-person">
              <Select id="w-person" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value })}>
                <option value="">{words.any}</option>
                {people.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {save.error != null && !fieldError(save.error, 'phone') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={setup.isPending}>
            Add walk-in
          </Button>
        </div>
      </form>
    </Modal>
  );
}
