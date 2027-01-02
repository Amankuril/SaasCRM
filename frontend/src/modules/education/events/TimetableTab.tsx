import { useMutation } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, Send } from 'lucide-react';
import { useState } from 'react';
import { askFirst, confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Field, Input, LinkButton, LoadError, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { useWorkspace } from '../../../layouts/workspaceContext';
import { ApiError, api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, todayIn } from '../../fees/shared';
import { toldText, useSubjects, type Named, type Told } from '../academic/parts';
import { shiftDay } from '../dashboard/range';
import { Actions, DAYS, timeLabel, useBatches, useEdu, useEducation, useStaff, roomLabel } from '../shared';

interface ClassItem {
  batchId: string;
  batch: string;
  course: string;
  day: string;
  start: string;
  end: string;
  subject: string;
  subjectId: string | null;
  teacherId: string | null;
  teacher: string;
  insteadOf: string;
  room: string;
  state: 'normal' | 'cancelled' | 'changed' | 'extra' | 'holiday';
  note: string;
  changeId: string | null;
  slotStart: string | null;
}
interface Week {
  from: string;
  to: string;
  today: string;
  classes: ClassItem[];
  untold: { batchId: string; batch: string; day: string }[];
}
const STATE = { cancelled: ['Cancelled', 'red'], changed: ['Changed', 'amber'], extra: ['Extra class', 'blue'], holiday: ['Holiday', 'amber'] } as const;
type Who = 'batch' | 'teacher' | 'subject' | 'room';
const ALL: Record<Who, string> = { batch: 'All batches', teacher: 'All teachers', subject: 'All subjects', room: 'All rooms' };
const PARAM: Record<Who, string> = { batch: 'batchId', teacher: 'teacherId', subject: 'subjectId', room: 'room' };
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const monday = (d: string) => shiftDay(d, -((weekday(d) + 6) % 7));

/** The classes of one week, with holidays, leave cover and changes of single days. */
export function TimetableTab() {
  const { base, home, tz, batches: manage, staff, refresh } = useEducation();
  const { can } = useWorkspace();
  const toast = useToast();
  const today = todayIn(tz);
  const [from, setFrom] = useState(monday(today));
  const [by, setBy] = useState<Who>('batch');
  const [pick, setPick] = useState('');
  const [edit, setEdit] = useState<ClassItem | 'new' | null>(null);
  const to = shiftDay(from, 6);
  const q = useEdu<Week>(`/timetable?${new URLSearchParams({ from, to, ...(pick ? { [PARAM[by]]: pick } : {}) })}`);
  const batches = useBatches().data?.batches ?? [];
  const teachers = useStaff(staff || can('batches:manage')).data?.teachers ?? [];
  const subjects = useSubjects().data?.subjects ?? [];
  const rooms = [...new Set(batches.flatMap((b) => [b.room, ...b.slots.map((s) => s.room ?? '')]).filter(Boolean))].sort();
  const options: Record<Who, [string, string][]> = { batch: batches.map((b) => [b.id, b.name]), teacher: teachers.map((t) => [t.id, t.name]), subject: subjects.map((s) => [s.id, s.name]), room: rooms.map((r) => [r, r]) };
  const send = useMutation({
    mutationFn: async (x: Week['untold'][number]) => ((await askFirst(tr('Tell the families and the teacher of {batch} about the change on {date} on WhatsApp?', { batch: x.batch, date: dayLabel(x.day) }), tr('Send'))) ? api.post<{ told: Told }>(`${base}/timetable/changes/tell`, { batchId: x.batchId, day: x.day }) : null),
    onSuccess: (r) => r && (toast.success(toldText(r.told)), refresh()),
    onError: toast.error,
  });
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" className="px-2" aria-label={tr('Week before')} onClick={() => setFrom(shiftDay(from, -7))}>
          <ChevronLeft className="size-4" />
        </Button>
        <h2 className="text-sm font-semibold text-ink">{`${dayLabel(from)} – ${dayLabel(to)}`}</h2>
        <Button variant="secondary" className="px-2" aria-label={tr('Next week')} onClick={() => setFrom(shiftDay(from, 7))}>
          <ChevronRight className="size-4" />
        </Button>
        {from !== monday(today) && (
          <Button variant="ghost" onClick={() => setFrom(monday(today))}>
            {tr('This week')}
          </Button>
        )}
        {manage && (
          <span className="ml-auto flex gap-2">
            <LinkButton variant="secondary" to={`${home}/education/batches`}>
              {tr('Weekly plan')}
            </LinkButton>
            <Button disabled={!batches.length} onClick={() => setEdit('new')}>
              <Plus className="size-4" /> {tr('Extra class')}
            </Button>
          </span>
        )}
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <Select className="w-auto" aria-label={tr('Show by')} value={by} onChange={(e) => (setBy(e.target.value as Who), setPick(''))}>
          <option value="batch">{tr('By batch')}</option>
          {teachers.length > 0 && <option value="teacher">{tr('By teacher')}</option>}
          <option value="subject">{tr('By subject')}</option>
          <option value="room">{tr('By room')}</option>
        </Select>
        <Select className="w-full sm:w-60" aria-label={tr(ALL[by])} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{tr(ALL[by])}</option>
          {options[by].map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
      </div>
      {manage && !!q.data?.untold.length && (
        <div className="mb-4 space-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800">
          <p className="font-medium">{tr('Changes nobody was told about')}</p>
          {q.data.untold.map((x) => (
            <div key={`${x.batchId}${x.day}`} className="flex flex-wrap items-center justify-between gap-2">
              <span>{`${x.batch}, ${dayLabel(x.day)}`}</span>
              <Button variant="secondary" loading={send.isPending && send.variables === x} onClick={() => send.mutate(x)}>
                <Send className="size-4" /> {tr('Tell the families')}
              </Button>
            </div>
          ))}
        </div>
      )}
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the timetable')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {Array.from({ length: 7 }, (_, i) => shiftDay(from, i)).map((day) => {
            const list = q.data.classes.filter((c) => c.day === day);
            return (
              <section key={day} aria-label={dayLabel(day)} className={cn('rounded-2xl border bg-surface p-3', day === today ? 'border-brand-600' : 'border-slate-200')}>
                <h3 className="mb-2 text-sm font-semibold text-ink">
                  {tr(DAYS[weekday(day)]!)} <span className="font-normal text-slate-500">{Number(day.slice(8))}</span>
                </h3>
                <ul className="space-y-1.5">
                  {list.map((c) => (
                    <li key={`${c.batchId}${c.slotStart ?? ''}${c.start}${c.changeId ?? ''}`}>
                      <ClassCard c={c} onEdit={manage && c.state !== 'holiday' && day >= today ? () => setEdit(c) : undefined} />
                    </li>
                  ))}
                  {!list.length && <li className="text-xs text-slate-500">{tr('No classes')}</li>}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {edit && <ChangeDialog item={edit === 'new' ? null : edit} day={from > today ? from : today} teachers={teachers} onClose={() => setEdit(null)} />}
    </>
  );
}

function ClassCard({ c, onEdit }: { c: ClassItem; onEdit?: () => void }) {
  const off = c.state === 'cancelled' || c.state === 'holiday';
  const box = 'block w-full rounded-lg bg-slate-50 px-2.5 py-2 text-left text-xs';
  const body = (
    <>
      <span className="block text-slate-500">{`${timeLabel(c.start)}–${timeLabel(c.end)}`}</span>
      <span className={cn('block truncate font-medium', off ? 'text-slate-500 line-through' : 'text-ink')}>{c.subject || c.batch}</span>
      {c.subject && <span className="block truncate text-slate-600">{c.batch}</span>}
      <span className="block truncate text-slate-500">{[c.teacher, roomLabel(c.room)].filter(Boolean).join(' · ')}</span>
      {c.insteadOf && <span className="block truncate text-slate-500">{tr('instead of {name}', { name: c.insteadOf })}</span>}
      {c.state !== 'normal' && (
        <span className="mt-1 block">
          <Badge tone={STATE[c.state][1]}>{tr(STATE[c.state][0])}</Badge>
        </span>
      )}
      {c.note && <span className="mt-0.5 block text-slate-600">{c.note}</span>}
    </>
  );
  return onEdit ? (
    <button type="button" className={cn(box, 'hover:bg-slate-100')} onClick={onEdit}>
      {body}
    </button>
  ) : (
    <div className={box}>{body}</div>
  );
}

/** One class on one day: another time, teacher or room, no class, or an extra one. The weekly plan stays as it is. */
function ChangeDialog({ item: c, day, teachers, onClose }: { item: ClassItem | null; day: string; teachers: Named[]; onClose: () => void }) {
  const { base, tz, refresh } = useEducation();
  const toast = useToast();
  const batches = useBatches().data?.batches ?? [];
  const subjects = useSubjects().data?.subjects.filter((s) => s.active || s.id === c?.subjectId) ?? [];
  const [f, setF] = useState({ batchId: c?.batchId ?? '', day: c?.day ?? day, start: c?.start ?? '10:00', end: c?.end ?? '11:00', teacherId: c?.teacherId ?? '', subjectId: c?.subjectId ?? '', room: c?.room ?? '', note: c?.note ?? '' });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: async (kind: 'changed' | 'cancelled' | 'extra') => {
      const go = (allowClash: boolean) => api.post(`${base}/timetable/changes`, { ...f, kind, slotStart: c?.slotStart ?? null, teacherId: f.teacherId || null, subjectId: f.subjectId || null, allowClash });
      try {
        await go(false);
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'TIMETABLE_CLASH') throw err;
        if (!(await askFirst(tr('Save with a timetable clash? {message}', { message: err.message }), tr('Save anyway')))) throw new Error(tr('Not saved. Change the time, teacher or room.'));
        await go(true);
      }
    },
    onSuccess: () => (refresh(), onClose()),
  });
  const undo = useMutation({
    mutationFn: () => api.delete<{ wasTold: boolean }>(`${base}/timetable/changes/${c!.changeId}`),
    onSuccess: (r) => {
      toast.success(r.wasTold ? tr('Taken back. The families were told about the change, so let them know.') : tr('Taken back.'));
      refresh();
      onClose();
    },
    onError: toast.error,
  });
  const err = (k: string) => fieldError(save.error, k);
  const title = c ? `${c.subject || c.batch}, ${dayLabel(c.day)}` : tr('Extra class');
  // An extra class is taken away and added again: there is no weekly class behind it to change.
  if (c && !c.slotStart)
    return (
      <Modal title={title} onClose={onClose}>
        <div className="space-y-4">
          <ClassCard c={c} />
          <Actions>
            <Button variant="danger" loading={undo.isPending} onClick={() => undo.mutate()}>
              {tr('Remove this class')}
            </Button>
          </Actions>
        </div>
      </Modal>
    );
  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate(c ? 'changed' : 'extra'))}>
        {c && <p className="text-sm text-slate-600">{tr('This changes only this day. To change every week, edit the batch.')}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          {!c && (
            <>
              <Field label={tr('Batch')} htmlFor="tc-batch" error={err('batchId')}>
                <Select id="tc-batch" required value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
                  <option value="">{tr('Choose a batch')}</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={tr('Date')} htmlFor="tc-day" error={err('day')}>
                <Input id="tc-day" type="date" required min={todayIn(tz)} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
              </Field>
            </>
          )}
          <div className="grid grid-cols-2 gap-4">
            <Field label={tr('From')} htmlFor="tc-start" error={err('start')}>
              <Input id="tc-start" type="time" required value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
            </Field>
            <Field label={tr('To')} htmlFor="tc-end" error={err('end')}>
              <Input id="tc-end" type="time" required value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
            </Field>
          </div>
          <Field label={tr('Teacher')} htmlFor="tc-teacher" error={err('teacherId')}>
            <Select id="tc-teacher" value={f.teacherId} onChange={(e) => setF({ ...f, teacherId: e.target.value })}>
              <option value="">{tr('Teacher of the batch')}</option>
              {c?.teacherId && !teachers.some((t) => t.id === c.teacherId) && <option value={c.teacherId}>{c.teacher}</option>}
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={tr('Subject')} htmlFor="tc-subject" error={err('subjectId')}>
            <Select id="tc-subject" value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })}>
              <option value="">{tr('No subject')}</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={tr('Room')} htmlFor="tc-room">
            <Input id="tc-room" maxLength={60} value={f.room} onChange={(e) => setF({ ...f, room: e.target.value })} />
          </Field>
        </div>
        <Field label={tr('Note for the families')} htmlFor="tc-note">
          <Input id="tc-note" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        {save.error != null && !['batchId', 'day', 'start', 'end', 'teacherId', 'subjectId'].some(err) && <Alert>{err('slotStart') ?? errorMessage(save.error)}</Alert>}
        <Actions>
          {c?.changeId && (
            <Button type="button" variant="ghost" className="mr-auto" loading={undo.isPending} onClick={() => undo.mutate()}>
              {tr('Back to the weekly plan')}
            </Button>
          )}
          {c && c.state !== 'cancelled' && (
            <Button type="button" variant="danger" loading={save.isPending && save.variables === 'cancelled'} onClick={() => confirmThen(tr('No {name} on {date}? You can tell the families afterwards.', { name: c.subject || c.batch, date: dayLabel(c.day) }), () => save.mutate('cancelled'), 'Cancel class')}>
              {tr('Cancel class')}
            </Button>
          )}
          <Button type="submit" loading={save.isPending && save.variables !== 'cancelled'}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
