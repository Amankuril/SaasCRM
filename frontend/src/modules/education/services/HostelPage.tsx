import { BedDouble, Pencil, Plus, ReceiptIndianRupee, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, feeMoney, fromMinor, moneyStep, toMinor } from '../../fees/shared';
import { BranchField, useEdu, useEducation } from '../shared';
import { BillDialog, FormDialog, PersonCell, StudentPicker, useChange, type Person } from './shared';

interface Room {
  id: string;
  name: string;
  block: string;
  kind: 'any' | 'boys' | 'girls';
  beds: number;
  fee: number;
  active: boolean;
  taken: number;
  branchId: string | null;
}
interface Stay {
  id: string;
  roomId: string;
  from: string;
  student: Person;
}
interface Answer {
  today: string;
  rooms: Room[];
  stays: Stay[];
}
const KIND = { any: 'Boys and girls', boys: 'Boys', girls: 'Girls' } as const;
type Open = { kind: 'room'; room: Room | null } | { kind: 'stay'; room: Room | null; student: Person | null } | { kind: 'bills' } | null;

/** Rooms and beds, the roll call and the monthly fee. */
export function HostelPage() {
  const { branchId, currency, discount, fees } = useEducation();
  const [tab, setTab] = useState<'rooms' | 'roll'>('rooms');
  const [open, setOpen] = useState<Open>(null);
  const q = useEdu<Answer>(`/services/hostel${branchId ? `?branchId=${branchId}` : ''}`);
  const end = useChange((id: string, url) => api.post(`${url}/hostel/stays/${id}/end`));
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the rooms')} onRetry={() => void q.refetch()} />;
  const { rooms, stays } = q.data;
  const used = rooms.filter((r) => r.active);
  const beds = used.reduce((n, r) => n + r.beds, 0);
  return (
    <>
      <PageHeader
        title={tr('Hostel')}
        description={beds ? tr('{n} of {of} beds taken', { n: stays.length, of: beds }) : undefined}
        actions={
          <>
            {discount && fees && stays.length > 0 && (
              <Button variant="secondary" onClick={() => setOpen({ kind: 'bills' })}>
                <ReceiptIndianRupee className="size-4" /> {tr('Bills of the month')}
              </Button>
            )}
            <Button variant={rooms.length ? 'secondary' : 'primary'} onClick={() => setOpen({ kind: 'room', room: null })}>
              <Plus className="size-4" /> {tr('Add room')}
            </Button>
            {used.length > 0 && (
              <Button onClick={() => setOpen({ kind: 'stay', room: null, student: null })}>
                <UserPlus className="size-4" /> {tr('Give a bed')}
              </Button>
            )}
          </>
        }
      />
      <div className="mb-4">
        <Tabs label={tr('Hostel')} value={tab} onChange={setTab} tabs={[{ value: 'rooms', label: tr('Rooms'), count: rooms.length }, { value: 'roll', label: tr('Roll call') }]} />
      </div>
      {tab === 'roll' ? (
        <RollCall today={q.data.today} />
      ) : rooms.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rooms.map((r) => (
            <Card key={r.id} className={cn('flex flex-col gap-3 p-4', !r.active && 'opacity-70')}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate font-semibold text-ink">{[r.block, r.name].filter(Boolean).join(' · ')}</h2>
                  <p className="text-sm text-slate-500">{[tr(KIND[r.kind]), r.fee ? tr('{amount} a month', { amount: feeMoney(r.fee, currency) }) : tr('No fee')].join(' · ')}</p>
                </div>
                {r.active ? <Badge tone={r.taken >= r.beds ? 'amber' : 'green'}>{r.taken >= r.beds ? tr('Full') : tr('{n} of {of} free', { n: r.beds - r.taken, of: r.beds })}</Badge> : <Badge>{tr('Not used')}</Badge>}
              </div>
              <ul className="divide-y divide-slate-100">
                {stays
                  .filter((s) => s.roomId === r.id)
                  .map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center gap-2 py-2">
                      <PersonCell p={s.student}>{tr('since {date}', { date: dayLabel(s.from) })}</PersonCell>
                      {s.student.active && (
                        <Button variant="ghost" onClick={() => setOpen({ kind: 'stay', room: null, student: s.student })}>
                          {tr('Move')}
                        </Button>
                      )}
                      <Button variant="ghost" onClick={() => confirmThen(tr('Remove {name} from the hostel? The bed is free again from today.', { name: s.student.name }), () => end.mutate(s.id))}>
                        {tr('Moves out')}
                      </Button>
                    </li>
                  ))}
              </ul>
              <div className="mt-auto flex flex-wrap gap-2">
                {r.active && r.taken < r.beds && (
                  <Button variant="secondary" onClick={() => setOpen({ kind: 'stay', room: r, student: null })}>
                    <UserPlus className="size-4" /> {tr('Give a bed')}
                  </Button>
                )}
                <Button variant="ghost" onClick={() => setOpen({ kind: 'room', room: r })}>
                  <Pencil className="size-4" /> {tr('Edit')}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState icon={<BedDouble className="size-5" />} title={tr('No rooms yet')}>
            {tr('Add the rooms with their beds, then give students a bed.')}
          </EmptyState>
        </Card>
      )}
      {open?.kind === 'room' && <RoomDialog room={open.room} onClose={() => setOpen(null)} />}
      {open?.kind === 'stay' && <StayDialog rooms={used} room={open.room} student={open.student} onClose={() => setOpen(null)} />}
      {open?.kind === 'bills' && <BillDialog service="hostel" onClose={() => setOpen(null)} />}
    </>
  );
}

