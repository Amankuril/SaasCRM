import { useMutation } from '@tanstack/react-query';
import { Check, UserCheck, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, Card, EmptyState, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { dayLabel, todayIn } from '../fees/shared';
import { AttendancePct, SendReport, useBatches, useEdu, useEducation, whenLabel, type StudentMessage } from './shared';

type Status = 'present' | 'absent' | 'late';
interface Sheet {
  day: string;
  today: string;
  taken: { by: string | null; at: string } | null;
  students: { id: string; name: string; number: number; status: Status | null; alerted: boolean }[];
}

export function AttendancePage() {
  const { tz, home, teacher } = useEducation();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'mark' | 'low'>('mark');
  const today = todayIn(tz);
  const [day, setDay] = useState(today);
  const batches = useBatches();
  const list = batches.data?.batches ?? [];
  // Without a choice: the first batch with a class today.
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const batchId = params.get('batch') ?? (list.find((b) => b.taken && b.slots.some((s) => s.day === weekday)) ?? list.find((b) => b.taken) ?? list[0])?.id ?? '';

  return (
    <>
      <PageHeader title={tr('Attendance')} />
      <div className="mb-4">
        <Tabs label={tr('Attendance')} value={tab} onChange={setTab} tabs={[{ value: 'mark', label: tr('Mark') }, { value: 'low', label: tr('Low attendance') }]} />
      </div>
      {tab === 'low' ? (
        <Low />
      ) : batches.isPending ? (
        <Spinner />
      ) : batches.error ? (
        <LoadError error={batches.error} what={tr('the batches')} onRetry={() => void batches.refetch()} />
      ) : !list.length ? (
        <Card>
          <EmptyState icon={<UserCheck className="size-5" />} title={tr('No batches yet')}>
            {teacher ? tr('Batches given to you appear here.') : <Link className="underline" to={`${home}/education/batches`}>{tr('Add a batch first')}</Link>}
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-[1fr_auto] gap-2 sm:flex">
            <Select className="w-full sm:w-72" aria-label={tr('Batch')} value={batchId} onChange={(e) => setParams({ batch: e.target.value }, { replace: true })}>
              {!list.some((b) => b.id === batchId) && <option value={batchId}>{tr('Choose a batch')}</option>}
              {list.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.course.name})
                </option>
              ))}
            </Select>
            <Input type="date" className="w-auto" aria-label={tr('Day')} max={today} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
          </div>
          <MarkSheet key={`${batchId}:${day}`} batchId={batchId} day={day} />
        </>
      )}
    </>
  );
}

/** Everyone starts as present: only the absent ones need a tap. */
function MarkSheet({ batchId, day }: { batchId: string; day: string }) {
  const { base, tz, marks: may, refresh } = useEducation();
  const q = useEdu<Sheet>(`/attendance?${new URLSearchParams({ batchId, day })}`);
  const [changes, setChanges] = useState<Record<string, Status>>({});
  const [alert, setAlert] = useState(true);
  const statusOf = (s: Sheet['students'][number]): Status => changes[s.id] ?? s.status ?? 'present';
  const save = useMutation({
    mutationFn: (students: Sheet['students']) => api.put<{ present: number; absent: number; messages: StudentMessage[]; alertsSkipped: boolean }>(`${base}/attendance`, { batchId, day, alert, marks: students.map((s) => ({ studentId: s.id, status: statusOf(s) })) }),
    onSuccess: async () => {
      await q.refetch();
      setChanges({});
      refresh();
    },
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this batch')} onRetry={() => void q.refetch()} />;
  const { students, taken } = q.data;
  if (!students.length)
    return (
      <Card>
        <EmptyState icon={<UserCheck className="size-5" />} title={tr('Nobody was in this batch on {date}', { date: dayLabel(day) })} />
      </Card>
    );
  const absent = students.filter((s) => statusOf(s) === 'absent').length;
  const mark = (id: string, to: Status) => (save.reset(), setChanges({ ...changes, [id]: to }));
  const dirty = !taken || students.some((s) => statusOf(s) !== s.status);
  const isToday = day === q.data.today;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        {taken ? taken.by ? tr('Saved {date} by {name}.', { date: whenLabel(taken.at, tz), name: taken.by }) : tr('Saved {date}.', { date: whenLabel(taken.at, tz) }) : tr('Not saved yet. Everyone is marked present: tap the students who are absent.')}
      </p>
      {save.data && (
        <>
          <Alert tone="success">
            {tr('Attendance saved: {present} present, {absent} absent.', { present: save.data.present, absent: save.data.absent })}{save.data.alertsSkipped && ` ${tr('Parents are only told on the same day, so no messages were sent.')}`}
          </Alert>
          <SendReport messages={save.data.messages} what={tr('Absent alert')} />
        </>
      )}
      {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100">
          {students.map((s) => {
            const status = statusOf(s);
            const out = status === 'absent';
            return (
              <li key={s.id} className={cn('flex items-stretch', out && 'bg-red-50')}>
                <button type="button" disabled={!may} aria-pressed={out} aria-label={`${s.name}: ${tr(status === 'late' ? 'Late' : status === 'absent' ? 'Absent' : 'Present')}`} onClick={() => mark(s.id, out ? 'present' : 'absent')} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left">
                  <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-white', out ? 'bg-red-600' : status === 'late' ? 'bg-amber-500' : 'bg-emerald-600')}>{out ? <X className="size-4" /> : <Check className="size-4" />}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink">{s.name}</span>
                    <span className="block text-xs text-slate-500">
                      {status === 'present' ? tr('Present') : out ? tr('Absent') : tr('Late')}
                      {s.alerted && ` ${tr('· parent was told')}`}
                    </span>
                  </span>
                </button>
                {may && !out && (
                  <button type="button" aria-pressed={status === 'late'} onClick={() => mark(s.id, status === 'late' ? 'present' : 'late')} className={cn('m-2 rounded-lg px-3 text-xs font-medium', status === 'late' ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600')}>
                    {tr('Late')}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      {may && (
        <div className="sticky bottom-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-surface p-3 shadow-lg">
          <div className="text-sm">
            <p className="font-medium text-ink">
              {tr('{x} present, {absent} absent', { x: students.length - absent, absent })}
            </p>
            {isToday && (
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={alert} onChange={(e) => setAlert(e.target.checked)} />{' '}{tr('Tell parents of absent students')}
              </label>
            )}
          </div>
          <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(students)}>
            {taken ? (dirty ? tr('Save changes') : tr('Saved')) : tr('Save attendance')}
          </Button>
        </div>
      )}
    </div>
  );
}

function Low() {
  const { home } = useEducation();
  const q = useEdu<{ below: number; students: { id: string; name: string; number: number; batch: string; attendance: number }[] }>('/attendance/low');
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this list')} onRetry={() => void q.refetch()} />;
  return (
    <Card className="overflow-hidden">
      <p className="border-b border-slate-100 px-4 py-3 text-sm text-slate-600">{tr('Below {below}% in the last 30 days, once at least 3 classes were marked.', { below: q.data.below })}</p>
      {q.data.students.length ? (
        <ul className="divide-y divide-slate-100">
          {q.data.students.map((s) => (
            <li key={s.id}>
              <Link to={`${home}/education/students/${s.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-ink">{s.name}</span>
                  <span className="block text-xs text-slate-500">{s.batch}</span>
                </span>
                <AttendancePct value={s.attendance} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={tr('Nobody is below the limit')} />
      )}
    </Card>
  );
}
