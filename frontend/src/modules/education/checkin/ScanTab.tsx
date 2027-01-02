import { useMutation } from '@tanstack/react-query';
import { Camera, CheckCircle2, Clock, Fingerprint, IdCard, Keyboard, Plus, ScanLine, Trash2, UserRound, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { CodeScanner } from '../../../components/CodeScanner';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { usePrivateImage } from '../privateImage';
import { Actions, useBatches, useEdu, useEducation, whenLabel } from '../shared';
import { BatchCards } from './Cards';

interface Scan {
  again: boolean;
  at: string;
  student: { id: string; name: string; number: number; photoId: string | null };
  batches: { id: string; name: string; status: 'present' | 'late' | null }[];
}
interface Today {
  lateAfter: number;
  came: number;
  recent: { id: string; at: string; via: 'card' | 'number' | 'machine'; by: string; student: { id: string; name: string; number: number } }[];
}

/** A short high sound for yes, a low one for no: nobody has to look at the screen for every card. */
function beep(good: boolean): void {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = good ? 880 : 220;
    g.gain.value = 0.15;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (good ? 0.12 : 0.35));
    o.onended = () => void ctx.close();
  } catch {
    // No sound is fine.
  }
}

/** Students show their card at the door: each scan notes the time, and the register starts from it. */
export function ScanTab() {
  const { base, home, tz, refresh } = useEducation();
  const [camera, setCamera] = useState(false);
  const [typed, setTyped] = useState('');
  const q = useEdu<Today>('/checkin');
  const scan = useMutation({
    mutationFn: (code: string) => api.post<Scan>(`${base}/checkin/scan`, { code }),
    onSuccess: () => (beep(true), refresh()),
    onError: () => beep(false),
  });
  const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <Card className="space-y-4 p-4">
          {camera ? (
            <CodeScanner onCode={(c) => !scan.isPending && scan.mutate(c)} />
          ) : (
            <button type="button" onClick={() => setCamera(true)} className="flex min-h-44 w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 p-6 text-center hover:border-brand-500 hover:bg-slate-50">
              <span className="grid size-14 place-items-center rounded-full bg-brand-600 text-white">
                <Camera className="size-6" aria-hidden />
              </span>
              <span className="font-semibold text-ink">{tr('Start the camera')}</span>
              <span className="text-sm text-slate-600">{tr('Put a phone or tablet at the door. Students hold their ID card in front of it.')}</span>
            </button>
          )}
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) scan.mutate(typed.trim(), { onSettled: () => setTyped('') });
            }}
          >
            <div className="relative flex-1">
              <Keyboard className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
              <Input className="pl-9" aria-label={tr('Student number')} placeholder={tr('Student number, or a USB scanner')} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </div>
            <Button type="submit" loading={scan.isPending} disabled={!typed.trim()}>
              {tr('Came')}
            </Button>
          </form>
          {camera && (
            <Button variant="secondary" onClick={() => setCamera(false)}>
              {tr('Stop the camera')}
            </Button>
          )}
        </Card>
        <div aria-live="assertive">{scan.error ? <Refused text={errorMessage(scan.error)} /> : scan.data && <Came r={scan.data} time={time(scan.data.at)} />}</div>
      </div>
      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="font-semibold text-ink">{tr('Came today')}</h2>
          {q.data && <span className="text-2xl font-bold text-ink tabular-nums">{q.data.came}</span>}
        </div>
        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} what={tr('the scans')} onRetry={() => void q.refetch()} />
        ) : q.data.recent.length ? (
          <ul className="max-h-[28rem] divide-y divide-slate-100 overflow-y-auto">
            {q.data.recent.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5 text-sm">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-600">{p.via === 'machine' ? <Fingerprint className="size-4" aria-hidden /> : p.via === 'card' ? <IdCard className="size-4" aria-hidden /> : <Keyboard className="size-4" aria-hidden />}</span>
                <Link to={`${home}/education/students/${p.student.id}`} className="min-w-0 flex-1 truncate font-medium text-ink hover:underline">
                  {p.student.name} <span className="font-normal text-slate-500">#{p.student.number}</span>
                </Link>
                <span className="text-slate-600 tabular-nums">{time(p.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<ScanLine className="size-5" />} title={tr('Nobody was scanned today')}>
            {tr('Print the ID cards first: each has a code for this scan.')}
          </EmptyState>
        )}
        {q.data && <p className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600">{tr('From {n} minutes after the start a student counts as late. Open "Mark" after the class has begun: who was scanned is present, all others are absent. Check it and save.', { n: q.data.lateAfter })}</p>}
      </Card>
    </div>
  );
}