function RoomDialog({ room: r, onClose }: { room: Room | null; onClose: () => void }) {
  const { branchId, currency } = useEducation();
  const [f, setF] = useState({ name: r?.name ?? '', block: r?.block ?? '', kind: r?.kind ?? 'any', beds: String(r?.beds ?? ''), fee: r?.fee ? fromMinor(r.fee, currency) : '', active: r?.active ?? true, branchId: r ? (r.branchId ?? '') : branchId });
  const set = (c: Partial<typeof f>) => setF({ ...f, ...c });
  const save = useChange((_: void, url) => {
    const body = { ...f, beds: Number(f.beds), fee: f.fee ? toMinor(f.fee, currency) : 0, branchId: f.branchId || null };
    return r ? api.patch(`${url}/hostel/rooms/${r.id}`, body) : api.post(`${url}/hostel/rooms`, body);
  }, onClose);
  const err = (k: string) => fieldError(save.error, k);
  return (
    <FormDialog title={r ? tr('Edit room') : tr('Add room')} onClose={onClose} save={save} fields={['name', 'beds', 'fee', 'branchId']} onSubmit={() => save.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Room number')} htmlFor="rm-name" error={err('name')}>
          <Input id="rm-name" required autoFocus maxLength={40} value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label={tr('Building or floor')} htmlFor="rm-block">
          <Input id="rm-block" maxLength={60} value={f.block} onChange={(e) => set({ block: e.target.value })} />
        </Field>
        <Field label={tr('Beds')} htmlFor="rm-beds" error={err('beds')}>
          <Input id="rm-beds" type="number" required min={1} max={200} value={f.beds} onChange={(e) => set({ beds: e.target.value })} />
        </Field>
        <Field label={tr('For')} htmlFor="rm-kind">
          <Select id="rm-kind" value={f.kind} onChange={(e) => set({ kind: e.target.value as Room['kind'] })}>
            {Object.entries(KIND).map(([k, l]) => (
              <option key={k} value={k}>
                {tr(l)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr('Fee a month, for one student')} htmlFor="rm-fee" error={err('fee')}>
          <Input id="rm-fee" type="number" min={0} step={moneyStep(currency)} value={f.fee} onChange={(e) => set({ fee: e.target.value })} />
        </Field>
        <BranchField value={f.branchId} onChange={(b) => set({ branchId: b })} error={err('branchId')} />
      </div>
      {r && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> {tr('This room is in use')}
        </label>
      )}
    </FormDialog>
  );
}

function StayDialog({ rooms, room, student, onClose }: { rooms: Room[]; room: Room | null; student: Person | null; onClose: () => void }) {
  const [who, setWho] = useState(student);
  const [roomId, setRoomId] = useState(room?.id ?? '');
  const save = useChange((_: void, url) => api.post(`${url}/hostel/stays`, { studentId: who?.id, roomId }), onClose);
  return (
    <FormDialog title={student ? tr('Move {name}', { name: student.name }) : tr('Give a bed')} onClose={onClose} save={save} fields={['studentId', 'roomId']} disabled={!who || !roomId} onSubmit={() => save.mutate()}>
      {!student && <StudentPicker value={who} onPick={setWho} error={fieldError(save.error, 'studentId')} />}
      <Field label={tr('Room')} htmlFor="sy-room" error={fieldError(save.error, 'roomId')}>
        <Select id="sy-room" required value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">{tr('Choose a room')}</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id} disabled={r.taken >= r.beds}>
              {[r.block, r.name].filter(Boolean).join(' · ')} ({r.taken >= r.beds ? tr('full') : tr('{n} of {of} free', { n: r.beds - r.taken, of: r.beds })})
            </option>
          ))}
        </Select>
      </Field>
    </FormDialog>
  );
}

