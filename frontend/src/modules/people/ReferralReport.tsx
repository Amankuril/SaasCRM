import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ChartCard } from '../../components/charts';
import { LoadError, Spinner } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { dayLabel, feeMoney } from '../fees/shared';

interface Report {
  currency: string;
  /** `received` is only there for people who may see money. */
  referrers: { id: string | null; name: string; people: number; joined: number; received?: number }[];
}

/** Who sent people in this period, and what came of it. */
export function ReferralReport({ from, to }: { from: string; to: string }) {
  const { workspace } = useWorkspace();
  const education = workspace.panel === 'education';
  const q = useQuery({ queryKey: ['people', workspace.id, 'referrals', 'report', from, to], queryFn: () => api.get<Report>(`/workspaces/${workspace.id}/panel/referrals/report?${new URLSearchParams({ from, to })}`), placeholderData: keepPreviousData });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the referrals')} onRetry={() => void q.refetch()} />;
  const { referrers, currency } = q.data;
  const money = referrers[0]?.received !== undefined;
  return (
    <ChartCard title={tr('Referrals')} range={tr('{from} to {to}', { from: dayLabel(from), to: dayLabel(to) })} empty={!referrers.length && tr('Nobody was referred in this period.')}>
      <div className="-mx-5 overflow-x-auto px-5">
        <table className="w-full min-w-[26rem] text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-500">
              <th className="py-2 text-left font-medium">{tr('Referred by')}</th>
              <th className="px-2 py-2 text-right font-medium">{tr('People sent')}</th>
              <th className="px-2 py-2 text-right font-medium">{education ? tr('Admitted') : tr('Came in')}</th>
              {money && <th className="py-2 pl-2 text-right font-medium">{tr('Received so far')}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {referrers.map((r, i) => (
              <tr key={r.id ?? i}>
                <td className="py-2 text-slate-800">{r.id ? <Link className="hover:underline" to={`/w/${workspace.id}/${education ? 'education/students' : 'practice/patients'}/${r.id}`}>{r.name}</Link> : tr(r.name)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.people}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.joined}</td>
                {money && <td className="py-2 pl-2 text-right tabular-nums">{feeMoney(r.received ?? 0, currency)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartCard>
  );
}
