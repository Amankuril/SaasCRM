import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PhoneOutgoing, Square } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, LoadError, Select, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { feeMoney } from '../../modules/fees/shared';
import { KIND_LABEL, badgeOf, callLength, type AiCallDetail, type AiCallRow, type RunRow } from './shared';

const SHOW = { all: 'All calls', waiting: 'Waiting and in progress', answered: 'Finished', not_called: 'Not called' } as const;
type Page = { calls: AiCallRow[]; more: string | null };

export function CallsView({ currency, canStop, runId }: { currency: string; canStop: boolean; runId?: string }) {
  const { workspace } = useWorkspace();
  const [show, setShow] = useState<keyof typeof SHOW>('all');
  const [open, setOpen] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: ['ai-calls', workspace.id, 'calls', show, runId ?? ''],
    queryFn: ({ pageParam }) => api.get<Page>(`/workspaces/${workspace.id}/ai-calls/calls?${new URLSearchParams({ show, ...(runId ? { runId } : {}), ...(pageParam ? { before: pageParam } : {}) })}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.more ?? undefined,
  });
  const calls = q.data?.pages.flatMap((p) => p.calls) ?? [];
  return (
    <>
      <Select aria-label="Show" className="mb-3 w-full sm:w-60" value={show} onChange={(e) => setShow(e.target.value as keyof typeof SHOW)}>
        {Object.entries(SHOW).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </Select>
      <Card>
        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} what="the calls" onRetry={() => void q.refetch()} />
        ) : !calls.length ? (
          <EmptyState icon={<PhoneOutgoing className="size-5" />} title="No calls here">Calls appear as soon as they are planned, with the reason when someone was not called.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {calls.map((c) => {
              const [label, tone] = badgeOf(c);
              return (
                <li key={c.id}>
                  <button type="button" onClick={() => setOpen(c.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left text-sm hover:bg-slate-50">
                    <span className="min-w-0 flex-1 basis-44">
                      <span className="block truncate font-medium text-ink">{c.name}</span>
                      <span className="block text-xs text-slate-500">{c.kindLabel}{c.reason ? `. ${c.reason}` : ''}</span>
                    </span>
                    <span className="text-xs text-slate-500 tabular-nums">{c.nextAt ? `Next try ${formatDate(c.nextAt, true)}` : formatDate(c.at, true)}</span>
                    <span className="w-20 text-right text-xs text-slate-500 tabular-nums">{c.seconds ? callLength(c.seconds) : ''}</span>
                    <Badge tone={tone}>{label}</Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {q.hasNextPage && <div className="mt-3 text-center"><Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Show more</Button></div>}
      {open && <CallDetail id={open} currency={currency} canStop={canStop} onClose={() => setOpen(null)} />}
    </>
  );
}

function CallDetail({ id, currency, canStop, onClose }: { id: string; currency: string; canStop: boolean; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['ai-calls', workspace.id, 'call', id], queryFn: () => api.get<{ call: AiCallDetail }>(`/workspaces/${workspace.id}/ai-calls/calls/${id}`) });
  const stop = useMutation({
    mutationFn: () => api.post<{ stopped: number; talking: number }>(`/workspaces/${workspace.id}/ai-calls/calls/${id}/stop`),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['ai-calls', workspace.id] });
      if (r.talking) toast.info('This call is in progress and cannot be ended from here. It will not be tried again.');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const c = q.data?.call;
  return (
    <Modal title={c ? c.name : 'Call'} onClose={onClose} wide>
      {q.error ? <Alert>{errorMessage(q.error)}</Alert> : !c ? <Spinner /> : (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={badgeOf(c)[1]}>{badgeOf(c)[0]}</Badge>
            <span className="text-slate-600">{c.kindLabel}, {formatPhone(c.phone)}</span>
            <Link className="font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/contacts/${c.contactId}`}>Open contact</Link>
          </div>
          {c.reason && <p className="text-slate-600">{c.reason}</p>}
          {c.note && <p className="text-slate-600">Note from the call: {c.note}</p>}
          {c.summary && <Part title="Summary"><p className="whitespace-pre-wrap text-slate-700">{c.summary}</p></Part>}
          {c.recording && <Part title="Recording"><audio controls preload="none" className="w-full" src={c.recording} /></Part>}
          {c.transcript && <Part title="Transcript"><p className="max-h-80 overflow-y-auto rounded-xl bg-slate-50 p-3 whitespace-pre-wrap text-slate-700">{c.transcript}</p></Part>}
          {c.transcript === undefined && c.status === 'done' && <p className="text-xs text-slate-500">Owners and admins can read the transcript and play the recording.</p>}
          {c.attempts.length > 0 && (
            <Part title="Tries">
              <ul className="space-y-1 text-slate-600">
                {c.attempts.map((a, i) => <li key={i} className="tabular-nums">{formatDate(a.at, true)}: {a.result ?? 'in progress'}{a.seconds ? `, ${callLength(a.seconds)}` : ''}{a.cost ? `, ${feeMoney(a.cost, currency)}` : ''}</li>)}
              </ul>
            </Part>
          )}
          {c.whatsapp && <p className="text-slate-600">WhatsApp message after the call: {c.whatsapp}</p>}
          {c.taskId && <Link className="font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/audience/tasks`}>A follow-up task was made</Link>}
          {canStop && ['queued', 'placing', 'calling'].includes(c.status) && <div><Button variant="secondary" loading={stop.isPending} onClick={() => stop.mutate()}><Square className="size-4" /> Stop this call</Button></div>}
        </div>
      )}
    </Modal>
  );
}
const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section>
    <h3 className="mb-1.5 font-semibold text-ink">{title}</h3>
    {children}
  </section>
);

