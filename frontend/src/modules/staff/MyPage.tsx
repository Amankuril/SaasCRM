import { useMutation } from '@tanstack/react-query';
import { CalendarOff, LogIn, LogOut, Megaphone, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Button, Card, LoadError, PageHeader, Spinner, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { timeLabel, whenLabel } from '../education/shared';
import { dayLabel } from '../fees/shared';
import { MARKS, markLabel } from './marks';
import { LEAVE_KINDS, LeaveBadge, LeaveDialog, StaffFace, daysText, leaveDates, useStaffAccess, useStaffQuery, type DayMark, type Leave, type Staff } from './shared';

interface Me {
  profile: Staff;
  today: string;
  attendance: DayMark[];
  leaves: Leave[];
  notices: { id: string; title: string; text: string; by: string | null; at: string }[];
}

const Title = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="mb-3 flex items-center justify-between gap-3">
    <h2 className="text-sm font-semibold text-ink">{children}</h2>
    {action}
  </div>
);

/** What one person needs: check in and out, ask for leave, read notices. */
export function MyPage() {
  const { base, tz, writes, refresh } = useStaffAccess();
  const toast = useToast();
  const q = useStaffQuery<Me>('/me');
  const [asking, setAsking] = useState(false);
  const check = useMutation({
    mutationFn: (what: 'in' | 'out') => api.post<{ at: string }>(`${base}/me/check`, { what }),
    onSuccess: (r, what) => (refresh(), toast.success(what === 'in' ? tr('Checked in at {time}.', { time: timeLabel(r.at) }) : tr('Checked out at {time}.', { time: timeLabel(r.at) }))),
    onError: toast.error,
  });
  const cancel = useMutation({ meta: { done: tr('Leave cancelled') }, mutationFn: (id: string) => api.post(`${base}/me/leaves/${id}/cancel`), onSuccess: refresh, onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('your page')} onRetry={() => void q.refetch()} />;
  const { profile, today, attendance, leaves, notices } = q.data;
  const now = attendance.find((a) => a.day === today);
  return (
    <>
      <PageHeader title={tr('My attendance & leave')} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center gap-4">
            <StaffFace staff={{ ...profile, photoId: null }} big />
            <div className="min-w-0">
              <p className="truncate font-semibold text-ink">{profile.name}</p>
              <p className="text-sm text-slate-500">{[profile.designation, profile.employeeId].filter(Boolean).join(' · ')}</p>
            </div>
          </div>
          <div className="mt-5 rounded-2xl bg-slate-50 p-4">
            <p className="text-xs text-slate-500">{tr('Today, {date}', { date: dayLabel(today) })}</p>
            <p className="mt-1 text-sm font-medium text-ink">
              {!now ? tr('Not checked in yet') : [markLabel(now.status), now.in && tr('in {time}', { time: timeLabel(now.in) }), now.out && tr('out {time}', { time: timeLabel(now.out) })].filter(Boolean).join(' · ')}
            </p>
            {writes && profile.status === 'active' && (!now || (now.in && !now.out)) && (
              <Button className="mt-3" loading={check.isPending} onClick={() => check.mutate(now ? 'out' : 'in')}>
                {now ? <LogOut className="size-4" /> : <LogIn className="size-4" />} {now ? tr('Check out') : tr('Check in')}
              </Button>
            )}
          </div>
          <div className="mt-5">
            <Title>{tr('This month')}</Title>
            {attendance.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {attendance.map((a) => (
                  <li key={a.day} className={cn('rounded-lg px-2 py-1 text-xs', MARKS[a.status].cell)}>
                    {Number(a.day.slice(8))}: {markLabel(a.status)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">{tr('Nothing marked yet.')}</p>
            )}
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <Title>{tr('Notices')}</Title>
            {notices.length ? (
              <ul className="space-y-4">
                {notices.map((n) => (
                  <li key={n.id} className="flex gap-3 text-sm">
                    <Megaphone className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">{n.title}</span>
                      {n.text && <span className="block break-words whitespace-pre-wrap text-slate-700">{n.text}</span>}
                      <span className="block text-xs text-slate-500">{[n.by, whenLabel(n.at, tz)].filter(Boolean).join(' · ')}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">{tr('No notices.')}</p>
            )}
          </Card>
          <Card className="p-5">
            <Title
              action={
                writes && (
                  <Button variant="secondary" onClick={() => setAsking(true)}>
                    <Plus className="size-4" /> {tr('Ask for leave')}
                  </Button>
                )
              }
            >
              {tr('My leave')}
            </Title>
            {leaves.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {leaves.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block font-medium text-ink">{leaveDates(l)}</span>
                      <span className="block text-xs text-slate-500">{[tr(LEAVE_KINDS[l.kind]), daysText(l.days), l.reason, l.note].filter(Boolean).join(' · ')}</span>
                    </span>
                    <LeaveBadge status={l.status} />
                    {writes && ['pending', 'approved'].includes(l.status) && l.from >= today && (
                      <Button variant="ghost" onClick={() => confirmThen(tr('Cancel this leave?'), () => cancel.mutate(l.id), tr('Cancel leave'))}>
                        {tr('Cancel leave')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-center gap-2 text-sm text-slate-500">
                <CalendarOff className="size-4" aria-hidden /> {tr('No leave asked for yet.')}
              </p>
            )}
          </Card>
        </div>
      </div>
      {asking && <LeaveDialog path="/me/leaves" title={tr('Ask for leave')} onClose={() => setAsking(false)} />}
    </>
  );
}
