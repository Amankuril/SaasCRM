import { useMutation } from '@tanstack/react-query';
import { BellRing, Check, CheckCheck, Download, UserCheck, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { dayLabel, todayIn } from '../fees/shared';
import { MARKS, MARK_KEYS, MonthGrid, markLabel, monthOf, type Mark as Status } from '../staff/marks';
import { CardsTab, ScanTab } from './checkin/ScanTab';
import { AttendancePct, SendReport, useBatches, timeLabel, useEdu, useEducation, whenLabel, type StudentMessage } from './shared';

interface Sheet {
  day: string;
  today: string;
  taken: { by: string | null; at: string } | null;
  /** Corrections after the first save, newest first. */
  changes: { at: string; studentId: string; from: Status | null; to: Status; by: string | null }[];
  students: { id: string; name: string; number: number; status: Status | null; alerted: boolean; /** When the ID card was scanned or a machine saw the student. */ scan: { at: string; status: 'present' | 'late' | null } | null }[];
}

export function AttendancePage() {
  const { tz, home, teacher } = useEducation();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'mark' | 'scan' | 'cards' | 'month' | 'low'>('mark');
  const today = todayIn(tz);
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(monthOf(today));
  const batches = useBatches();
  const list = batches.data?.batches ?? [];
  // Without a choice: the first batch with a class today.
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const batchId = params.get('batch') ?? (list.find((b) => b.taken && b.slots.some((s) => s.day === weekday)) ?? list.find((b) => b.taken) ?? list[0])?.id ?? '';

  return (
    <>
      <PageHeader title={tr('Attendance')} />
      <div className="mb-4">
        <Tabs label={tr('Attendance')} value={tab} onChange={setTab} tabs={[{ value: 'mark', label: tr('Mark') }, { value: 'scan', label: tr('Scan') }, { value: 'cards', label: tr('Cards and machines') }, { value: 'month', label: tr('Month') }, { value: 'low', label: tr('Low attendance') }]} />
      </div>
      {tab === 'low' ? (
        <Low />
      ) : tab === 'scan' ? (
        <ScanTab />
      ) : tab === 'cards' ? (
        <CardsTab />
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
            {tab === 'month' ? (
              <Input type="month" className="w-auto" aria-label={tr('Month')} max={monthOf(today)} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
            ) : (
              <Input type="date" className="w-auto" aria-label={tr('Day')} max={today} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
            )}
          </div>
          {tab === 'month' ? <MonthSheet batchId={batchId} month={month} /> : <MarkSheet key={`${batchId}:${day}`} batchId={batchId} day={day} />}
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
  // Once cards were scanned for this class, who was not scanned is absent.
  const scanned = q.data?.taken ? 0 : (q.data?.students.filter((s) => s.scan?.status).length ?? 0);
  const statusOf = (s: Sheet['students'][number]): Status => changes[s.id] ?? s.status ?? (scanned ? (s.scan?.status ?? 'absent') : 'present');
  const save = useMutation({
    mutationFn: (students: Sheet['students']) => api.put<{ present: number; absent: number; leave: number; messages: StudentMessage[]; corrections: StudentMessage[]; alertsSkipped: boolean }>(`${base}/attendance`, { batchId, day, alert, marks: students.map((s) => ({ studentId: s.id, status: statusOf(s) })) }),
    onSuccess: async () => {
      await q.refetch();
      setChanges({});
      refresh();
    },
  });
  const tell = useMutation({
    mutationFn: () => api.post<{ messages: StudentMessage[] }>(`${base}/attendance/alert`, { batchId, day }),
    onSuccess: () => (save.reset(), refresh()),
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this batch')} onRetry={() => void q.refetch()} />;
  const { students, taken, changes: log } = q.data;
  if (!students.length)
    return (
      <Card>
        <EmptyState icon={<UserCheck className="size-5" />} title={tr('Nobody was in this batch on {date}', { date: dayLabel(day) })} />
      </Card>
    );
  const absent = students.filter((s) => statusOf(s) === 'absent').length;
  const leave = students.filter((s) => statusOf(s) === 'leave').length;
  const mark = (id: string, to: Status) => (save.reset(), setChanges({ ...changes, [id]: to }));
  const dirty = !taken || students.some((s) => statusOf(s) !== s.status);
  const isToday = day === q.data.today;
  // Saved as absent, but the parent has not heard of it: up to a week later.
  const untold = taken && !dirty && Date.parse(q.data.today) - Date.parse(day) <= 7 * 86_400_000 ? students.filter((s) => s.status === 'absent' && !s.alerted).length : 0;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        {taken ? taken.by ? tr('Saved {date} by {name}.', { date: whenLabel(taken.at, tz), name: taken.by }) : tr('Saved {date}.', { date: whenLabel(taken.at, tz) }) : scanned ? tr('{n} of {total} were scanned. The others are marked absent: check the list and save.', { n: scanned, total: students.length }) : tr('Not saved yet. Everyone is marked present: tap the students who are absent.')}
      </p>
      {save.data && (
        <>
          <Alert tone="success">
            {tr('Attendance saved: {present} present, {absent} absent.', { present: save.data.present, absent: save.data.absent })}{save.data.leave > 0 && ` ${tr('{n} on leave.', { n: save.data.leave })}`}{save.data.alertsSkipped && ` ${tr('This is not today, so no message went out by itself.')}`}
          </Alert>
          <SendReport messages={save.data.messages} what={tr('Absent alert')} />
          <SendReport messages={save.data.corrections} what={tr('Correction')} />
        </>
      )}
      {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      {tell.error != null && <Alert>{errorMessage(tell.error)}</Alert>}
      {tell.data && !dirty && <SendReport messages={tell.data.messages} what={tr('Absent alert')} />}
      {may && untold > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{untold === 1 ? tr('1 parent does not know about the absence yet.') : tr('{n} parents do not know about the absence yet.', { n: untold })}</span>
          <Button variant="secondary" loading={tell.isPending} onClick={() => tell.mutate()}>
            <BellRing className="size-4" /> {tr('Tell them now')}
          </Button>
        </div>
      )}
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100">
          {students.map((s) => {
            const status = statusOf(s);
            const out = status === 'absent';
            return (
              <li key={s.id} className={cn('flex items-center', out && 'bg-red-50')}>
                <button type="button" disabled={!may} aria-pressed={out} aria-label={`${s.name}: ${markLabel(status)}`} onClick={() => mark(s.id, out ? 'present' : 'absent')} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left">
                  <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white', MARKS[status].solid)}>{out ? <X className="size-4" /> : status === 'present' ? <Check className="size-4" /> : MARKS[status].short}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-ink">{s.name}</span>
                    <span className="block text-xs text-slate-500">
                      {markLabel(status)}
                      {s.scan && ` · ${tr('came {time}', { time: timeLabel(s.scan.at) })}`}
                      {s.alerted && ` ${tr('· parent was told')}`}
                    </span>
                  </span>
                </button>
                {may && (
                  <>
                    <span className="mr-3 hidden gap-1.5 md:flex">
                      {(['late', 'half_day', 'leave'] as const).map((k) => (
                        <button key={k} type="button" aria-pressed={status === k} onClick={() => mark(s.id, status === k ? 'present' : k)} className={cn('min-h-9 rounded-lg px-3 text-xs font-medium', status === k ? cn(MARKS[k].solid, 'text-white') : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                          {markLabel(k)}
                        </button>
                      ))}
                    </span>
                    <span className="mr-3 w-28 shrink-0 md:hidden">
                      <Select aria-label={tr('{name}: attendance', { name: s.name })} value={status} onChange={(e) => mark(s.id, e.target.value as Status)}>
                        {MARK_KEYS.map((k) => (
                          <option key={k} value={k}>
                            {markLabel(k)}
                          </option>
                        ))}
                      </Select>
                    </span>
                  </>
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
              {tr('{x} present, {absent} absent', { x: students.length - absent - leave, absent })}
              {leave > 0 && `, ${tr('{n} on leave', { n: leave })}`}
            </p>
            {isToday && (
              <label className="flex items-center gap-2 text-xs text-slate-600">
                <input type="checkbox" checked={alert} onChange={(e) => setAlert(e.target.checked)} />{' '}{tr('Tell parents of absent students')}
              </label>
            )}
          </div>
          <span className="flex gap-2">
            {students.some((s) => statusOf(s) !== 'present') && (
              <Button variant="secondary" onClick={() => (save.reset(), setChanges(Object.fromEntries(students.map((s) => [s.id, 'present' as const]))))}>
                <CheckCheck className="size-4" /> {tr('All present')}
              </Button>
            )}
            <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(students)}>
              {taken ? (dirty ? tr('Save changes') : tr('Saved')) : tr('Save attendance')}
            </Button>
          </span>
        </div>
      )}
      {log.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-slate-700">{tr('Corrections ({n})', { n: log.length })}</summary>
          <ul className="mt-2 space-y-1 text-slate-600">
            {log.map((c, i) => (
              <li key={i}>
                {tr('{name}: {from} to {to}', { name: students.find((s) => s.id === c.studentId)?.name ?? tr('Student'), from: c.from ? markLabel(c.from) : tr('Not marked'), to: markLabel(c.to) })} <span className="text-xs text-slate-500">{[c.by, whenLabel(c.at, tz)].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function MonthSheet({ batchId, month }: { batchId: string; month: string }) {
  const { base } = useEducation();
  const toast = useToast();
  const search = new URLSearchParams({ batchId, month });
  const q = useEdu<{ days: string[]; students: { id: string; name: string; marks: (Status | null)[]; present: number; absent: number; leave: number; percent: number | null }[] }>(`/attendance/month?${search}`);
  const file = useMutation({ mutationFn: () => api.download(`${base}/attendance/month.xlsx?${search}`, `attendance-${month}.xlsx`), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this month')} onRetry={() => void q.refetch()} />;
  const { days, students } = q.data;
  return (
    <>
      {days.length > 0 && (
        <Button variant="secondary" className="mb-3" loading={file.isPending} onClick={() => file.mutate()}>
          <Download className="size-4" /> {tr('Download Excel')}
        </Button>
      )}
      <MonthGrid days={days} totals={tr('Attended')} rows={students.map((s) => ({ id: s.id, name: s.name, marks: Object.fromEntries(s.marks.flatMap((m, i) => (m ? [[days[i]!, m]] : []))), totals: s.percent === null ? '–' : `${s.percent}%` }))} />
    </>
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
