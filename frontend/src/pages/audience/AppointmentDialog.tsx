import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CalendarCheck, CalendarClock, CircleCheck, UserCheck, UserX, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ContactPicker, type PickedContact } from '../../components/ContactPicker';
import { Dialog } from '../../components/Dialog';
import { Choice, DayPicker, ReminderPicker, Steps, Summary, TimePicker, dayIn, leadLabel, whenIn, type FreeSlot } from '../../components/booking';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, Select, Spinner, cn, errorMessage, fieldError, segment } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { ApiError, api, type Appointment, type AppointmentStatus, type BookingSetup, type MessageTemplate, type ReminderFlow } from '../../lib/api';
import { useMembers } from '../../lib/hooks';
import { DIAL_CODES } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { SOURCE_LABEL, STATUS } from './appointmentStatus';

const label = 'mb-1.5 block text-sm font-medium text-slate-600';
const isBusy = (err: unknown) => err instanceof ApiError && err.code === 'STAFF_BUSY';
const durations = (own: number) => [...new Set([15, 30, 45, 60, 90, 120, own])].sort((a, b) => a - b);
const lengthLabel = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function useBookingSetup() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['clinic', workspace.id], queryFn: () => api.get<BookingSetup>(`/workspaces/${workspace.id}/clinic`) });
}
function useBookingRefresh() {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  return () => {
    for (const key of ['appointments', 'contact-journey', 'booking-slots', 'reminder-flow', 'dashboard']) void client.invalidateQueries({ queryKey: [key, workspace.id] });
  };
}

/** A new booking opens the steps; an existing one opens with its actions. */
export function AppointmentDialog({ appointment, ...rest }: { appointment: Appointment | null; defaultAt: Date | null; onClose: () => void; initialContact?: PickedContact }) {
  return appointment ? <AppointmentDetails appointment={appointment} onClose={rest.onClose} /> : <NewAppointment {...rest} />;
}

/** Date and free times, or any time the team types in. */
function WhenPicker({ what, day, onDay, value, onChange }: { what: { serviceId: string | null; doctorId: string | null; durationMinutes: number }; day: string; onDay: (d: string) => void; value: string; onChange: (iso: string) => void }) {
  const { workspace } = useWorkspace();
  const [free, setFree] = useState(false);
  const params = new URLSearchParams({ date: day, durationMinutes: String(what.durationMinutes), ...(what.serviceId ? { serviceId: what.serviceId } : {}), ...(what.doctorId ? { doctorId: what.doctorId } : {}) });
  const slots = useQuery({ queryKey: ['booking-slots', workspace.id, params.toString()], queryFn: () => api.get<{ slots: FreeSlot[] }>(`/workspaces/${workspace.id}/clinic/slots?${params}`), enabled: !free, staleTime: 0 });
  return (
    <div className="space-y-4">
      {free ? (
        <Field label="Date and time" htmlFor="ap-at" hint="For a visit outside your booking hours.">
          <Input id="ap-at" type="datetime-local" value={value ? toLocalInput(new Date(value)) : ''} onChange={(e) => e.target.value && onChange(new Date(e.target.value).toISOString())} />
        </Field>
      ) : (
        <>
          <DayPicker tz={workspace.timezone} value={day} max={180} onChange={(d) => (onDay(d), onChange(''))} />
          {slots.error ? <Alert>{errorMessage(slots.error)}</Alert> : <TimePicker slots={slots.data?.slots} loading={slots.isPending} tz={workspace.timezone} value={value} onChange={onChange} />}
        </>
      )}
      <button type="button" className="text-sm font-medium text-slate-600 underline hover:text-ink" onClick={() => setFree(!free)}>
        {free ? 'Show free times' : 'Use another time'}
      </button>
    </div>
  );
}

const STEPS = ['Service', 'Date and time', 'Customer', 'Reminder', 'Confirm'];