const Refused = ({ text }: { text: string }) => (
  <div className="flex items-center gap-4 rounded-2xl border border-red-200 bg-red-50 p-5 text-red-900">
    <XCircle className="size-10 shrink-0" aria-hidden />
    <p className="font-semibold">{text}</p>
  </div>
);
function Came({ r, time }: { r: Scan; time: string }) {
  const photo = usePrivateImage(r.student.photoId);
  const late = r.batches.some((b) => b.status === 'late') && !r.batches.some((b) => b.status === 'present');
  return (
    <div className={cn('flex items-center gap-4 rounded-2xl border p-4', late ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-green-200 bg-green-50 text-green-900')}>
      {photo ? <img src={photo} alt="" className="size-20 shrink-0 rounded-xl object-cover" /> : <span className="grid size-20 shrink-0 place-items-center rounded-xl bg-white/70"><UserRound className="size-8" aria-hidden /></span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-lg font-bold">{r.student.name}</p>
        <p className="text-sm">
          #{r.student.number} · {time}
        </p>
        <p className="mt-1 flex flex-wrap gap-1.5">
          {r.batches.map((b) => (
            <Badge key={b.id} tone={b.status === 'late' ? 'amber' : b.status ? 'green' : 'gray'}>
              {b.name}: {b.status === 'late' ? tr('Late') : b.status ? tr('Present') : tr('no class now')}
            </Badge>
          ))}
        </p>
        {r.again && <p className="mt-1 text-sm">{tr('Was scanned a moment ago already.')}</p>}
      </div>
      {late ? <Clock className="size-9 shrink-0" aria-hidden /> : <CheckCircle2 className="size-9 shrink-0" aria-hidden />}
    </div>
  );
}

// ---- Cards and machines ----

interface Machine {
  id: string;
  name: string;
  serial: string;
  lastSeenAt: string | null;
  lastPunchAt: string | null;
  unknown: string[];
}
export function CardsTab() {
  const { batches: manage } = useEducation();
  const batches = useBatches().data?.batches ?? [];
  const [batchId, setBatchId] = useState('');
  const [print, setPrint] = useState(false);
  const chosen = batchId || batches[0]?.id || '';
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <h2 className="flex items-center gap-2 font-semibold text-ink">
          <IdCard className="size-5" aria-hidden /> {tr('ID cards with a QR code')}
        </h2>
        <p className="text-sm text-slate-600">{tr('Every student gets a card with an own code. Parents also find the code in the portal under Attendance, so a phone works too. If a card is lost, open the student, choose Print > ID card and make a new code: the old card stops working.')}</p>
        <div className="flex flex-wrap gap-2">
          <Select className="w-full sm:w-72" aria-label={tr('Batch')} value={chosen} onChange={(e) => setBatchId(e.target.value)}>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.course.name})
              </option>
            ))}
          </Select>
          <Button disabled={!chosen} onClick={() => setPrint(true)}>
            {tr('Show the cards')}
          </Button>
        </div>
      </Card>
      {manage && <Machines />}
      {print && <BatchCards batchId={chosen} onClose={() => setPrint(false)} />}
    </div>
  );
}

