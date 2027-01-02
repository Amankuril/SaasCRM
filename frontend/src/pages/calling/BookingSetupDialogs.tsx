import { useMutation, useQuery } from '@tanstack/react-query';
import { Copy, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { whenIn } from '../../components/booking';
import { Modal } from '../../components/crm';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Select, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';

export type ServiceKind = 'other' | 'demo' | 'counselling' | 'parent_meeting';
export interface Service {
  id: string;
  name: string;
  durationMinutes: number;
  price: number | null;
  doctorIds: string[];
  bookable: boolean;
  active: boolean;
  kind: ServiceKind;
  onlinePayment: boolean;
}
export const KIND_LABEL: Record<ServiceKind, string> = { other: 'Other', demo: 'Demo class', counselling: 'Counselling', parent_meeting: 'Parent-teacher meeting' };
const KIND_HINT: Record<ServiceKind, string> = {
  other: 'A normal booking.',
  demo: 'Adds the person to Admissions at the demo stage, with a follow-up after the demo.',
  counselling: 'Adds the person to Admissions at the counselling stage.',
  parent_meeting: 'Only registered parents, only with the teacher of their own child. Give each teacher a login under Staff.',
};

/** Adds or changes one service. */
export function ServiceDialog({ service, payOnline, onClose, onDone }: { service: Service | null; /** Razorpay is connected. */ payOnline: boolean; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const [f, setF] = useState({ name: service?.name ?? '', durationMinutes: service?.durationMinutes ?? 30, price: service?.price == null ? '' : String(service.price), kind: service?.kind ?? ('other' as ServiceKind), onlinePayment: service?.onlinePayment ?? false, bookable: service?.bookable ?? true });
  const paid = Number(f.price) > 0;
  const save = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () => {
      const body = { name: f.name, durationMinutes: f.durationMinutes, price: f.price === '' ? null : Number(f.price), kind: f.kind, onlinePayment: paid && f.onlinePayment, bookable: f.bookable, doctorIds: service?.doctorIds ?? [], active: service?.active ?? true };
      const base = `/workspaces/${workspace.id}/clinic/services`;
      return service ? api.put(`${base}/${service.id}`, body) : api.post(base, body);
    },
    onSuccess: onDone,
  });
  return (
    <Modal title={service ? 'Edit service' : 'Add service'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" htmlFor="sv-name" error={fieldError(save.error, 'name')}>
          <Input id="sv-name" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Minutes" htmlFor="sv-min" error={fieldError(save.error, 'durationMinutes')}>
            <Input id="sv-min" type="number" min={5} max={480} value={f.durationMinutes} onChange={(e) => setF({ ...f, durationMinutes: Number(e.target.value) })} required />
          </Field>
          <Field label="Fee (₹)" htmlFor="sv-fee" hint="0 shows as free" error={fieldError(save.error, 'price')}>
            <Input id="sv-fee" type="number" min={0} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
          </Field>
        </div>
        {workspace.panel === 'education' && (
          <Field label="Type" htmlFor="sv-kind" hint={KIND_HINT[f.kind]}>
            <Select id="sv-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ServiceKind })}>
              {(Object.keys(KIND_LABEL) as ServiceKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <label className="flex items-center gap-2 text-sm">
          <Toggle checked={f.bookable} onChange={(bookable) => setF({ ...f, bookable })} label="Customers can book it" /> Customers can book it online
        </label>
        {paid && (
          <div>
            <label className="flex items-center gap-2 text-sm">
              <Toggle checked={f.onlinePayment && payOnline} disabled={!payOnline} onChange={(onlinePayment) => setF({ ...f, onlinePayment })} label="Online payment" /> Customers may pay online
            </label>
            <p className="mt-1 text-xs text-slate-500">{payOnline ? 'Pay at visit stays the default. A payment counts only after Razorpay confirms it.' : 'Customers pay at the visit. Connect Razorpay in the catalog settings to offer online payment.'}</p>
          </div>
        )}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The booking link as a QR code to print or share. */
export function QrDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const toast = useToast();
  const [picture, setPicture] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void import('qrcode').then((m) => m.default.toDataURL(url, { width: 720, margin: 2 })).then(setPicture, () => setFailed(true));
  }, [url]);
  return (
    <Modal title="Booking QR code" onClose={onClose}>
      <div className="space-y-4 text-center">
        {failed ? <Alert>The QR code could not be made. Please copy the link.</Alert> : picture ? <img src={picture} alt="QR code of the booking page" className="mx-auto size-60 rounded-xl border border-slate-200" /> : <div className="mx-auto size-60 animate-pulse rounded-xl bg-slate-100" aria-busy />}
        <p className="text-sm break-all text-slate-600">{url}</p>
        <div className="flex justify-center gap-2">
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => toast.success('Link copied'),
                () => toast.error('Could not copy. Select the link and copy it.'),
              )
            }
          >
            <Copy className="size-4" /> Copy link
          </Button>
          {picture && (
            <a href={picture} download="booking-qr.png" className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-brand-600 px-3.5 py-1.5 text-sm font-medium text-white shadow-key hover:bg-brand-700">
              <Download className="size-4" /> Download
            </a>
          )}
        </div>
      </div>
    </Modal>
  );
}

interface Affected {
  id: string;
  name: string;
  phone: string | null;
  service: string;
  startAt: string;
  doctor: string | null;
}
/** Bookings inside a leave or holiday: ask these customers for a new time, all at once. */
export function AffectedDialog({ leave, onClose }: { leave: { doctorId: string | null; from: string; to: string }; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const base = `/workspaces/${workspace.id}/clinic`;
  const q = useQuery({ queryKey: ['affected', workspace.id, leave], queryFn: () => api.get<{ items: Affected[] }>(`${base}/affected?${new URLSearchParams({ from: leave.from, to: leave.to, ...(leave.doctorId ? { doctorId: leave.doctorId } : {}) })}`), staleTime: 0 });
  const [off, setOff] = useState<string[]>([]);
  const items = q.data?.items ?? [];
  const chosen = items.filter((a) => !off.includes(a.id));
  const send = useMutation({ mutationFn: () => api.post<{ results: { id: string; sent: boolean; reason?: string }[] }>(`${base}/offers`, { ids: chosen.slice(0, 100).map((a) => a.id), why: 'leave' }) });
  const result = (id: string) => send.data?.results.find((r) => r.id === id);
  const missed = send.data?.results.filter((r) => !r.sent).length ?? 0;
  return (
    <Modal title="Bookings in this time" onClose={onClose} wide>
      <div className="space-y-4">
        {q.isPending ? (
          <SkeletonRows />
        ) : q.error ? (
          <LoadError error={q.error} onRetry={() => void q.refetch()} />
        ) : !items.length ? (
          <p className="py-6 text-center text-sm text-slate-600">No open booking falls in this time.</p>
        ) : (
          <>
            <p className="text-sm text-slate-600">These bookings stay until the customer chooses a new time or you cancel them.</p>
            {send.data && (
              <Alert tone={missed ? 'info' : 'success'}>
                {send.data.results.length - missed} asked on WhatsApp.{missed > 0 && ` ${missed} could not be messaged. Please call them.`}
              </Alert>
            )}
            {send.error != null && <Alert>{errorMessage(send.error)}</Alert>}
            <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
              {items.map((a) => {
                const r = result(a.id);
                return (
                  <li key={a.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-4 py-3 text-sm">
                      <input type="checkbox" className="mt-0.5 size-4" disabled={!!send.data} checked={!off.includes(a.id)} onChange={() => setOff(off.includes(a.id) ? off.filter((x) => x !== a.id) : [...off, a.id])} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-ink">
                          {a.name} <span className="font-normal text-slate-500 tabular-nums">{formatPhone(a.phone)}</span>
                        </span>
                        <span className="text-slate-600">
                          {whenIn(a.startAt, workspace.timezone)}, {a.service}
                          {a.doctor && ` with ${a.doctor}`}
                        </span>
                        {r && !r.sent && <span className="block text-xs text-red-600">{r.reason}</span>}
                      </span>
                      {r && <Badge tone={r.sent ? 'green' : 'red'}>{r.sent ? 'Asked' : 'Not sent'}</Badge>}
                    </label>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {items.length > 0 && !send.data && (
            <Button loading={send.isPending} disabled={!chosen.length} onClick={() => send.mutate()}>
              Ask {chosen.length} for a new time
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
