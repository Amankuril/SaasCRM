import { useQuery } from '@tanstack/react-query';
import { Banknote, CalendarCheck, CalendarClock, CircleAlert, Plus, UserCheck, UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, Navigate } from 'react-router';
import { MetricCard } from '../../components/charts';
import { Badge, Card, LinkButton, LoadError, PageHeader, Spinner, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { dayLabel, feeMoney, useFeeAccess } from '../fees/shared';
import { demoStatus, timeLabel, useEdu, useEducation, whenLabel } from './shared';

interface Who {
  id: string;
  contactId: string;
  name: string;
  phone: string | null;
}
interface TodayData {
  day: string;
  currency: string;
  classes: { batchId: string; name: string; course: string; teacher: string | null; room: string; start: string; end: string; students: number; absent: number | null }[] | null;
  lowAttendance: { count: number; students: { id: string; name: string; batch: string; attendance: number }[] } | null;
  admissions: { newEnquiries: number; unassigned: number; followUpCount: number; followUps: (Who & { note: string; dueAt: string; late: boolean })[]; demoCount: number; demos: (Who & { service: string; startAt: string; status: string })[] } | null;
  fees: { due: number; overdue: number; overdueCount: number } | null;
  fewSeats: { id: string; name: string; left: number }[] | null;
  ending: { id: string; name: string; endDate: string }[] | null;
}

function List({ title, to, empty, children }: { title: string; to?: string; empty: string | false; children: ReactNode }) {
  return (
    <Card className="p-5">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-base font-medium text-ink">{title}</h2>
        {to && (
          <Link to={to} className="text-sm text-slate-600 underline">
            {tr('See all')}
          </Link>
        )}
      </div>
      {empty ? <p className="py-4 text-sm text-slate-500">{empty}</p> : <ul className="divide-y divide-slate-100">{children}</ul>}
    </Card>
  );
}

/** The day at a glance. Teachers get their classes, accountants the money, everyone else the admissions desk. */
export function EducationToday() {
  const { membership, can } = useWorkspace();
  const { home } = useEducation();
  // Agents and analysts work in the shared tools only.
  if (!can('students:view')) return <Navigate to={`${home}/overview`} replace />;
  return membership.role === 'accountant' ? <AccountantToday /> : <StaffToday />;
}

function StaffToday() {
  const { home, tz, teacher, manage, marks } = useEducation();
  const q = useEdu<TodayData>('/today');
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('today')} onRetry={() => void q.refetch()} />;
  const { day, classes, lowAttendance: low, admissions: a, fees, fewSeats, ending, currency } = q.data;
  const absent = (classes ?? []).filter((c, i, all) => all.findIndex((x) => x.batchId === c.batchId) === i).reduce((n, c) => n + (c.absent ?? 0), 0);
  const edu = `${home}/education`;
  const alerts: { key: string; text: string; to: string }[] = [
    ...(a?.unassigned ? [{ key: 'unassigned', text: a.unassigned === 1 ? tr('1 open enquiry has no owner') : tr('{unassigned} open enquiries have no owner', { unassigned: a.unassigned }), to: `${edu}/admissions` }] : []),
    ...(absent ? [{ key: 'absent', text: absent === 1 ? tr('1 student absent today') : tr('{absent} students absent today', { absent }), to: `${edu}/${marks ? 'attendance' : 'students'}` }] : []),
    ...(fees?.overdueCount ? [{ key: 'overdue', text: tr(fees.overdueCount === 1 ? '{count} payment overdue, {amount}' : '{count} payments overdue, {amount}', { count: fees.overdueCount, amount: feeMoney(fees.overdue, currency) }), to: `${home}/fees` }] : []),
    ...(low?.count ? [{ key: 'low', text: tr(low.count === 1 ? '{count} student with low attendance' : '{count} students with low attendance', { count: low.count }), to: `${edu}/${marks ? 'attendance' : 'students'}` }] : []),
    ...(fewSeats ?? []).map((b) => ({ key: `s${b.id}`, text: tr(b.left === 1 ? '{name}: {left} seat left' : '{name}: {left} seats left', { name: b.name, left: b.left }), to: `${edu}/batches?batch=${b.id}` })),
    ...(ending ?? []).map((b) => ({ key: `e${b.id}`, text: tr(b.endDate < day ? '{name} ended on {date}: offer the next course' : '{name} ends on {date}: offer the next course', { name: b.name, date: dayLabel(b.endDate) }), to: `${edu}/batches?batch=${b.id}` })),
  ];
  return (
    <>
      <PageHeader
        title={tr('Today')}
        description={dayLabel(day)}
        actions={
          manage ? (
            <LinkButton variant="primary" to={`${edu}/admissions?new=1`}>
              <Plus className="size-4" />{' '}{tr('New enquiry')}
            </LinkButton>
          ) : (
            marks && (
              <LinkButton variant="primary" to={`${edu}/attendance`}>
                <UserCheck className="size-4" />{' '}{tr('Mark attendance')}
              </LinkButton>
            )
          )
        }
      />
      <div className="space-y-4">
        {a && (
          <section aria-label={tr('Key numbers')} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <MetricCard icon={UserPlus} tone="green" label={tr('New enquiries')} value={a.newEnquiries} hint={tr('Came in today')} to={`${edu}/admissions`} />
            <MetricCard icon={CalendarClock} tone="amber" label={tr('Follow-ups due')} value={a.followUpCount} hint={tr('Today and overdue')} to={`${home}/audience/follow-ups`} />
            <MetricCard icon={CalendarCheck} tone="sky" label={tr('Demos today')} value={a.demoCount} to={`${home}/audience/appointments`} />
            {fees && <MetricCard icon={Banknote} tone="red" label={tr('Fees due')} value={Math.round(fees.due / 100) * 100} format={(n) => feeMoney(n, currency)} hint={fees.overdue ? tr('{amount} of it overdue', { amount: feeMoney(fees.overdue, currency) }) : tr('Nothing overdue')} to={`${home}/fees`} />}
          </section>
        )}
        <div className="grid items-start grid-cols-1 gap-4 lg:grid-cols-2">
          {a && (
            <List title={tr('Follow-up queue')} to={`${home}/audience/follow-ups`} empty={!a.followUps.length && tr('Nobody to follow up today.')}>
              {a.followUps.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <Link to={`${home}/contacts/${f.contactId}`} className="block truncate font-medium text-ink hover:underline">
                      {f.name}
                    </Link>
                    <span className={cn('block truncate text-xs', f.late ? 'text-red-600' : 'text-slate-500')}>
                      {whenLabel(f.dueAt, tz)} {f.note}
                    </span>
                  </span>
                  {f.phone && (
                    <a href={`tel:${f.phone}`} className="shrink-0 text-xs font-medium text-slate-700 underline">
                      {formatPhone(f.phone)}
                    </a>
                  )}
                </li>
              ))}
            </List>
          )}
          {!teacher && (
            <List title={tr('Needs attention')} empty={!alerts.length && tr('All clear.')}>
              {alerts.map((x) => (
                <li key={x.key}>
                  <Link to={x.to} className="flex items-center gap-2.5 py-2.5 text-sm text-slate-700 hover:text-ink">
                    <CircleAlert className="size-4 shrink-0 text-amber-600" /> {x.text}
                  </Link>
                </li>
              ))}
            </List>
          )}
          {classes && (
            <List title={teacher ? tr('Your classes today') : tr('Classes today')} to={`${edu}/batches`} empty={!classes.length && tr('No classes on the timetable today.')}>
              {classes.map((c, i) => {
                const row = (
                  <>
                    <span className="w-20 shrink-0 text-xs text-slate-500">{timeLabel(c.start)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{c.name}</span>
                      <span className="block truncate text-xs text-slate-500">{[c.course, !teacher && c.teacher, c.room && tr('Room {room}', { room: c.room }), tr('{count} students', { count: c.students })].filter(Boolean).join(' · ')}</span>
                    </span>
                    <Badge tone={c.absent === null ? 'amber' : 'green'}>{c.absent === null ? tr('Not marked') : tr('{absent} absent', { absent: c.absent })}</Badge>
                  </>
                );
                return <li key={i}>{marks ? <Link to={`${edu}/attendance?batch=${c.batchId}`} className="flex items-center gap-3 py-2.5">{row}</Link> : <div className="flex items-center gap-3 py-2.5">{row}</div>}</li>;
              })}
            </List>
          )}
          {a && (
            <List title={tr('Demos today')} to={`${home}/audience/appointments`} empty={!a.demos.length && tr('No demos booked for today.')}>
              {a.demos.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{d.name}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {whenLabel(d.startAt, tz)}, {d.service}
                    </span>
                  </span>
                  <Badge tone={d.status === 'no_show' ? 'red' : 'blue'}>{demoStatus(d.status)}</Badge>
                </li>
              ))}
            </List>
          )}
          {teacher && low && (
            <List title={tr('Low attendance')} to={`${edu}/attendance`} empty={!low.students.length && tr('Nobody is below 75%.')}>
              {low.students.map((s) => (
                <li key={s.id}>
                  <Link to={`${edu}/students/${s.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <span className="truncate text-slate-800">
                      {s.name} <span className="text-xs text-slate-500">{s.batch}</span>
                    </span>
                    <Badge tone="red">{s.attendance}%</Badge>
                  </Link>
                </li>
              ))}
            </List>
          )}
        </div>
      </div>
    </>
  );
}

function AccountantToday() {
  const { workspace } = useWorkspace();
  const { home } = useEducation();
  const { view } = useFeeAccess();
  const q = useQuery({
    queryKey: ['fees', workspace.id, 'summary'],
    queryFn: () => api.get<{ currency: string; due: { total: number; today: number; overdue: number; overdueCount: number }; collected: { today: number; month: number } }>(`/workspaces/${workspace.id}/fees/summary`),
    enabled: view,
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('today')} onRetry={() => void q.refetch()} />;
  const { due, collected, currency } = q.data;
  const money = (n: number) => feeMoney(n, currency);
  return (
    <>
      <PageHeader title={tr('Today')} actions={<LinkButton variant="primary" to={`${home}/fees`}>{tr('Open fees')}</LinkButton>} />
      <section aria-label={tr('Key numbers')} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard icon={Banknote} tone="green" label={tr('Collected today')} value={collected.today} format={money} hint={tr('{amount} this month', { amount: money(collected.month) })} to={`${home}/fees`} />
        <MetricCard icon={CalendarClock} tone="amber" label={tr('Due today')} value={due.today} format={money} to={`${home}/fees`} />
        <MetricCard icon={CircleAlert} tone="red" label={tr('Overdue')} value={due.overdue} format={money} hint={tr('{overdueCount} bills', { overdueCount: due.overdueCount })} to={`${home}/fees`} />
        <MetricCard icon={CalendarCheck} tone="sky" label={tr('All unpaid')} value={due.total} format={money} hint={tr('Installments to come included')} to={`${home}/fees`} />
      </section>
    </>
  );
}
