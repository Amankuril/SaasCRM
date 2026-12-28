import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Columns3, Download, List, PhoneCall, Plus, Search, Upload } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { useClickToCall } from './CallPanel';
import { ImportLeads } from './ImportLeads';
import { LeadDrawer } from './LeadDrawer';
import { RANGES, StatusPill, rmBase, useRmSettings, when, type Lead } from './shared';

interface LeadList {
  items: Lead[];
  total: number;
  page: number;
  limit: number;
  statusCounts: { status: string; count: number }[];
  kpis: { leads: number; called: number; connected: number; due: number };
}

export function LeadsPage() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<'table' | 'board'>(() => (localStorage.getItem('rm-leads-view') === 'board' ? 'board' : 'table'));
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const call = useClickToCall();
  const toast = useToast();
  const settings = useRmSettings();
  const statuses = settings.data?.integration.statuses ?? [];
  const employees = settings.data?.employees ?? [];
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const query = new URLSearchParams(params);
  if (view === 'board') query.set('limit', '500');
  const list = useQuery({ queryKey: ['rm-leads', workspace.id, query.toString()], queryFn: () => api.get<LeadList>(`${rmBase(workspace.id)}/leads?${query}`), placeholderData: keepPreviousData });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['rm-leads', workspace.id] });
  const bulk = useMutation({ mutationFn: (b: { action: 'status' | 'push' | 'exclude' | 'assign' | 'audience' | 'dnd'; status?: string; assignedTo?: string | null }) => api.post<{ updated: number }>(`${rmBase(workspace.id)}/leads/bulk`, { ids: selected, ...b }), onSuccess: (r, b) => (setSelected([]), invalidate(), toast.success(b.action === 'audience' ? `${r.updated} lead(s) added to Audience.` : `${r.updated} lead(s) updated.`)) });
  const move = useMutation({ mutationFn: (p: { id: string; status: string }) => api.patch(`${rmBase(workspace.id)}/leads/${p.id}`, { status: p.status }), onSuccess: invalidate });
  const exportCsv = useMutation({ mutationFn: () => api.download(`${rmBase(workspace.id)}/leads?${params}&format=csv`, 'leads.csv') });
  const switchView = (v: 'table' | 'board') => {
    setView(v);
    localStorage.setItem('rm-leads-view', v);
  };
  const d = list.data;
  const page = Number(params.get('page') ?? 1);

  return (
    <>
      <PageHeader
        title="Leads"
        description="People to call. This list is separate from Audience: add someone there only when you choose to."
        actions={
          <>
            <div className="flex rounded-lg border border-slate-300 p-0.5">
              <button className={cn('rounded-md p-1.5', view === 'table' && 'bg-slate-100')} onClick={() => switchView('table')} aria-label="Table view">
                <List className="size-4" />
              </button>
              <button className={cn('rounded-md p-1.5', view === 'board' && 'bg-slate-100')} onClick={() => switchView('board')} aria-label="Board view">
                <Columns3 className="size-4" />
              </button>
            </div>
            {can('contacts:export') && (
              <Button variant="secondary" loading={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
                <Download className="size-4" /> Export
              </Button>
            )}
            {can('contacts:import') && (
              <Button variant="secondary" onClick={() => setImporting(true)}>
                <Upload className="size-4" /> Import
              </Button>
            )}
            {can('contacts:manage') && (
              <Button onClick={() => setAdding(true)}>
                <Plus className="size-4" /> Add lead
              </Button>
            )}
          </>
        }
      />
      {d && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Leads', d.kpis.leads],
            ['Called', d.kpis.called],
            ['Connected', d.kpis.connected],
            ['Follow-ups due', d.kpis.due],
          ].map(([l, v]) => (
            <div key={l} className="rounded-2xl border border-slate-200 bg-surface shadow-card px-4 py-3">
              <p className="text-xs text-slate-500">{l}</p>
              <p className="mt-1 text-xl font-medium tabular-nums">{v}</p>
            </div>
          ))}
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-slate-400" />
          <Input className="pl-8" placeholder="Name, phone or email" defaultValue={params.get('q') ?? ''} onKeyDown={(e) => e.key === 'Enter' && set('q', (e.target as HTMLInputElement).value)} aria-label="Search leads" />
        </div>
        {view === 'table' && (
          <Select className="w-44" aria-label="Status" value={params.get('status') ?? ''} onChange={(e) => set('status', e.target.value)}>
            <option value="">All statuses</option>
            {statuses.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </Select>
        )}
        <Select className="w-40" aria-label="Assigned to" value={params.get('employee') ?? ''} onChange={(e) => set('employee', e.target.value)}>
          <option value="">Anyone</option>
          {employees.map((e) => (
            <option key={e.rmUserId} value={e.rmUserId}>
              {e.name}
            </option>
          ))}
        </Select>
        <Select className="w-40" aria-label="Called" value={params.get('called') ?? ''} onChange={(e) => set('called', e.target.value)}>
          <option value="">Called or not</option>
          <option value="yes">Called</option>
          <option value="no">Not called yet</option>
        </Select>
        <Select className="w-40" aria-label="Follow-up" value={params.get('followup') ?? ''} onChange={(e) => set('followup', e.target.value)}>
          <option value="">Any follow-up</option>
          <option value="due">Due today</option>
          <option value="overdue">Overdue</option>
          <option value="none">No follow-up</option>
        </Select>
        <Select className="w-36" aria-label="Created" value={params.get('range') ?? 'all'} onChange={(e) => set('range', e.target.value === 'all' ? '' : e.target.value)}>
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
        <Select className="w-36" aria-label="Sort" value={params.get('sort') ?? 'newest'} onChange={(e) => set('sort', e.target.value)}>
          <option value="newest">Newest</option>
          <option value="last_call">Last call</option>
          <option value="next_followup">Next follow-up</option>
          <option value="name">Name</option>
        </Select>
      </div>

      {selected.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
          <span>{selected.length} selected</span>
          <Select className="w-44" aria-label="Set status" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'status', status: e.target.value })}>
            <option value="">Set status…</option>
            {statuses.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </Select>
          {can('conversations:assign') && (
            <Select className="w-44" aria-label="Assign to" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'assign', assignedTo: e.target.value === '-' ? null : e.target.value })}>
              <option value="">Assign to…</option>
              {employees.map((e) => <option key={e.rmUserId} value={e.rmUserId}>{e.name}</option>)}
              <option value="-">Nobody</option>
            </Select>
          )}
          <Button variant="secondary" onClick={() => bulk.mutate({ action: 'audience' })} loading={bulk.isPending}>
            Add to Audience
          </Button>
          <Button variant="ghost" onClick={() => bulk.mutate({ action: 'dnd' })}>Do not call</Button>
          {settings.data?.integration.hasCustomWebhookUrl && (
            <Button variant="ghost" onClick={() => bulk.mutate({ action: 'push' })}>
              Send to RMDialer
            </Button>
          )}
          <Button variant="ghost" onClick={() => bulk.mutate({ action: 'exclude' })}>
            Stop automations
          </Button>
          <Button variant="ghost" onClick={() => setSelected([])}>
            Clear
          </Button>
        </div>
      )}
      {(bulk.error || move.error || exportCsv.error) && <div className="mb-3"><Alert>{errorMessage(bulk.error ?? move.error ?? exportCsv.error)}</Alert></div>}

      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : !d?.items.length ? (
        <Card>
          <EmptyState title={params.size ? 'No leads match' : 'No leads yet'}>{params.size ? 'Try clearing the filters.' : 'Add a lead, or import a CSV or Excel file.'}</EmptyState>
        </Card>
      ) : view === 'board' ? (
        <div className="flex gap-3 overflow-x-auto pb-4">
          {statuses.map((s) => {
            const items = d.items.filter((l) => (l.status ?? 'No status').toLowerCase() === s.name.toLowerCase());
            return (
              <div
                key={s.name}
                className="flex w-64 shrink-0 flex-col rounded-xl bg-slate-50 p-2"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const id = e.dataTransfer.getData('text/plain');
                  if (id && can('contacts:manage')) move.mutate({ id, status: s.name });
                }}
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <StatusPill status={s.name} statuses={statuses} />
                  <span className="text-xs text-slate-500 tabular-nums">{d.statusCounts.find((c) => c.status.toLowerCase() === s.name.toLowerCase())?.count ?? 0}</span>
                </div>
                <div className="space-y-2">
                  {items.map((l) => (
                    <button key={l.id} draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', l.id)} onClick={() => setOpen(l.id)} className="block w-full rounded-lg border border-slate-200 bg-surface p-2.5 text-left text-sm shadow-xs hover:border-slate-300">
                      <span className="block truncate font-medium text-ink">{l.name}</span>
                      <span className="block text-xs text-slate-500">{formatPhone(l.phone)}</span>
                      <span className="mt-1 flex justify-between text-xs text-slate-400">
                        <span className="truncate">{l.assignedTo ?? 'Unassigned'}</span>
                        <span>{l.callCount} calls</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card className="relative overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
              <tr>
                <th className="w-8 px-3 py-2">
                  <input type="checkbox" aria-label="Select all" checked={selected.length === d.items.length} onChange={(e) => setSelected(e.target.checked ? d.items.map((l) => l.id) : [])} />
                </th>
                <th className="px-3 py-2 font-medium">Lead</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 font-medium">Assigned</th>
                <th className="px-3 py-2 text-right font-medium">Calls</th>
                <th className="px-3 py-2 font-medium">Last call</th>
                <th className="px-3 py-2 font-medium">Next follow-up</th>
                <th className="px-3 py-2 font-medium">Latest note</th>
                <th className="px-3 py-2 font-medium"><span className="sr-only">Call</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.items.map((l) => (
                <tr key={l.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(l.id)}>
                  <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${l.name}`} checked={selected.includes(l.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, l.id] : selected.filter((x) => x !== l.id))} />
                  </td>
                  <td className="px-3 py-2">
                    <span className="block font-medium text-ink">{l.name}</span>
                    <span className="text-xs text-slate-500">{formatPhone(l.phone)}</span>
                  </td>
                  <td className="px-3 py-2"><StatusPill status={l.status} statuses={statuses} /></td>
                  <td className="px-3 py-2 text-slate-600">{l.subSource ?? l.source ?? '—'}</td>
                  <td className="px-3 py-2 text-slate-600">{l.assignedTo ?? '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.callCount}</td>
                  <td className="px-3 py-2 text-slate-600">{when(l.lastCallAt)}</td>
                  <td className={cn('px-3 py-2', l.nextFollowupAt && new Date(l.nextFollowupAt) < new Date() ? 'text-red-600' : 'text-slate-600')}>{when(l.nextFollowupAt)}</td>
                  <td className="max-w-56 truncate px-3 py-2 text-slate-500" title={l.latestRemark ?? ''}>{l.latestRemark ?? '—'}</td>
                  <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                    {l.dnd || l.callConsent === 'refused' ? (
                      <span className="text-xs whitespace-nowrap text-red-600">Do not call</span>
                    ) : (
                      can('messages:send') && (
                        <Button variant="secondary" aria-label={`Call ${l.name}`} loading={call.isPending && call.variables?.contactId === l.id} onClick={() => call.mutate({ contactId: l.id })}>
                          <PhoneCall className="size-4" />
                        </Button>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.total > d.limit && (
            <div className="flex items-center justify-between border-t border-slate-200 px-3 py-2 text-sm text-slate-500">
              <span>
                {(page - 1) * d.limit + 1}–{Math.min(page * d.limit, d.total)} of {d.total}
              </span>
              <span className="flex gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</Button>
                <Button variant="secondary" disabled={page * d.limit >= d.total} onClick={() => set('page', String(page + 1))}>Next</Button>
              </span>
            </div>
          )}
        </Card>
      )}
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
      {importing && <ImportLeads onClose={() => setImporting(false)} onDone={invalidate} />}
      {adding && <AddLead onClose={() => setAdding(false)} onDone={(id) => (setAdding(false), invalidate(), setOpen(id))} />}
    </>
  );
}

function AddLead({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const { can } = useWorkspace();
  const settings = useRmSettings().data;
  const statuses = settings?.integration.statuses ?? [];
  const [f, setF] = useState({ name: '', phone: '', email: '', source: 'Walk-in', status: 'New', note: '', assignedTo: '' });
  const save = useMutation({ mutationFn: () => api.post<{ lead: Lead; pushed: boolean }>(`${rmBase(workspace.id)}/leads`, f), onSuccess: (r) => onDone(r.lead.id) });
  return (
    <Modal title="Add lead" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" htmlFor="l-name" error={fieldError(save.error, 'name')}><Input id="l-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Mobile" htmlFor="l-phone" error={fieldError(save.error, 'phone')}><Input id="l-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required inputMode="tel" /></Field>
        <Field label="Email (optional)" htmlFor="l-email" error={fieldError(save.error, 'email')}><Input id="l-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source" htmlFor="l-src"><Input id="l-src" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
          <Field label="Status" htmlFor="l-st">
            <Select id="l-st" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              {statuses.map((s) => <option key={s.name}>{s.name}</option>)}
            </Select>
          </Field>
        </div>
        {can('conversations:assign') && !!settings?.employees.length && (
          <Field label="Assign to" htmlFor="l-assign" error={fieldError(save.error, 'assignedTo')}>
            <Select id="l-assign" value={f.assignedTo} onChange={(e) => setF({ ...f, assignedTo: e.target.value })}>
              <option value="">Nobody yet</option>
              {settings.employees.map((e) => <option key={e.rmUserId} value={e.rmUserId}>{e.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Note" htmlFor="l-note"><Input id="l-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {save.error && !fieldError(save.error, 'phone') && <Alert>{errorMessage(save.error)}</Alert>}
        <p className="text-xs text-slate-500">The lead stays in Calling and is not added to Audience.{settings?.integration.hasCustomWebhookUrl && ' It is also sent to RMDialer.'}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Add lead</Button>
        </div>
      </form>
    </Modal>
  );
}
