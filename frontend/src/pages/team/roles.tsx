import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import type { Branch } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type Permission, type Role } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { ROLE_INFO } from '../../lib/options';

export interface CustomRole {
  id: string;
  name: string;
  baseRole: Role;
  permissions: Permission[];
  members: number;
}
export function useRoles(enabled: boolean) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['roles', workspace.id], queryFn: () => api.get<{ builtIn: { role: Role; permissions: Permission[] }[]; custom: CustomRole[] }>(`/workspaces/${workspace.id}/roles`), enabled });
}
/** All branches, when there is a choice to make. */
export function useBranchList(enabled: boolean): Branch[] {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['education', workspace.id, '/institute'], queryFn: () => api.get<{ branches: Branch[] }>(`/workspaces/${workspace.id}/education/institute`), enabled: enabled && workspace.panel === 'education' });
  const list = q.data?.branches ?? [];
  return list.length > 1 ? list : [];
}

/** One choice for both kinds of roles: "counsellor" or "custom:<id>". */
export const roleBody = (v: string): { role: Role } | { customRoleId: string } => (v.startsWith('custom:') ? { customRoleId: v.slice(7) } : { role: v as Role });

const GROUPS: [string, [Permission, string][]][] = [
  ['Students and admissions', [['students:view', 'See students'], ['students:manage', 'Add and change leads and students'], ['students:archive', 'Archive leads and students'], ['students:import', 'Bulk upload'], ['students:export', 'Download the student list'], ['admissions:approve', 'Approve applications'], ['batches:manage', 'Change courses, batches and tests'], ['attendance:mark', 'Mark attendance']]],
  ['Money', [['fees:view', 'See bills'], ['fees:link', 'Send payment links'], ['fees:manage', 'Record payments and discounts'], ['fees:approve', 'Approve discounts and refunds'], ['finance:view', 'See totals of the institute'], ['billing:manage', 'Plan and invoices of this app']]],
  ['Smart tools and school services', [['insights:view', 'See which students need attention'], ['certificates:manage', 'Certificates and ID cards'], ['visitors:manage', 'Reception and visitors'], ['transport:manage', 'Transport'], ['library:manage', 'Library'], ['hostel:manage', 'Hostel']]],
  ['Staff', [['staff:view', 'See staff, attendance and leave'], ['staff:manage', 'Change staff, mark attendance and answer leave'], ['salary:manage', 'See and pay salaries']]],
  ['Chats and contacts', [['messages:send', 'Answer chats'], ['conversations:view_all', 'See all chats'], ['conversations:assign', 'Give chats to others'], ['contacts:manage', 'Change contacts'], ['contacts:delete', 'Delete contacts'], ['contacts:import', 'Import contacts'], ['contacts:export', 'Download contacts'], ['tags:manage', 'Change tags']]],
  ['Calls', [['calling:view', 'See calls'], ['calling:manage', 'Make and set up calls'], ['recordings:view', 'Listen to recordings']]],
  ['Marketing and automation', [['campaigns:manage', 'Send broadcasts'], ['templates:manage', 'Change message templates'], ['flows:manage', 'Change automations'], ['sequences:manage', 'Change sequences'], ['forms:manage', 'Change forms'], ['ai:manage', 'Set up the AI'], ['ads:view', 'See ads'], ['ads:manage', 'Change ads'], ['catalog:manage', 'Change products'], ['orders:manage', 'Handle orders']]],
  ['Workspace', [['workspace:update', 'Change settings'], ['members:read', 'See the team'], ['members:manage', 'Invite and change the team'], ['provider:manage', 'Connect WhatsApp'], ['developer:manage', 'API keys and webhooks'], ['audit:read', 'See the audit log']]],
];

