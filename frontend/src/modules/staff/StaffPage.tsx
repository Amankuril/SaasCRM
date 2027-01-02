import { useMutation } from '@tanstack/react-query';
import { Megaphone, Plus, Trash2, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { Actions, SearchBox, whenLabel } from '../education/shared';
import { LeaveList } from './LeaveList';
import { SalaryList } from './SalaryList';
import { StaffAttendance } from './StaffAttendance';
import { StaffDialog } from './StaffDialog';
import { KINDS, StaffBadge, StaffFace, useStaffAccess, useStaffQuery, type Staff } from './shared';

const VIEWS = [['active', 'Active'], ['all', 'All'], ['teaching', 'Teaching'], ['non_teaching', 'Non-teaching'], ['new', 'New'], ['inactive', 'Inactive'], ['resigned', 'Resigned']] as const;
type View = (typeof VIEWS)[number][0];
type Tab = 'people' | 'attendance' | 'leave' | 'salary' | 'notices';

/** Everybody who works here, with attendance, leave, salary and notices. */
export function StaffPage() {
  const { salary } = useStaffAccess();
  const [params, setParams] = useSearchParams();
  const waiting = useStaffQuery<{ pending: number }>('/leaves?status=pending').data?.pending;
  const tabs: { value: Tab; label: string; count?: number }[] = [
    { value: 'people', label: tr('People') },
    { value: 'attendance', label: tr('Attendance') },
    { value: 'leave', label: tr('Leave'), count: waiting || undefined },
    ...(salary ? [{ value: 'salary' as const, label: tr('Salary') }] : []),
    { value: 'notices', label: tr('Notices') },
  ];
  const tab = tabs.find((t) => t.value === params.get('tab'))?.value ?? 'people';
  return (
    <>
      <PageHeader title={tr('Staff')} />
      <div className="mb-4">
        <Tabs label={tr('Staff')} value={tab} onChange={(v) => setParams(v === 'people' ? {} : { tab: v }, { replace: true })} tabs={tabs} />
      </div>
      {tab === 'people' ? <People /> : tab === 'attendance' ? <StaffAttendance /> : tab === 'leave' ? <LeaveList /> : tab === 'salary' ? <SalaryList /> : <Notices />}
    </>
  );
}

function People() {
  const { home, manage } = useStaffAccess();
  const { workspace, can } = useWorkspace();
  const [view, setView] = useState<View>('active');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useStaffQuery<{ staff: Staff[]; counts: Record<View, number> }>(`/?${new URLSearchParams({ view, q })}`);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select className="w-full sm:w-52" aria-label={tr('Show')} value={view} onChange={(e) => setView(e.target.value as View)}>
          {VIEWS.map(([k, label]) => (
            <option key={k} value={k}>
              {tr(label)}
              {list.data && ` (${list.data.counts[k]})`}
            </option>
          ))}
        </Select>
        <SearchBox placeholder={tr('Name, subject, department or ID')} onSearch={setQ} />
        {manage && (
          <span className="flex flex-wrap gap-2 sm:ml-auto">
            {can('members:manage') && <LinkButton to={`/w/${workspace.id}/team`}>{tr('Invite someone to log in')}</LinkButton>}
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" /> {tr('Add staff')}
            </Button>
          </span>
        )}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the staff')} onRetry={() => void list.refetch()} />
      ) : !list.data.staff.length ? (
        <Card>
          <EmptyState icon={<UsersRound className="size-5" />} title={tr('Nobody here')}>
            {q ? tr('Try another search.') : tr('People who log in appear here by themselves. Add others, like drivers or helpers, with Add staff.')}
          </EmptyState>
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.data.staff.map((s) => (
            <li key={s.id}>
              <Link to={`${home}/${s.id}`} className="flex h-full gap-3 rounded-2xl border border-slate-200 bg-surface p-4 shadow-card transition-colors hover:border-slate-400">
                <StaffFace staff={s} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-ink">{s.name}</span>
                    {s.status !== 'active' && <StaffBadge status={s.status} />}
                  </span>
                  <span className="block truncate text-xs text-slate-500">{[s.designation || tr(KINDS[s.kind]), s.department, s.employeeId].filter(Boolean).join(' · ')}</span>
                  {s.phone && <span className="block text-xs text-slate-500">{formatPhone(s.phone)}</span>}
                  {!!s.batches?.length && <span className="mt-1.5 block truncate text-xs text-slate-700">{s.batches.join(', ')}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {adding && <StaffDialog onClose={() => setAdding(false)} />}
    </>
  );
}

const FOR = { all: 'Everybody', teaching: 'Teaching staff', non_teaching: 'Non-teaching staff' } as const;
interface Notice {
  id: string;
  title: string;
  text: string;
  for: keyof typeof FOR;
  by: string | null;
  at: string;
}
function Notices() {
  const { base, tz, manage, refresh } = useStaffAccess();
  const toast = useToast();
  const [writing, setWriting] = useState(false);
  const q = useStaffQuery<{ notices: Notice[] }>('/notices');
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${base}/notices/${id}`), onSuccess: refresh, onError: toast.error });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">{tr('Everybody sees notices on their own page in this app.')}</p>
        {manage && (
          <Button onClick={() => setWriting(true)}>
            <Plus className="size-4" /> {tr('New notice')}
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the notices')} onRetry={() => void q.refetch()} />
      ) : (
        <Card>
          {q.data.notices.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.notices.map((n) => (
                <li key={n.id} className="flex items-start gap-3 px-4 py-3 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                      {n.title} <Badge>{tr(FOR[n.for])}</Badge>
                    </span>
                    {n.text && <span className="mt-1 block break-words whitespace-pre-wrap text-slate-700">{n.text}</span>}
                    <span className="mt-1 block text-xs text-slate-500">{[n.by, whenLabel(n.at, tz)].filter(Boolean).join(' · ')}</span>
                  </span>
                  {manage && (
                    <Button variant="ghost" className="px-2" aria-label={tr('Delete {x}', { x: n.title })} onClick={() => confirmThen(tr('Delete this notice?'), () => remove.mutate(n.id))}>
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Megaphone className="size-5" />} title={tr('No notices yet')} />
          )}
        </Card>
      )}
      {writing && <NoticeDialog onClose={() => setWriting(false)} />}
    </>
  );
}

function NoticeDialog({ onClose }: { onClose: () => void }) {
  const { base, refresh } = useStaffAccess();
  const [f, setF] = useState({ title: '', text: '', for: 'all' as keyof typeof FOR });
  const save = useMutation({ meta: { done: tr('Notice published') }, mutationFn: () => api.post(`${base}/notices`, f), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('New notice')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Title')} htmlFor="no-title" error={fieldError(save.error, 'title')}>
          <Input id="no-title" required autoFocus maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        <Field label={tr('Text')} htmlFor="no-text">
          <textarea id="no-text" rows={4} maxLength={2000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} className="block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm" />
        </Field>
        <Field label={tr('For')} htmlFor="no-for">
          <Select id="no-for" value={f.for} onChange={(e) => setF({ ...f, for: e.target.value as keyof typeof FOR })}>
            {Object.entries(FOR).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </Select>
        </Field>
        {save.error != null && !fieldError(save.error, 'title') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Publish')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
