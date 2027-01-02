import { Bus, Megaphone, Pencil, Plus, ReceiptIndianRupee, Route as RouteIcon, Trash2, Users } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { formatPhone } from '../../../lib/phone';
import { dayLabel, feeMoney, fromMinor, moneyStep, toMinor } from '../../fees/shared';
import { shiftDay } from '../dashboard/range';
import { BranchField, timeLabel, useEdu, useEducation, whenLabel } from '../shared';
import { BillDialog, FormDialog, PersonCell, StudentPicker, useChange, type Person } from './shared';

interface Vehicle {
  id: string;
  number: string;
  kind: keyof typeof KINDS;
  seats: number;
  driverName: string;
  driverPhone: string | null;
  helperName: string;
  helperPhone: string | null;
  insuranceTill: string | null;
  fitnessTill: string | null;
  active: boolean;
  branchId: string | null;
}
interface Stop {
  id: string;
  name: string;
  pickup: string | null;
  drop: string | null;
  fee: number;
  riders: number;
}
interface Route {
  id: string;
  name: string;
  active: boolean;
  branchId: string | null;
  vehicle: Vehicle | null;
  riders: number;
  stops: Stop[];
  notices: { id: string; at: string; text: string; by: string; sent: number; failed: number; reason: string | null }[];
}
interface Answer {
  today: string;
  vehicles: Vehicle[];
  routes: Route[];
}
const KINDS = { bus: 'Bus', van: 'Van', auto: 'Auto', other: 'Other' } as const;
type Open = { kind: 'route'; route: Route | null } | { kind: 'vehicle'; vehicle: Vehicle | null } | { kind: 'riders' | 'notice'; routeId: string } | { kind: 'bills' } | null;

