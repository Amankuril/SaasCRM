import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CalendarCheck, CircleCheck, MapPin } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { Choice, DayPicker, ReminderPicker, Steps, Summary, TimePicker, dayIn, leadLabel, whenIn, type FreeSlot, type ReminderOption } from '../../components/booking';
import { Alert, Button, Card, Field, Input, Spinner, cn, errorMessage, fieldError, segment } from '../../components/ui';
import { ApiError } from '../../lib/api';

interface Info {
  clinic: { name: string; intro: string; address: string; timezone: string; maxDaysAhead: number };
  reminders: ReminderOption[];
  doctors: { id: string; name: string; specialty: string }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[] }[];
}
interface Booked {
  service: string;
  doctor: string | null;
  when: string;
  status: string;
  calendarUrl: string | null;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/public/book/${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Something went wrong.', data?.error?.details);
  return data as T;
}

/** Public: service, date and time, details, reminder, then a summary to confirm. The same order as on WhatsApp. */
export function BookingPage() {
  const { workspaceId = '' } = useParams();
  const info = useQuery({ queryKey: ['book', workspaceId], queryFn: () => call<Info>(workspaceId), retry: false });
  const [step, setStep] = useState(0);
  const [f, setF] = useState({ serviceId: '', doctorId: '', date: '', startAt: '', name: '', phone: '', email: '', note: '' });
  const [reminders, setReminders] = useState<string[] | null>(null);

  const d = info.data;
  const tz = d?.clinic.timezone ?? 'Asia/Kolkata';
  // One service: already chosen.
  const service = d?.services.find((s) => s.id === f.serviceId) ?? (d?.services.length === 1 ? d.services[0] : undefined);
  const doctors = (d?.doctors ?? []).filter((x) => !service?.doctorIds.length || service.doctorIds.includes(x.id));
  const doctor = doctors.find((x) => x.id === f.doctorId);
  const date = f.date || dayIn(tz);
  const options = d?.reminders ?? [];
  const wanted = reminders ?? options.map((o) => o.key);
  // Without a reminder flow there is nothing to choose, so that step is left out.
  const steps = ['Service', 'Date and time', 'Your details', ...(options.length ? ['Reminder'] : []), 'Confirm'];
  const name = steps[step]!;
  const slots = useQuery({
    queryKey: ['book-slots', workspaceId, service?.id, f.doctorId, date],
    queryFn: () => call<{ slots: FreeSlot[] }>(`${workspaceId}/slots?date=${date}&serviceId=${service!.id}${f.doctorId ? `&doctorId=${f.doctorId}` : ''}`),
    enabled: !!service && name === 'Date and time',
    staleTime: 0,
  });
  const book = useMutation({
    mutationFn: () =>
      call<{ booked: Booked }>(workspaceId, {
        method: 'POST',
        body: JSON.stringify({ name: f.name, phone: f.phone, email: f.email, note: f.note, serviceId: service!.id, doctorId: f.doctorId || null, startAt: f.startAt, ...(options.length ? { reminders: wanted } : {}) }),
      }),
    // Back to the step that has to change.
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'SLOT_TAKEN') {
        setF((x) => ({ ...x, startAt: '' }));
        setStep(1);
      } else if (fieldError(e, 'phone') || fieldError(e, 'name') || fieldError(e, 'email')) setStep(2);
    },
  });
  const go = (n: number) => (book.reset(), setStep(n));

  if (info.isPending) return <Spinner />;
  if (info.error || !d) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <Alert>{errorMessage(info.error)}</Alert>
      </div>
    );
  }
  if (book.data) {
    const b = book.data.booked;
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-4">
        <Card className="fade-in w-full max-w-lg p-6 text-center sm:p-8">
          <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-600 text-white shadow-key">
            <CircleCheck className="size-7" strokeWidth={1.75} />
          </span>
          <h1 className="mt-4 text-xl font-semibold text-ink">{b.status === 'requested' ? 'Request received' : 'You are booked'}</h1>
          <p className="mt-2 text-slate-700">
            {b.service}
            {b.doctor && ` with ${b.doctor}`}
          </p>
          <p className="font-medium text-ink">{b.when}</p>
          {b.status === 'requested' && <p className="mt-3 text-sm text-slate-600">We will confirm it soon.</p>}
          {b.calendarUrl && (
            <a href={b.calendarUrl} target="_blank" rel="noreferrer" className="mt-5 inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-800 shadow-key hover:shadow-key-lift">
              <CalendarCheck className="size-4" /> Add to Google Calendar
            </a>
          )}
          {d.clinic.address && <p className="mt-4 text-sm text-slate-600">{d.clinic.address}</p>}
        </Card>
      </div>
    );
  }

  const phoneOk = f.phone.replace(/\D/g, '').length >= 8;
  const ready = name === 'Service' ? !!service : name === 'Date and time' ? !!f.startAt : name === 'Your details' ? f.name.trim().length >= 2 && phoneOk : true;
  const last = step === steps.length - 1;
  return (
    <div className="min-h-dvh bg-canvas">
      <div className="mx-auto max-w-xl space-y-4 p-4 sm:py-10">
        <header className="flex items-start gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white shadow-key" aria-hidden>
            <CalendarCheck className="size-5" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-ink">{d.clinic.name}</h1>
            <p className="text-sm text-slate-600">{d.clinic.intro || 'Book an appointment'}</p>
            {d.clinic.address && (
              <p className="mt-0.5 flex items-start gap-1 text-sm text-slate-600">
                <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden /> {d.clinic.address}
              </p>
            )}
          </div>
        </header>
        <Card className="p-4 sm:p-6">
          {!d.services.length ? (
            <p className="py-6 text-center text-sm text-slate-600">Nothing can be booked online right now. Please contact {d.clinic.name}.</p>
          ) : (
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                if (!ready) return;
                if (last) book.mutate();
                else setStep(step + 1);
              }}
            >
              <Steps steps={steps} at={step} onGo={go} />
              {book.error != null && !fieldError(book.error, 'phone') && !fieldError(book.error, 'email') && !fieldError(book.error, 'name') && <Alert>{errorMessage(book.error)}</Alert>}
              <div key={name} className="fade-in space-y-4">
                {name === 'Service' && (
                  <>
                    <div className="space-y-2" role="radiogroup" aria-label="Service">
                      {d.services.map((s) => (
                        <Choice key={s.id} on={service?.id === s.id} onClick={() => setF({ ...f, serviceId: s.id, doctorId: '', startAt: '' })} title={s.name} hint={`${s.durationMinutes} min`} aside={s.price != null ? `₹${s.price}` : undefined} />
                      ))}
                    </div>
                    {service && doctors.length > 1 && (
                      <div>
                        <p className="mb-1.5 text-sm font-medium text-slate-700">With</p>
                        <div className="flex flex-wrap gap-1.5">
                          {[{ id: '', name: 'Anyone free', specialty: '' }, ...doctors].map((x) => (
                            <button key={x.id} type="button" aria-pressed={f.doctorId === x.id} onClick={() => setF({ ...f, doctorId: x.id, startAt: '' })} className={cn('border border-slate-200 px-3 py-2 text-left text-sm', segment(f.doctorId === x.id))}>
                              {x.name}
                              {x.specialty && <span className="block text-xs opacity-75">{x.specialty}</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
                {name === 'Date and time' && (
                  <>
                    <DayPicker tz={tz} value={date} max={d.clinic.maxDaysAhead} onChange={(day) => setF({ ...f, date: day, startAt: '' })} />
                    {slots.error ? <Alert>{errorMessage(slots.error)}</Alert> : <TimePicker slots={slots.data?.slots} loading={slots.isPending} tz={tz} value={f.startAt} onChange={(startAt) => (book.reset(), setF({ ...f, startAt }))} />}
                  </>
                )}
                {name === 'Your details' && (
                  <>
                    <Field label="Your name" htmlFor="nm" error={fieldError(book.error, 'name')}>
                      <Input id="nm" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoComplete="name" />
                    </Field>
                    <Field label="Mobile number (WhatsApp)" htmlFor="ph" error={fieldError(book.error, 'phone')}>
                      <Input id="ph" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required inputMode="tel" autoComplete="tel" />
                    </Field>
                    <Field label="Email (optional)" htmlFor="em" error={fieldError(book.error, 'email')}>
                      <Input id="em" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" />
                    </Field>
                    <Field label="Anything we should know? (optional)" htmlFor="nt">
                      <Input id="nt" value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
                    </Field>
                  </>
                )}
                {name === 'Reminder' && (
                  <>
                    <p className="text-sm text-slate-600">When should we remind you on WhatsApp?</p>
                    <ReminderPicker options={options} value={wanted} onChange={setReminders} />
                  </>
                )}
                {name === 'Confirm' && service && (
                  <>
                    <p className="text-sm text-slate-600">Please check your booking.</p>
                    <Summary
                      rows={[
                        ['Service', `${service.name}, ${service.durationMinutes} min${service.price != null ? `, ₹${service.price}` : ''}`],
                        ...(doctors.length ? ([['With', doctor?.name ?? (doctors.length === 1 ? doctors[0]!.name : 'Anyone free')]] as [string, string][]) : []),
                        ['When', whenIn(f.startAt, tz)],
                        ['Name', f.name],
                        ['Mobile', f.phone],
                        ...(options.length ? ([['Reminder', options.filter((o) => wanted.includes(o.key)).map((o) => `${leadLabel(o.minutes)} before`).join(', ') || 'None']] as [string, string][]) : []),
                      ]}
                    />
                  </>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-4">
                {step > 0 ? (
                  <Button type="button" variant="secondary" onClick={() => go(step - 1)}>
                    <ArrowLeft className="size-4" /> Back
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="submit" className="min-h-11 px-6" disabled={!ready} loading={book.isPending}>
                  {last ? (
                    'Confirm booking'
                  ) : (
                    <>
                      Next <ArrowRight className="size-4" />
                    </>
                  )}
                </Button>
              </div>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
