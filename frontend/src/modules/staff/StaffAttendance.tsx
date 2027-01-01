import { useMutation } from '@tanstack/react-query';
import { CheckCheck, Download, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Input, LoadError, Select, Spinner, Tabs, errorMessage } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { todayIn } from '../fees/shared';
import { MARK_KEYS, MonthGrid, markLabel, monthOf, type Mark } from './marks';
import { KINDS, useStaffAccess, useStaffQuery, type DayMark, type StaffKind } from './shared';

interface Row {
  id: string;
  name: string;
  kind: StaffKind;
  designation: string;
  status: Mark | null;
  in: string | null;
  out: string | null;
  note: string;
  onLeave: 'half' | 'full' | null;
}
type Draft = { status: Mark | null; in: string; out: string; note: string };

export function StaffAttendance() {
  const { tz } = useStaffAccess();
  const today = todayIn(tz);
  const [by, setBy] = useState<'day' | 'month'>('day');
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(monthOf(today));
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs label={tr('Period')} value={by} onChange={setBy} tabs={[{ value: 'day', label: tr('Day') }, { value: 'month', label: tr('Month') }]} />
        {by === 'day' ? <Input type="date" className="w-auto" aria-label={tr('Day')} max={today} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /> : <Input type="month" className="w-auto" aria-label={tr('Month')} max={monthOf(today)} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />}
      </div>
      {by === 'day' ? <DaySheet key={day} day={day} /> : <MonthSheet month={month} />}
    </>
  );
}

function DaySheet({ day }: { day: string }) {
  const { base, manage, refresh } = useStaffAccess();
  const q = useStaffQuery<{ staff: Row[] }>(`/attendance?day=${day}`);
  const [changes, setChanges] = useState<Record<string, Draft>>({});
  const save = useMutation({
    meta: { done: tr('Attendance saved') },
    mutationFn: () => api.put(`${base}/attendance`, { day, marks: Object.entries(changes).flatMap(([staffId, d]) => (d.status ? [{ staffId, status: d.status, in: d.in || null, out: d.out || null, note: d.note }] : [])) }),
    onSuccess: async () => {
      await q.refetch();
      setChanges({});
      refresh();
    },
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this day')} onRetry={() => void q.refetch()} />;
  const rows = q.data.staff;
  if (!rows.length)
    return (
      <Card>
        <EmptyState icon={<UsersRound className="size-5" />} title={tr('Nobody worked here on this day')} />
      </Card>
    );
  const now = (r: Row): Draft => changes[r.id] ?? { status: r.status, in: r.in ?? '', out: r.out ?? '', note: r.note };
  const set = (r: Row, patch: Partial<Draft>) => (save.reset(), setChanges({ ...changes, [r.id]: { ...now(r), ...patch } }));
  const open = rows.filter((r) => !now(r).status);
  const fill = () => setChanges({ ...changes, ...Object.fromEntries(open.map((r) => [r.id, { ...now(r), status: r.onLeave === 'full' ? ('leave' as const) : r.onLeave === 'half' ? ('half_day' as const) : ('present' as const) }])) });
  const n = (m: Mark) => rows.filter((r) => now(r).status === m).length;
  const dirty = Object.values(changes).some((d) => d.status);
  return (
    <div className="space-y-3">
      {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => {
            const d = now(r);
            const here = d.status && d.status !== 'absent' && d.status !== 'leave';
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <span className="min-w-0 flex-1 basis-44">
                  <span className="flex items-center gap-2 text-sm font-medium text-ink">
                    <span className="truncate">{r.name}</span>
                    {r.onLeave && <Badge tone="blue">{r.onLeave === 'half' ? tr('Half day leave') : tr('On approved leave')}</Badge>}
                  </span>
                  <span className="block truncate text-xs text-slate-500">{r.designation || tr(KINDS[r.kind])}</span>
                </span>
                {here && (
                  <span className="flex items-center gap-1.5 text-xs text-slate-500">
                    <Input type="time" className="w-28" disabled={!manage} aria-label={tr('{name}: time in', { name: r.name })} value={d.in} onChange={(e) => set(r, { in: e.target.value })} />–
                    <Input type="time" className="w-28" disabled={!manage} aria-label={tr('{name}: time out', { name: r.name })} value={d.out} onChange={(e) => set(r, { out: e.target.value })} />
                  </span>
                )}
                <Select className="w-36" disabled={!manage} aria-label={tr('{name}: attendance', { name: r.name })} value={d.status ?? ''} onChange={(e) => set(r, { status: e.target.value as Mark, ...(['absent', 'leave'].includes(e.target.value) ? { in: '', out: '' } : {}) })}>
                  <option value="" disabled>
                    {tr('Not marked')}
                  </option>
                  {MARK_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {markLabel(k)}
                    </option>
                  ))}
                </Select>
              </li>
            );
          })}
        </ul>
      </Card>
      {manage && (
        <div className="sticky bottom-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-surface p-3 shadow-lg">
          <p className="text-sm text-ink">{[...MARK_KEYS.filter(n).map((k) => `${n(k)} ${markLabel(k).toLowerCase()}`), open.length ? tr('{n} not marked', { n: open.length }) : ''].filter(Boolean).join(', ')}</p>
          <span className="flex gap-2">
            {open.length > 0 && (
              <Button variant="secondary" onClick={fill}>
                <CheckCheck className="size-4" /> {tr('Mark the rest present')}
              </Button>
            )}
            <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}>
              {tr('Save attendance')}
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

function MonthSheet({ month }: { month: string }) {
  const { base } = useStaffAccess();
  const toast = useToast();
  const q = useStaffQuery<{ staff: { id: string; name: string; marks: DayMark[]; present: number; late: number; halfDays: number; absent: number; leave: number }[] }>(`/attendance/month?month=${month}`);
  const file = useMutation({ mutationFn: () => api.download(`${base}/attendance/month.xlsx?month=${month}`, `staff-attendance-${month}.xlsx`), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this month')} onRetry={() => void q.refetch()} />;
  const days = [...new Set(q.data.staff.flatMap((s) => s.marks.map((m) => m.day)))].sort();
  return (
    <>
      {days.length > 0 && (
        <Button variant="secondary" className="mb-3" loading={file.isPending} onClick={() => file.mutate()}>
          <Download className="size-4" /> {tr('Download Excel')}
        </Button>
      )}
      <MonthGrid days={days} totals={tr('Worked / absent / leave')} rows={q.data.staff.map((s) => ({ id: s.id, name: s.name, marks: Object.fromEntries(s.marks.map((m) => [m.day, m.status])), totals: `${s.present + s.late + s.halfDays / 2} / ${s.absent} / ${s.leave}` }))} />
    </>
  );
}