/** Routes, vehicles, who gets on where, the monthly fee and messages to the families of a route. */
export function TransportPage() {
  const { branchId, currency, discount, fees } = useEducation();
  const [tab, setTab] = useState<'routes' | 'vehicles'>('routes');
  const [open, setOpen] = useState<Open>(null);
  const q = useEdu<Answer>(`/services/transport${branchId ? `?branchId=${branchId}` : ''}`);
  const close = () => setOpen(null);
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the routes')} onRetry={() => void q.refetch()} />;
  const { routes, vehicles, today } = q.data;
  const chosen = open && 'routeId' in open ? routes.find((r) => r.id === open.routeId) : undefined;
  const soon = shiftDay(today, 30);
  const papers = (v: Vehicle) => [[tr('Insurance'), v.insuranceTill] as const, [tr('Fitness'), v.fitnessTill] as const].filter((x): x is readonly [string, string] => !!x[1] && x[1] <= soon);
  return (
    <>
      <PageHeader
        title={tr('Transport')}
        actions={
          <>
            {discount && fees && routes.some((r) => r.riders > 0) && (
              <Button variant="secondary" onClick={() => setOpen({ kind: 'bills' })}>
                <ReceiptIndianRupee className="size-4" /> {tr('Bills of the month')}
              </Button>
            )}
            <Button onClick={() => setOpen(tab === 'routes' ? { kind: 'route', route: null } : { kind: 'vehicle', vehicle: null })}>
              <Plus className="size-4" /> {tab === 'routes' ? tr('Add route') : tr('Add vehicle')}
            </Button>
          </>
        }
      />
      <div className="mb-4">
        <Tabs label={tr('Transport')} value={tab} onChange={setTab} tabs={[{ value: 'routes', label: tr('Routes'), count: routes.length }, { value: 'vehicles', label: tr('Vehicles'), count: vehicles.length }]} />
      </div>
      {tab === 'routes' ? (
        routes.length ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {routes.map((r) => (
              <Card key={r.id} className={cn('flex flex-col gap-3 p-4', !r.active && 'opacity-70')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate font-semibold text-ink">{r.name}</h2>
                    <p className="text-sm text-slate-500">{r.vehicle ? [r.vehicle.number, r.vehicle.driverName, r.vehicle.driverPhone && formatPhone(r.vehicle.driverPhone)].filter(Boolean).join(' · ') : tr('No vehicle yet')}</p>
                  </div>
                  {r.active ? <Badge tone={r.vehicle && r.riders >= r.vehicle.seats ? 'red' : 'green'}>{r.vehicle ? tr('{n} of {of} seats', { n: r.riders, of: r.vehicle.seats }) : tr('{n} students', { n: r.riders })}</Badge> : <Badge>{tr('Not running')}</Badge>}
                </div>
                <ol className="space-y-1 border-l-2 border-slate-200 pl-3 text-sm">
                  {r.stops.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="text-ink">
                        {s.name} <span className="text-xs text-slate-500">{[s.pickup && timeLabel(s.pickup), s.drop && timeLabel(s.drop)].filter(Boolean).join(' / ')}</span>
                      </span>
                      <span className="text-xs text-slate-500 tabular-nums">{[s.riders ? tr('{n} students', { n: s.riders }) : '', s.fee ? tr('{amount} a month', { amount: feeMoney(s.fee, currency) }) : ''].filter(Boolean).join(' · ')}</span>
                    </li>
                  ))}
                </ol>
                <div className="mt-auto flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setOpen({ kind: 'riders', routeId: r.id })}>
                    <Users className="size-4" /> {tr('Students')}
                  </Button>
                  {r.riders > 0 && (
                    <Button variant="secondary" onClick={() => setOpen({ kind: 'notice', routeId: r.id })}>
                      <Megaphone className="size-4" /> {tr('Tell the families')}
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => setOpen({ kind: 'route', route: r })}>
                    <Pencil className="size-4" /> {tr('Edit')}
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        ) : (
          <Card>
            <EmptyState icon={<RouteIcon className="size-5" />} title={tr('No routes yet')}>
              {vehicles.length ? tr('Add a route with its stops, then give students a seat.') : tr('Add your vehicles first, then the routes with their stops.')}
            </EmptyState>
          </Card>
        )
      ) : (
        <Card className="overflow-hidden">
          {vehicles.length ? (
            <ul className="divide-y divide-slate-100">
              {vehicles.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <span className="min-w-0 flex-1 basis-52">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      {v.number} {!v.active && <Badge>{tr('Not used')}</Badge>}
                    </span>
                    <span className="block truncate text-xs text-slate-500">{[tr(KINDS[v.kind]), tr('{n} seats', { n: v.seats }), v.driverName, v.driverPhone && formatPhone(v.driverPhone)].filter(Boolean).join(' · ')}</span>
                  </span>
                  {papers(v).map(([what, till]) => (
                    <Badge key={what} tone={till < today ? 'red' : 'amber'}>
                      {till < today ? tr('{what} ended {date}', { what, date: dayLabel(till) }) : tr('{what} ends {date}', { what, date: dayLabel(till) })}
                    </Badge>
                  ))}
                  <Button variant="secondary" onClick={() => setOpen({ kind: 'vehicle', vehicle: v })}>
                    <Pencil className="size-4" /> {tr('Edit')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Bus className="size-5" />} title={tr('No vehicles yet')}>
              {tr('Add a bus or van with its seats and driver.')}
            </EmptyState>
          )}
        </Card>
      )}
      {open?.kind === 'route' && <RouteDialog route={open.route} vehicles={vehicles} onClose={close} />}
      {open?.kind === 'vehicle' && <VehicleDialog vehicle={open.vehicle} onClose={close} />}
      {open?.kind === 'riders' && chosen && <RidersDialog route={chosen} onClose={close} />}
      {open?.kind === 'notice' && chosen && <NoticeDialog route={chosen} onClose={close} />}
      {open?.kind === 'bills' && <BillDialog service="transport" routes={routes.filter((r) => r.active)} onClose={close} />}
    </>
  );
}

function VehicleDialog({ vehicle: v, onClose }: { vehicle: Vehicle | null; onClose: () => void }) {
  const { branchId } = useEducation();
  const [f, setF] = useState({ number: v?.number ?? '', kind: v?.kind ?? 'bus', seats: String(v?.seats ?? ''), driverName: v?.driverName ?? '', driverPhone: v?.driverPhone ?? '', helperName: v?.helperName ?? '', helperPhone: v?.helperPhone ?? '', insuranceTill: v?.insuranceTill ?? '', fitnessTill: v?.fitnessTill ?? '', active: v?.active ?? true, branchId: v ? (v.branchId ?? '') : branchId });
  const set = (c: Partial<typeof f>) => setF({ ...f, ...c });
  const save = useChange((_: void, url) => {
    const body = { ...f, seats: Number(f.seats), insuranceTill: f.insuranceTill || null, fitnessTill: f.fitnessTill || null, branchId: f.branchId || null };
    return v ? api.patch(`${url}/transport/vehicles/${v.id}`, body) : api.post(`${url}/transport/vehicles`, body);
  }, onClose);
  const err = (k: string) => fieldError(save.error, k);
  const text = (k: 'driverName' | 'driverPhone' | 'helperName' | 'helperPhone', label: string) => (
    <Field label={label} htmlFor={`vh-${k}`} error={err(k)}>
      <Input id={`vh-${k}`} type={k.endsWith('Phone') ? 'tel' : 'text'} maxLength={k.endsWith('Phone') ? 30 : 120} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} />
    </Field>
  );
  return (
    <FormDialog title={v ? v.number : tr('Add vehicle')} onClose={onClose} save={save} fields={['number', 'seats', 'driverPhone', 'helperPhone', 'branchId']} onSubmit={() => save.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Vehicle number')} htmlFor="vh-number" error={err('number')}>
          <Input id="vh-number" required autoFocus maxLength={20} placeholder="MP04 AB 1234" value={f.number} onChange={(e) => set({ number: e.target.value })} />
        </Field>
        <Field label={tr('Kind')} htmlFor="vh-kind">
          <Select id="vh-kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as Vehicle['kind'] })}>
            {Object.entries(KINDS).map(([k, l]) => (
              <option key={k} value={k}>
                {tr(l)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr('Seats for students')} htmlFor="vh-seats" error={err('seats')}>
          <Input id="vh-seats" type="number" required min={1} max={200} value={f.seats} onChange={(e) => set({ seats: e.target.value })} />
        </Field>
        <BranchField value={f.branchId} onChange={(b) => set({ branchId: b })} error={err('branchId')} />
        {text('driverName', tr('Driver'))}
        {text('driverPhone', tr("Driver's number"))}
        {text('helperName', tr('Helper'))}
        {text('helperPhone', tr("Helper's number"))}
        <Field label={tr('Insurance until')} htmlFor="vh-ins">
          <Input id="vh-ins" type="date" value={f.insuranceTill} onChange={(e) => set({ insuranceTill: e.target.value })} />
        </Field>
        <Field label={tr('Fitness until')} htmlFor="vh-fit">
          <Input id="vh-fit" type="date" value={f.fitnessTill} onChange={(e) => set({ fitnessTill: e.target.value })} />
        </Field>
      </div>
      {v && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> {tr('This vehicle is in use')}
        </label>
      )}
    </FormDialog>
  );
}

const emptyStop = { name: '', pickup: '', drop: '', fee: '' };
function RouteDialog({ route: r, vehicles, onClose }: { route: Route | null; vehicles: Vehicle[]; onClose: () => void }) {
  const { branchId, currency } = useEducation();
  const [f, setF] = useState({ name: r?.name ?? '', vehicleId: r?.vehicle?.id ?? '', active: r?.active ?? true, branchId: r ? (r.branchId ?? '') : branchId });
  const [stops, setStops] = useState<(typeof emptyStop & { id?: string })[]>(r?.stops.map((s) => ({ id: s.id, name: s.name, pickup: s.pickup ?? '', drop: s.drop ?? '', fee: s.fee ? fromMinor(s.fee, currency) : '' })) ?? [emptyStop]);
  const set = (n: number, c: Partial<typeof emptyStop>) => setStops(stops.map((s, j) => (j === n ? { ...s, ...c } : s)));
  const save = useChange((_: void, url) => {
    const body = { ...f, vehicleId: f.vehicleId || null, branchId: f.branchId || null, stops: stops.map((s) => ({ id: s.id, name: s.name, pickup: s.pickup || null, drop: s.drop || null, fee: s.fee ? toMinor(s.fee, currency) : 0 })) };
    return r ? api.patch(`${url}/transport/routes/${r.id}`, body) : api.post(`${url}/transport/routes`, body);
  }, onClose);
  const err = (k: string) => fieldError(save.error, k);
  return (
    <FormDialog wide title={r ? r.name : tr('Add route')} onClose={onClose} save={save} fields={['name', 'vehicleId', 'branchId']} onSubmit={() => save.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Name of the route')} htmlFor="rt-name" error={err('name')}>
          <Input id="rt-name" required autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={tr('Vehicle')} htmlFor="rt-vehicle" error={err('vehicleId')} hint={tr('A route needs a vehicle before students get a seat.')}>
          <Select id="rt-vehicle" value={f.vehicleId} onChange={(e) => setF({ ...f, vehicleId: e.target.value })}>
            <option value="">{tr('Decide later')}</option>
            {vehicles
              .filter((v) => v.active || v.id === f.vehicleId)
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.number} ({tr('{n} seats', { n: v.seats })})
                </option>
              ))}
          </Select>
        </Field>
        <BranchField value={f.branchId} onChange={(b) => setF({ ...f, branchId: b })} error={err('branchId')} />
      </div>
      <fieldset className="space-y-3">
        <legend className="mb-1 text-sm font-medium text-slate-700">{tr('Stops, in the order of the morning')}</legend>
        {stops.map((s, n) => (
          <div key={s.id ?? `new-${n}`} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_7.5rem_7.5rem_7rem_auto]">
            <Field label={tr('Stop {n}', { n: n + 1 })} htmlFor={`st-${n}-name`}>
              <Input id={`st-${n}-name`} required maxLength={80} value={s.name} onChange={(e) => set(n, { name: e.target.value })} />
            </Field>
            <Field label={tr('Pick-up')} htmlFor={`st-${n}-up`}>
              <Input id={`st-${n}-up`} type="time" value={s.pickup} onChange={(e) => set(n, { pickup: e.target.value })} />
            </Field>
            <Field label={tr('Drop')} htmlFor={`st-${n}-drop`}>
              <Input id={`st-${n}-drop`} type="time" value={s.drop} onChange={(e) => set(n, { drop: e.target.value })} />
            </Field>
            <Field label={tr('Fee a month')} htmlFor={`st-${n}-fee`}>
              <Input id={`st-${n}-fee`} type="number" min={0} step={moneyStep(currency)} value={s.fee} onChange={(e) => set(n, { fee: e.target.value })} />
            </Field>
            <Button type="button" variant="ghost" className="px-2" aria-label={tr('Remove stop {n}', { n: n + 1 })} disabled={stops.length < 2} onClick={() => setStops(stops.filter((_, j) => j !== n))}>
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
        <Button type="button" variant="secondary" onClick={() => setStops([...stops, emptyStop])}>
          <Plus className="size-4" /> {tr('Add stop')}
        </Button>
        {r && <p className="text-xs text-slate-500">{tr('A new fee counts from the next bills. Bills already made stay as they are.')}</p>}
      </fieldset>
      {r && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {tr('This route is running')}
        </label>
      )}
    </FormDialog>
  );
}

function RidersDialog({ route: r, onClose }: { route: Route; onClose: () => void }) {
  const q = useEdu<{ riders: { id: string; student: Person; stopId: string; from: string }[] }>(`/services/transport/routes/${r.id}/riders`);
  const [who, setWho] = useState<Person | null>(null);
  const [stopId, setStopId] = useState(r.stops[0]?.id ?? '');
  const add = useChange((v: { studentId: string; stopId: string }, url) => api.post(`${url}/transport/riders`, { ...v, routeId: r.id }), () => setWho(null));
  const end = useChange((id: string, url) => api.post(`${url}/transport/riders/${id}/end`));
  const stopName = (id: string) => r.stops.find((s) => s.id === id)?.name ?? '';
  return (
    <Modal title={tr('Students on {route}', { route: r.name })} onClose={onClose} wide>
      <div className="space-y-5">
        {r.active && r.vehicle ? (
          <form className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_auto]" onSubmit={(e) => (e.preventDefault(), who && add.mutate({ studentId: who.id, stopId }))}>
            <StudentPicker value={who} onPick={setWho} error={fieldError(add.error, 'studentId')} />
            <Field label={tr('Gets on at')} htmlFor="rd-stop">
              <Select id="rd-stop" value={stopId} onChange={(e) => setStopId(e.target.value)}>
                {r.stops.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="submit" loading={add.isPending} disabled={!who}>
              {tr('Give a seat')}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-slate-500">{tr('Give this route a vehicle first. Then students can get a seat.')}</p>
        )}
        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} what={tr('the students')} onRetry={() => void q.refetch()} />
        ) : q.data.riders.length ? (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {q.data.riders.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
                <PersonCell p={x.student} />
                <Select className="w-auto" aria-label={tr('Stop of {name}', { name: x.student.name })} value={x.stopId} disabled={add.isPending || !x.student.active} onChange={(e) => add.mutate({ studentId: x.student.id, stopId: e.target.value })}>
                  {r.stops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
                <Button variant="ghost" onClick={() => confirmThen(tr('Remove {name} from this route? {stop} is free again from today.', { name: x.student.name, stop: stopName(x.stopId) }), () => end.mutate(x.id))}>
                  {tr('Remove')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{tr('No student rides on this route yet.')}</p>
        )}
      </div>
    </Modal>
  );
}

function NoticeDialog({ route: r, onClose }: { route: Route; onClose: () => void }) {
  const { tz } = useEducation();
  const toast = useToast();
  const [text, setText] = useState('');
  const send = useChange(
    (_: void, url) => api.post<{ sent: number; failed: number; reason: string | null }>(`${url}/transport/routes/${r.id}/notify`, { text }),
    (x) => {
      setText('');
      if (x.failed) toast.info(tr('Families told: {sent}. Not told: {failed}. {reason}', { sent: x.sent, failed: x.failed, reason: x.reason ?? '' }));
      else toast.success(tr('Families told: {n}', { n: x.sent }));
    },
    { quiet: true },
  );
  return (
    <FormDialog title={tr('Tell the families of {route}', { route: r.name })} onClose={onClose} save={send} fields={['text']} label={tr('Send on WhatsApp')} disabled={text.trim().length < 3} onSubmit={() => send.mutate()}>
      <Field label={tr('What changes?')} htmlFor="tn-text" error={fieldError(send.error, 'text')} hint={tr('Goes to the families of {n} students, one message for each family. It is also shown in the portal.', { n: r.riders })}>
        <textarea id="tn-text" rows={3} maxLength={500} required autoFocus className="w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm" placeholder={tr('The bus is 20 minutes late today.')} value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {r.notices.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-ink">{tr('Sent before')}</h3>
          <ul className="max-h-48 space-y-2 overflow-y-auto text-sm">
            {r.notices.map((n) => (
              <li key={n.id}>
                <p className="text-ink">{n.text}</p>
                <p className="text-xs text-slate-500">{[whenLabel(n.at, tz), n.by, tr('{n} sent', { n: n.sent }), n.failed ? tr('{n} not sent', { n: n.failed }) : ''].filter(Boolean).join(' · ')}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </FormDialog>
  );
}
