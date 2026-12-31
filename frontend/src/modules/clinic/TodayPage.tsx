import { useQuery } from '@tanstack/react-query';
import { Banknote, BellRing, CalendarCheck, CircleCheck, Hourglass, PhoneMissed, RotateCcw, UserPlus, Users } from 'lucide-react';
import { Link } from 'react-router';
import { MetricCard } from '../../components/charts';
import { dayIn } from '../../components/booking';
import { isLimitedRole } from '../../config/panels';
import { useWorkspace } from '../../layouts/workspaceContext';
import { Card, EmptyState, LinkButton, LoadError, PageHeader, Spinner } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { feeMoney } from '../fees/shared';
import { QueueList, useQueue } from './QueuePage';
import { DoctorNotLinked, useClinic } from './shared';

interface Today {
  day: string;
  linked: boolean;
  care?: { appointments: number; waiting: number; done: number };
  front?: { requests: number; newLeads: number; followUps: number; missedCalls: number; recall: number };
  money?: { collected: number; unpaidCount: number; unpaidAmount: number };
}

/** The clinic's day. The server sends each role only its own numbers: a doctor no money, an accountant no visits. */
export function TodayPage() {
  const { base, key, home, currency, doctor } = useClinic();
  const { membership } = useWorkspace();
  const q = useQuery({ queryKey: key('today'), queryFn: () => api.get<Today>(`${base}/today`), refetchInterval: 60_000 });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('today')} onRetry={() => void q.refetch()} />;
  const { care, front, money } = q.data;
  const alerts = [
    ...(front
      ? [
          { n: front.requests, icon: CalendarCheck, text: front.requests === 1 ? tr('booking request to accept') : tr('booking requests to accept'), to: 'audience/appointments' },
          { n: front.missedCalls, icon: PhoneMissed, text: front.missedCalls === 1 ? tr('missed call today') : tr('missed calls today'), to: 'calling' },
          { n: front.followUps, icon: BellRing, text: front.followUps === 1 ? tr('follow-up due') : tr('follow-ups due'), to: 'audience/follow-ups' },
          { n: front.recall, icon: RotateCcw, text: front.recall === 1 ? tr('patient due for a visit') : tr('patients due for a visit'), to: 'practice/recall' },
        ]
      : []),
    ...(money ? [{ n: money.unpaidCount, icon: Banknote, text: tr(money.unpaidCount === 1 ? 'unpaid bill, {amount}' : 'unpaid bills, {amount}', { amount: feeMoney(money.unpaidAmount, currency) }), to: 'fees' }] : []),
  ].filter((a) => a.n > 0);
  return (
    <>
      <PageHeader title={tr('Today')} description={doctor ? tr('Your patients of the day.') : isLimitedRole(membership.role) ? tr('Money collected today and what is still to come.') : undefined} />
      {!q.data.linked && (
        <div className="mb-4">
          <DoctorNotLinked />
        </div>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {care && (
          <>
            <MetricCard icon={CalendarCheck} tone="sky" label={tr('Appointments')} value={care.appointments} to={`${home}/practice/queue`} />
            <MetricCard icon={Hourglass} tone="amber" label={tr('Waiting')} value={care.waiting} to={`${home}/practice/queue`} />
          </>
        )}
        {front ? <MetricCard icon={UserPlus} tone="violet" label={tr('New leads')} value={front.newLeads} to={`${home}/practice/leads`} /> : care && <MetricCard icon={CircleCheck} tone="green" label={tr('Seen')} value={care.done} />}
        {money && <MetricCard icon={Banknote} tone="green" label={tr('Collected')} value={money.collected} format={(n) => feeMoney(Math.round(n), currency)} to={`${home}/fees`} />}
        {money && !care && <MetricCard icon={Users} tone="amber" label={tr('Left to collect')} value={money.unpaidAmount} format={(n) => feeMoney(Math.round(n), currency)} to={`${home}/fees`} />}
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {care && (
          <div className="lg:col-span-2">
            <TodayQueue />
          </div>
        )}
        {!doctor && (
          <Card className="self-start p-5">
            <h2 className="mb-3 text-base font-medium text-ink">{tr('Needs attention')}</h2>
            {alerts.length ? (
              <ul className="space-y-1">
                {alerts.map((a) => (
                  <li key={a.to}>
                    <Link to={`${home}/${a.to}`} className="flex items-center gap-3 rounded-xl px-2 py-2 text-sm text-slate-700 hover:bg-slate-50">
                      <a.icon className="size-4 shrink-0 text-amber-600" aria-hidden />
                      <span>
                        <strong className="font-semibold text-ink tabular-nums">{a.n}</strong> {a.text}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">{tr('Nothing is waiting for you.')}</p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

function TodayQueue() {
  const { tz, home } = useClinic();
  const q = useQueue(dayIn(tz));
  const entries = (q.data?.entries ?? []).filter((e) => !['done', 'left', 'no_show'].includes(e.status));
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
        <h2 className="text-base font-medium text-ink">{tr('Queue')}</h2>
        <LinkButton variant="ghost" to={`${home}/practice/queue`}>
          {tr('Open queue')}
        </LinkButton>
      </div>
      {q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what={tr('the queue')} onRetry={() => void q.refetch()} /> : entries.length ? <QueueList entries={entries.slice(0, 8)} isToday /> : <EmptyState title={tr('Nobody is waiting')}>{tr('Bookings and walk-ins of today show up here.')}</EmptyState>}
    </Card>
  );
}
