import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarCheck, MapPin } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { Alert, Button, Card, Field, Input, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { ApiError } from '../../lib/api';

interface Info {
  clinic: { name: string; intro: string; address: string; timezone: string; maxDaysAhead: number };
  doctors: { id: string; name: string; specialty: string }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[] }[];
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/public/book/${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Something went wrong.', data?.error?.details);
  return data as T;
}

/** Public: patients pick a service, person, day and time. */
export function BookingPage() {
  const { workspaceId = '' } = useParams();
  const info = useQuery({ queryKey: ['book', workspaceId], queryFn: () => call<Info>(workspaceId), retry: false });
  const tz = info.data?.clinic.timezone ?? 'Asia/Kolkata';
  const days = Array.from({ length: Math.min(14, info.data?.clinic.maxDaysAhead ?? 14) }, (_, i) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(Date.now() + i * 86_400_000)));
  const [f, setF] = useState({ serviceId: '', doctorId: '', date: '', startAt: '', name: '', phone: '', email: '', note: '' });
  const serviceId = f.serviceId || info.data?.services[0]?.id || '';
  const date = f.date || days[0] || '';
  const service = info.data?.services.find((s) => s.id === serviceId);
  const doctors = (info.data?.doctors ?? []).filter((d) => !service?.doctorIds.length || service.doctorIds.includes(d.id));
  const slots = useQuery({ queryKey: ['book-slots', workspaceId, serviceId, f.doctorId, date], queryFn: () => call<{ slots: { startAt: string; label: string }[] }>(`${workspaceId}/slots?date=${date}&serviceId=${serviceId}${f.doctorId ? `&doctorId=${f.doctorId}` : ''}`), enabled: !!serviceId && !!date });
  const book = useMutation({ mutationFn: () => call<{ booked: { service: string; doctor: string | null; when: string; status: string; calendarUrl: string | null } }>(workspaceId, { method: 'POST', body: JSON.stringify({ name: f.name, phone: f.phone, email: f.email, note: f.note, serviceId, doctorId: f.doctorId || null, startAt: f.startAt }) }), onError: (e) => e instanceof ApiError && e.code === 'SLOT_TAKEN' && (setF({ ...f, startAt: '' }), void slots.refetch()) });

  if (info.isLoading) return <Spinner />;
  if (info.error) return <div className="mx-auto max-w-lg p-6"><Alert>{errorMessage(info.error)}</Alert></div>;
  const d = info.data!;
  if (book.data) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <Card className="p-6 text-center">
          <CalendarCheck className="mx-auto size-10 text-brand-600" />
          <h1 className="mt-3 text-xl font-medium">{book.data.booked.status === 'requested' ? 'Request received' : 'You are booked'}</h1>
          <p className="mt-2 text-slate-600">{book.data.booked.service}{book.data.booked.doctor && ` with ${book.data.booked.doctor}`}</p>
          <p className="text-slate-600">{book.data.booked.when}</p>
          {book.data.booked.status === 'requested' && <p className="mt-3 text-sm text-slate-500">We will confirm it soon.</p>}
          {book.data.booked.calendarUrl && <a href={book.data.booked.calendarUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50"><CalendarCheck className="size-4" /> Add to Google Calendar</a>}
          {d.clinic.address && <p className="mt-3 text-sm text-slate-500">{d.clinic.address}</p>}
        </Card>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-lg space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-medium text-ink">{d.clinic.name}</h1>
        {d.clinic.intro && <p className="mt-1 text-slate-600">{d.clinic.intro}</p>}
        {d.clinic.address && <p className="mt-1 flex items-center gap-1 text-sm text-slate-500"><MapPin className="size-4" /> {d.clinic.address}</p>}
      </div>
      <Card className="space-y-4 p-5">
        <Field label="Service" htmlFor="svc">
          <Select id="svc" value={serviceId} onChange={(e) => setF({ ...f, serviceId: e.target.value, doctorId: '', startAt: '' })}>
            {d.services.map((s) => <option key={s.id} value={s.id}>{s.name}{s.price != null ? ` · ₹${s.price}` : ''}</option>)}
          </Select>
        </Field>
        {doctors.length > 1 && (
          <Field label="With" htmlFor="doc">
            <Select id="doc" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value, startAt: '' })}>
              <option value="">Anyone available</option>
              {doctors.map((x) => <option key={x.id} value={x.id}>{x.name}{x.specialty && ` · ${x.specialty}`}</option>)}
            </Select>
          </Field>
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Day</p>
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {days.map((day) => {
              const dt = new Date(`${day}T12:00:00Z`);
              return (
                <button key={day} type="button" onClick={() => setF({ ...f, date: day, startAt: '' })} className={day === date ? 'shrink-0 rounded-lg bg-brand-600 px-3 py-2 text-center text-sm text-white' : 'shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-center text-sm'}>
                  <span className="block text-xs">{new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' }).format(dt)}</span>
                  {new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dt)}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Time</p>
          {slots.isLoading ? <p className="text-sm text-slate-400">Loading…</p> : !slots.data?.slots.length ? <p className="text-sm text-slate-500">No free time on this day. Try another day.</p> : (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {slots.data.slots.map((s) => (
                <button key={s.startAt} type="button" onClick={() => setF({ ...f, startAt: s.startAt })} className={f.startAt === s.startAt ? 'rounded-md bg-brand-600 py-1.5 text-sm text-white' : 'rounded-md border border-slate-300 py-1.5 text-sm'}>{s.label}</button>
              ))}
            </div>
          )}
        </div>
      </Card>
      {f.startAt && (
        <Card className="p-5">
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), book.mutate())}>
            <Field label="Your name" htmlFor="nm" error={fieldError(book.error, 'name')}><Input id="nm" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoComplete="name" /></Field>
            <Field label="WhatsApp number" htmlFor="ph" error={fieldError(book.error, 'phone')}><Input id="ph" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required inputMode="tel" autoComplete="tel" /></Field>
            <Field label="Email (optional)" htmlFor="em" error={fieldError(book.error, 'email')}><Input id="em" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" /></Field>
            <Field label="Anything we should know? (optional)" htmlFor="nt"><Input id="nt" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
            {book.error && !fieldError(book.error, 'phone') && !fieldError(book.error, 'email') && <Alert>{errorMessage(book.error)}</Alert>}
            <Button type="submit" className="w-full" loading={book.isPending}>Book appointment</Button>
          </form>
        </Card>
      )}
    </div>
  );
}
