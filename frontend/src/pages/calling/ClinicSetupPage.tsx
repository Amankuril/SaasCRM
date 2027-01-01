import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ArrowRight, BellRing, ConciergeBell, Pencil, Plus, QrCode, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Alert, Badge, Button, Card, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Toggle, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { useMembers } from '../../lib/hooks';
import { AffectedDialog, KIND_LABEL, QrDialog, ServiceDialog, type Service } from './BookingSetupDialogs';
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
  /** Customers cannot move or cancel this close to the time. */
  changeCutoffMinutes: number;
  language: 'en' | 'hi' | 'hinglish';
  chatKeywords: boolean;
  payOnline: boolean;
  statusMap: { booked: string; completed: string; noShow: string; cancelled: string };
  bookingUrl: string;
}
interface Clinic {
  settings: Settings;
  doctors: { id: string; name: string; specialty: string; branch: string; active: boolean; /** Clinic and education: who signs in as this doctor or teacher. */ userId?: string | null }[];
  services: Service[];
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
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const base = `/workspaces/${workspace.id}/clinic`;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['clinic', workspace.id] });
  const rm = useRmSettings().data;
  const [s, setS] = useState(data.settings);
  const save = useMutation({ meta: { done: 'Saved' }, mutationFn: () => api.put(`${base}/settings`, { bookingEnabled: s.bookingEnabled, requireApproval: s.requireApproval, hours: s.hours, slotMinutes: s.slotMinutes, noticeMinutes: s.noticeMinutes, maxDaysAhead: s.maxDaysAhead, parallel: s.parallel, intro: s.intro, address: s.address, changeCutoffMinutes: s.changeCutoffMinutes, language: s.language, chatKeywords: s.chatKeywords, statusMap: s.statusMap }), onSuccess: refresh });
  const [doc, setDoc] = useState({ name: '', specialty: '' });
  const addDoc = useMutation({ mutationFn: () => api.post(`${base}/doctors`, doc), onSuccess: () => (setDoc({ name: '', specialty: '' }), refresh()) });
  const [svc, setSvc] = useState<Service | 'new' | null>(null);
  const [qr, setQr] = useState(false);
  const [leave, setLeave] = useState<{ doctorId: string | null; from: string; to: string } | null>(null);
  const [block, setBlock] = useState({ doctorId: '', from: '', to: '', reason: '' });
  const addBlock = useMutation({ mutationFn: (b: { doctorId: string | null; from: string; to: string; reason: string }) => api.post<{ affected?: number }>(`${base}/blocked`, b), onSuccess: (r, b) => (setBlock({ doctorId: '', from: '', to: '', reason: '' }), refresh(), r.affected && setLeave(b)) });
  const del = useMutation({ meta: { done: 'Deleted' }, mutationFn: (path: string) => api.delete(`${base}/${path}`), onSuccess: refresh });
  const updSvcDoctors = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: Clinic['services'][number]) => api.put(`${base}/services/${p.id}`, { name: p.name, durationMinutes: p.durationMinutes, price: p.price, doctorIds: p.doctorIds, bookable: p.bookable, active: p.active, kind: p.kind, onlinePayment: p.onlinePayment }), onSuccess: refresh });
  const education = workspace.panel === 'education';
  const linkable = workspace.panel !== 'general' && can('members:manage');
  const logins = (useMembers(workspace.id, linkable).data ?? []).filter((m) => m.role === (education ? 'teacher' : 'doctor') || m.role === 'owner');
  const link = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; userId: string | null }) => api.put(`${base}/doctors/${p.id}/login`, { userId: p.userId }), onSuccess: refresh });
  const statuses = rm?.integration.statuses ?? [];
  const err = save.error ?? addDoc.error ?? addBlock.error ?? del.error ?? link.error ?? updSvcDoctors.error;

  return (
    <>
      <PageHeader
        title="Booking setup"
        description="Staff, services, timings, the online booking page and appointment reminders."
        actions={
          <LinkButton to={`/w/${workspace.id}/audience/appointments/desk`}>
            <ConciergeBell className="size-4" /> Front desk
          </LinkButton>
        }
      />
      {err && <div className="mb-4"><Alert>{errorMessage(err)}</Alert></div>}
      <div className="space-y-6">
        <Card className="p-5">
          <h2 className="text-base font-medium">Staff</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.doctors.map((d) => (
              <li key={d.id} className="flex items-center gap-2 py-2 sm:gap-3">
                <span className="min-w-0 flex-1"><span className="font-medium">{d.name}</span> {d.specialty && <span className="text-slate-500 max-sm:block">{d.specialty}</span>}</span>
                {linkable && (
                  <Select className="w-32 sm:w-44" aria-label={`Login of ${d.name}`} disabled={link.isPending} value={d.userId ?? ''} onChange={(e) => link.mutate({ id: d.id, userId: e.target.value || null })}>
                    <option value="">No login</option>
                    {logins.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}
                  </Select>
                )}
                <Button variant="ghost" aria-label={`Remove ${d.name}`} onClick={() => confirmThen(`Remove ${d.name}?`, () => del.mutate(`doctors/${d.id}`))}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          {linkable && data.doctors.length > 0 && <p className="mt-1 text-xs text-slate-500">{education ? 'Choose the login of each teacher, so parents can book a meeting with the teacher of their own child. Invite teachers on the Team page with the Teacher role first.' : 'Choose the login of each doctor, so they see their own patients. Invite doctors on the Team page with the Doctor role first.'}</p>}
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addDoc.mutate())}>
            <Input className="w-56" placeholder="Name" value={doc.name} onChange={(e) => setDoc({ ...doc, name: e.target.value })} aria-label="Staff name" required />
            <Input className="w-56" placeholder="Role or speciality (optional)" value={doc.specialty} onChange={(e) => setDoc({ ...doc, specialty: e.target.value })} aria-label="Specialty" />
            <Button type="submit" variant="secondary" loading={addDoc.isPending}><Plus className="size-4" /> Add staff</Button>
          </form>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-medium">Services</h2>
            <Button variant="secondary" onClick={() => setSvc('new')}><Plus className="size-4" /> Add service</Button>
          </div>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.services.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-40 flex-1"><span className="font-medium">{v.name}</span> <span className="text-slate-500">{v.durationMinutes} min{v.price != null && `, ${v.price ? `₹${v.price}` : 'free'}`}{education && v.kind !== 'other' && `, ${KIND_LABEL[v.kind].toLowerCase()}`}{v.onlinePayment && data.settings.payOnline && ', online payment'}</span> {!v.bookable && <Badge>Team only</Badge>}</span>
                {data.doctors.length > 0 && (
                  <span className="flex flex-wrap gap-1">
                    {data.doctors.map((d) => {
                      const on = v.doctorIds.includes(d.id);
                      return (
                        <button key={d.id} type="button" aria-pressed={on} onClick={() => updSvcDoctors.mutate({ ...v, doctorIds: on ? v.doctorIds.filter((x) => x !== d.id) : [...v.doctorIds, d.id] })} className={on ? 'inline-flex items-center gap-1 rounded-full bg-brand-600 px-2.5 py-1 text-xs font-medium text-white shadow-key' : 'inline-flex items-center gap-1 rounded-full border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100'}>
                          {on && <Check className="size-3" aria-hidden />}
                          {d.name}
                        </button>
                      );
                    })}
                  </span>
                )}
                <Button variant="ghost" aria-label={`Edit ${v.name}`} onClick={() => setSvc(v)}><Pencil className="size-4" /></Button>
                <Button variant="ghost" aria-label={`Remove ${v.name}`} onClick={() => confirmThen(`Remove ${v.name}?`, () => del.mutate(`services/${v.id}`))}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          {data.doctors.length > 0 && <p className="mt-1 text-xs text-slate-500">Tap a name to say who does the service. If nobody is selected, anyone can.</p>}
          {!data.services.length && <p className="mt-3 text-sm text-slate-500">Add what can be booked, for example {education ? 'a demo class or counselling' : 'a consultation'}.</p>}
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
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <Field label="Customers can move or cancel" htmlFor="co">
              <Select id="co" value={s.changeCutoffMinutes} onChange={(e) => setS({ ...s, changeCutoffMinutes: Number(e.target.value) })}>
                {[...new Set([0, 60, 120, 240, 720, 1440, 2880, s.changeCutoffMinutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m === 0 ? 'Until the booking starts' : m % 60 ? `Until ${m} minutes before` : `Until ${m / 60} hour${m === 60 ? '' : 's'} before`}</option>)}
              </Select>
            </Field>
            <Field label="Language of booking messages" htmlFor="lg" hint="A customer who picks a language on the booking page gets that one.">
              <Select id="lg" value={s.language} onChange={(e) => setS({ ...s, language: e.target.value as Settings['language'] })}>
                <option value="en">English</option>
                <option value="hi">हिन्दी</option>
                <option value="hinglish">Hinglish</option>
              </Select>
            </Field>
          </div>
          <div className="mt-4 space-y-3">
            <label className="flex items-center gap-2 text-sm"><Toggle checked={s.chatKeywords} onChange={(v) => setS({ ...s, chatKeywords: v })} label="Booking words on WhatsApp" /> BOOK, DEMO, APPOINTMENT and MY BOOKING start the booking on WhatsApp</label>
            <label className="flex items-center gap-2 text-sm"><Toggle checked={s.bookingEnabled} onChange={(v) => setS({ ...s, bookingEnabled: v })} label="Online booking" /> Online booking page is open</label>
            <label className="flex items-center gap-2 text-sm"><Toggle checked={s.requireApproval} onChange={(v) => setS({ ...s, requireApproval: v })} label="Approve bookings" /> Your team must accept new bookings</label>
            {s.bookingEnabled && (
              <p className="text-sm">
                Booking link: <a className="break-all text-brand-700 underline" href={s.bookingUrl} target="_blank" rel="noreferrer">{s.bookingUrl}</a> <span className="text-slate-500">Use it as {'{{booking_link}}'} in WhatsApp messages.</span>{' '}
                <button type="button" onClick={() => setQr(true)} className="inline-flex items-center gap-1 font-medium text-ink underline underline-offset-4"><QrCode className="size-4" aria-hidden /> QR code</button>
              </p>
            )}
          </div>
        </Card>

        <Card className="flex flex-wrap items-center gap-4 p-5">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white shadow-key">
            <BellRing className="size-5" strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-base font-medium">Confirmation and reminders on WhatsApp</h2>
            <p className="mt-0.5 text-sm text-slate-500">Set when customers are messaged, with which template, and what happens after they answer.</p>
          </div>
          <LinkButton to={`/w/${workspace.id}/reminder-flow`}>
            Open reminder flow <ArrowRight className="size-4" />
          </LinkButton>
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
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save booking settings</Button>
        </div>

        <Card className="p-5">
          <h2 className="text-base font-medium">Holidays and leave</h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {data.blocked.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-52 flex-1">{when(b.from)} → {when(b.to)} · {b.doctorId ? data.doctors.find((d) => d.id === b.doctorId)?.name : <Badge>Everyone</Badge>} {b.reason && `· ${b.reason}`}</span>
                <Button variant="ghost" onClick={() => setLeave({ doctorId: b.doctorId, from: b.from, to: b.to })}>See bookings</Button>
                <Button variant="ghost" aria-label="Remove" onClick={() => del.mutate(`blocked/${b.id}`)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
            {!data.blocked.length && <li className="py-2 text-slate-400">None coming up.</li>}
          </ul>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), addBlock.mutate({ doctorId: block.doctorId || null, from: new Date(block.from).toISOString(), to: new Date(block.to).toISOString(), reason: block.reason }))}>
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
      {svc && <ServiceDialog service={svc === 'new' ? null : svc} payOnline={data.settings.payOnline} onClose={() => setSvc(null)} onDone={() => (setSvc(null), refresh())} />}
      {qr && <QrDialog url={s.bookingUrl} onClose={() => setQr(false)} />}
      {leave && <AffectedDialog leave={leave} onClose={() => setLeave(null)} />}
    </>
  );
}