function NewAppointment({ defaultAt, onClose, initialContact }: { defaultAt: Date | null; onClose: () => void; initialContact?: PickedContact }) {
  const { workspace, can } = useWorkspace();
  const toast = useToast();
  const refresh = useBookingRefresh();
  const setup = useBookingSetup();
  const members = useMembers(workspace.id, can('members:read'));
  const flow = useQuery({ queryKey: ['reminder-flow', workspace.id], queryFn: () => api.get<{ flow: ReminderFlow }>(`/workspaces/${workspace.id}/reminder-flow`) }).data?.flow;
  const templates = useQuery({ queryKey: ['templates', workspace.id, 'APPROVED'], queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`) }).data?.templates ?? [];

  const [step, setStep] = useState(0);
  const [serviceId, setServiceId] = useState('');
  const [other, setOther] = useState('');
  const [duration, setDuration] = useState(30);
  const [doctorId, setDoctorId] = useState('');
  const [day, setDay] = useState(dayIn(workspace.timezone, defaultAt && defaultAt.getTime() > Date.now() ? defaultAt.getTime() : Date.now()));
  const [at, setAt] = useState('');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [contact, setContact] = useState<PickedContact | null>(initialContact ?? null);
  const [country, setCountry] = useState(DIAL_CODES.some((c) => c.iso === workspace.country) ? workspace.country : 'IN');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [notes, setNotes] = useState('');
  const options = flow?.active ? flow.steps.filter((s) => s.kind === 'before' && s.enabled).sort((a, b) => b.minutes - a.minutes) : [];
  /** null = every reminder of the flow, with its own template. */
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [ownTemplate, setOwnTemplate] = useState<Record<string, string>>({});
  const reminders = chosen ?? options.map((o) => o.key);

  const services = (setup.data?.services ?? []).filter((s) => s.active);
  const picked = services.find((s) => s.id === serviceId) ?? null;
  const service = picked?.name ?? other.trim();
  const minutes = picked?.durationMinutes ?? duration;
  const doctors = (setup.data?.doctors ?? []).filter((d) => d.active && (!picked?.doctorIds.length || picked.doctorIds.includes(d.id)));
  const doctor = doctors.find((d) => d.id === doctorId) ?? null;
  const dial = DIAL_CODES.find((c) => c.iso === country)?.dial ?? '';
  const number = phone.trim().startsWith('+') ? phone.trim() : `+${dial}${phone.replace(/\D/g, '').replace(/^0+/, '')}`;
  const customer = mode === 'existing' ? contact : phone.replace(/\D/g, '').length >= 6 ? { name: name.trim() || number, phone: number } : null;

  const save = useMutation({
    mutationFn: (allowOverlap: boolean) =>
      api.post(`/workspaces/${workspace.id}/appointments`, {
        allowOverlap,
        service,
        serviceId: picked?.id ?? null,
        doctorId: doctor?.id ?? null,
        startAt: at,
        durationMinutes: minutes,
        notes,
        assigneeId: assigneeId || null,
        reminders: options.length && (chosen || Object.values(ownTemplate).some(Boolean)) ? reminders.map((key) => ({ key, templateId: ownTemplate[key] || null })) : null,
        ...(mode === 'existing' && contact ? { contactId: contact.id } : { phone: number, name: name.trim() || undefined }),
      }),
    onSuccess: () => {
      refresh();
      toast.success(`Booked: ${service}, ${whenIn(at, workspace.timezone)}`);
      onClose();
    },
  });
  const busy = isBusy(save.error);
  const ready = [!!service, !!at, !!customer, true, true][step];
  const go = (n: number) => (save.reset(), setStep(n));

  return (
    <Dialog
      icon={<CalendarCheck className="size-4" />}
      title="New appointment"
      subtitle={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}
      onClose={onClose}
      width="max-w-xl"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          {step > 0 ? (
            <Button variant="secondary" onClick={() => go(step - 1)}>
              <ArrowLeft className="size-4" /> Back
            </Button>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button disabled={!ready} onClick={() => go(step + 1)}>
              Next <ArrowRight className="size-4" />
            </Button>
          ) : (
            <Button loading={save.isPending} onClick={() => save.mutate(busy)}>
              <CircleCheck className="size-4" /> {busy ? 'Book anyway' : 'Confirm booking'}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-5">
        <Steps steps={STEPS} at={step} onGo={go} />
        <div key={step} className="fade-in space-y-4">
          {step === 0 &&
            (setup.isPending ? (
              <Spinner />
            ) : (
              <>
                {services.length > 0 && (
                  <div className="space-y-2" role="radiogroup" aria-label="Service">
                    {services.map((s) => (
                      <Choice key={s.id} on={serviceId === s.id} onClick={() => (setServiceId(s.id), setDoctorId(''), setAt(''))} title={s.name} hint={lengthLabel(s.durationMinutes)} aside={s.price != null ? `₹${s.price}` : undefined} />
                    ))}
                    <Choice on={serviceId === 'other'} onClick={() => (setServiceId('other'), setDoctorId(''), setAt(''))} title="Something else" hint="Type what the visit is for" />
                  </div>
                )}
                {(serviceId === 'other' || !services.length) && (
                  <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
                    <Field label="Service" htmlFor="ap-service">
                      <Input id="ap-service" maxLength={120} placeholder="e.g. Consultation" value={other} onChange={(e) => setOther(e.target.value)} />
                    </Field>
                    <Field label="Duration" htmlFor="ap-duration">
                      <Select id="ap-duration" value={duration} onChange={(e) => (setDuration(Number(e.target.value)), setAt(''))}>
                        {durations(duration).map((m) => (
                          <option key={m} value={m}>
                            {lengthLabel(m)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                )}
                {doctors.length > 0 && !!service && (
                  <div>
                    <p className={label}>With</p>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Staff">
                      {[{ id: '', name: 'Anyone free' }, ...doctors].map((d) => (
                        <button key={d.id} type="button" aria-pressed={doctorId === d.id} onClick={() => (setDoctorId(d.id), setAt(''))} className={cn('border border-slate-200 px-3 py-1.5 text-sm', segment(doctorId === d.id))}>
                          {d.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ))}

          {step === 1 && <WhenPicker what={{ serviceId: picked?.id ?? null, doctorId: doctor?.id ?? null, durationMinutes: minutes }} day={day} onDay={setDay} value={at} onChange={setAt} />}

          {step === 2 && (
            <>
              <div className="inline-flex rounded-xl bg-slate-200/60 p-1 text-sm">
                {(
                  [
                    ['existing', 'Existing customer'],
                    ['new', 'New customer'],
                  ] as const
                ).map(([m, l]) => (
                  <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={cn('px-3 py-1.5', segment(mode === m))}>
                    {l}
                  </button>
                ))}
              </div>
              {mode === 'existing' ? (
                <ContactPicker value={contact} onChange={setContact} />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Name" htmlFor="ap-name">
                    <Input id="ap-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                  </Field>
                  <Field label="Mobile number" htmlFor="ap-phone">
                    <div className="flex gap-1.5">
                      <Select aria-label="Country code" className="w-24" value={country} onChange={(e) => setCountry(e.target.value)}>
                        {DIAL_CODES.map((c) => (
                          <option key={c.iso} value={c.iso}>
                            {c.iso} +{c.dial}
                          </option>
                        ))}
                      </Select>
                      <Input id="ap-phone" type="tel" placeholder="9876543210" value={phone} onChange={(e) => setPhone(e.target.value)} />
                    </div>
                  </Field>
                </div>
              )}
              <Field label="Handled by (optional)" htmlFor="ap-assignee">
                <Select id="ap-assignee" disabled={!members.data} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                  <option value="">Nobody</option>
                  {(members.data ?? []).map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Notes (optional)" htmlFor="ap-notes">
                <Input id="ap-notes" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Seen by your team only" />
              </Field>
            </>
          )}

          {step === 3 &&
            (options.length ? (
              <>
                <p className="text-sm text-slate-600">When should the customer be reminded on WhatsApp?</p>
                <ReminderPicker
                  options={options}
                  value={reminders}
                  onChange={setChosen}
                  extra={(o) => (
                    <label className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      Template
                      <Select className="min-w-48 flex-1" value={ownTemplate[o.key] ?? ''} onChange={(e) => setOwnTemplate({ ...ownTemplate, [o.key]: e.target.value })}>
                        <option value="">As set in the reminder flow</option>
                        {templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.language})
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                />
              </>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-300 p-5 text-center text-sm text-slate-600">
                <p className="font-medium text-ink">Reminders are off</p>
                <p className="mt-1">Turn on the reminder flow to message customers before their visit. You can still book now.</p>
                <Link to={`/w/${workspace.id}/reminder-flow`} className="mt-3 inline-block font-medium text-ink underline">
                  Open the reminder flow
                </Link>
              </div>
            ))}

          {step === 4 && (
            <>
              {save.error != null && <Alert>{fieldError(save.error, 'phone') ?? fieldError(save.error, 'service') ?? errorMessage(save.error)}</Alert>}
              <Summary
                rows={[
                  ['Service', `${service}, ${lengthLabel(minutes)}`],
                  ...(doctors.length ? ([['With', doctor?.name ?? 'Anyone free']] as [string, string][]) : []),
                  ['When', whenIn(at, workspace.timezone)],
                  ['Customer', customer ? `${customer.name}${customer.phone && customer.phone !== customer.name ? ` · ${formatPhone(customer.phone)}` : ''}` : ''],
                  ['Reminder', options.length ? options.filter((o) => reminders.includes(o.key)).map((o) => `${leadLabel(o.minutes)} before`).join(', ') || 'None' : 'Off'],
                  ...(notes.trim() ? ([['Notes', notes]] as [string, string][]) : []),
                ]}
              />
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

const OPEN: AppointmentStatus[] = ['requested', 'scheduled', 'confirmed', 'checked_in'];

function AppointmentDetails({ appointment: a, onClose }: { appointment: Appointment; onClose: () => void }) {
  const { workspace, can } = useWorkspace();
  const toast = useToast();
  const refresh = useBookingRefresh();
  const editable = can('contacts:manage') && workspace.status !== 'suspended';
  const members = useMembers(workspace.id, can('members:read'));
  const setup = useBookingSetup().data;
  const tz = workspace.timezone;
  const [moving, setMoving] = useState(false);
  const [day, setDay] = useState(() => dayIn(tz, Math.max(Date.now(), new Date(a.startAt).getTime())));
  const [at, setAt] = useState('');
  const [f, setF] = useState({ service: a.service, durationMinutes: a.durationMinutes, doctorId: a.doctor?.id ?? '', assigneeId: a.assignee?.id ?? '', status: a.status, notes: a.notes });
  const dirty = f.service !== a.service || f.durationMinutes !== a.durationMinutes || f.doctorId !== (a.doctor?.id ?? '') || f.assigneeId !== (a.assignee?.id ?? '') || f.status !== a.status || f.notes !== a.notes;

  const save = useMutation({
    mutationFn: ({ body }: { body: Record<string, unknown>; done: string }) => api.patch(`/workspaces/${workspace.id}/appointments/${a.id}`, body),
    onSuccess: (_r, { done }) => {
      refresh();
      toast.success(done);
      onClose();
    },
  });
  const status = (s: AppointmentStatus, done: string) => save.mutate({ body: { status: s }, done });
  const busy = isBusy(save.error);
  const last = save.variables;
  const open = OPEN.includes(a.status);
  const past = new Date(a.startAt).getTime() < Date.now();
  const action = (text: string, icon: ReactNode, onClick: () => void, tone?: 'danger') => (
    <Button key={text} variant="secondary" className={cn(tone === 'danger' && 'text-red-600')} disabled={save.isPending} onClick={onClick}>
      {icon} {text}
    </Button>
  );

  return (
    <Dialog
      icon={<CalendarCheck className="size-4" />}
      title={moving ? 'Reschedule' : 'Appointment'}
      subtitle={`${SOURCE_LABEL[a.source]} · booked ${new Date(a.createdAt).toLocaleDateString()}`}
      onClose={onClose}
      width="max-w-xl"
      footer={
        !editable ? undefined : moving ? (
          <>
            <Button variant="secondary" onClick={() => (setMoving(false), save.reset())}>
              <ArrowLeft className="size-4" /> Back
            </Button>
            <Button disabled={!at} loading={save.isPending} onClick={() => save.mutate({ body: { startAt: at, allowOverlap: busy }, done: `Moved to ${whenIn(at, tz)}` })}>
              {busy ? 'Move anyway' : at ? `Move to ${whenIn(at, tz)}` : 'Pick a new time'}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button disabled={!dirty || !f.service.trim()} loading={save.isPending && last?.done === 'Saved'} onClick={() => save.mutate({ body: { ...f, doctorId: f.doctorId || null, assigneeId: f.assigneeId || null, allowOverlap: busy }, done: 'Saved' })}>
              {busy ? 'Save anyway' : 'Save changes'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex flex-wrap items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{a.contact?.name ?? 'Deleted customer'}</p>
            <p className="text-xs text-slate-500 tabular-nums">{formatPhone(a.contact?.phone)}</p>
            <p className="mt-1.5 text-sm text-slate-700">
              {a.service}
              {a.doctor && ` with ${a.doctor.name}`}
            </p>
            <p className="text-sm font-medium text-ink">{whenIn(a.startAt, tz)}</p>
            {a.rescheduledFrom && <p className="text-xs text-slate-500">Moved from {whenIn(a.rescheduledFrom, tz)}</p>}
            {a.payment && (
              <p className="text-xs text-slate-600">
                {a.payment.status === 'paid' ? 'Paid online' : 'Online payment not received'}: {new Intl.NumberFormat('en-IN', { style: 'currency', currency: a.payment.currency }).format(a.payment.amount / 100)}
              </p>
            )}
            {a.reply && <p className="mt-1 text-xs text-slate-600">Customer answered: {a.reply === 'confirmed' ? 'coming' : a.reply === 'cancelled' ? 'cancelled' : 'wants another time'}</p>}
          </div>
          <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', STATUS[a.status].tone)}>{STATUS[a.status].label}</span>
        </div>
        {a.status === 'cancelled' && <p className="text-sm text-slate-600">A cancelled booking cannot be opened again. Make a new booking instead.</p>}

        {moving ? (
          <div className="fade-in">
            <WhenPicker what={{ serviceId: a.serviceId ?? null, doctorId: a.doctor?.id ?? null, durationMinutes: a.durationMinutes }} day={day} onDay={setDay} value={at} onChange={(v) => (setAt(v), save.reset())} />
            <p className="mt-3 text-xs text-slate-500">Reminders move to the new time on their own.</p>
          </div>
        ) : (
          <>
            {editable && (
              <div className="flex flex-wrap gap-2">
                {a.status === 'requested' && action('Accept', <CircleCheck className="size-4" />, () => status('scheduled', 'Booking accepted'))}
                {open && action('Reschedule', <CalendarClock className="size-4" />, () => (save.reset(), setMoving(true)))}
                {open && a.status !== 'checked_in' && action('Arrived', <UserCheck className="size-4" />, () => status('checked_in', 'Marked as arrived'))}
                {open && action('Done', <CircleCheck className="size-4" />, () => status('completed', 'Marked as done'))}
                {open && past && action('No-show', <UserX className="size-4" />, () => status('no_show', 'Marked as no-show'))}
                {open && action('Cancel appointment', <XCircle className="size-4" />, () => confirmThen(`Cancel this appointment? ${a.contact?.name ?? 'The customer'} will not get further reminders.`, () => status('cancelled', 'Appointment cancelled'), 'Yes, cancel it'), 'danger')}
                {!open && a.status !== 'cancelled' && action('Reopen', <CalendarCheck className="size-4" />, () => status('scheduled', 'Reopened'))}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Service" htmlFor="ed-service">
                <Input id="ed-service" disabled={!editable} maxLength={120} value={f.service} list="ed-services" onChange={(e) => setF({ ...f, service: e.target.value })} />
              </Field>
              <datalist id="ed-services">
                {setup?.services.map((s) => (
                  <option key={s.id} value={s.name} />
                ))}
              </datalist>
              <Field label="Duration" htmlFor="ed-duration">
                <Select id="ed-duration" disabled={!editable} value={f.durationMinutes} onChange={(e) => setF({ ...f, durationMinutes: Number(e.target.value) })}>
                  {durations(f.durationMinutes).map((m) => (
                    <option key={m} value={m}>
                      {lengthLabel(m)}
                    </option>
                  ))}
                </Select>
              </Field>
              {(!!setup?.doctors.length || !!a.doctor) && (
                <Field label="With" htmlFor="ed-staff">
                  <Select id="ed-staff" disabled={!editable} value={f.doctorId} onChange={(e) => (setF({ ...f, doctorId: e.target.value }), save.reset())}>
                    <option value="">Anyone</option>
                    {(setup?.doctors ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Handled by" htmlFor="ed-assignee">
                <Select id="ed-assignee" disabled={!editable || !members.data} value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}>
                  <option value="">Nobody</option>
                  {(members.data ?? []).map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Status" htmlFor="ed-status">
                <Select id="ed-status" disabled={!editable || a.status === 'cancelled'} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as AppointmentStatus })}>
                  {(Object.keys(STATUS) as AppointmentStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {STATUS[s].label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Notes" htmlFor="ed-notes">
              <textarea
                id="ed-notes"
                disabled={!editable}
                rows={2}
                maxLength={2000}
                value={f.notes}
                onChange={(e) => setF({ ...f, notes: e.target.value })}
                className="block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/40 focus:outline-none disabled:bg-slate-50"
              />
            </Field>
            {!!a.history?.length && (
              <details className="rounded-2xl border border-slate-200 px-4 py-3 text-sm">
                <summary className="font-medium text-slate-700">History ({a.history.length})</summary>
                <ol className="mt-2 space-y-1.5 text-slate-600">
                  {a.history.map((h, i) => (
                    <li key={i}>
                      <span className="font-medium text-ink">{h.kind === 'rescheduled' ? `Moved${h.from ? ` from ${whenIn(h.from, tz)}` : ''}${h.to ? ` to ${whenIn(h.to, tz)}` : ''}` : h.kind === 'booked' ? 'Booked' : h.kind === 'cancelled' ? 'Cancelled' : h.status ? STATUS[h.status].label : 'Changed'}</span>
                      <span className="block text-xs text-slate-500">
                        {whenIn(h.at, tz)}
                        {h.by && `, ${h.by}`}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