export function RunsView({ currency }: { currency: string }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<RunRow | null>(null);
  const q = useQuery({ queryKey: ['ai-calls', workspace.id, 'runs'], queryFn: () => api.get<{ runs: RunRow[] }>(`/workspaces/${workspace.id}/ai-calls/runs`) });
  const stop = useMutation({ mutationFn: (id: string) => api.post(`/workspaces/${workspace.id}/ai-calls/runs/${id}/stop`), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ai-calls', workspace.id] }), onError: (e) => toast.error(errorMessage(e)) });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="the lists" onRetry={() => void q.refetch()} />;
  if (!q.data.runs.length) return <Card><EmptyState icon={<PhoneOutgoing className="size-5" />} title="No lists called yet">Choose people, see the count and the cost, then start.</EmptyState></Card>;
  return (
    <>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {q.data.runs.map((r) => (
          <Card key={r.id} className="p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-semibold text-ink">{r.name}</p>
                <p className="text-xs text-slate-500">{KIND_LABEL[r.kind]}{r.startedAt ? `, started ${formatDate(r.startedAt, true)}` : ''}{r.by ? ` by ${r.by}` : ''}</p>
              </div>
              <Badge tone={r.status === 'running' ? 'blue' : r.status === 'finished' ? 'green' : 'gray'}>{r.status === 'running' ? 'Running' : r.status === 'finished' ? 'Finished' : 'Stopped'}</Badge>
            </div>
            <p className="mt-3 text-slate-600 tabular-nums">{r.done} finished, {r.waiting} waiting, {r.notCalled} not called, of {r.total}. Cost {feeMoney(r.cost, currency)}.</p>
            <div className="mt-3 flex gap-2">
              <Button variant="secondary" onClick={() => setOpen(r)}>See calls</Button>
              {r.status === 'running' && <Button variant="secondary" loading={stop.isPending && stop.variables === r.id} onClick={() => confirmThen(`Stop calling "${r.name}"?`, () => stop.mutate(r.id), 'Stop')}><Square className="size-4" /> Stop</Button>}
            </div>
          </Card>
        ))}
      </div>
      {open && <Modal title={open.name} wide onClose={() => setOpen(null)}><CallsView currency={currency} canStop runId={open.id} /></Modal>}
    </>
  );
}