/** Roles the institute makes itself: a built-in role with some rights taken away. */
export function CustomRoles() {
  const q = useRoles(true);
  const [open, setOpen] = useState<CustomRole | 'new' | null>(null);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-ink">{tr('Your own roles')}</h2>
          <p className="text-xs text-slate-500">{tr('Start from a role and take away what it should not do, for example “Head of Department”.')}</p>
        </div>
        <Button variant="secondary" disabled={!q.data} onClick={() => setOpen('new')}>
          <Plus className="size-4" /> {tr('New role')}
        </Button>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <div className="p-5">
          <LoadError error={q.error} what={tr('the roles')} onRetry={() => void q.refetch()} />
        </div>
      ) : q.data.custom.length ? (
        <ul className="divide-y divide-slate-100">
          {q.data.custom.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-slate-800">{r.name}</span>
                <span className="block text-xs text-slate-500">
                  {tr('Based on {role}', { role: tr(ROLE_INFO[r.baseRole].label) })} · {tr('{n} people', { n: r.members })}
                </span>
              </span>
              <Button variant="secondary" onClick={() => setOpen(r)}>
                {tr('Edit')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={tr('No own roles yet')} />
      )}
      {open && q.data && <RoleDialog role={open === 'new' ? null : open} builtIn={q.data.builtIn} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function RoleDialog({ role: r, builtIn, onClose }: { role: CustomRole | null; builtIn: { role: Role; permissions: Permission[] }[]; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const bases = builtIn.filter((b) => b.role !== 'owner');
  const rightsOf = (role: Role) => bases.find((b) => b.role === role)?.permissions ?? [];
  const first = r?.baseRole ?? bases.find((b) => b.role === 'principal')?.role ?? bases[0]!.role;
  const [name, setName] = useState(r?.name ?? '');
  const [baseRole, setBase] = useState<Role>(first);
  const [rights, setRights] = useState<Set<Permission>>(new Set(r?.permissions ?? rightsOf(first)));
  const url = `/workspaces/${workspace.id}/roles`;
  const done = () => {
    void client.invalidateQueries({ queryKey: ['roles', workspace.id] });
    void client.invalidateQueries({ queryKey: ['members', workspace.id] });
    onClose();
  };
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { name, baseRole, permissions: [...rights] };
      return r ? api.put(`${url}/${r.id}`, body) : api.post(url, body);
    },
    onSuccess: done,
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${url}/${r!.id}`), onSuccess: done, onError: toast.error });
  const offered = new Set(rightsOf(baseRole));
  return (
    <Modal title={r ? tr('Edit role') : tr('New role')} onClose={onClose} wide>
      <form className="space-y-5" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Name')} htmlFor="ro-name" error={fieldError(save.error, 'name')}>
            <Input id="ro-name" required autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={tr('Based on')} htmlFor="ro-base" hint={tr(ROLE_INFO[baseRole].description)}>
            <Select
              id="ro-base"
              value={baseRole}
              onChange={(e) => {
                const next = e.target.value as Role;
                setBase(next);
                setRights(new Set(rightsOf(next)));
              }}
            >
              {bases.map((b) => (
                <option key={b.role} value={b.role}>
                  {tr(ROLE_INFO[b.role].label)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {GROUPS.map(([title, list]) => {
            const mine = list.filter(([p]) => offered.has(p));
            if (!mine.length) return null;
            return (
              <fieldset key={title}>
                <legend className="text-sm font-semibold text-ink">{tr(title)}</legend>
                <div className="mt-2 space-y-1.5">
                  {mine.map(([p, label]) => (
                    <label key={p} className="flex items-center gap-2 text-sm text-slate-700">
                      <input
                        type="checkbox"
                        checked={rights.has(p)}
                        onChange={(e) => {
                          const next = new Set(rights);
                          if (e.target.checked) next.add(p);
                          else next.delete(p);
                          setRights(next);
                        }}
                      />
                      {tr(label)}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
        {r && r.members > 0 && <Alert tone="info">{tr('The change applies at once to {n} people with this role.', { n: r.members })}</Alert>}
        {save.error != null && !fieldError(save.error, 'name') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          {r && (
            <Button type="button" variant="ghost" className="mr-auto text-red-600" loading={remove.isPending} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: r.name }), () => remove.mutate())}>
              {tr('Delete')}
            </Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Which branches a person works in. Nothing ticked: all of them. */
export function BranchAccess({ name, chosen, branches, onSave, onClose }: { name: string; chosen: string[]; branches: Branch[]; onSave: (ids: string[]) => Promise<unknown>; onClose: () => void }) {
  const [ids, setIds] = useState(chosen);
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => onSave(ids), onSuccess: onClose });
  return (
    <Modal title={tr('Branches of {name}', { name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input type="checkbox" checked={!ids.length} onChange={() => setIds([])} /> {tr('All branches')}
        </label>
        <div className="space-y-2 border-t border-slate-200 pt-3">
          {branches.map((b) => (
            <label key={b.id} className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={ids.includes(b.id)} onChange={(e) => setIds(e.target.checked ? [...ids, b.id] : ids.filter((x) => x !== b.id))} /> {b.name}
            </label>
          ))}
        </div>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
