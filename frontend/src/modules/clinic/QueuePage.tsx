import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarPlus, Footprints, Stethoscope } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { clockIn, dayIn } from '../../components/booking';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { BookDialog, PatientForm, WalkInDialog, WithPatient } from './dialogs';
import { DoctorNotLinked, VisitBadge, aboutPatient, firstError, useClinic, useSetup, type Patient, type PatientRef } from './shared';

export interface QueueEntry {
  key: string;
  visitId: string | null;
  appointmentId: string | null;
  token: number | null;
  patient: PatientRef | null;
  name: string;
  phone?: string | null;
  contactId?: string;
  doctor: { id: string; name: string } | null;
  service: string;
  startAt: string | null;
  arrivedAt: string | null;
  startedAt: string | null;
  status: string;
}
interface Queue {
  day: string;
  today: string;
  linked: boolean;
  doctors: { id: string; name: string }[];
  entries: QueueEntry[];
}

const RANK: Record<string, number> = { with_doctor: 0, waiting: 1, arrived: 2, requested: 3, booked: 3, confirmed: 3, done: 4, no_show: 5, left: 5 };
const order = (a: QueueEntry, b: QueueEntry) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || (a.token ?? 0) - (b.token ?? 0) || (a.startAt ?? '').localeCompare(b.startAt ?? '');

export function useQueue(day: string) {
  const { base, key } = useClinic();
  return useQuery({ queryKey: key('queue', day), queryFn: () => api.get<Queue>(`${base}/queue?day=${day}`), refetchInterval: 60_000 });
}

export function QueuePage() {
  const { tz, manage, doctor } = useClinic();
  const [day, setDay] = useState(dayIn(tz));
  const [who, setWho] = useState('all');
  const [dialog, setDialog] = useState<'walkin' | 'book' | null>(null);
  const q = useQueue(day);
  const close = () => setDialog(null);
  const entries = (q.data?.entries ?? []).filter((e) => who === 'all' || (e.doctor?.id ?? 'none') === who).sort(order);
  const open = (id: string) => (q.data?.entries ?? []).filter((e) => (id === 'all' || (e.doctor?.id ?? 'none') === id) && (RANK[e.status] ?? 9) < 4).length;
  return (
    <>
      <PageHeader
        title={tr('OPD queue')}
        actions={
          <>
            <Input type="date" className="w-40" aria-label={tr('Day')} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
            {manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog('book')}>
                  <CalendarPlus className="size-4" />{' '}{tr('Book')}
                </Button>
                <Button onClick={() => setDialog('walkin')}>
                  <Footprints className="size-4" />{' '}{tr('Walk-in')}
                </Button>
              </>
            )}
          </>
        }
      />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the queue')} onRetry={() => void q.refetch()} />
      ) : !q.data.linked ? (
        <DoctorNotLinked />
      ) : (
        <>
          {q.data.doctors.length > 1 && (
            <div className="mb-3">
              <Tabs label={tr('Doctor')} value={who} onChange={setWho} tabs={[{ value: 'all', label: doctor ? tr('All') : tr('All doctors'), count: open('all') }, ...q.data.doctors.map((d) => ({ value: d.id, label: d.name, count: open(d.id) })), ...(q.data.entries.some((e) => !e.doctor) ? [{ value: 'none', label: tr('No doctor yet'), count: open('none') }] : [])]} />
            </div>
          )}
          <Card className="overflow-hidden">
            {entries.length ? (
              <QueueList entries={entries} isToday={q.data.day === q.data.today} />
            ) : (
              <EmptyState icon={<Stethoscope className="size-5" />} title={day === q.data.today ? tr('Nobody in the queue yet') : tr('Nothing on this day')}>
                {manage ? tr('Bookings show up here on their day. Add people without a booking with Walk-in.') : tr('Booked and waiting patients show up here.')}
              </EmptyState>
            )}
          </Card>
        </>
      )}
      {dialog === 'walkin' && (
        <WithPatient title={tr('Who came in?')} onClose={close}>
          {(p) => <WalkInDialog patient={p} onClose={close} />}
        </WithPatient>
      )}
      {dialog === 'book' && (
        <WithPatient title={tr('Who is the appointment for?')} onClose={close}>
          {(p) => <BookDialog who={{ name: p.name, patientId: p.id }} onClose={close} />}
        </WithPatient>
      )}
    </>
  );
}

