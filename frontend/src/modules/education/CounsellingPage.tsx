import { CalendarCheck, PhoneCall, UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { num } from '../../components/charts';
import { Badge, Card, LoadError, PageHeader, Spinner, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { feeMoney } from '../fees/shared';
import { RangePicker, useRange } from './dashboard/range';
import { SOURCES, demoStatus, useEdu, useEducation, whenLabel, type Source } from './shared';

interface Member {
  id: string;
  name: string;
  enquiries: number;
  open: number;
  calls: number;
  callsPerDay: number;
  connected: number;
  averageSeconds: number | null;
  noResult: number;
  interested: number;
  notInterested: number;
  responseMinutes: number | null;
  neverCalled: number;
  followUps: number;
  followUpsDone: number;
  followUpRate: number | null;
  followUpsOpen: number;
  followUpsLate: number;
  demos: number;
  admissions: number;
  lost: number;
  conversion: number | null;
  revenue: number | null;
  rank: number | null;
}
interface Answer {
  currency: string;
  /** Sees only their own numbers. */
  own: boolean;
  me: string;
  team: Member[];
  today: {
    calls: { id: string; contactId: string; name: string; phone: string; note: string; dueAt: string; late: boolean }[];
    demos: { id: string; contactId: string; name: string; phone: string; service: string; startAt: string; status: string }[];
    waiting: { id: string; contactId: string; name: string; phone: string; createdAt: string; source: string }[];
  };
}
export const minutesText = (m: number): string => (m < 60 ? tr('{n} min', { n: Math.round(m) }) : m < 1440 ? tr('{n} h', { n: Math.round(m / 6) / 10 }) : tr('{n} days', { n: Math.round(m / 144) / 10 }));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n)}%`);

/** The counsellor's day on top, and how everybody did in the chosen days. */
export function CounsellingPage() {
  const { home, tz } = useEducation();
  const { can } = useWorkspace();
  const [range, setRange] = useRange();
  const q = useEdu<Answer>(`/counselling?${new URLSearchParams({ from: range.from, to: range.to })}`);
  const person = (id: string) => (can('students:manage') ? `${home}/contacts/${id}` : undefined);
  const row = (key: string, contactId: string, name: string, detail: string, right: ReactNode) => {
    const body = (
      <>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink">{name}</span>
          <span className="block truncate text-xs text-slate-500">{detail}</span>
        </span>
        {right}
      </>
    );
    const to = person(contactId);
    const box = 'flex items-center gap-3 rounded-lg px-2 py-2 text-sm';
    return (
      <li key={key}>
        {to ? (
          <Link to={to} className={cn(box, 'hover:bg-slate-100')}>
            {body}
          </Link>
        ) : (
          <div className={box}>{body}</div>
        )}
      </li>
    );
  };
  const list = (title: string, icon: ReactNode, empty: string, items: ReactNode[]) => (
    <Card className="p-4">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
        {icon} {title} <span className="font-normal text-slate-500">{items.length}</span>
      </h2>
      {items.length ? <ul className="-mx-2 max-h-72 overflow-y-auto">{items}</ul> : <p className="py-4 text-sm text-slate-500">{empty}</p>}
    </Card>
  );
  const money = q.data?.team.some((m) => m.revenue !== null);
  const cols: [string, (m: Member) => string, string?][] = [
    ['Enquiries', (m) => num(m.enquiries)],
    ['Calls', (m) => num(m.calls), 'Calls made in the period'],
    ['Calls a day', (m) => num(m.callsPerDay)],
    ['Answered', (m) => (m.calls ? pct((m.connected / m.calls) * 100) : '—')],
    ['Average call', (m) => (m.averageSeconds ? clock(m.averageSeconds) : '—')],
    ['First call after', (m) => (m.responseMinutes === null ? '—' : minutesText(m.responseMinutes)), 'From the enquiry to the first call, on average'],
    ['Never called', (m) => num(m.neverCalled)],
    ['Follow-ups done', (m) => (m.followUps ? `${m.followUpsDone}/${m.followUps}` : '—')],
    ['Late now', (m) => num(m.followUpsLate), 'Follow-ups that are overdue today'],
    ['Demos', (m) => num(m.demos)],
    ['Admissions', (m) => num(m.admissions)],
    ['Conversion', (m) => pct(m.conversion)],
    ...(money ? ([['Fees received', (m) => (m.revenue === null ? '—' : feeMoney(m.revenue, q.data!.currency)), 'From students admitted from the enquiries of this period, less refunds']] as [string, (m: Member) => string, string][]) : []),
  ];
  return (
    <>
      <PageHeader title={tr('Counselling')} description={q.data?.own ? tr('Your calls of today, and your own numbers.') : tr('The calls of today, and how each counsellor is doing.')} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the counselling numbers')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            {list(tr('To call today'), <PhoneCall className="size-4 text-slate-500" aria-hidden />, tr('No follow-up is due today.'), q.data.today.calls.map((c) => row(c.id, c.contactId, c.name, [c.note, whenLabel(c.dueAt, tz)].filter(Boolean).join(' · '), c.late && <Badge tone="red">{tr('Late')}</Badge>)))}
            {list(tr('New and not called'), <UserPlus className="size-4 text-slate-500" aria-hidden />, tr('Everybody was called.'), q.data.today.waiting.map((c) => row(c.id, c.contactId, c.name, [tr(SOURCES[c.source as Source] ?? c.source), whenLabel(c.createdAt, tz)].join(' · '), null)))}
            {list(tr('Demos today'), <CalendarCheck className="size-4 text-slate-500" aria-hidden />, tr('No demo today.'), q.data.today.demos.map((d) => row(d.id, d.contactId, d.name, [d.service, whenLabel(d.startAt, tz)].join(' · '), <Badge tone="blue">{demoStatus(d.status)}</Badge>)))}
          </div>
          <section aria-label={q.data.own ? tr('My numbers') : tr('Counsellors')} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink">{q.data.own ? tr('My numbers') : tr('Counsellors')}</h2>
              <RangePicker value={range} onChange={setRange} />
            </div>
            {q.data.team.length ? (
              <Card className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="sticky left-0 bg-surface px-3 py-2 text-left font-medium">{tr('Name')}</th>
                      {cols.map(([h, , tip]) => (
                        <th key={h} className="px-3 py-2 text-right font-medium whitespace-nowrap" data-tip={tip && tr(tip)}>
                          {tr(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {q.data.team.map((m) => (
                      <tr key={m.id} className={cn(m.id === q.data.me && !q.data.own && 'bg-brand-50/50')}>
                        <td className="sticky left-0 max-w-44 truncate bg-surface px-3 py-2 font-medium text-ink">
                          {!q.data.own && m.rank !== null && <span className="mr-2 inline-block w-5 text-slate-500 tabular-nums">{m.rank}</span>}
                          {m.name}
                        </td>
                        {cols.map(([h, show]) => (
                          <td key={h} className={cn('px-3 py-2 text-right whitespace-nowrap tabular-nums', h === 'Late now' && m.followUpsLate > 0 && 'font-medium text-red-700')}>
                            {show(m)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            ) : (
              <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">{tr('No counsellor yet. Invite people with the role Counsellor under Team.')}</p>
            )}
            <p className="text-xs text-slate-500">{tr('Admissions, conversion and fees belong to the enquiries that came in during these days.')}</p>
          </section>
        </div>
      )}
    </>
  );
}
