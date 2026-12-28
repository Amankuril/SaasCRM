import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Download, Headphones, Search } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Modal } from '../../components/crm';
import { Alert, Button, Card, EmptyState, Input, LoadError, PageHeader, Select, Spinner, Toggle, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { LeadDrawer } from './LeadDrawer';
import { RecordingPlayer } from './RecordingPlayer';
import { CALL_STATE, OutcomeForm } from './CallPanel';
import { CALL_TYPE_LABEL, CALL_TYPE_TONE, RANGES, StatusPill, duration, rmBase, useRmSettings, when, type CallRow, useCallingSettings } from './shared';

export function CallLogsPage() {
  const { workspace, can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const settings = useRmSettings();
  const s = settings.data;
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const query = new URLSearchParams(params);
  if (!query.get('range')) query.set('range', 'today');
  const list = useQuery({ queryKey: ['rm-calls', workspace.id, query.toString()], queryFn: () => api.get<{ items: CallRow[]; total: number; page: number; limit: number }>(`${rmBase(workspace.id)}/calls?${query}`), placeholderData: keepPreviousData, refetchInterval: 30_000 });
  const exportCsv = useMutation({ mutationFn: () => api.download(`${rmBase(workspace.id)}/calls?${query}&format=csv`, 'call-logs.csv') });
  const lines = [s?.integration.lineLabels.sim0, s?.integration.lineLabels.sim1].filter(Boolean) as string[];
  const page = Number(params.get('page') ?? 1);
  const outcomes = useCallingSettings().data?.outcomes ?? [];
  const [noting, setNoting] = useState<CallRow | null>(null);
  const d = list.data;
  return (
    <>
      <PageHeader
        title="Call logs"
        description="Every call made from here or from a connected calling app, with its outcome."
        actions={
          can('contacts:export') && (
            <Button variant="secondary" loading={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
              <Download className="size-4" /> Export
            </Button>
          )
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-slate-400" />
          <Input className="pl-8" placeholder="Name or number" defaultValue={params.get('q') ?? ''} onKeyDown={(e) => e.key === 'Enter' && set('q', (e.target as HTMLInputElement).value)} aria-label="Search calls" />
        </div>
        <Select className="w-36" aria-label="Date" value={query.get('range') ?? 'today'} onChange={(e) => set('range', e.target.value)}>
          {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </Select>
        <Select className="w-36" aria-label="Call type" value={params.get('type') ?? ''} onChange={(e) => set('type', e.target.value)}>
          <option value="">All types</option>
          <option value="incoming">Incoming</option>
          <option value="outgoing">Outgoing</option>
          <option value="missed,rejected">Missed</option>
        </Select>
        <Select className="w-36" aria-label="Line" value={params.get('line') ?? ''} onChange={(e) => set('line', e.target.value)}>
          <option value="">All lines</option>
          {lines.map((l) => <option key={l}>{l}</option>)}
        </Select>
        <Select className="w-40" aria-label="Employee" value={params.get('employee') ?? ''} onChange={(e) => set('employee', e.target.value)}>
          <option value="">All employees</option>
          {s?.employees.map((e) => <option key={e.rmUserId} value={e.rmUserId}>{e.name}</option>)}
        </Select>
        <Select className="w-40" aria-label="Duration" value={params.get('minDuration') ?? ''} onChange={(e) => set('minDuration', e.target.value)}>
          <option value="">Any duration</option>
          <option value="30">Over 30 seconds</option>
          <option value="60">Over 1 minute</option>
          <option value="300">Over 5 minutes</option>
        </Select>
        <Select className="w-36" aria-label="Recording" value={params.get('recording') ?? ''} onChange={(e) => set('recording', e.target.value)}>
          <option value="">Recording?</option>
          <option value="yes">With recording</option>
          <option value="no">No recording</option>
        </Select>
        <Select className="w-44" aria-label="Outcome" value={params.get('outcome') ?? ''} onChange={(e) => set('outcome', e.target.value)}>
          <option value="">Any outcome</option>
          {outcomes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          <option value="none">No outcome yet</option>
        </Select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <Toggle checked={params.get('unique') === 'true'} onChange={(v) => set('unique', v ? 'true' : '')} label="One row per number" /> One row per number
        </label>
      </div>
      {exportCsv.error && <div className="mb-3"><Alert>{errorMessage(exportCsv.error)}</Alert></div>}
      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : !d?.items.length ? (
        <Card><EmptyState title="No calls in this period">Change the date or filters.</EmptyState></Card>
      ) : (
        <Card className="relative overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Contact</th>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 text-right font-medium">Duration</th>
                <th className="px-3 py-2 font-medium">Employee</th>
                <th className="px-3 py-2 font-medium">Line</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Outcome</th>
                <th className="px-3 py-2 font-medium"><span className="sr-only">Recording</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.items.map((c) => (
                <tr key={c.id} className="align-top">
                  <td className={`px-3 py-2 text-xs font-medium ${CALL_TYPE_TONE[c.type] ?? ''}`}>{CALL_TYPE_LABEL[c.type] ?? c.type}</td>
                  <td className="px-3 py-2">
                    <button className="text-left" onClick={() => c.contactId && setOpen(c.contactId)}>
                      <span className="block font-medium text-ink">{c.name}</span>
                      <span className="text-xs text-slate-500">{formatPhone(c.phone)}</span>
                    </button>
                    {playing === c.id && <RecordingPlayer id={c.id} />}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{when(c.at)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.connected ? duration(c.duration) : '—'}</td>
                  <td className="px-3 py-2 text-slate-600">{c.employee ?? '—'}</td>
                  <td className="px-3 py-2 text-slate-600">{c.line ?? '—'}</td>
                  <td className="px-3 py-2">{c.status ? <StatusPill status={c.status} statuses={s?.integration.statuses} /> : '—'}</td>
                  <td className="max-w-52 px-3 py-2">
                    <button className="block max-w-full truncate text-left text-brand-700 hover:underline" title={c.outcomeNote ?? undefined} onClick={() => setNoting(c)}>
                      {c.outcome ? (outcomes.find((o) => o.key === c.outcome)?.label ?? c.outcome) : 'Add outcome'}
                    </button>
                    {c.outcomeNote && <span className="block truncate text-xs text-slate-500">{c.outcomeNote}</span>}
                    {c.state && c.state !== 'completed' && <span className="block text-xs text-slate-500">{CALL_STATE[c.state] ?? c.state}</span>}
                  </td>
                  <td className="px-3 py-2">
                    {c.hasRecording && (
                      <button className="rounded p-1 text-brand-700 hover:bg-slate-100" onClick={() => setPlaying(playing === c.id ? null : c.id)} aria-label="Play recording">
                        <Headphones className="size-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.total > d.limit && (
            <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-sm text-slate-500">
              <span>{(page - 1) * d.limit + 1}–{Math.min(page * d.limit, d.total)} of {d.total}</span>
              <span className="flex gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</Button>
                <Button variant="secondary" disabled={page * d.limit >= d.total} onClick={() => set('page', String(page + 1))}>Next</Button>
              </span>
            </div>
          )}
        </Card>
      )}
      {noting && (
        <Modal title={`Outcome: ${noting.name}`} onClose={() => setNoting(null)}>
          <OutcomeForm call={noting} onDone={() => setNoting(null)} />
        </Modal>
      )}
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
