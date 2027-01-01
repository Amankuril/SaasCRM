import { useState } from 'react';
import { Bars, ChartCard, MetricCard } from '../../components/charts';
import { CalendarCheck, GraduationCap, IndianRupee, Megaphone, UserPlus } from 'lucide-react';
import { t as tr } from '../../lib/i18n';
import { Card, Input, LoadError, PageHeader, Spinner } from '../../components/ui';
import { METHOD_LABEL, dayLabel, feeMoney, todayIn, type FeeMethod } from '../fees/shared';
import { ReferralReport } from '../people/ReferralReport';
import { SOURCES, useEdu, useEducation, type Source } from './shared';

interface Steps {
  enquiries: number;
  demos: number;
  admissions: number;
  lost: number;
}
interface Report {
  from: string;
  to: string;
  currency: string;
  totals: Steps & { newStudents: number; left: number };
  bySource: (Steps & { source: Source })[];
  staff: (Steps & { name: string; followUps: number })[];
  collection: { total: number; byMethod: Partial<Record<FeeMethod, number>>; days: { day: string; amount: number }[]; due: number; overdue: number } | null;
  batches: { id: string; name: string; course: string; taken: number; seats: number }[];
  ads: { spend: number; admissions: number; cost: number | null } | { unavailable: string };
}
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="-mx-5 overflow-x-auto px-5">
      <table className="w-full min-w-[30rem] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs text-slate-500">
            {head.map((h, i) => (
              <th key={h} className={`py-2 font-medium ${i ? 'px-2 text-right' : 'text-left'}`}>
                {tr(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className={`py-2 ${j ? 'px-2 text-right tabular-nums' : 'text-slate-800'}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportsPage() {
  const { tz } = useEducation();
  const today = todayIn(tz);
  const [range, setRange] = useState({ from: daysBefore(today, 29), to: today });
  const q = useEdu<Report>(`/reports?${new URLSearchParams(range)}`);
  const r = q.data;
  const money = (n: number) => feeMoney(n, r?.currency ?? 'INR');
  const label = tr('{from} to {to}', { from: dayLabel(range.from), to: dayLabel(range.to) });
  const steps = (s: Steps) => [s.enquiries, s.demos, s.admissions, pct(s.admissions, s.enquiries), s.lost];
  const seats = r?.batches.reduce((n, b) => n + b.seats, 0) ?? 0;
  return (
    <>
      <PageHeader
        title={tr('Institute reports')}
        actions={
          <>
            <Input type="date" className="w-auto" aria-label={tr('From')} max={range.to} value={range.from} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
            <Input type="date" className="w-auto" aria-label={tr('To')} min={range.from} max={today} value={range.to} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
          </>
        }
      />
      {q.isPending ? (
        <Spinner />
      ) : q.error || !r ? (
        <LoadError error={q.error} what={tr('the reports')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-4">
          <section aria-label={tr('Key numbers')} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <MetricCard icon={UserPlus} tone="sky" label={tr('Enquiries')} value={r.totals.enquiries} hint={tr('{lost} lost so far', { lost: r.totals.lost })} />
            <MetricCard icon={CalendarCheck} tone="indigo" label={tr('Booked a demo')} value={r.totals.demos} hint={tr('{x} of enquiries', { x: pct(r.totals.demos, r.totals.enquiries) })} />
            <MetricCard icon={GraduationCap} tone="green" label={tr('Admitted')} value={r.totals.admissions} hint={tr('{x} of enquiries. {newStudents} students joined, {left} left', { x: pct(r.totals.admissions, r.totals.enquiries), newStudents: r.totals.newStudents, left: r.totals.left })} />
            {r.collection && <MetricCard icon={IndianRupee} tone="amber" label={tr('Collected')} value={r.collection.total} format={money} hint={tr('{amount} still to come, {amount2} overdue', { amount: money(r.collection.due), amount2: money(r.collection.overdue) })} />}
          </section>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartCard title={tr('From source to admission')} range={label} empty={!r.bySource.length && tr('No enquiries in this period.')}>
              <Table head={['Source', 'Enquiries', 'Demos', 'Admitted', 'Rate', 'Lost']} rows={r.bySource.map((s) => [tr(SOURCES[s.source]), ...steps(s)])} />
            </ChartCard>
            <ChartCard title={tr('Counsellors')} range={label} empty={!r.staff.length && tr('No enquiries in this period.')}>
              <Table head={['Name', 'Enquiries', 'Demos', 'Admitted', 'Rate', 'Lost', 'Follow-ups done']} rows={r.staff.map((s) => [s.name, ...steps(s), s.followUps])} />
            </ChartCard>
            {r.collection && (
              <ChartCard title={tr('Collection by method')} range={label} empty={!Object.keys(r.collection.byMethod).length && tr('No payments in this period.')}>
                <Bars format={money} rows={Object.entries(r.collection.byMethod).map(([k, v]) => ({ key: k, label: tr(METHOD_LABEL[k as FeeMethod]), value: v }))} />
              </ChartCard>
            )}
            <ChartCard title={tr('Seats taken today')} unit={seats ? tr('{x} of {seats} seats', { x: r.batches.reduce((n, b) => n + b.taken, 0), seats }) : undefined} empty={!r.batches.length && tr('No running batches.')}>
              <ul className="space-y-3">
                {r.batches.map((b) => (
                  <li key={b.id} className="text-sm">
                    <div className="flex justify-between gap-3">
                      <span className="truncate text-slate-600">{b.name}</span>
                      <span className="shrink-0 font-medium text-ink tabular-nums">
                        {tr('{taken} of {seats}', { taken: b.taken, seats: b.seats })}
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-slate-100">
                      <div className="h-full rounded-full" style={{ background: 'var(--chart-1)', width: `${Math.min(100, (b.taken / b.seats) * 100)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </ChartCard>
          </div>
          <ReferralReport {...range} />
          <Card className="flex items-start gap-3 p-5">
            <Megaphone className="mt-0.5 size-5 shrink-0 text-slate-500" />
            <div className="text-sm">
              <h2 className="font-medium text-ink">{tr('Cost per admission')}</h2>
              <p className="mt-1 text-slate-600">
                {'unavailable' in r.ads ? tr('Not available. {unavailable}', { unavailable: r.ads.unavailable }) : r.ads.cost !== null ? tr('{amount}: {amount2} spent on Facebook and Instagram ads for {admissions} admissions from those ads.', { amount: money(r.ads.cost), amount2: money(r.ads.spend), admissions: r.ads.admissions }) : tr('{amount} spent on Facebook and Instagram ads, no admission from those ads yet.', { amount: money(r.ads.spend) })}
              </p>
            </div>
          </Card>
          <p className="text-xs text-slate-500">{tr('Enquiries are counted by the day they came in, together with everything that happened to them since. Collection is counted by the day of payment.')}</p>
        </div>
      )}
    </>
  );
}
