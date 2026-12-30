import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Banknote, CalendarX, Footprints, Stethoscope } from 'lucide-react';
import { useState } from 'react';
import { dayIn } from '../../components/booking';
import { Bars, ChartCard, MetricCard } from '../../components/charts';
import { Alert, Card, Input, LoadError, PageHeader, Spinner } from '../../components/ui';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { METHOD_LABEL, dayLabel, feeMoney, type FeeMethod } from '../fees/shared';
import { firstError, useClinic } from './shared';

interface Report {
  from: string;
  to: string;
  visits: number;
  walkIns: number;
  appointments: number;
  noShows: number;
  cancelled: number;
  bySource: { source: string; visits: number }[];
  byDoctor: { id: string; doctor: string; visits: number; seen: number; noShows: number; waitMinutes: number | null }[];
  collection: { total: number; refunded: number; byMethod: { method: FeeMethod; amount: number }[] } | null;
}

export function ReportsPage() {
  const { base, key, tz, currency } = useClinic();
  const { can } = useWorkspace();
  const [range, setRange] = useState({ from: dayIn(tz, Date.now() - 29 * 86_400_000), to: dayIn(tz) });
  const allowed = can('batches:manage');
  const q = useQuery({ queryKey: key('reports', range), queryFn: () => api.get<Report>(`${base}/reports?${new URLSearchParams(range)}`), enabled: allowed, placeholderData: keepPreviousData });
  if (!allowed) return <NotFoundPage message="You don't have access to this page." />;
  const r = q.data;
  const money = (n: number) => feeMoney(Math.round(n), currency);
  const span = `${dayLabel(range.from)} to ${dayLabel(range.to)}`;
  return (
    <>
      <PageHeader
        title="Clinic reports"
        actions={
          <>
            <Input type="date" className="w-40" aria-label="From" max={range.to} value={range.from} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
            <Input type="date" className="w-40" aria-label="To" min={range.from} value={range.to} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
          </>
        }
      />
      {q.error && r && (
        <div className="mb-4">
          <Alert>{firstError(q.error)}</Alert>
        </div>
      )}
      {!r ? (
        q.error ? (
          <LoadError error={q.error} what="the report" onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <MetricCard icon={Stethoscope} tone="sky" label="Visits" value={r.visits} />
            <MetricCard icon={Footprints} tone="violet" label="Walk-ins" value={r.walkIns} hint={r.visits ? `${Math.round((r.walkIns / r.visits) * 100)}% of visits` : undefined} />
            <MetricCard icon={CalendarX} tone="red" label="Did not come" value={r.noShows} hint={`of ${r.appointments} appointments, ${r.cancelled} cancelled`} />
            {r.collection && <MetricCard icon={Banknote} tone="green" label="Collected" value={r.collection.total} format={money} hint={r.collection.refunded ? `after ${money(r.collection.refunded)} refunded` : undefined} />}
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <ChartCard title="Where visits come from" unit="Visits" range={span} empty={!r.bySource.length && 'No visits in this time.'}>
              <Bars rows={r.bySource.map((s) => ({ key: s.source, label: s.source, value: s.visits }))} />
            </ChartCard>
            {r.collection && (
              <ChartCard title="Collection" unit="Payments less refunds" range={span} empty={!r.collection.byMethod.length && 'No payments in this time.'}>
                <Bars rows={[...r.collection.byMethod].sort((a, b) => b.amount - a.amount).map((m) => ({ key: m.method, label: METHOD_LABEL[m.method], value: m.amount }))} format={money} />
              </ChartCard>
            )}
          </div>
          <Card className="overflow-hidden">
            <h2 className="px-5 pt-5 pb-3 text-base font-medium text-ink">Doctors</h2>
            {r.byDoctor.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[34rem] text-sm">
                  <thead className="border-y border-slate-100 bg-slate-50 text-left text-xs text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Doctor</th>
                      {['Visits', 'Seen', 'Did not come', 'Average wait'].map((h) => (
                        <th key={h} className="px-4 py-2.5 text-right font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {r.byDoctor.map((d) => (
                      <tr key={d.id}>
                        <td className="px-5 py-3 font-medium text-ink">{d.doctor}</td>
                        <td className="px-4 py-3 text-right">{d.visits}</td>
                        <td className="px-4 py-3 text-right">{d.seen}</td>
                        <td className="px-4 py-3 text-right">{d.noShows}</td>
                        <td className="px-4 py-3 text-right">{d.waitMinutes === null ? '–' : `${d.waitMinutes} min`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 pb-6 text-sm text-slate-500">No visits or appointments in this time.</p>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