export function QueueList({ entries, isToday }: { entries: QueueEntry[]; isToday: boolean }) {
  const { base, home, tz, manage, write, workspace, refresh } = useClinic();
  const toast = useToast();
  const navigate = useNavigate();
  const setup = useSetup();
  const [arriving, setArriving] = useState<QueueEntry | null>(null);
  const move = useMutation({ mutationFn: (p: { id: string; status: string; open?: string }) => api.post(`${base}/visits/${p.id}/status`, { status: p.status }), onSuccess: (_r, p) => p.open && navigate(p.open), onSettled: refresh });
  const booking = useMutation({ mutationFn: (p: { id: string; status: string }) => api.patch(`/workspaces/${workspace.id}/appointments/${p.id}`, { status: p.status }), onSettled: refresh });
  const checkIn = useMutation({
    mutationFn: (e: QueueEntry) => api.post<{ visit: { token: number } }>(`${base}/queue/checkin`, { appointmentId: e.appointmentId }),
    onSuccess: (r, e) => toast.success(tr('{name} has token {token}', { name: e.name, token: r.visit.token })),
    onSettled: refresh,
  });
  const error = move.error ?? booking.error ?? checkIn.error;
  const busy = move.isPending || booking.isPending || checkIn.isPending;
  const act = manage || write;
  return (
    <>
      {error && (
        <div className="p-3">
          <Alert>{firstError(error)}</Alert>
        </div>
      )}
      <ul className="divide-y divide-slate-100">
        {entries.map((e) => {
          const page = e.patient ? `${home}/practice/patients/${e.patient.id}` : null;
          const step = (label: string, status: string, variant: 'primary' | 'secondary' | 'ghost' = 'secondary', open?: string) => (
            <Button key={label} variant={variant} disabled={busy} onClick={() => (move.reset(), move.mutate({ id: e.visitId!, status, open }))}>
              {tr(label)}
            </Button>
          );
          const needsPerson = !e.patient || (!e.doctor && !!setup.data?.doctors.length);
          return (
            <li key={e.key} className={cn('flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3', e.status === 'with_doctor' && 'bg-emerald-50/50')}>
              <span className={cn('flex h-11 w-14 shrink-0 items-center justify-center rounded-xl text-center font-semibold tabular-nums', e.token ? 'bg-brand-600 text-lg text-white' : 'bg-slate-100 text-xs text-slate-600')} title={e.token ? tr('Token {token}', { token: e.token }) : tr('Booked time')}>
                {e.token ?? (e.startAt ? clockIn(e.startAt, tz) : '')}
              </span>
              <div className="min-w-0 flex-1 basis-44">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                  {page ? (
                    <Link to={page} className="truncate hover:underline">
                      {e.name}
                    </Link>
                  ) : (
                    <span className="truncate">{e.name}</span>
                  )}
                  <VisitBadge status={e.status} />
                </p>
                <p className="truncate text-xs text-slate-500">
                  {[e.service, e.doctor?.name, e.token && e.startAt ? tr('booked {time}', { time: clockIn(e.startAt, tz) }) : e.visitId && !e.appointmentId ? tr('walk-in') : '', e.arrivedAt && e.status === 'waiting' ? tr('came {time}', { time: clockIn(e.arrivedAt, tz) }) : '', formatPhone(e.phone)].filter(Boolean).join(' · ')}
                </p>
              </div>
              {act && (
                <div className="flex flex-wrap gap-2">
                  {e.visitId ? (
                    <>
                      {e.status === 'waiting' && [step(write && !manage ? 'Start visit' : 'Send in', 'with_doctor', 'primary', write && page ? page : undefined), step('Left', 'left', 'ghost')]}
                      {e.status === 'with_doctor' && [step('Done', 'done', 'primary'), step('Back to waiting', 'waiting', 'ghost')]}
                      {e.status === 'done' && step('Reopen', 'with_doctor', 'ghost')}
                      {e.status === 'left' && step('Came back', 'waiting', 'ghost')}
                    </>
                  ) : (
                    manage && (
                      <>
                        {e.status === 'requested' && (
                          <Button variant="secondary" disabled={busy} onClick={() => booking.mutate({ id: e.appointmentId!, status: 'scheduled' })}>
                            {tr('Accept')}
                          </Button>
                        )}
                        {isToday && ['requested', 'booked', 'confirmed', 'arrived'].includes(e.status) && (
                          <Button disabled={busy} onClick={() => (checkIn.reset(), needsPerson ? setArriving(e) : checkIn.mutate(e))}>
                            {tr('Check in')}
                          </Button>
                        )}
                        {['booked', 'confirmed'].includes(e.status) && e.startAt && new Date(e.startAt).getTime() < Date.now() && (
                          <Button variant="ghost" disabled={busy} onClick={() => booking.mutate({ id: e.appointmentId!, status: 'no_show' })}>
                            {tr('Did not come')}
                          </Button>
                        )}
                        {e.status === 'no_show' && (
                          <Button variant="ghost" disabled={busy} onClick={() => booking.mutate({ id: e.appointmentId!, status: 'scheduled' })}>
                            {tr('Undo')}
                          </Button>
                        )}
                      </>
                    )
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {arriving && <CheckInDialog entry={arriving} onClose={() => setArriving(null)} />}
    </>
  );
}

/** A booking made by phone number: which family member is it, and with which doctor? */
function CheckInDialog({ entry, onClose }: { entry: QueueEntry; onClose: () => void }) {
  const { base, key, refresh } = useClinic();
  const toast = useToast();
  const setup = useSetup();
  const family = useQuery({ queryKey: key('patients', 'family', entry.contactId), queryFn: () => api.get<{ patients: Patient[] }>(`${base}/patients?contactId=${entry.contactId}`), enabled: !entry.patient });
  const [patientId, setPatientId] = useState(entry.patient?.id ?? '');
  const [doctorId, setDoctorId] = useState(entry.doctor?.id ?? '');
  const [adding, setAdding] = useState(false);
  const save = useMutation({
    mutationFn: () => api.post<{ visit: { token: number } }>(`${base}/queue/checkin`, { appointmentId: entry.appointmentId, patientId, doctorId: doctorId || null }),
    onSuccess: (r) => {
      refresh();
      toast.success(tr('Token {token}', { token: r.visit.token }));
      onClose();
    },
  });
  if (adding) return <PatientForm contact={{ id: entry.contactId!, name: entry.name, phone: entry.phone ?? '' }} onClose={() => setAdding(false)} onSaved={(p) => (setPatientId(p.id), setAdding(false))} />;
  const needDoctor = !entry.doctor && !!setup.data?.doctors.length;
  return (
    <Modal title={tr('Check in {name}', { name: entry.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        {!entry.patient && (
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-sm font-medium text-slate-700">{tr('Who is the visit for?')}</legend>
            {family.isPending ? (
              <Spinner />
            ) : family.error ? (
              <Alert>{firstError(family.error)}</Alert>
            ) : (
              family.data.patients.map((p) => (
                <label key={p.id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm', patientId === p.id ? 'border-brand-600 bg-slate-50' : 'border-slate-200')}>
                  <input type="radio" name="patient" className="accent-[var(--brand)]" checked={patientId === p.id} onChange={() => setPatientId(p.id)} />
                  <span>
                    <span className="block font-medium text-ink">{p.name}</span>
                    <span className="block text-xs text-slate-500">{[tr('No. {number}', { number: p.number }), aboutPatient(p)].filter(Boolean).join(' · ')}</span>
                  </span>
                </label>
              ))
            )}
            {!family.isPending && !family.data?.patients.length && <p className="text-sm text-slate-600">{tr('This number has no patient yet.')}</p>}
            <Button type="button" variant="secondary" onClick={() => setAdding(true)}>
              {tr('Add a patient on this number')}
            </Button>
          </fieldset>
        )}
        {needDoctor && (
          <Field label={tr('Doctor')} htmlFor="ci-doctor">
            <Select id="ci-doctor" required value={doctorId} onChange={(e) => setDoctorId(e.target.value)}>
              <option value="">{tr('Choose a doctor')}</option>
              {setup.data!.doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!patientId || (needDoctor && !doctorId)}>
            {tr('Give token')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
