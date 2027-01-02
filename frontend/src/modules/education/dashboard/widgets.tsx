import { ArrowDownRight, ArrowUpRight, BadgeCheck, Banknote, CalendarX2, CircleCheck, Clock, GraduationCap, IndianRupee, MessageCircle, Percent, RotateCcw, UserCheck, UserPlus, UserRound, UsersRound, Wallet, type LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router';
import { Bars, CountUp, num } from '../../../components/charts';
import { STAGE_TONE } from '../../../components/crm';
import { TrendChart } from '../../../components/TrendChart';
import { Badge, cn } from '../../../components/ui';
import { t as tr } from '../../../lib/i18n';
import { MODULE } from '../../../layouts/nav';
import { dayLabel, feeMoney } from '../../fees/shared';
import { SOURCES, demoStatus, timeLabel, whenLabel, type Source } from '../shared';
import { Columns } from './Columns';
import type { CardKey, Change, DashboardData, PanelKey, PeriodKey } from './types';

/** ₹1.2L: short money for cards and axes; the full amount is in the tooltip. */
export const shortMoney = (minor: number, currency: string): string => (Math.abs(minor) < 1_000_000 ? feeMoney(minor, currency) : new Intl.NumberFormat('en-IN', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(minor / 100));

interface CardInfo {
  label: string;
  icon: LucideIcon;
  color: string;
  to?: string;
  value: number | null | undefined;
  format?: (n: number) => string;
  full?: string;
  hint: ReactNode;
}

/** Compared with the same number of days before. Direction is written and drawn, never only coloured. */
function Delta({ change, points, lessIsGood, before }: { change: Change; points?: boolean; lessIsGood?: boolean; before: string }) {
  const { now, before: then } = change;
  if (now === null || then === null) return null;
  const diff = now - then;
  const same = diff === 0;
  const text = points ? tr('{n} points', { n: Math.abs(diff) }) : then === 0 ? tr('from 0') : `${Math.abs(Math.round((diff / Math.abs(then)) * 100))}%`;
  const Arrow = diff > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span data-tip={tr('Compared with {before}', { before })} className={cn('inline-flex items-center gap-0.5', same ? 'text-slate-500' : diff > 0 !== !!lessIsGood ? 'text-emerald-700' : 'text-red-700')}>
      {same ? (
        tr('Same as before')
      ) : (
        <>
          <Arrow className="size-3.5" aria-hidden />
          <span className="sr-only">{diff > 0 ? tr('Up') : tr('Down')}</span>
          {text}
        </>
      )}
    </span>
  );
}

export function cardInfo(key: CardKey, d: DashboardData, label: string, today: boolean): CardInfo {
  const money = (n: number) => shortMoney(n, d.currency);
  const before = d.range.previous.from === d.range.previous.to ? dayLabel(d.range.previous.from) : `${dayLabel(d.range.previous.from)} – ${dayLabel(d.range.previous.to)}`;
  const asOn = tr('As on {day}', { day: dayLabel(d.range.to) });
  const now = (k: PeriodKey) => d.period[k]?.now;
  const delta = (k: PeriodKey, o: { points?: boolean; lessIsGood?: boolean } = {}) => (d.period[k] ? <Delta change={d.period[k]} before={before} {...o} /> : null);
  const unmarked = d.period.marked && !d.period.marked.now;
  switch (key) {
    case 'students':
      return { label: tr('Total students'), icon: GraduationCap, color: MODULE.students, to: 'education/students', value: d.status.students, hint: asOn };
    case 'active':
      return { label: tr('Active students'), icon: UserCheck, color: MODULE.attendance, to: 'education/students', value: d.status.active, hint: asOn };
    case 'new_admissions':
      return { label: tr('New admissions'), icon: UserPlus, color: MODULE.crm, to: 'education/students?status=new', value: now('admissions'), hint: delta('admissions') };
    case 'pending_admissions':
      return { label: tr('Pending admissions'), icon: Clock, color: MODULE.events, to: 'education/admissions', value: d.status.pendingAdmissions, hint: asOn };
    case 'teachers':
      return { label: tr('Total teachers'), icon: BadgeCheck, color: MODULE.staff, to: 'team', value: d.status.teachers, hint: asOn };
    case 'staff':
      return { label: tr('Total staff'), icon: UsersRound, color: MODULE.settings, to: 'team', value: d.status.staff, hint: tr('Without teachers') };
    case 'attendance':
      return { label: today ? tr("Today's attendance") : tr('Attendance'), icon: UserCheck, color: MODULE.attendance, to: 'education/attendance', value: unmarked ? null : now('attendance'), format: (n) => `${Math.round(n)}%`, hint: unmarked ? tr('Not marked yet') : delta('attendance', { points: true }) };
    case 'absent':
      return { label: today ? tr('Absent students') : tr('Absences'), icon: CalendarX2, color: MODULE.marketing, to: 'education/attendance', value: unmarked ? null : now('absent'), hint: unmarked ? tr('Not marked yet') : delta('absent', { lessIsGood: true }) };
    case 'collection':
      return { label: tr('Fee collection'), icon: IndianRupee, color: MODULE.fees, to: 'fees', value: now('collected'), format: money, full: feeMoney(now('collected') ?? 0, d.currency), hint: delta('collected') };
    case 'pending_fees':
      return { label: tr('Pending fees'), icon: Wallet, color: MODULE.marketing, to: 'fees?status=due', value: d.status.pendingFees, format: money, full: feeMoney(d.status.pendingFees ?? 0, d.currency), hint: asOn };
    case 'enquiries':
      return { label: today ? tr("Today's enquiries") : tr('Enquiries'), icon: UserRound, color: MODULE.dashboard, to: 'education/admissions', value: now('enquiries'), hint: delta('enquiries') };
    case 'conversion':
      return { label: tr('Conversion rate'), icon: Percent, color: MODULE.reports, to: 'education/reports', value: now('enquiries') ? now('conversion') : now('enquiries') === undefined ? undefined : null, format: (n) => `${Math.round(n)}%`, hint: now('enquiries') ? delta('conversion', { points: true }) : tr('No enquiries: {label}', { label }) };
  }
}

export function KpiCard({ info, home, still, canOpen }: { info: CardInfo; home: string; /** While arranging: no link, no lift. */ still: boolean; canOpen: boolean }) {
  const body = (
    <>
      <span className="flex items-start justify-between gap-2">
        <span className="text-[13px] leading-5 font-medium text-slate-600">{info.label}</span>
        <span className="zc-tone grid size-9 shrink-0 place-items-center rounded-full">
          <info.icon className="size-[18px]" strokeWidth={1.9} aria-hidden />
        </span>
      </span>
      <span className="mt-1 block truncate text-[25px] leading-8 font-[680] text-ink" data-tip={info.full}>
        {info.value === null || info.value === undefined ? '—' : <CountUp value={info.value} format={info.format ?? num} />}
      </span>
      <span className="mt-1 block min-h-5 text-xs text-slate-500">{info.hint}</span>
    </>
  );
  const box = 'block h-full rounded-2xl border border-slate-200 bg-surface p-4 shadow-card';
  const style = { '--c': info.color } as CSSProperties;
  return info.to && !still && canOpen ? (
    <Link to={`${home}/${info.to}`} className={cn(box, 'zc-lift')} style={style}>
      {body}
    </Link>
  ) : (
    <div className={box} style={style}>
      {body}
    </div>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <p className="flex min-h-24 flex-1 items-center justify-center text-center text-sm text-slate-500">{children}</p>;
const monthName = (key: string) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });

interface PanelProps {
  d: DashboardData;
  home: string;
  tz: string;
  label: string;
}
interface PanelInfo {
  title: string;
  /** The period or day the numbers belong to. */
  note?: (p: PanelProps) => string;
  link?: { to: string; label: string };
  wide?: boolean;
  /** Whether this person gets the panel at all. */
  has: (d: DashboardData) => boolean;
  Body: (p: PanelProps) => ReactNode;
}

const ACTION_TEXT: Record<string, string> = {
  attendance: 'Classes without attendance today',
  not_contacted: 'Leads not contacted for a day',
  unassigned: 'Leads without an owner',
  follow_ups: 'Follow-ups overdue',
  applications: 'Applications to approve',
  fees_overdue: 'Overdue bills',
  failed_messages: 'Messages that failed',
};
const FEED_ICON: Record<DashboardData['feed'][number]['kind'], [LucideIcon, string]> = {
  enquiry: [UserRound, MODULE.crm],
  admission: [GraduationCap, MODULE.students],
  payment: [Banknote, MODULE.attendance],
  refund: [RotateCcw, MODULE.marketing],
  attendance: [UserCheck, MODULE.attendance],
  member: [BadgeCheck, MODULE.staff],
  message: [MessageCircle, MODULE.whatsapp],
};

export const PANEL_INFO: Record<PanelKey, PanelInfo> = {
  actions: {
    title: 'Needs action',
    note: () => tr('Right now'),
    has: () => true,
    Body: ({ d, home }) =>
      d.actions.length ? (
        <ul className="-mx-2">
          {d.actions.map((a) => (
            <li key={a.key}>
              <Link to={`${home}/${a.to}`} className="flex items-center gap-3 rounded-lg px-2 py-2.5 text-sm text-slate-700 hover:bg-slate-100">
                <span className="min-w-9 rounded-lg bg-red-50 px-2 py-0.5 text-center font-semibold text-red-700 tabular-nums">{num(a.count)}</span>
                <span className="min-w-0 flex-1">{tr(ACTION_TEXT[a.key] ?? a.key)}</span>
                {!!a.amount && <span className="shrink-0 font-medium text-ink">{shortMoney(a.amount, d.currency)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Quiet>
          <span className="flex flex-col items-center gap-2">
            <CircleCheck className="size-7 text-emerald-600" aria-hidden /> {tr('Nothing is waiting for you.')}
          </span>
        </Quiet>
      ),
  },
  plan: {
    title: 'Classes and demos',
    note: ({ d }) => (d.plan.day === d.range.today ? tr('Today') : dayLabel(d.plan.day)),
    has: () => true,
    Body: ({ d, home, tz }) =>
      d.plan.classes.length + d.plan.demos.length + d.plan.tests.length ? (
        <ul className="-mx-2 max-h-80 overflow-y-auto text-sm">
          {d.plan.classes.map((c) => (
            <li key={`${c.batchId}${c.start}`}>
              <PlanRow to={`${home}/education/batches?batch=${c.batchId}`} time={timeLabel(c.start)} title={c.name} detail={[c.teacher, c.room, tr('{n} students', { n: c.students })].filter(Boolean).join(' · ')}>
                {c.marked ? <Badge tone="green">{c.absent ? tr('{n} absent', { n: c.absent }) : tr('All present')}</Badge> : <Badge>{tr('Not marked')}</Badge>}
              </PlanRow>
            </li>
          ))}
          {d.plan.demos.map((x) => (
            <li key={x.id}>
              <PlanRow to={`${home}/audience/appointments`} time={new Date(x.startAt).toLocaleTimeString('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit' })} title={x.name} detail={x.service}>
                <Badge tone="blue">{demoStatus(x.status)}</Badge>
              </PlanRow>
            </li>
          ))}
          {d.plan.tests.map((x) => (
            <li key={x.id}>
              <PlanRow to={`${home}/education/${x.examId ? `exams/${x.examId}` : 'tests'}`} time={dayLabel(x.day).replace(/ \d{4}$/, '')} title={x.name} detail={x.batch}>
                <Badge tone="amber">{x.examId ? tr('Exam') : tr('Test')}</Badge>
              </PlanRow>
            </li>
          ))}
        </ul>
      ) : (
        <Quiet>{tr('No classes, demos or tests on this day.')}</Quiet>
      ),
  },
  feed: {
    title: 'Live activity',
    note: ({ label }) => label,
    has: () => true,
    Body: ({ d, home, tz }) =>
      d.feed.length ? (
        <ul className="-mx-2 max-h-80 overflow-y-auto text-sm">
          {d.feed.map((f, i) => {
            const [Icon, color] = FEED_ICON[f.kind];
            const body = (
              <>
                <span className="zc-tone grid size-8 shrink-0 place-items-center rounded-full" style={{ '--c': color } as CSSProperties}>
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-2 text-slate-800">{f.text}</span>
                  <span className="text-xs text-slate-500">{whenLabel(f.at, tz)}</span>
                </span>
              </>
            );
            const row = 'flex items-start gap-3 rounded-lg px-2 py-2';
            return (
              <li key={`${f.at}${i}`}>
                {f.to ? (
                  <Link to={`${home}/${f.to}`} className={cn(row, 'hover:bg-slate-100')}>
                    {body}
                  </Link>
                ) : (
                  <div className={row}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <Quiet>{tr('Nothing happened in this period.')}</Quiet>
      ),
  },
  monthly: {
    title: 'Monthly admissions',
    note: () => tr('Last 12 months'),
    wide: true,
    has: (d) => d.monthly.some((m) => m.admissions !== null) && !!d.admissions,
    Body: ({ d }) =>
      d.monthly.some((m) => m.enquiries || m.admissions) ? (
        <Columns
          title={tr('Monthly admissions')}
          labels={d.monthly.map((m) => monthName(m.key))}
          series={[
            { label: tr('Enquiries'), color: 'var(--chart-1)', values: d.monthly.map((m) => m.enquiries ?? 0) },
            { label: tr('Admissions'), color: 'var(--chart-2)', values: d.monthly.map((m) => m.admissions ?? 0) },
          ]}
        />
      ) : (
        <Quiet>{tr('No enquiries in the last 12 months.')}</Quiet>
      ),
  },
  daily: {
    title: 'Enquiries over time',
    note: ({ d, label }) => (d.range.days < 7 ? tr('7 days up to {day}', { day: dayLabel(d.range.to) }) : label),
    wide: true,
    has: (d) => !!d.admissions,
    Body: ({ d }) =>
      d.chart.rows.some((r) => r.enquiries || r.admissions) ? (
        <TrendChart
          title={tr('Enquiries over time')}
          days={d.chart.rows.map((r) => r.key)}
          formatLabel={d.chart.unit === 'month' ? monthName : undefined}
          firstColumn={d.chart.unit === 'month' ? tr('Month') : tr('Day')}
          series={[
            { key: 'enquiries', label: tr('Enquiries'), color: 'var(--chart-1)', values: d.chart.rows.map((r) => r.enquiries ?? 0) },
            { key: 'admissions', label: tr('Admissions'), color: 'var(--chart-2)', values: d.chart.rows.map((r) => r.admissions ?? 0) },
          ]}
        />
      ) : (
        <Quiet>{tr('No enquiries in this period.')}</Quiet>
      ),
  },
  pipeline: {
    title: 'Admission pipeline',
    note: () => tr('Open now, and closed in the period'),
    link: { to: 'education/admissions', label: 'Open the board' },
    has: (d) => !!d.admissions,
    Body: ({ d }) => {
      const rows = d.admissions!.pipeline;
      const max = Math.max(1, ...rows.map((r) => r.count));
      return rows.some((r) => r.count) ? (
        <ul className="flex flex-1 flex-col justify-between gap-2.5">
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[7.5rem_1fr_2.5rem] items-center gap-3 text-sm">
              <span className="truncate text-slate-600">{r.name}</span>
              <span className="h-2.5 rounded-full bg-slate-100">
                <span className={cn('chart-grow block h-full rounded-full', (STAGE_TONE[r.color] ?? STAGE_TONE.gray).dot)} style={{ width: `${(r.count / max) * 100}%` }} />
              </span>
              <span className="text-right font-medium text-ink tabular-nums">{num(r.count)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Quiet>{tr('No open enquiries.')}</Quiet>
      );
    },
  },
  sources: {
    title: 'Where leads come from',
    note: ({ label }) => label,
    has: (d) => !!d.admissions,
    Body: ({ d }) =>
      d.admissions!.sources.length ? (
        <Bars rows={d.admissions!.sources.slice(0, 8).map((s) => ({ key: s.source, label: tr(SOURCES[s.source as Source] ?? s.source), value: s.enquiries, note: tr('{n} admitted', { n: s.admitted }) }))} />
      ) : (
        <Quiet>{tr('No enquiries in this period.')}</Quiet>
      ),
  },
  counsellors: {
    title: 'Counsellor performance',
    note: ({ label }) => label,
    wide: true,
    has: (d) => !!d.admissions?.counsellors,
    Body: ({ d }) =>
      d.admissions!.counsellors!.length ? (
        <div className="-mx-1 overflow-x-auto">
          <table className="w-full min-w-[30rem] text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                {['Name', 'Enquiries', 'Admitted', 'Conversion', 'Open', 'Overdue'].map((h, i) => (
                  <th key={h} className={cn('px-1 pb-2 font-medium', i > 0 && 'text-right')}>
                    {tr(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {d.admissions!.counsellors!.map((c) => (
                <tr key={c.id ?? 'none'}>
                  <td className="max-w-40 truncate px-1 py-2 font-medium text-ink">{c.id ? c.name : tr('No owner')}</td>
                  <td className="px-1 py-2 text-right">{c.enquiries}</td>
                  <td className="px-1 py-2 text-right">{c.admitted}</td>
                  <td className="px-1 py-2 text-right">{c.enquiries ? `${c.conversion}%` : '—'}</td>
                  <td className="px-1 py-2 text-right">{c.open}</td>
                  <td className={cn('px-1 py-2 text-right', c.overdue > 0 && 'font-medium text-red-700')}>{c.overdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Quiet>{tr('No enquiries in this period.')}</Quiet>
      ),
  },
  fees: {
    title: 'Fee overview',
    note: ({ label }) => label,
    link: { to: 'fees', label: 'Open fees' },
    has: (d) => !!d.period.collected,
    Body: ({ d }) => {
      const asOn = tr('As on {day}', { day: dayLabel(d.range.to) });
      const rows: [string, number | null | undefined, string, string?][] = [
        [tr('Collected'), d.period.collected?.now, tr('In the period')],
        [tr('Refunds'), d.period.refunds?.now, tr('In the period')],
        [tr('Pending fees'), d.status.pendingFees, asOn],
        [tr('Due in 7 days'), d.status.dueSoon, asOn],
        [tr('Overdue'), d.status.overdueFees, tr('{n} bills', { n: d.status.overdueCount ?? 0 }), 'text-red-700'],
      ];
      return (
        <dl className="flex flex-1 flex-col justify-between divide-y divide-slate-100 text-sm">
          {rows.map(([name, value, hint, tone]) => (
            <div key={name} className="flex items-center justify-between gap-3 py-2.5">
              <dt>
                <span className="block text-slate-700">{name}</span>
                <span className="text-xs text-slate-500">{hint}</span>
              </dt>
              <dd className={cn('text-base font-semibold tabular-nums', value ? (tone ?? 'text-ink') : 'text-ink')}>{feeMoney(value ?? 0, d.currency)}</dd>
            </div>
          ))}
        </dl>
      );
    },
  },
  collection_chart: {
    title: 'Monthly fee collection',
    note: () => tr('Last 12 months'),
    wide: true,
    has: (d) => !!d.period.collected,
    Body: ({ d }) =>
      d.monthly.some((m) => m.collected) ? (
        <Columns title={tr('Monthly fee collection')} labels={d.monthly.map((m) => monthName(m.key))} series={[{ label: tr('Collected'), color: 'var(--chart-4)', values: d.monthly.map((m) => Math.max(0, m.collected ?? 0)) }]} format={(n) => feeMoney(n, d.currency)} axis={(n) => new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n / 100)} />
      ) : (
        <Quiet>{tr('No fees collected in the last 12 months.')}</Quiet>
      ),
  },
  whatsapp: {
    title: 'WhatsApp',
    note: ({ label }) => label,
    has: (d) => !!d.whatsapp,
    Body: () => null,
  },
};

function PlanRow({ to, time, title, detail, children }: { to: string; time: string; title: string; detail: string; children: ReactNode }) {
  return (
    <Link to={to} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-100">
      <span className="w-16 shrink-0 text-xs font-medium text-slate-600">{time}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">{title}</span>
        <span className="block truncate text-xs text-slate-500">{detail}</span>
      </span>
      {children}
    </Link>
  );
}

/** One line of WhatsApp numbers across the page. */
export function WhatsAppStrip({ d, home, label }: { d: DashboardData; home: string; label: string }) {
  const w = d.whatsapp!;
  const cells: [string, string, string][] = [
    [tr('Unread chats'), num(w.unread), 'inbox'],
    [tr('Messages sent'), num(w.sent), 'reports/message-pricing'],
    [tr('Delivered'), w.sent ? `${w.delivered ?? 0}%` : '—', 'reports/message-pricing'],
    [tr('Failed'), num(w.failed), 'reports/message-pricing'],
    [tr('Flows running'), num(w.flows), 'flows'],
  ];
  return (
    <section aria-label={`WhatsApp, ${label}`} className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl p-4 sm:grid-cols-3 lg:grid-cols-5" style={{ background: 'var(--zi-wa)', color: 'var(--zi-wa-ink)' }}>
      {cells.map(([name, value, to]) => (
        <Link key={name} to={`${home}/${to}`} className="rounded-lg hover:underline">
          <span className="block text-lg leading-6 font-semibold tabular-nums">{value}</span>
          <span className="text-xs">{name}</span>
        </Link>
      ))}
    </section>
  );
}