function Machines() {
  const { base, tz, refresh } = useEducation();
  const toast = useToast();
  const [add, setAdd] = useState(false);
  const q = useEdu<{ machines: Machine[] }>('/checkin/machines');
  const remove = useMutation({ meta: { done: tr('Removed') }, mutationFn: (id: string) => api.delete(`${base}/checkin/machines/${id}`), onSuccess: refresh, onError: toast.error });
  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="flex items-center gap-2 font-semibold text-ink">
            <Fingerprint className="size-5" aria-hidden /> {tr('Fingerprint and face machines')}
          </h2>
          <p className="mt-1 text-sm text-slate-600">{tr('For machines that send by themselves: eSSL, ZKTeco and others with "ADMS", "Cloud server" or "Push" in the menu.')}</p>
        </div>
        <Button variant="secondary" onClick={() => setAdd(true)}>
          <Plus className="size-4" /> {tr('Add a machine')}
        </Button>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the machines')} onRetry={() => void q.refetch()} />
      ) : (
        q.data.machines.map((m) => (
          <div key={m.id} className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-ink">{m.name}</span>
              <span className="text-slate-500">{m.serial}</span>
              <Badge tone={m.lastSeenAt && Date.now() - Date.parse(m.lastSeenAt) < 15 * 60_000 ? 'green' : 'amber'}>{m.lastSeenAt ? tr('Last heard {when}', { when: whenLabel(m.lastSeenAt, tz) }) : tr('Not heard yet')}</Badge>
              <Button variant="ghost" className="ml-auto" aria-label={tr('Remove {name}', { name: m.name })} onClick={() => confirmThen(tr('Remove {name}? Its records stay, new ones are not taken any more.', { name: m.name }), () => remove.mutate(m.id))}>
                <Trash2 className="size-4" />
              </Button>
            </div>
            {m.lastPunchAt && <p className="text-slate-600">{tr('Last record: {when}', { when: whenLabel(m.lastPunchAt, tz) })}</p>}
            {m.unknown.length > 0 && <Alert tone="info">{tr('These numbers on the machine belong to no active student: {list}. The number on the machine must be the student number.', { list: m.unknown.join(', ') })}</Alert>}
          </div>
        ))
      )}
      <details className="text-sm text-slate-700">
        <summary className="cursor-pointer font-medium">{tr('How to connect a machine')}</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5">
          <li>{tr('On the machine, give every student the same user number as their student number here.')}</li>
          <li>{tr('Connect the machine to the internet (Menu > Comm. > Ethernet or Wi-Fi).')}</li>
          <li>
            {tr('Open Menu > Comm. > Cloud server (or ADMS). Switch on the domain name and enter this address:')} <b className="break-all">{window.location.hostname}</b>. {tr('Use HTTPS with port 443 if the machine has it, else port 80.')}
          </li>
          <li>{tr('Add the machine here with its serial number (Menu > System info > Device info).')}</li>
          <li>{tr('Check the time on the machine. "Last heard" turns green after a minute or two.')}</li>
        </ol>
      </details>
      {add && <AddMachine onClose={() => setAdd(false)} />}
    </Card>
  );
}
function AddMachine({ onClose }: { onClose: () => void }) {
  const { base, refresh } = useEducation();
  const [f, setF] = useState({ name: '', serial: '' });
  const save = useMutation({ meta: { done: tr('Added') }, mutationFn: () => api.post(`${base}/checkin/machines`, f), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('Add a machine')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Name')} htmlFor="mc-name" error={fieldError(save.error, 'name')}>
          <Input id="mc-name" required autoFocus maxLength={60} placeholder={tr('Main gate')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={tr('Serial number')} htmlFor="mc-serial" error={fieldError(save.error, 'serial')} hint={tr('On the machine: Menu > System info > Device info. Also on the sticker at the back.')}>
          <Input id="mc-serial" required maxLength={40} className="uppercase" value={f.serial} onChange={(e) => setF({ ...f, serial: e.target.value })} />
        </Field>
        {save.error != null && !fieldError(save.error, 'name') && !fieldError(save.error, 'serial') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Add')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
