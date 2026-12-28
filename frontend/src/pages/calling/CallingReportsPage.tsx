import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card, LoadError, PageHeader, Select, Spinner } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { Bars, Kpi, RANGES, duration, rmBase, useCallingSettings } from './shared';

interface Report {
  overview: { leads: number; calls: number; connected: number; connectRate: number | null; talkSeconds: number; avgTalkSeconds: number; leadsWorked: number; won: number; conversion: number | null };
  funnel: { step: string; value: number }[];
  byStatus: { status: string; count: number }[];
  bySource: { source: string; count: number; won: number }[];
  byOutcome: { outcome: string; count: number }[];
  byLine: { line: string; calls: number; connected: number; missed: number }[];
  byBranch: { branch: string; count: number }[];
  aging: { bucket: string; count: number }[];
  responseMinutes: number | null;
  leaderboard: { id: string; name: string; calls: number; connected: number; connectRate: number; talkSeconds: number; leadsWorked: number; remarks: number; followupsDone: number; followupsOverdue: number; appointments: number; score: number }[];
}
interface ClinicReport { total: number; completed: number; noShow: number; cancelled: number; showRate: number | null; byDoctor: { doctor: string; count: number; completed: number; noShow: number }[]; byService: { service: string; count: number; completed: number }[]; bySource: { source: string; count: number }[] }

const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
const AGING: Record<string, string> = { '24h': 'Called in last 24h', '1-7d': '1–7 days ago', older: 'Over 7 days ago', never: 'Never called' };

export function CallingReportsPage() {
  const { workspace } = useWorkspace();
  const [range, setRange] = useState('30d');
  const q = useQuery({ queryKey: ['rm-report', workspace.id, range], queryFn: () => api.get<Report>(`${rmBase(workspace.id)}/reports?range=${range}`) });
  const days = range === '7d' ? 7 : range === 'today' || range === 'yesterday' ? 1 : range === 'all' ? 365 : 30;
  const clinic = useQuery({ queryKey: ['clinic-report', workspace.id, days], queryFn: () => api.get<ClinicReport>(`/workspaces/${workspace.id}/clinic/report?days=${days}`) });
  const outcomes = useCallingSettings().data?.outcomes ?? [];
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Reports"
        description="How calls turn into appointments and patients."
        actions={
          <Select className="w-40" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Period">
            {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </Select>
        }
      />
      {q.isLoading ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : d ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
            <Kpi label="New leads" value={d.overview.leads} />
            <Kpi label="Calls" value={d.overview.calls} />
            <Kpi label="Connect rate" value={pct(d.overview.connectRate)} />
            <Kpi label="Talk time" value={duration(d.overview.talkSeconds)} />
            <Kpi label="Avg call" value={duration(d.overview.avgTalkSeconds)} />
            <Kpi label="Won" value={d.overview.won} />
            <Kpi label="Conversion" value={pct(d.overview.conversion)} />
            <Kpi label="First call after lead" value={d.responseMinutes == null ? '—' : `${d.responseMinutes} min`} hint="average" />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Funnel</h2><Bars rows={d.funnel.map((f) => ({ label: f.step, value: f.value }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Leads by status</h2><Bars rows={d.byStatus.map((s) => ({ label: s.status, value: s.count }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Leads by source</h2><Bars rows={d.bySource.map((s) => ({ label: s.source, value: s.count, sub: s.won ? `${s.won} won` : undefined }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Call outcomes</h2><Bars rows={d.byOutcome.map((o) => ({ label: outcomes.find((x) => x.key === o.outcome)?.label ?? o.outcome, value: o.count }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Calls by line</h2><Bars rows={d.byLine.map((l) => ({ label: l.line, value: l.calls, sub: `${l.missed} missed` }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Lead aging (last call)</h2><Bars rows={d.aging.map((a) => ({ label: AGING[a.bucket] ?? a.bucket, value: a.count }))} /></Card>
            <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Leads by branch</h2><Bars rows={d.byBranch.map((b) => ({ label: b.branch, value: b.count }))} /></Card>
          </div>
          <Card className="overflow-x-auto">
            <h2 className="px-4 pt-4 text-sm font-medium">Caller leaderboard</h2>
            <table className="mt-2 w-full min-w-[820px] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                <tr>
                  {['#', 'Caller', 'Calls', 'Connected', 'Rate', 'Talk time', 'Leads', 'Remarks', 'Follow-ups done', 'Overdue', 'Appointments', 'Score'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {d.leaderboard.map((r, i) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2 text-slate-400">{i + 1}</td>
                    <td className="px-3 py-2 font-medium text-ink">{r.name}</td>
                    <td className="px-3 py-2">{r.calls}</td>
                    <td className="px-3 py-2">{r.connected}</td>
                    <td className="px-3 py-2">{pct(r.connectRate)}</td>
                    <td className="px-3 py-2">{duration(r.talkSeconds)}</td>
                    <td className="px-3 py-2">{r.leadsWorked}</td>
                    <td className="px-3 py-2">{r.remarks}</td>
                    <td className="px-3 py-2">{r.followupsDone}</td>
                    <td className={r.followupsOverdue ? 'px-3 py-2 text-red-600' : 'px-3 py-2'}>{r.followupsOverdue}</td>
                    <td className="px-3 py-2">{r.appointments}</td>
                    <td className="px-3 py-2 font-medium">{r.score}</td>
                  </tr>
                ))}
                {!d.leaderboard.length && <tr><td colSpan={12} className="px-3 py-6 text-center text-slate-400">No calls in this period.</td></tr>}
              </tbody>
            </table>
          </Card>
          {clinic.data && clinic.data.total > 0 && (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card className="p-4">
                <h2 className="mb-1 text-sm font-medium">Appointments</h2>
                <p className="mb-3 text-xs text-slate-500">{clinic.data.total} booked · {clinic.data.completed} visited · {clinic.data.noShow} no-show · show rate {pct(clinic.data.showRate)}</p>
                <Bars rows={clinic.data.byDoctor.map((x) => ({ label: x.doctor, value: x.count, sub: `${x.completed} visited` }))} />
              </Card>
              <Card className="p-4"><h2 className="mb-3 text-sm font-medium">Appointments by service</h2><Bars rows={clinic.data.byService.map((x) => ({ label: x.service, value: x.count, sub: `${x.completed} visited` }))} /></Card>
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}
