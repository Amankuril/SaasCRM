import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useState } from 'react';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Badge, Button, Card, EmptyState, LoadError, PageHeader, Tabs } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatInZone } from '../../lib/options';
import { PLATFORM, SetupNotice, socialBase, type Platform } from './shared';

type Status = 'received' | 'processing' | 'done' | 'skipped' | 'failed';
interface Entry {
  id: string;
  platform: Platform;
  kind: 'comment' | 'message';
  person: string | null;
  text: string;
  at: string;
  status: Status;
  reason: string | null;
  rule: string | null;
  actions: { kind: 'public' | 'private' | 'message'; status: string; text: string; error: string | null }[];
  stopped: boolean;
  humanUntil: string | null;
}
const STATUS: Record<Status, { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  received: { label: 'Waiting', tone: 'amber' },
  processing: { label: 'Answering', tone: 'blue' },
  done: { label: 'Answered', tone: 'green' },
  skipped: { label: 'Not answered', tone: 'gray' },
  failed: { label: 'Failed', tone: 'red' },
};
const ACTION = { public: 'Under the comment', private: 'Private message', message: 'Private message' };
const RESULT: Record<string, string> = { sent: '', retry: ' (trying again)', failed: ' (not sent)', unconfirmed: ' (may not have arrived)', sending: ' (sending)', waiting: ' (waiting)' };

/** Social > Activity: every comment and message that came in, and what happened with it. */
export function SocialActivityPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<Status | 'all'>('all');
  const [page, setPage] = useState(1);
  const base = `${socialBase(workspace.id)}/activity`;
  const list = useQuery({ queryKey: ['social', workspace.id, 'activity', status, page], queryFn: () => api.get<{ total: number; events: Entry[] }>(`${base}?page=${page}${status === 'all' ? '' : `&status=${status}`}`), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const take = useMutation({ mutationFn: (v: { id: string; on: boolean }) => api.post(`${base}/${v.id}/takeover`, { on: v.on }), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'activity'] }), onError: (e) => toast.error(e), meta: { done: 'Saved.' } });
  return (
    <>
      <PageHeader title="Activity" description="Comments and messages that came in, and how the rules answered." />
      <SetupNotice needsPage features={[]} />
      <Tabs label="Status" value={status} onChange={(v) => (setStatus(v), setPage(1))} tabs={[{ value: 'all' as const, label: 'All' }, ...(['done', 'skipped', 'failed'] as const).map((k) => ({ value: k, label: STATUS[k].label }))]} />
      <Card className="mt-3">
        {list.isPending ? (
          <SkeletonRows />
        ) : list.error ? (
          <LoadError error={list.error} onRetry={() => void list.refetch()} what="the activity" />
        ) : !list.data.events.length ? (
          <EmptyState icon={<History className="size-6" strokeWidth={1.5} />} title="Nothing here">New comments and messages of your active Pages appear here.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{e.person ?? 'Somebody'}</span>
                    <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
                    {e.stopped && <Badge>Asked to stop</Badge>}
                  </p>
                  <p className="mt-1 break-words text-slate-700">{e.text || 'No text'}</p>
                  {e.actions.map((a, i) => (
                    <p key={i} className="mt-1 break-words text-slate-500">
                      {ACTION[a.kind]}
                      {RESULT[a.status] ?? ''}: {a.text}
                      {a.error && <span className="block text-red-700">{a.error}</span>}
                    </p>
                  ))}
                  {e.reason && <p className="mt-1 text-xs text-slate-500">{e.reason}</p>}
                  <p className="mt-1 text-xs text-slate-500">
                    {PLATFORM[e.platform]} {e.kind} · {formatInZone(e.at, workspace.timezone)}
                    {e.rule && ` · ${e.rule}`}
                  </p>
                </div>
                {can('messages:send') && !e.stopped && (
                  <Button variant="ghost" loading={take.isPending && take.variables.id === e.id} onClick={() => take.mutate({ id: e.id, on: !e.humanUntil })}>
                    {e.humanUntil ? 'Let the rules answer again' : 'I will answer'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {list.data && list.data.total > 50 && (
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button variant="secondary" disabled={page * 50 >= list.data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      <p className="mt-3 text-sm text-slate-500">“I will answer” stops the rules for that person for 7 days. Answer them on Facebook or Instagram.</p>
    </>
  );
}
