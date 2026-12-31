import { useMutation, useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { DayPicker, TimePicker, dayIn, whenIn, type FreeSlot } from '../../components/booking';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { ApiError, api } from '../../lib/api';
import { feeMoney, fromMinor, moneyStep, toMinor, useFeeAccess } from '../fees/shared';
import { PatientPicker, firstError, useClinic, useSetup, type PackagePlan, type Patient, type PatientRef } from './shared';

const Actions = ({ onClose, label, loading, disabled }: { onClose: () => void; label: string; loading: boolean; disabled?: boolean }) => (
  <div className="flex justify-end gap-2 pt-1">
    <Button type="button" variant="secondary" onClick={onClose}>
      {tr('Cancel')}
    </Button>
    <Button type="submit" loading={loading} disabled={disabled}>
      {label}
    </Button>
  </div>
);

/** Adds a patient, or changes one. With `contact` the phone number is already known (a lead, or the family's phone). */
export function PatientForm({ patient, contact, onClose, onSaved }: { patient?: Patient; contact?: { id: string; name: string; phone: string }; onClose: () => void; onSaved: (p: Patient) => void }) {
  const { base, refresh } = useClinic();
  const [f, setF] = useState({ name: patient?.name ?? (contact && !/^\+?\d+$/.test(contact.name) ? contact.name : ''), phone: patient?.phone ?? contact?.phone ?? '', relation: patient?.relation ?? '', gender: patient?.gender ?? '', birthDate: patient?.birthDate ?? '', address: patient?.address ?? '' });
  const [consent, setConsent] = useState(false);
  const save = useMutation({
    meta: { done: patient ? tr('Saved') : tr('Patient added') },
    mutationFn: (force: boolean) => {
      const body = { name: f.name, relation: f.relation, gender: f.gender, birthDate: f.birthDate || null, address: f.address };
      return patient ? api.patch<{ patient: Patient }>(`${base}/patients/${patient.id}`, { ...body, ...(f.phone !== patient.phone ? { phone: f.phone } : {}) }) : api.post<{ patient: Patient }>(`${base}/patients`, { ...body, consent, force, ...(contact ? { contactId: contact.id } : { phone: f.phone }) });
    },
    onSuccess: (r) => {
      refresh();
      onSaved(r.patient);
    },
  });
  const exists = save.error instanceof ApiError && save.error.code === 'PATIENT_EXISTS';
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => (setF({ ...f, [k]: e.target.value }), save.reset());
  const submit = (e: FormEvent) => (e.preventDefault(), save.mutate(exists));
  return (
    <Modal title={patient ? tr('Edit patient') : tr('New patient')} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        {save.error && !fieldError(save.error, 'name') && !fieldError(save.error, 'phone') && <Alert>{firstError(save.error)}</Alert>}
        <Field label={tr('Name')} htmlFor="pt-name" error={fieldError(save.error, 'name')}>
          <Input id="pt-name" required maxLength={120} autoFocus value={f.name} onChange={set('name')} />
        </Field>
        <Field label={tr('Phone')} htmlFor="pt-phone" error={fieldError(save.error, 'phone')} hint={contact ? undefined : tr('Family members can share one number.')}>
          <Input id="pt-phone" type="tel" required disabled={!!contact} value={f.phone} onChange={set('phone')} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Date of birth (optional)')} htmlFor="pt-birth">
            <Input id="pt-birth" type="date" max={new Date().toISOString().slice(0, 10)} value={f.birthDate} onChange={set('birthDate')} />
          </Field>
          <Field label={tr('Gender (optional)')} htmlFor="pt-gender">
            <Select id="pt-gender" value={f.gender} onChange={set('gender')}>
              <option value="">{tr('Not set')}</option>
              <option value="female">{tr('Female')}</option>
              <option value="male">{tr('Male')}</option>
              <option value="other">{tr('Other')}</option>
            </Select>
          </Field>
        </div>
        <Field label={tr("Relation to the phone's owner (optional)")} htmlFor="pt-relation">
          <Input id="pt-relation" maxLength={40} placeholder={tr('Self, wife, son…')} value={f.relation} onChange={set('relation')} />
        </Field>
        <Field label={tr('Address (optional)')} htmlFor="pt-address">
          <Input id="pt-address" maxLength={300} value={f.address} onChange={set('address')} />
        </Field>
        {!patient && (
          <label className="flex items-start gap-2.5 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            {tr("The patient agrees that the clinic keeps their health records. Saved with today's date and your name.")}
          </label>
        )}
        <Actions onClose={onClose} label={exists ? tr('Add anyway') : patient ? tr('Save') : tr('Add patient')} loading={save.isPending} />
      </form>
    </Modal>
  );
}

/** Finds or adds the patient first, then shows what comes next. */
export function WithPatient({ title, patient, onClose, children }: { title: string; patient?: PatientRef; onClose: () => void; children: (p: PatientRef) => ReactNode }) {
  const [picked, setPicked] = useState<PatientRef | undefined>(patient);
  const [adding, setAdding] = useState(false);
  if (adding) return <PatientForm onClose={() => setAdding(false)} onSaved={(p) => (setPicked(p), setAdding(false))} />;
  if (picked) return children(picked);
  return (
    <Modal title={title} onClose={onClose}>
      <PatientPicker autoFocus onPick={setPicked} onNew={() => setAdding(true)} />
    </Modal>
  );
}

function DoctorField({ value, onChange, serviceId, any, error }: { value: string; onChange: (id: string) => void; serviceId?: string; any?: boolean; error?: string }) {
  const setup = useSetup();
  const service = setup.data?.services.find((s) => s.id === serviceId);
  const doctors = (setup.data?.doctors ?? []).filter((d) => !service?.doctorIds.length || service.doctorIds.includes(d.id));
  if (!doctors.length) return null;
  return (
    <Field label={tr('Doctor')} htmlFor="cl-doctor" error={error}>
      <Select id="cl-doctor" required={!any} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any ? tr('Anyone free') : tr('Choose a doctor')}</option>
        {doctors.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function WalkInDialog({ patient, onClose }: { patient: PatientRef; onClose: () => void }) {
  const { base, refresh } = useClinic();
  const toast = useToast();
  const setup = useSetup();
  const [doctorId, setDoctorId] = useState('');
  const [service, setService] = useState('');
  const save = useMutation({
    mutationFn: () => api.post<{ visit: { token: number } }>(`${base}/queue/walkin`, { patientId: patient.id, doctorId: doctorId || null, service }),
    onSuccess: (r) => {
      refresh();
      toast.success(tr('{name} has token {token}', { name: patient.name, token: r.visit.token }));
      onClose();
    },
  });
  return (
    <Modal title={tr('Walk-in: {name}', { name: patient.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && !fieldError(save.error, 'doctorId') && <Alert>{firstError(save.error)}</Alert>}
        <DoctorField value={doctorId} onChange={setDoctorId} error={fieldError(save.error, 'doctorId')} />
        <Field label={tr('Service (optional)')} htmlFor="wi-service">
          <Input id="wi-service" maxLength={120} list="wi-services" value={service} onChange={(e) => setService(e.target.value)} />
        </Field>
        <datalist id="wi-services">
          {setup.data?.services.map((s) => (
            <option key={s.id} value={s.name} />
          ))}
        </datalist>
        <Actions onClose={onClose} label={tr('Give token')} loading={save.isPending} disabled={setup.isPending} />
      </form>
    </Modal>
  );
}

/** Books a free time for a patient or, before they are registered, for a lead. */
export function BookDialog({ who, onClose }: { who: { name: string; patientId?: string; contactId?: string }; onClose: () => void }) {
  const { workspace, tz, refresh } = useClinic();
  const toast = useToast();
  const setup = useSetup();
  const [serviceId, setServiceId] = useState('');
  const [other, setOther] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [day, setDay] = useState(dayIn(tz));
  const [at, setAt] = useState('');
  const picked = setup.data?.services.find((s) => s.id === serviceId);
  const minutes = picked?.durationMinutes ?? 30;
  const params = new URLSearchParams({ date: day, durationMinutes: String(minutes), ...(picked ? { serviceId } : {}), ...(doctorId ? { doctorId } : {}) }).toString();
  const slots = useQuery({ queryKey: ['booking-slots', workspace.id, params], queryFn: () => api.get<{ slots: FreeSlot[] }>(`/workspaces/${workspace.id}/clinic/slots?${params}`), staleTime: 0 });
  const save = useMutation({
    mutationFn: () => api.post(`/workspaces/${workspace.id}/appointments`, { ...(who.patientId ? { patientId: who.patientId } : { contactId: who.contactId }), service: picked?.name ?? other.trim(), serviceId: picked?.id ?? null, doctorId: doctorId || null, startAt: at, durationMinutes: minutes }),
    onSuccess: () => {
      refresh();
      toast.success(tr('Booked: {name}, {date}', { name: who.name, date: whenIn(at, tz) }));
      onClose();
    },
    // Someone else took the time: show what is still free.
    onError: () => {
      setAt('');
      void slots.refetch();
    },
  });
  if (setup.error)
    return (
      <Modal title={tr('New appointment')} onClose={onClose}>
        <LoadError error={setup.error} what={tr('your doctors')} onRetry={() => void setup.refetch()} />
      </Modal>
    );
  return (
    <Modal title={tr('Book {name}', { name: who.name })} onClose={onClose} wide>
      {setup.isPending ? (
        <Spinner />
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {save.error && <Alert>{firstError(save.error)}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            {setup.data.services.length > 0 && (
              <Field label={tr('Service')} htmlFor="bk-service">
                <Select id="bk-service" value={serviceId} onChange={(e) => (setServiceId(e.target.value), setDoctorId(''), setAt(''))}>
                  <option value="">{tr('Something else')}</option>
                  {setup.data.services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {tr('{name} ({durationMinutes} min)', { name: s.name, durationMinutes: s.durationMinutes })}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {!picked && (
              <Field label={tr('What is it for?')} htmlFor="bk-other">
                <Input id="bk-other" required maxLength={120} placeholder={tr('Consultation')} value={other} onChange={(e) => setOther(e.target.value)} />
              </Field>
            )}
            <DoctorField any value={doctorId} serviceId={serviceId} onChange={(id) => (setDoctorId(id), setAt(''))} />
          </div>
          <DayPicker tz={tz} value={day} max={180} onChange={(d) => (setDay(d), setAt(''))} />
          {slots.error ? <Alert>{errorMessage(slots.error)}</Alert> : <TimePicker slots={slots.data?.slots} loading={slots.isPending} tz={tz} value={at} onChange={(v) => (setAt(v), save.reset())} />}
          <Actions onClose={onClose} label={at ? tr('Book {date}', { date: whenIn(at, tz) }) : tr('Choose a time')} loading={save.isPending} disabled={!at || (!picked && !other.trim())} />
        </form>
      )}
    </Modal>
  );
}

interface Line {
  serviceId: string;
  name: string;
  quantity: string;
  price: string;
}
const EMPTY: Line = { serviceId: '', name: '', quantity: '1', price: '' };

/** Makes a bill. Prices and discounts can be changed only by people who manage money. */
export function BillDialog({ patient, visitId, onClose }: { patient: PatientRef; visitId?: string; onClose: () => void }) {
  const { base, currency, tz, refresh } = useClinic();
  const { manage } = useFeeAccess();
  const setup = useSetup();
  const services = (setup.data?.services ?? []).filter((s) => manage || s.price != null);
  const [lines, setLines] = useState<Line[]>([EMPTY]);
  const [discount, setDiscount] = useState('');
  const [dueDate, setDueDate] = useState(dayIn(tz));
  const change = (i: number, part: Partial<Line>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...part } : l)));
  const subtotal = lines.reduce((n, l) => n + toMinor(l.price || '0', currency) * (Number(l.quantity) || 0), 0);
  const total = subtotal - toMinor(discount || '0', currency);
  const save = useMutation({
    meta: { done: tr('Bill made') },
    mutationFn: () =>
      api.post(`${base}/bills`, {
        patientId: patient.id,
        visitId: visitId ?? null,
        dueDate,
        discount: manage ? toMinor(discount || '0', currency) : 0,
        items: lines.map((l) => ({ quantity: Number(l.quantity), ...(l.serviceId ? { serviceId: l.serviceId } : { name: l.name }), ...(manage ? { price: toMinor(l.price || '0', currency) } : {}) })),
      }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal title={tr('Bill for {name}', { name: patient.name })} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        {!setup.isPending && !manage && !services.length && <Alert tone="info">{tr('No service has a price yet. Ask a manager to add prices in Booking setup.')}</Alert>}
        <ul className="space-y-3">
          {lines.map((l, i) => (
            <li key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_1fr_5rem_8rem_auto]">
              <Select className="w-full" aria-label={tr('Service {x}', { x: i + 1 })} required={!manage} value={l.serviceId} onChange={(e) => {
                const s = services.find((x) => x.id === e.target.value);
                change(i, { serviceId: e.target.value, price: s?.price != null ? fromMinor(s.price, currency) : s ? '' : l.price });
              }}>
                <option value="">{manage ? tr('Something else') : tr('Choose a service')}</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              {manage && !l.serviceId ? <Input className="col-span-2 w-full sm:col-span-1" aria-label={tr('Name {x}', { x: i + 1 })} placeholder={tr('Name')} required maxLength={120} value={l.name} onChange={(e) => change(i, { name: e.target.value })} /> : <span className="hidden sm:block" />}
              <Input className="w-full" type="number" min={1} max={1000} required aria-label={tr('Quantity {x}', { x: i + 1 })} value={l.quantity} onChange={(e) => change(i, { quantity: e.target.value })} />
              <Input className="w-full" type="number" min={0} step={moneyStep(currency)} required disabled={!manage} aria-label={tr('Price {x}', { x: i + 1 })} placeholder={tr('Price')} value={l.price} onChange={(e) => change(i, { price: e.target.value })} />
              <Button type="button" variant="ghost" aria-label={tr('Remove line {x}', { x: i + 1 })} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, n) => n !== i))}>
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
        <Button type="button" variant="secondary" onClick={() => setLines([...lines, EMPTY])}>
          <Plus className="size-4" />{' '}{tr('Add line')}
        </Button>
        <div className="grid gap-4 sm:grid-cols-2">
          {manage && (
            <Field label={tr('Discount (optional)')} htmlFor="bl-discount">
              <Input id="bl-discount" type="number" min={0} step={moneyStep(currency)} value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </Field>
          )}
          <Field label={tr('Due on')} htmlFor="bl-due">
            <Input id="bl-due" type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        </div>
        <p className="flex items-baseline justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
          {tr('Total')}{' '}<span className="text-lg font-semibold text-ink tabular-nums">{feeMoney(Math.max(0, total), currency)}</span>
        </p>
        <p className="text-xs text-slate-500">{tr('Record a full or part payment by opening the bill afterwards.')}</p>
        <Actions onClose={onClose} label={tr('Make bill')} loading={save.isPending} disabled={subtotal <= 0 || total < 0} />
      </form>
    </Modal>
  );
}

export function SellPackageDialog({ patient, onClose }: { patient: PatientRef; onClose: () => void }) {
  const { base, key, currency, home, refresh } = useClinic();
  const { manage } = useFeeAccess();
  const q = useQuery({ queryKey: key('packages', 'plans'), queryFn: () => api.get<{ plans: PackagePlan[] }>(`${base}/packages`) });
  const plans = q.data?.plans.filter((p) => p.active) ?? [];
  const [planId, setPlanId] = useState('');
  const [discount, setDiscount] = useState('');
  const plan = plans.find((p) => p.id === planId);
  const save = useMutation({
    meta: { done: tr('Package sold and billed') },
    mutationFn: () => api.post(`${base}/packages/sell`, { patientId: patient.id, planId, discount: manage ? toMinor(discount || '0', currency) : 0 }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal title={tr('Package for {name}', { name: patient.name })} onClose={onClose}>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('packages')} onRetry={() => void q.refetch()} />
      ) : !plans.length ? (
        <p className="text-sm text-slate-600">
          {tr('There are no packages on your price list yet. A manager can add them on the')}{' '}
          <Link className="font-medium text-ink underline" to={`${home}/practice/packages`}>
            {tr('Packages page')}
          </Link>
          .
        </p>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          {save.error && <Alert>{firstError(save.error)}</Alert>}
          <Field label={tr('Package')} htmlFor="sp-plan">
            <Select id="sp-plan" required value={planId} onChange={(e) => setPlanId(e.target.value)}>
              <option value="">{tr('Choose a package')}</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {tr('{name}, {sessions} sessions, {amount}', { name: p.name, sessions: p.sessions, amount: feeMoney(p.price, currency) })}
                </option>
              ))}
            </Select>
          </Field>
          {manage && (
            <Field label={tr('Discount (optional)')} htmlFor="sp-discount">
              <Input id="sp-discount" type="number" min={0} step={moneyStep(currency)} value={discount} onChange={(e) => setDiscount(e.target.value)} />
            </Field>
          )}
          {plan && <p className="text-sm text-slate-600">{tr('A bill of {amount} is made. Payment can be taken in parts.', { amount: feeMoney(Math.max(0, plan.price - (manage ? toMinor(discount || '0', currency) : 0)), currency) })}</p>}
          <Actions onClose={onClose} label={tr('Sell package')} loading={save.isPending} disabled={!plan} />
        </form>
      )}
    </Modal>
  );
}
