import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Megaphone, Pencil, Plus, Search, Trash2, Upload, Users } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useNavigate } from 'react-router';
import { TagChip, relativeTime } from '../../components/crm';
import { Dialog } from '../../components/Dialog';
import { ConfirmDialog, SkeletonRows, useToast } from '../../components/feedback';
import { Button, EmptyState, Input, LoadError, fieldError } from '../../components/ui';
import { api, type ContactList } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { AddContactDialog, NewListDialog } from '../broadcast/ListDialogs';
import { ListDetailView } from '../broadcast/ListDetailView';

/**
 * Inbox › Groups: named groups of contacts (the same contact lists Broadcast uses), with
 * members, search, tag filter and a one-click broadcast to the whole group.
 */
export function GroupsPanel() {
  const { workspace, can } = useWorkspace();
  const navigate = useNavigate();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canManage = can('contacts:manage') && workspace.status !== 'suspended';
  const canBroadcast = can('campaigns:manage') && workspace.status !== 'suspended';
  const [q, setQ] = useState('');
  const term = useDeferredValue(q.trim());
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<ContactList | null>(null);
  const [adding, setAdding] = useState<ContactList | null>(null);
  const [renaming, setRenaming] = useState<ContactList | null>(null);
  const [deleting, setDeleting] = useState<ContactList | null>(null);

  const groups = useQuery({
    queryKey: ['contact-lists', workspace.id, term],
    queryFn: () => api.get<{ lists: ContactList[] }>(`/workspaces/${workspace.id}/contact-lists?${new URLSearchParams(term ? { q: term } : {})}`),
    placeholderData: (prev) => prev,
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['contact-lists', workspace.id] });
    void queryClient.invalidateQueries({ queryKey: ['contacts', workspace.id] });
  };
  const duplicate = useMutation({
    mutationFn: (g: ContactList) => api.post<{ list: ContactList }>(`/workspaces/${workspace.id}/contact-lists/${g.id}/duplicate`),
    onSuccess: ({ list }) => (invalidate(), toast.success(`Created "${list.name}"`)),
    onError: (e) => toast.error(e),
  });
  const remove = useMutation({
    mutationFn: (g: ContactList) => api.delete(`/workspaces/${workspace.id}/contact-lists/${g.id}`),
    onSuccess: (_, g) => (invalidate(), setDeleting(null), toast.success(`Deleted group "${g.name}"`)),
    onError: (e) => toast.error(e),
  });

  const broadcast = (g: ContactList) => navigate(`/w/${workspace.id}/broadcast/campaigns/new?${new URLSearchParams({ list: g.id, listName: g.name })}`);

  if (viewing) {
    const fresh = groups.data?.lists.find((g) => g.id === viewing.id) ?? viewing;
    return (
      <div className="p-4 sm:p-6">
        <ListDetailView
          key={fresh.id}
          list={fresh}
          onBack={() => setViewing(null)}
          actions={
            canBroadcast && (
              <Button onClick={() => broadcast(fresh)} disabled={fresh.count === 0} title={fresh.count === 0 ? 'Add contacts to this group first' : undefined}>
                <Megaphone className="size-4" /> Broadcast to this group
              </Button>
            )
          }
        />
      </div>
    );
  }

  const rows = groups.data?.lists ?? [];
  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold text-ink">Groups</h1>
          <p className="text-sm text-slate-500">Group contacts to find them fast and broadcast to everyone in one go.</p>
        </div>
        {canManage && (
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New group
          </Button>
        )}
      </div>
      <div className="relative mb-4 sm:max-w-xs">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
        <Input aria-label="Search groups" placeholder="Search groups" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-card">
        {groups.isPending ? (
          <SkeletonRows rows={4} />
        ) : groups.error ? (
          <LoadError error={groups.error} what="your groups" onRetry={() => void groups.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState icon={<Users className="size-5" />} title={term ? 'No groups match' : 'No groups yet'}>
            {term ? 'Try another name.' : 'Create a group, then add people from a chat, the contact page, a bulk selection or a CSV file.'}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-slate-50/60">
                <button type="button" onClick={() => setViewing(g)} className="flex min-w-[14rem] flex-1 items-center gap-3 text-left">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
                    <Users className="size-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{g.name}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                      <span>
                        {g.count} member{g.count === 1 ? '' : 's'}
                      </span>
                      <span>{g.lastActivityAt ? `Last activity ${relativeTime(g.lastActivityAt)}` : 'No activity yet'}</span>
                      {g.tags.map((t) => (
                        <TagChip key={t.id} tag={t} />
                      ))}
                    </span>
                  </span>
                </button>
                <div className="flex items-center gap-1">
                  {canBroadcast && (
                    <Button variant="secondary" onClick={() => broadcast(g)} disabled={g.count === 0} title={g.count === 0 ? 'Add contacts to this group first' : 'Broadcast to this group'}>
                      <Megaphone className="size-4" /> <span className="hidden sm:inline">Broadcast</span>
                    </Button>
                  )}
                  {canManage && (
                    <>
                      <IconButton icon={Upload} label="Add contacts or upload a CSV" onClick={() => setAdding(g)} />
                      <IconButton icon={Pencil} label="Rename" onClick={() => setRenaming(g)} />
                      <IconButton icon={Copy} label="Duplicate" onClick={() => duplicate.mutate(g)} />
                      <IconButton icon={Trash2} label="Delete" danger onClick={() => setDeleting(g)} />
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {creating && <NewListDialog onClose={() => setCreating(false)} onCreated={(g) => toast.success(`Created group "${g.name}"`)} />}
      {adding && <AddContactDialog list={adding} onClose={() => setAdding(null)} />}
      {renaming && <RenameDialog group={renaming} onClose={() => setRenaming(null)} onSaved={invalidate} />}
      {deleting && (
        <ConfirmDialog title={`Delete group "${deleting.name}"?`} loading={remove.isPending} onConfirm={() => remove.mutate(deleting)} onClose={() => setDeleting(null)}>
          The group is removed. Its {deleting.count} member{deleting.count === 1 ? '' : 's'} stay in your contacts, with their chats.
        </ConfirmDialog>
      )}
    </div>
  );
}

function IconButton({ icon: Icon, label, onClick, danger }: { icon: typeof Users; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={danger ? 'rounded-md p-2 text-red-600 hover:bg-red-50' : 'rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900'}>
      <Icon className="size-4" />
    </button>
  );
}

function RenameDialog({ group, onClose, onSaved }: { group: ContactList; onClose: () => void; onSaved: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const [name, setName] = useState(group.name);
  const save = useMutation({
    mutationFn: () => api.patch(`/workspaces/${workspace.id}/contact-lists/${group.id}`, { name }),
    onSuccess: () => (onSaved(), toast.success('Group renamed'), onClose()),
  });
  return (
    <Dialog
      icon={<Pencil className="size-4" />}
      title="Rename group"
      subtitle={`${group.count} member${group.count === 1 ? '' : 's'}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!name.trim() || name.trim() === group.name} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <Input aria-label="Group name" autoFocus maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
        {(fieldError(save.error, 'name') ?? (save.error instanceof Error ? save.error.message : null)) && <p className="mt-2 text-xs text-red-600">{fieldError(save.error, 'name') ?? (save.error as Error).message}</p>}
      </form>
    </Dialog>
  );
}
