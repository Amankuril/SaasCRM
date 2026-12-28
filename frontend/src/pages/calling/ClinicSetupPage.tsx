import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, LoadError, PageHeader, Select, Spinner, Toggle, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type MessageTemplate } from '../../lib/api';
import { useRmSettings, when } from './shared';

interface Hours { days: number[]; start: string; end: string; breakStart: string; breakEnd: string }
interface Settings {
  bookingEnabled: boolean;
  requireApproval: boolean;
  hours: Hours;
  slotMinutes: number;
  noticeMinutes: number;
  maxDaysAhead: number;
  parallel: number;
  intro: string;
  address: string;
  reminder24h: { enabled: boolean; templateId: string | null };
  reminder2h: { enabled: boolean; templateId: string | null };
  confirmation: { enabled: boolean; templateId: string | null };
  statusMap: { booked: string; completed: string; noShow: string; cancelled: string };
  bookingUrl: string;
}
interface Clinic {
  settings: Settings;
  doctors: { id: string; name: string; specialty: string; branch: string; active: boolean }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[]; bookable: boolean; active: boolean }[];
  blocked: { id: string; doctorId: string | null; from: string; to: string; reason: string }[];
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function ClinicSetupPage() {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['clinic', workspace.id], queryFn: () => api.get<Clinic>(`/workspaces/${workspace.id}/clinic`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  return <Setup data={q.data!} />;
}

function Setup({ data }: { data: Clinic }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const base = `/workspaces/${workspace.id}/clinic`;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['clinic', workspace.id] });
  const rm = useRmSettings().data;
  const [s, setS] = useState(data.settings);
  const save = useMutation({ mutationFn: () => api.put(`${base}/settings`, { ...s, bookingUrl: undefined }), onSuccess: refresh });
  const [doc, setDoc] = useState({ name: '', specialty: '' });
  const addDoc = useMutation({ mutationFn: () => api.post(`${base}/doctors`, doc), onSuccess: () => (setDoc({ name: '', specialty: '' }), refresh()) });
  const [svc, setSvc] = useState({ name: '', durationMinutes: 30, price: '' });
  const addSvc = useMutation({ mutationFn: () => api.post(`${base}/services`, { name: svc.name, durationMinutes: svc.durationMinutes, price: svc.price === '' ? null : Number(svc.price) }), onSuccess: () => (setSvc({ name: '', durationMinutes: 30, price: '' }), refresh()) });
  const [block, setBlock] = useState({ doctorId: '', from: '', to: '', reason: '' });
  const addBlock = useMutation({ mutationFn: () => api.post(`${base}/blocked`, { doctorId: block.doctorId || null, from: new Date(block.from).toISOString(), to: new Date(block.to).toISOString(), reason: block.reason }), onSuccess: () => (setBlock({ doctorId: '', from: '', to: '', reason: '' }), refresh()) });
  const del = useMutation({ mutationFn: (path: string) => api.delete(`${base}/${path}`), onSuccess: refresh });
  const updSvcDoctors = useMutation({ mutationFn: (p: Clinic['services'][number]) => api.put(`${base}/services/${p.id}`, { name: p.name, durationMinutes: p.durationMinutes, price: p.price, doctorIds: p.doctorIds, bookable: p.bookable, active: p.active }), onSuccess: refresh });
  const templates = useQuery({ queryKey: ['templates', workspace.id, 'APPROVED'], queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`) }).data?.templates ?? [];
  const statuses = rm?.integration.statuses ?? [];
  const err = save.error ?? addDoc.error ?? addSvc.error ?? addBlock.error ?? del.error ?? updSvcDoctors.error;

  return (
    <>
      <PageHeader title="Booking setup" description="Staff, services, timings, the online booking page and appointment reminders." />
      {err && <div className="mb-4"><Alert>{errorMessage(err)}</Alert></div>}
      <div className="space-y-6">
        <Card className="p-5">
          <h2 className="text-base font-medium">Staff</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.doctors.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-2">
                <span className="flex-1"><span className="font-medium">{d.name}</span> {d.specialty && <span className="text-slate-500">· {d.specialty}</span>}</span>
                <Button variant="ghost" aria-label={`Remove ${d.name}`} onClick={() => confirm(`Remove ${d.name}?`) && del.mutate(`doctors/${d.id}`)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addDoc.mutate())}>
            <Input className="w-56" placeholder="Name" value={doc.name} onChange={(e) => setDoc({ ...doc, name: e.target.value })} aria-label="Staff name" required />
            <Input className="w-56" placeholder="Role or speciality (optional)" value={doc.specialty} onChange={(e) => setDoc({ ...doc, specialty: e.target.value })} aria-label="Specialty" />
            <Button type="submit" variant="secondary" loading={addDoc.isPending}><Plus className="size-4" /> Add staff</Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-medium">Services</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.services.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-40 flex-1"><span className="font-medium">{v.name}</span> <span className="text-slate-500">· {v.durationMinutes} min{v.price != null && ` · ₹${v.price}`}</span></span>
                {data.doctors.length > 0 && (
                  <span className="flex flex-wrap gap-1">
                    {data.doctors.map((d) => {
                      const on = v.doctorIds.includes(d.id);
                      return (
                        <button key={d.id} type="button" aria-pressed={on} onClick={() => updSvcDoctors.mutate({ ...v, doctorIds: on ? v.doctorIds.filter((x) => x !== d.id) : [...v.doctorIds, d.id] })} className={on ? 'rounded-md bg-brand-50 px-2 py-0.5 text-xs text-brand-700 ring-1 ring-brand-600/20' : 'rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-500'}>
                          {d.name}
                        </button>
                      );
                    })}
                  </span>
                )}
                <Button variant="ghost" aria-label={`Remove ${v.name}`} onClick={() => confirm(`Remove ${v.name}?`) && del.mutate(`services/${v.id}`)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          {data.doctors.length > 0 && <p className="mt-1 text-xs text-slate-500">Tap a name to say who does the service. If nobody is selected, anyone can.</p>}
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addSvc.mutate())}>
            <Input className="w-56" placeholder="Service, e.g. Consultation" value={svc.name} onChange={(e) => setSvc({ ...svc, name: e.target.value })} aria-label="Service name" required />
            <Input className="w-28" type="number" min={5} value={svc.durationMinutes} onChange={(e) => setSvc({ ...svc, durationMinutes: Number(e.target.value) })} aria-label="Minutes" />
            <Input className="w-28" type="number" min={0} placeholder="Price ₹" value={svc.price} onChange={(e) => setSvc({ ...svc, price: e.target.value })} aria-label="Price" />
            <Button type="submit" variant="secondary" loading={addSvc.isPending}><Plus className="size-4" /> Add service</Button>
          </form>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-medium">Timings and online booking</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-4">
            <Field label="Opens" htmlFor="h1"><Input id="h1" type="time" value={s.hours.start} onChange={(e) => setS({ ...s, hours: { ...s.hours, start: e.target.value } })} /></Field>
            <Field label="Closes" htmlFor="h2"><Input id="h2" type="time" value={s.hours.end} onChange={(e) => setS({ ...s, hours: { ...s.hours, end: e.target.value } })} /></Field>
            <Field label="Break from" htmlFor="h3"><Input id="h3" type="time" value={s.hours.breakStart} onChange={(e) => setS({ ...s, hours: { ...s.hours, breakStart: e.target.value } })} /></Field>
            <Field label="Break to" htmlFor="h4"><Input id="h4" type="time" value={s.hours.breakEnd} onChange={(e) => setS({ ...s, hours: { ...s.hours, breakEnd: e.target.value } })} /></Field>
          </div>
          <div className="mt-3 flex flex-wrap gap-1">
            {DAYS.map((d, n) => {
              const on = s.hours.days.includes(n);
              return <button key={d} type="button" aria-pressed={on} onClick={() => setS({ ...s, hours: { ...s.hours, days: on ? s.hours.days.filter((x) => x !== n) : [...s.hours.days, n].sort() } })} className={on ? 'rounded-md bg-brand-600 px-2.5 py-1 text-xs text-white' : 'rounded-md bg-slate-100 px-2.5 py-1 text-xs text-slate-600'}>{d}</button>;
            })}
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-4">
            <Field label="Slot every (min)" htmlFor="st"><Input id="st" type="number" min={5} value={s.slotMinutes} onChange={(e) => setS({ ...s, slotMinutes: Number(e.target.value) })} /></Field>
            <Field label="Earliest booking (min from now)" htmlFor="nt"><Input id="nt" type="number" min={0} value={s.noticeMinutes} onChange={(e) => setS({ ...s, noticeMinutes: Number(e.target.value) })} /></Field>
            <Field label="Book up to (days ahead)" htmlFor="md"><Input id="md" type="number" min={1} value={s.maxDaysAhead} onChange={(e) => setS({ ...s, maxDaysAhead: Number(e.target.value) })} /></Field>
            <Field label="Bookings at once (if no staff)" htmlFor="pl"><Input id="pl" type="number" min={1} value={s.parallel} onChange={(e) => setS({ ...s, parallel: Number(e.target.value) })} /></Field>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Field label="Address (shown on the booking page and in reminders)" htmlFor="ad"><Input id="ad" value={s.address} onChange={(e) => setS({ ...s, address: e.target.value })} /></Field>
            <Field label="Welcome line" htmlFor="in"><Input id="in" value={s.intro} onChange={(e) => setS({ ...s, intro: e.target.value })} /></Field>
          </div>
          <div className="mt-4 space-y-3">
            <label className="flex items-center gap-2 text-sm"><Toggle checked={s.bookingEnabled} onChange={(v) => setS({ ...s, bookingEnabled: v })} label="Online booking" /> Online booking page is open</label>
            <label className="flex items-center gap-2 text-sm"><Toggle checked={s.requireApproval} onChange={(v) => setS({ ...s, requireApproval: v })} label="Approve bookings" /> Your team must accept new bookings</label>
            {s.bookingEnabled && (
              <p className="text-sm">
                Booking link: <a className="break-all text-brand-700 underline" href={s.bookingUrl} target="_blank" rel="noreferrer">{s.bookingUrl}</a> <span className="text-slate-500">— use it as {'{{booking_link}}'} in WhatsApp messages.</span>
              </p>
            )}
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-medium">Confirmation and reminders on WhatsApp</h2>
          <p className="mt-1 text-sm text-slate-500">Use a template with buttons Confirm / Reschedule / Cancel. Body values: {'{{1}}'} name, {'{{2}}'} service, {'{{3}}'} date and time, {'{{4}}'} staff, {'{{5}}'} business, {'{{6}}'} address. For the confirmation, a normal message is sent instead when the customer wrote in the last 24 hours. The customer's button reply updates the appointment.</p>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            {(['confirmation', 'reminder24h', 'reminder2h'] as const).map((k) => (
              <div key={k} className="rounded-lg border border-slate-200 p-3">
                <label className="flex items-center gap-2 text-sm font-medium"><Toggle checked={s[k].enabled} onChange={(v) => setS({ ...s, [k]: { ...s[k], enabled: v } })} label={k} /> {k === 'confirmation' ? 'When booked, moved or cancelled' : k === 'reminder24h' ? '24 hours before' : '2 hours before'}</label>
                <Select className="mt-2" aria-label="Template" value={s[k].templateId ?? ''} onChange={(e) => setS({ ...s, [k]: { ...s[k], templateId: e.target.value || null } })}>
                  <option value="">Choose a template</option>
                  {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                </Select>
              </div>
            ))}
          </div>
        </Card>

        {statuses.length > 0 && (
        <Card className="p-5">
          <h2 className="text-base font-medium">Lead status when the appointment changes</h2>
          <p className="mt-1 text-sm text-slate-500">Updates the lead here and in RMDialer.</p>
          <div className="mt-4 grid gap-4 md:grid-cols-4">
            {([['booked', 'Booked'], ['completed', 'Visited'], ['noShow', 'No-show'], ['cancelled', 'Cancelled']] as const).map(([k, l]) => (
              <Field key={k} label={l} htmlFor={`sm-${k}`}>
                <Select id={`sm-${k}`} value={s.statusMap[k]} onChange={(e) => setS({ ...s, statusMap: { ...s.statusMap, [k]: e.target.value } })}>
                  <option value="">Don't change</option>
                  {statuses.map((x) => <option key={x.name}>{x.name}</option>)}
                </Select>
              </Field>
            ))}
          </div>
        </Card>
        )}
        <div className="flex items-center justify-end gap-3">
          {save.isSuccess && <span className="text-sm text-brand-700">Saved</span>}
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save booking settings</Button>
        </div>

        <Card className="p-5">
          <h2 className="text-base font-medium">Holidays and leave</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.blocked.map((b) => (
              <li key={b.id} className="flex items-center gap-3 py-2">
                <span className="flex-1">{when(b.from)} → {when(b.to)} · {b.doctorId ? data.doctors.find((d) => d.id === b.doctorId)?.name : <Badge>Everyone</Badge>} {b.reason && `· ${b.reason}`}</span>
                <Button variant="ghost" aria-label="Remove" onClick={() => del.mutate(`blocked/${b.id}`)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
            {!data.blocked.length && <li className="py-2 text-slate-400">None coming up.</li>}
          </ul>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addBlock.mutate())}>
            <Select className="w-44" value={block.doctorId} onChange={(e) => setBlock({ ...block, doctorId: e.target.value })} aria-label="Who">
              <option value="">Everyone</option>
              {data.doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
            <Input className="w-52" type="datetime-local" value={block.from} onChange={(e) => setBlock({ ...block, from: e.target.value })} aria-label="From" required />
            <Input className="w-52" type="datetime-local" value={block.to} onChange={(e) => setBlock({ ...block, to: e.target.value })} aria-label="To" required />
            <Input className="w-44" placeholder="Reason" value={block.reason} onChange={(e) => setBlock({ ...block, reason: e.target.value })} aria-label="Reason" />
            <Button type="submit" variant="secondary" loading={addBlock.isPending}><Plus className="size-4" /> Block time</Button>
          </form>
        </Card>
      </div>
    </>
  );
}
