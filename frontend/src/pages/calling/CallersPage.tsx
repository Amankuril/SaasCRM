import { useQuery } from '@tanstack/react-query';
import { Badge, Card, EmptyState, LoadError, PageHeader, Spinner } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { Kpi, duration, rmBase, when } from './shared';

interface Caller { id: string; rmUserId: string; name: string; mobile: string | null; user: string | null; leadsAssigned: number; callsToday: number; talkSecondsToday: number; overdueFollowups: number; paidClients: number }
interface Paid { totals: { clients: number; active: number; pipeline: number; collected: number }; items: { id: string; name: string | null; phone: string | null; package: string | null; status: string | null; finalAmount: number | null; paidAmount: number | null; due: number; expiryDate: string | null; addedBy: string | null; renewalSoon: boolean }[] }

const inr = (n: number) => `₹${new Intl.NumberFormat('en-IN').format(Math.round(n))}`;

export function CallersPage() {
  const { workspace } = useWorkspace();
  const team = useQuery({ queryKey: ['rm-team', workspace.id], queryFn: () => api.get<{ items: Caller[] }>(`${rmBase(workspace.id)}/team`), refetchInterval: 60_000 });
  const paid = useQuery({ queryKey: ['rm-paid', workspace.id], queryFn: () => api.get<Paid>(`${rmBase(workspace.id)}/paid-clients`) });
  return (
    <>
      <PageHeader title="Callers" description="RMDialer employees, their calls today, and paid clients." />
      {team.isLoading ? (
        <Spinner />
      ) : team.error ? (
        <LoadError error={team.error} onRetry={() => void team.refetch()} />
      ) : !team.data?.items.length ? (
        <Card><EmptyState title="No employees yet">They are imported from RMDialer when the API token is connected.</EmptyState></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {team.data.items.map((c) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{c.name}</p>
                  <p className="text-xs text-slate-500">{formatPhone(c.mobile)}</p>
                </div>
                {c.user ? <Badge tone="green">{c.user}</Badge> : <Badge>Not linked</Badge>}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div><dt className="text-xs text-slate-500">Calls today</dt><dd className="tabular-nums">{c.callsToday}</dd></div>
                <div><dt className="text-xs text-slate-500">Talk today</dt><dd className="tabular-nums">{duration(c.talkSecondsToday)}</dd></div>
                <div><dt className="text-xs text-slate-500">Leads assigned</dt><dd className="tabular-nums">{c.leadsAssigned}</dd></div>
                <div><dt className="text-xs text-slate-500">Overdue follow-ups</dt><dd className={c.overdueFollowups ? 'text-red-600 tabular-nums' : 'tabular-nums'}>{c.overdueFollowups}</dd></div>
              </dl>
            </Card>
          ))}
        </div>
      )}
      {paid.data && paid.data.totals.clients > 0 && (
        <>
          <h2 className="mt-8 mb-3 text-lg font-medium text-ink">Paid clients</h2>
          <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Clients" value={paid.data.totals.clients} />
            <Kpi label="Active packages" value={paid.data.totals.active} />
            <Kpi label="Collected" value={inr(paid.data.totals.collected)} />
            <Kpi label="Still due" value={inr(paid.data.totals.pipeline)} />
          </div>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                <tr>{['Client', 'Package', 'Paid', 'Due', 'Expires', 'Added by'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {paid.data.items.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3 py-2"><span className="block font-medium">{p.name ?? '—'}</span><span className="text-xs text-slate-500">{formatPhone(p.phone)}</span></td>
                    <td className="px-3 py-2">{p.package ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums">{inr(p.paidAmount ?? 0)} / {inr(p.finalAmount ?? 0)}</td>
                    <td className={p.due ? 'px-3 py-2 text-amber-700 tabular-nums' : 'px-3 py-2 tabular-nums'}>{inr(p.due)}</td>
                    <td className="px-3 py-2">{when(p.expiryDate)} {p.renewalSoon && <Badge tone="amber">Renew soon</Badge>}</td>
                    <td className="px-3 py-2 text-slate-600">{p.addedBy ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}