const MARKS = { present: 'Present', absent: 'Absent', leave: 'On leave' } as const;
type Mark = keyof typeof MARKS;
interface Roll {
  day: string;
  by: string | null;
  people: { student: Person; room: string; status: Mark | null }[];
}
function RollCall({ today }: { today: string }) {
  const [day, setDay] = useState(today);
  const q = useEdu<Roll>(`/services/hostel/roll?day=${day}`, !!day);
  return (
    <div className="space-y-4">
      <Input type="date" className="w-auto" aria-label={tr('Day')} max={today} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the roll call')} onRetry={() => void q.refetch()} />
      ) : q.data.people.length ? (
        <RollForm key={q.data.day} roll={q.data} />
      ) : (
        <Card>
          <EmptyState icon={<BedDouble className="size-5" />} title={tr('Nobody lived in the hostel on this day')} />
        </Card>
      )}
    </div>
  );
}
function RollForm({ roll }: { roll: Roll }) {
  const [marks, setMarks] = useState<Record<string, Mark>>(Object.fromEntries(roll.people.map((p) => [p.student.id, p.status ?? 'present'])));
  const save = useChange((_: void, url) => api.put(`${url}/hostel/roll`, { day: roll.day, marks: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) }));
  const marked = roll.people.some((p) => p.status);
  const away = Object.values(marks).filter((m) => m !== 'present').length;
  return (
    <Card className="overflow-hidden">
      <p className="border-b border-slate-100 px-4 py-3 text-sm text-slate-500">{marked ? tr('Saved by {name}. You can correct it.', { name: roll.by ?? '' }) : tr('Not saved yet. Everybody starts as present; change those who are not here.')}</p>
      <ul className="divide-y divide-slate-100">
        {roll.people.map((p) => (
          <li key={p.student.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <PersonCell p={p.student}>{tr('Room {room}', { room: p.room })}</PersonCell>
            <span className="flex gap-1" role="group" aria-label={p.student.name}>
              {(Object.keys(MARKS) as Mark[]).map((m) => (
                <button key={m} type="button" aria-pressed={marks[p.student.id] === m} onClick={() => setMarks({ ...marks, [p.student.id]: m })} className={cn('min-h-9 rounded-full border px-3 text-sm font-medium', marks[p.student.id] === m ? (m === 'present' ? 'border-emerald-600 bg-emerald-600 text-white' : m === 'absent' ? 'border-red-600 bg-red-600 text-white' : 'border-slate-600 bg-slate-600 text-white') : 'border-slate-300 text-slate-600 hover:border-slate-400')}>
                  {tr(MARKS[m])}
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-3">
        <span className="text-sm text-slate-600">{tr('{here} here, {away} not here', { here: roll.people.length - away, away })}</span>
        <Button loading={save.isPending} onClick={() => save.mutate()}>
          {tr('Save roll call')}
        </Button>
      </div>
    </Card>
  );
}
