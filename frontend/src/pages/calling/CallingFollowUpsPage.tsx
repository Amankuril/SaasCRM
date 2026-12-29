import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, PhoneCall, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Badge, Button, Card, EmptyState, Input, LoadError, PageHeader, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { useClickToCall } from './CallPanel';
import { LeadDrawer } from './LeadDrawer';
import { StatusPill, rmBase, useRmSettings, when } from './shared';

type Bucket = 'overdue' | 'today' | 'upcoming' | 'done';
interface Row { id: string; contactId: string; name: string; phone: string | null; status: string | null; dueAt: string; note: string; owner: string | null; done: boolean; source: string }

export function CallingFollowUpsPage() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const bucket = (params.get('bucket') ?? 'today') as Bucket;
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const statuses = useRmSettings().data?.integration.statuses;
  const list = useQuery({ queryKey: ['rm-followups', workspace.id, bucket, q], queryFn: () => api.get<{ counts: Record<Bucket, number>; items: Row[] }>(`${rmBase(workspace.id)}/followups?bucket=${bucket}&q=${encodeURIComponent(q)}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  const done = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; done: boolean }) => api.patch(`${rmBase(workspace.id)}/followups/${p.id}`, { done: p.done }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['rm-followups', workspace.id] }) });
  const call = useClickToCall();
  const c = list.data?.counts;
  return (
    <>
      <PageHeader title="Follow-ups" description="Everyone you promised to call back. You get a reminder in the bell when one is due." />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <Tabs
          label="Follow-up buckets"
          value={bucket}
          onChange={(v) => setParams({ bucket: v }, { replace: true })}
          tabs={[
            { value: 'overdue', label: 'Overdue', count: c?.overdue },
            { value: 'today', label: 'Today', count: c?.today },
            { value: 'upcoming', label: 'Upcoming', count: c?.upcoming },
            { value: 'done', label: 'Done', count: c?.done },
          ]}
        />
        <Input className="w-full sm:w-56" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search follow-ups" />
      </div>
      {(done.error || call.error) && <div className="mb-3"><Alert>{errorMessage(done.error ?? call.error)}</Alert></div>}
      {call.isSuccess && <div className="mb-3"><Alert tone="success">{call.data?.message ?? 'Ringing your phone.'}</Alert></div>}
      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data?.items.length ? (
        <Card><EmptyState title={bucket === 'overdue' ? 'Nothing overdue' : 'No follow-ups here'} /></Card>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {list.data.items.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(f.contactId)}>
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium text-ink">{f.name}</span>
                    <StatusPill status={f.status} statuses={statuses} />
                    {f.source === 'rmdialer' && <Badge>RMDialer</Badge>}
                    {f.source === 'automation' && <Badge tone="blue">Automation</Badge>}
                  </span>
                  <span className="block text-xs text-slate-500">
                    {formatPhone(f.phone)} {f.owner && `· ${f.owner}`}
                  </span>
                  {f.note && <span className="mt-0.5 block text-slate-600">{f.note}</span>}
                </button>
                <span className={cn('w-36 text-right text-xs', !f.done && new Date(f.dueAt) < new Date() ? 'font-medium text-red-600' : 'text-slate-500')}>{when(f.dueAt)}</span>
                {can('messages:send') && f.phone && !f.done && (
                  <Button variant="secondary" onClick={() => call.mutate({ contactId: f.contactId })}>
                    <PhoneCall className="size-4" /> Call
                  </Button>
                )}
                {can('contacts:manage') && (
                  <Button variant="ghost" onClick={() => done.mutate({ id: f.id, done: !f.done })} aria-label={f.done ? 'Reopen' : 'Mark done'}>
                    {f.done ? <Undo2 className="size-4" /> : <Check className="size-4" />}
                    {f.done ? 'Reopen' : 'Done'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
