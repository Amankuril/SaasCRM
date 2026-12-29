import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { ConfirmDialog } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { Kpi, callingBase, duration, rmBase, useRmSettings, when } from './shared';

interface Caller { id: string; rmUserId: string; name: string; mobile: string | null; user: string | null; leadsAssigned: number; callsToday: number; talkSecondsToday: number; overdueFollowups: number; paidClients: number }
interface Paid { totals: { clients: number; active: number; pipeline: number; collected: number }; items: { id: string; name: string | null; phone: string | null; package: string | null; status: string | null; finalAmount: number | null; paidAmount: number | null; due: number; expiryDate: string | null; addedBy: string | null; renewalSoon: boolean }[] }

const inr = (n: number) => `₹${new Intl.NumberFormat('en-IN').format(Math.round(n))}`;

export function CallersPage() {
  const { workspace, can } = useWorkspace();
  const [editing, setEditing] = useState<Caller | 'new' | null>(null);
  const team = useQuery({ queryKey: ['rm-team', workspace.id], queryFn: () => api.get<{ items: Caller[] }>(`${rmBase(workspace.id)}/team`), refetchInterval: 60_000 });
  const paid = useQuery({ queryKey: ['rm-paid', workspace.id], queryFn: () => api.get<Paid>(`${rmBase(workspace.id)}/paid-clients`) });
  return (
    <>
      <PageHeader
        title="Callers"
        description="The people who make calls. Their phone rings first, then the customer is connected."
        actions={can('calling:manage') && <Button onClick={() => setEditing('new')}><Plus className="size-4" /> Add caller</Button>}
      />
      {editing && <CallerForm caller={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {team.isLoading ? (
        <Spinner />
      ) : team.error ? (
        <LoadError error={team.error} onRetry={() => void team.refetch()} />
      ) : !team.data?.items.length ? (
        <Card><EmptyState title="No callers yet">Add the people who will call your leads.</EmptyState></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {team.data.items.map((c) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{c.name}</p>
                  <p className="text-xs text-slate-500">{formatPhone(c.mobile)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {c.user ? <Badge tone="green">{c.user}</Badge> : <Badge>No login</Badge>}
                  {can('calling:manage') && <button className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Pencil className="size-4" /></button>}
                </div>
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

function CallerForm({ caller, onClose }: { caller: Caller | null; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const settings = useRmSettings().data;
  const linked = settings?.employees.find((e) => e.id === caller?.id)?.userId ?? '';
  const [f, setF] = useState({ name: caller?.name ?? '', phone: caller?.mobile ?? '', userId: linked });
  const [removing, setRemoving] = useState(false);
  const base = `${callingBase(workspace.id)}/callers`;
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['rm-team', workspace.id] });
    void qc.invalidateQueries({ queryKey: ['rm-settings', workspace.id] });
    onClose();
  };
  const save = useMutation({ meta: { done: 'Saved' }, mutationFn: () => (caller ? api.put(`${base}/${caller.id}`, { ...f, userId: f.userId || null }) : api.post(base, { ...f, userId: f.userId || null })), onSuccess: done });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: () => api.delete(`${base}/${caller!.id}`), onSuccess: done });
  const inline = ['name', 'phone', 'userId'].some((k) => fieldError(save.error, k));
  if (removing)
    return (
      <ConfirmDialog title={`Remove ${caller!.name}?`} confirmLabel="Remove" loading={remove.isPending} onConfirm={() => remove.mutate()} onClose={() => setRemoving(false)}>
        Their leads become unassigned. Calls they made stay in the call log.
        {remove.error && <div className="mt-3"><Alert>{errorMessage(remove.error)}</Alert></div>}
      </ConfirmDialog>
    );
  return (
    <Modal title={caller ? 'Edit caller' : 'Add caller'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" htmlFor="cl-name" error={fieldError(save.error, 'name')}><Input id="cl-name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Phone" htmlFor="cl-phone" hint="This phone rings first on every call they make." error={fieldError(save.error, 'phone')}><Input id="cl-phone" required inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Login" htmlFor="cl-user" hint="Link their login so their own leads and calls show up for them." error={fieldError(save.error, 'userId')}>
          <Select id="cl-user" value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>
            <option value="">No login</option>
            {settings?.members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
          </Select>
        </Field>
        {save.error && !inline && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex items-center gap-2">
          {caller?.rmUserId.startsWith('zc-') && <Button type="button" variant="danger" onClick={() => setRemoving(true)}>Remove</Button>}
          <Button type="button" variant="secondary" className="ml-auto" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
