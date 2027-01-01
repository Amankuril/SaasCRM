import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Banknote } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, EmptyState, Input, LoadError, Spinner, Tabs, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { InvoiceDrawer } from './InvoiceDrawer';
import { FeeBadge, dayLabel, feeMoney, useFeeAccess, type FeeInvoice } from './shared';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'due', label: 'Due' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'paid', label: 'Paid' },
  { value: 'closed', label: 'Cancelled & refunded' },
] as const;
type Filter = (typeof FILTERS)[number]['value'];

/**
 * Bills with their detail panel. With `subjectId`: only those of one student or patient, for
 * their profile. Shows nothing to people who may not see money.
 */
export function InvoiceList({ subjectId, first, bill = null }: { subjectId?: string; /** Status to start with. */ first?: string | null; /** Bill to open at once. */ bill?: string | null }) {
  const { workspace } = useWorkspace();
  const { view } = useFeeAccess();
  const [status, setStatus] = useState<Filter>(FILTERS.find((x) => x.value === first)?.value ?? 'all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(bill);
  const params = new URLSearchParams({ status, page: String(page), ...(search.trim() ? { q: search.trim() } : {}), ...(subjectId ? { subjectId } : {}) });
  const q = useQuery({
    queryKey: ['fees', workspace.id, 'invoices', params.toString()],
    queryFn: () => api.get<{ invoices: FeeInvoice[]; total: number; pages: number }>(`/workspaces/${workspace.id}/fees/invoices?${params}`),
    placeholderData: keepPreviousData,
    enabled: view,
  });
  if (!view) return null;
  const filtered = status !== 'all' || !!search.trim();
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-full min-w-0">
          <Tabs label={tr('Bill status')} value={status} onChange={(v) => (setStatus(v), setPage(1))} tabs={FILTERS.map((x) => ({ value: x.value, label: tr(x.label) }))} />
        </div>
        {!subjectId && <Input type="search" className="w-full sm:w-64" aria-label={tr('Search bills')} placeholder={tr('Name, title or bill number')} value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} />}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the bills')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className={cn('overflow-hidden transition-opacity', q.isPlaceholderData && 'opacity-60')}>
          {!q.data.invoices.length ? (
            <EmptyState icon={<Banknote className="size-5" />} title={filtered ? tr('No bills match') : tr('No bills yet')}>
              {filtered ? tr('Try another status or search.') : workspace.panel === 'education' ? tr('Bills appear here when a student gets a fee plan.') : tr('Bills appear here when you bill a visit or a package.')}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {q.data.invoices.map((i) => (
                <li key={i.id}>
                  <button type="button" onClick={() => setOpenId(i.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{subjectId ? i.title : i.subjectName}</span>
                      <span className="block truncate text-xs text-slate-500">
                        #{i.number}
                        {!subjectId && ` · ${i.title}`}
                      </span>
                    </span>
                    <span className="hidden w-28 shrink-0 text-xs text-slate-500 sm:block">{i.balance > 0 && tr('Due {date}', { date: dayLabel(i.dueDate) })}</span>
                    <span className="min-w-20 shrink-0 text-right sm:min-w-28">
                      <span className="block font-medium text-ink tabular-nums">{feeMoney(i.total, i.currency)}</span>
                      {i.balance > 0 && i.balance !== i.total && <span className="block text-xs text-slate-500 tabular-nums">{tr('{amount} left', { amount: feeMoney(i.balance, i.currency) })}</span>}
                      {i.balance > 0 && <span className="block text-xs text-slate-500 sm:hidden">{dayLabel(i.dueDate)}</span>}
                    </span>
                    <span className="flex w-20 shrink-0 justify-end">
                      <FeeBadge invoice={i} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {!!q.data && q.data.pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tr('Previous')}
          </Button>
          <span className="tabular-nums">
            {tr('Page {page} of {pages}', { page, pages: q.data.pages })}
          </span>
          <Button variant="secondary" disabled={page >= q.data.pages} onClick={() => setPage(page + 1)}>
            {tr('Next')}
          </Button>
        </div>
      )}
      {openId && <InvoiceDrawer key={openId} id={openId} onOpen={setOpenId} onClose={() => setOpenId(null)} />}
    </>
  );
}
