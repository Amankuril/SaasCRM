import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Receipt } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Skeleton } from '../../components/feedback';
import { Alert, Card, EmptyState, Input, LinkButton, LoadError, PageHeader, Spinner, Tabs, cn } from '../../components/ui';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { InvoiceList } from './InvoiceList';
import { METHOD_LABEL, feeMoney, todayIn, useFeeAccess, type FeeMethod, type FeePayment } from './shared';

interface Summary {
  currency: string;
  due: { total: number; today: number; overdue: number; overdueCount: number; ageing: { upTo30: number; upTo60: number; older: number } };
  collected: { today: number; month: number; byMethod: Partial<Record<FeeMethod, number>> };
}

/** Fees (Education) or Billing (Clinic). */
export function FeesPages() {
  const { workspace, can } = useWorkspace();
  const access = useFeeAccess();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'closing' ? 'closing' : 'bills';
  if (!access.view) return <NotFoundPage message="You don't have access to this page." />;
  const education = workspace.panel === 'education';
  return (
    <>
      <PageHeader title={education ? 'Fees' : 'Billing'} description={education ? 'Installments, payments, receipts and pending fees.' : 'Bills, part payments, receipts, refunds and dues.'} />
      {!access.included && (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <Alert tone="info">Your plan does not include {education ? 'fees' : 'billing'}. Existing bills stay readable; choose the Growth plan or higher to add bills and record payments.</Alert>
          {can('billing:manage') && <LinkButton variant="primary" to={`/w/${workspace.id}/billing`}>See plans</LinkButton>}
        </div>
      )}
      <SummaryCards />
      <div className="mb-4">
        <Tabs label="View" value={tab} onChange={(v) => setParams(v === 'bills' ? {} : { tab: v }, { replace: true })} tabs={[{ value: 'bills', label: 'Bills' }, { value: 'closing', label: 'Daily closing' }]} />
      </div>
      {tab === 'bills' ? <InvoiceList /> : <DailyClosing />}
    </>
  );
}

function SummaryCards() {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['fees', workspace.id, 'summary'], queryFn: () => api.get<Summary>(`/workspaces/${workspace.id}/fees/summary`) });
  if (q.error) return <LoadError error={q.error} what="the totals" onRetry={() => void q.refetch()} />;
  if (!q.data) return <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>;
  const { due, collected, currency } = q.data;
  const m = (n: number) => feeMoney(n, currency);
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat label="Collected today" value={m(collected.today)} />
        <Stat label="Collected this month" value={m(collected.month)} />
        <Stat label="Left to collect" value={m(due.total)} note={due.today > 0 ? `${m(due.today)} due today` : undefined} />
        <Stat label="Overdue" value={m(due.overdue)} note={`${due.overdueCount} ${due.overdueCount === 1 ? 'bill' : 'bills'}`} alert={due.overdue > 0} />
      </div>
      {due.overdue > 0 && (
        <Card className="mb-6 p-4">
          <h2 className="text-sm font-medium text-ink">Overdue by age</h2>
          <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
            {([['1–30 days', due.ageing.upTo30], ['31–60 days', due.ageing.upTo60], ['Over 60 days', due.ageing.older]] as const).map(([label, n]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="mt-0.5 truncate font-medium text-ink tabular-nums">{m(n)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </>
  );
}

function Stat({ label, value, note, alert = false }: { label: string; value: string; note?: string; alert?: boolean }) {
  return (
    <Card className="min-w-0 p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cn('mt-1 truncate text-lg font-medium tabular-nums sm:text-2xl', alert ? 'text-red-600' : 'text-ink')}>{value}</p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </Card>
  );
}

type DayPayment = FeePayment & { subjectName: string; title: string; number: number | null };

function DailyClosing() {
  const { workspace } = useWorkspace();
  const today = todayIn(workspace.timezone);
  const [day, setDay] = useState(today);
  const q = useQuery({ queryKey: ['fees', workspace.id, 'payments', day], queryFn: () => api.get<{ currency: string; payments: DayPayment[] }>(`/workspaces/${workspace.id}/fees/payments?day=${day}`), placeholderData: keepPreviousData });
  const totals = new Map<FeeMethod, number>();
  for (const p of q.data?.payments ?? []) totals.set(p.method, (totals.get(p.method) ?? 0) + (p.type === 'refund' ? -p.amount : p.amount));
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  const currency = q.data?.currency ?? workspace.currency;
  return (
    <>
      <label className="mb-4 flex items-center gap-3 text-sm font-medium text-slate-700">
        Day <Input type="date" className="w-44" max={today} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
      </label>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what="this day" onRetry={() => void q.refetch()} />
      ) : !q.data.payments.length ? (
        <Card>
          <EmptyState icon={<Receipt className="size-5" />} title="No payments on this day" />
        </Card>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_18rem]">
          <Card className="overflow-hidden">
            <ul className="divide-y divide-slate-100 text-sm">
              {q.data.payments.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{p.subjectName}</span>
                    <span className="block truncate text-xs text-slate-500">{[p.title, `receipt ${p.receipt}`, p.by].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cn('block tabular-nums', p.type === 'refund' ? 'text-red-600' : 'text-ink')}>{p.type === 'refund' && '−'}{feeMoney(p.amount, currency)}</span>
                    <span className="block text-xs text-slate-500">{p.mistake ? 'Correction, ' : p.type === 'refund' ? 'Refund, ' : ''}{METHOD_LABEL[p.method]}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="order-first p-4 text-sm lg:order-none">
            <h2 className="font-medium text-ink">Total of the day</h2>
            <dl className="mt-3 space-y-2 [&>div]:flex [&>div]:justify-between [&_dd]:tabular-nums">
              {[...totals].map(([method, n]) => <div key={method}><dt className="text-slate-500">{METHOD_LABEL[method]}</dt><dd>{feeMoney(n, currency)}</dd></div>)}
              <div className="border-t border-slate-200 pt-2 font-medium text-ink"><dt>Total, less refunds</dt><dd>{feeMoney(sum, currency)}</dd></div>
            </dl>
          </Card>
        </div>
      )}
    </>
  );
}
