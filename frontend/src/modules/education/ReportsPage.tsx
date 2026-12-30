import { useState } from 'react';
import { Bars, ChartCard, MetricCard } from '../../components/charts';
import { CalendarCheck, GraduationCap, IndianRupee, Megaphone, UserPlus } from 'lucide-react';
import { Card, Input, LoadError, PageHeader, Spinner } from '../../components/ui';
import { METHOD_LABEL, dayLabel, feeMoney, todayIn, type FeeMethod } from '../fees/shared';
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
  collection: { total: number; byMethod: Partial<Record<FeeMethod, number>>; days: { day: string; amount: number }[]; due: number; overdue: number };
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
                {h}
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
  const label = `${dayLabel(range.from)} to ${dayLabel(range.to)}`;
  const steps = (s: Steps) => [s.enquiries, s.demos, s.admissions, pct(s.admissions, s.enquiries), s.lost];
  const seats = r?.batches.reduce((n, b) => n + b.seats, 0) ?? 0;
  return (
    <>
      <PageHeader
        title="Institute reports"
        actions={
          <>
            <Input type="date" className="w-auto" aria-label="From" max={range.to} value={range.from} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
            <Input type="date" className="w-auto" aria-label="To" min={range.from} max={today} value={range.to} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
          </>
        }
      />
      {q.isPending ? (
        <Spinner />
      ) : q.error || !r ? (
        <LoadError error={q.error} what="the reports" onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-4">
          <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <MetricCard icon={UserPlus} tone="sky" label="Enquiries" value={r.totals.enquiries} hint={`${r.totals.lost} lost so far`} />
            <MetricCard icon={CalendarCheck} tone="indigo" label="Booked a demo" value={r.totals.demos} hint={`${pct(r.totals.demos, r.totals.enquiries)} of enquiries`} />
            <MetricCard icon={GraduationCap} tone="green" label="Admitted" value={r.totals.admissions} hint={`${pct(r.totals.admissions, r.totals.enquiries)} of enquiries. ${r.totals.newStudents} students joined, ${r.totals.left} left`} />
            <MetricCard icon={IndianRupee} tone="amber" label="Collected" value={r.collection.total} format={money} hint={`${money(r.collection.due)} still to come, ${money(r.collection.overdue)} overdue`} />
          </section>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartCard title="From source to admission" range={label} empty={!r.bySource.length && 'No enquiries in this period.'}>
              <Table head={['Source', 'Enquiries', 'Demos', 'Admitted', 'Rate', 'Lost']} rows={r.bySource.map((s) => [SOURCES[s.source], ...steps(s)])} />
            </ChartCard>
            <ChartCard title="Counsellors" range={label} empty={!r.staff.length && 'No enquiries in this period.'}>
              <Table head={['Name', 'Enquiries', 'Demos', 'Admitted', 'Rate', 'Lost', 'Follow-ups done']} rows={r.staff.map((s) => [s.name, ...steps(s), s.followUps])} />
            </ChartCard>
            <ChartCard title="Collection by method" range={label} empty={!Object.keys(r.collection.byMethod).length && 'No payments in this period.'}>
              <Bars format={money} rows={Object.entries(r.collection.byMethod).map(([k, v]) => ({ key: k, label: METHOD_LABEL[k as FeeMethod], value: v }))} />
            </ChartCard>
            <ChartCard title="Seats taken today" unit={seats ? `${r.batches.reduce((n, b) => n + b.taken, 0)} of ${seats} seats` : undefined} empty={!r.batches.length && 'No running batches.'}>
              <ul className="space-y-3">
                {r.batches.map((b) => (
                  <li key={b.id} className="text-sm">
                    <div className="flex justify-between gap-3">
                      <span className="truncate text-slate-600">{b.name}</span>
                      <span className="shrink-0 font-medium text-ink tabular-nums">
                        {b.taken} of {b.seats}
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
          <Card className="flex items-start gap-3 p-5">
            <Megaphone className="mt-0.5 size-5 shrink-0 text-slate-500" />
            <div className="text-sm">
              <h2 className="font-medium text-ink">Cost per admission</h2>
              <p className="mt-1 text-slate-600">
                {'unavailable' in r.ads ? `Not available. ${r.ads.unavailable}` : r.ads.cost !== null ? `${money(r.ads.cost)}: ${money(r.ads.spend)} spent on Facebook and Instagram ads for ${r.ads.admissions} admissions from those ads.` : `${money(r.ads.spend)} spent on Facebook and Instagram ads, no admission from those ads yet.`}
              </p>
            </div>
          </Card>
          <p className="text-xs text-slate-500">Enquiries are counted by the day they came in, together with everything that happened to them since. Collection is counted by the day of payment.</p>
        </div>
      )}
    </>
  );
}
