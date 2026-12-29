import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, Plus } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { LeadDrawer } from './LeadDrawer';
import { StatusPill, useRmSettings } from './shared';

interface Item { id: string; name: string; phone: string | null; contactId: string; leadStatus: string | null; service: string; startAt: string; durationMinutes: number; status: string; source: string; reply: string | null; doctorId: string | null; doctor: string | null }
export interface ClinicData {
  settings: { bookingEnabled: boolean; bookingUrl: string } & Record<string, unknown>;
  doctors: { id: string; name: string; specialty: string; active: boolean }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[]; active: boolean; bookable: boolean }[];
}

const STATUS: Record<string, { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  requested: { label: 'Requested', tone: 'amber' },
  scheduled: { label: 'Booked', tone: 'blue' },
  confirmed: { label: 'Confirmed', tone: 'green' },
  checked_in: { label: 'Arrived', tone: 'green' },
  completed: { label: 'Visited', tone: 'gray' },
  cancelled: { label: 'Cancelled', tone: 'red' },
  no_show: { label: 'No-show', tone: 'red' },
};
const time = (v: string) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(v));
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function FrontDeskPage() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const [date, setDate] = useState(todayIso);
  const [open, setOpen] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const statuses = useRmSettings().data?.integration.statuses;
  const q = useQuery({ queryKey: ['front-desk', workspace.id, date], queryFn: () => api.get<{ date: string; items: Item[] }>(`/workspaces/${workspace.id}/clinic/today?date=${date}`), refetchInterval: 30_000 });
  const clinic = useQuery({ queryKey: ['clinic', workspace.id], queryFn: () => api.get<ClinicData>(`/workspaces/${workspace.id}/clinic`) });
  const set = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; status: string }) => api.patch(`/workspaces/${workspace.id}/appointments/${p.id}`, { status: p.status }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['front-desk', workspace.id] }) });
  const items = q.data?.items ?? [];
  const groups = new Map<string, Item[]>();
  for (const a of items) groups.set(a.doctor ?? 'Any doctor', [...(groups.get(a.doctor ?? 'Any doctor') ?? []), a]);
  const edit = can('contacts:manage');
  const count = (s: string) => items.filter((a) => a.status === s).length;
  return (
    <>
      <PageHeader
        title="Front desk"
        description="Today's patients by doctor. Mark arrivals, visits and no-shows; the lead status in RMDialer follows."
        actions={
          <>
            <Input type="date" className="w-44" value={date} onChange={(e) => setDate(e.target.value || todayIso())} aria-label="Date" />
            {edit && <Button onClick={() => setBooking(true)}><Plus className="size-4" /> Book</Button>}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Badge>{items.length} total</Badge>
        <Badge tone="green">{count('confirmed')} confirmed</Badge>
        <Badge tone="green">{count('checked_in')} arrived</Badge>
        <Badge>{count('completed')} visited</Badge>
        <Badge tone="red">{count('no_show')} no-show</Badge>
        {count('requested') > 0 && <Badge tone="amber">{count('requested')} waiting for approval</Badge>}
      </div>
      {set.error && <div className="mb-3"><Alert>{errorMessage(set.error)}</Alert></div>}
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : !items.length ? (
        <Card><EmptyState icon={<CalendarCheck className="size-5" />} title="No appointments on this day" /></Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-2">
          {[...groups.entries()].map(([doctor, list]) => (
            <Card key={doctor}>
              <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-medium">{doctor} <span className="text-slate-400">· {list.length}</span></h2>
              <ul className="divide-y divide-slate-100">
                {list.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                    <span className="w-16 font-medium tabular-nums">{time(a.startAt)}</span>
                    <button className="min-w-40 flex-1 text-left" onClick={() => setOpen(a.contactId)}>
                      <span className="block truncate font-medium text-ink">{a.name}</span>
                      <span className="text-xs text-slate-500">{a.service} · {formatPhone(a.phone)}{a.reply === 'reschedule' && ' · wants to reschedule'}</span>
                    </button>
                    {a.leadStatus && <StatusPill status={a.leadStatus} statuses={statuses} />}
                    <Badge tone={STATUS[a.status]?.tone}>{STATUS[a.status]?.label ?? a.status}</Badge>
                    {edit && (
                      <span className="flex gap-1">
                        {a.status === 'requested' && <Button variant="secondary" onClick={() => set.mutate({ id: a.id, status: 'scheduled' })}>Accept</Button>}
                        {['scheduled', 'confirmed'].includes(a.status) && <Button variant="secondary" onClick={() => set.mutate({ id: a.id, status: 'checked_in' })}>Arrived</Button>}
                        {a.status === 'checked_in' && <Button variant="secondary" onClick={() => set.mutate({ id: a.id, status: 'completed' })}>Visit done</Button>}
                        {['scheduled', 'confirmed', 'requested'].includes(a.status) && <Button variant="ghost" onClick={() => set.mutate({ id: a.id, status: 'no_show' })}>No-show</Button>}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
      {booking && clinic.data && <BookModal clinic={clinic.data} date={date} onClose={() => setBooking(false)} onDone={() => (setBooking(false), void qc.invalidateQueries({ queryKey: ['front-desk', workspace.id] }))} />}
    </>
  );
}

function BookModal({ clinic, date: initial, onClose, onDone }: { clinic: ClinicData; date: string; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const services = clinic.services.filter((s) => s.active);
  const [f, setF] = useState({ name: '', phone: '', serviceId: services[0]?.id ?? '', doctorId: '', date: initial, startAt: '', service: '' });
  const svc = services.find((s) => s.id === f.serviceId);
  const doctors = clinic.doctors.filter((d) => d.active && (!svc?.doctorIds.length || svc.doctorIds.includes(d.id)));
  const slots = useQuery({
    queryKey: ['clinic-slots', workspace.id, f.date, f.serviceId, f.doctorId],
    queryFn: () => api.get<{ slots: { startAt: string; doctorIds: string[] }[] }>(`/workspaces/${workspace.id}/clinic/slots?date=${f.date}${f.serviceId ? `&serviceId=${f.serviceId}` : ''}${f.doctorId ? `&doctorId=${f.doctorId}` : ''}`),
    enabled: !!f.date,
  });
  const save = useMutation({
    mutationFn: () => {
      const slot = slots.data?.slots.find((s) => s.startAt === f.startAt);
      return api.post(`/workspaces/${workspace.id}/appointments`, { phone: f.phone, name: f.name, service: svc?.name ?? (f.service || 'Consultation'), serviceId: svc?.id ?? null, doctorId: f.doctorId || slot?.doctorIds[0] || null, startAt: f.startAt, durationMinutes: svc?.durationMinutes ?? 30, source: 'calling' });
    },
    onSuccess: onDone,
  });
  return (
    <Modal title="Book appointment" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Patient name" htmlFor="b-name"><Input id="b-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label="Mobile" htmlFor="b-phone" error={fieldError(save.error, 'phone')}><Input id="b-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required inputMode="tel" /></Field>
        </div>
        {services.length ? (
          <Field label="Service" htmlFor="b-svc">
            <Select id="b-svc" value={f.serviceId} onChange={(e) => setF({ ...f, serviceId: e.target.value, startAt: '' })}>
              {services.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.durationMinutes} min)</option>)}
            </Select>
          </Field>
        ) : (
          <Field label="Service" htmlFor="b-svc2"><Input id="b-svc2" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} placeholder="Consultation" /></Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Doctor" htmlFor="b-doc">
            <Select id="b-doc" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value, startAt: '' })}>
              <option value="">Any free doctor</option>
              {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <Field label="Date" htmlFor="b-date"><Input id="b-date" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value, startAt: '' })} /></Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Time</p>
          {slots.isLoading ? <p className="text-sm text-slate-400">Loading free times…</p> : !slots.data?.slots.length ? <p className="text-sm text-slate-500">No free time on this day.</p> : (
            <div className="flex flex-wrap gap-1.5">
              {slots.data.slots.map((s) => (
                <button key={s.startAt} type="button" onClick={() => setF({ ...f, startAt: s.startAt })} className={f.startAt === s.startAt ? 'rounded-md bg-brand-600 px-2.5 py-1 text-sm text-white' : 'rounded-md border border-slate-300 px-2.5 py-1 text-sm hover:border-slate-400'}>
                  {time(s.startAt)}
                </button>
              ))}
            </div>
          )}
        </div>
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!f.startAt}>Book</Button>
        </div>
      </form>
    </Modal>
  );
}
