import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal, initials } from '../../components/crm';
import { Alert, Badge, Button, Field, Input, Select, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Actions } from '../education/shared';
import { dayLabel, todayIn } from '../fees/shared';
import type { Mark } from './marks';

export const KINDS = { teaching: 'Teaching', non_teaching: 'Non-teaching' } as const;
export type StaffKind = keyof typeof KINDS;
export const STAFF_STATUS = { active: ['Active', 'green'], inactive: ['Inactive', 'amber'], resigned: ['Resigned', 'gray'] } as const;
export type StaffStatus = keyof typeof STAFF_STATUS;
export const LEAVE_KINDS = { casual: 'Casual leave', sick: 'Sick leave', paid: 'Paid leave', unpaid: 'Unpaid leave', other: 'Other leave' } as const;
export const LEAVE_STATUS = { pending: ['Waiting', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'], cancelled: ['Cancelled', 'gray'] } as const;

export interface Staff {
  id: string;
  userId: string | null;
  number: number;
  employeeId: string;
  name: string;
  kind: StaffKind;
  status: StaffStatus;
  phone: string | null;
  email: string;
  designation: string;
  department: string;
  subjects: string[];
  qualification: string;
  experience: string;
  address: string;
  emergencyName: string;
  emergencyPhone: string | null;
  branchId: string | null;
  joinedOn: string | null;
  leftOn: string | null;
  photoId: string | null;
  /** Only for people who may see salaries. In paise. */
  salary?: number;
  batches?: string[];
}
export interface Leave {
  id: string;
  staffId: string;
  name: string | null;
  from: string;
  to: string;
  days: number;
  halfDay: boolean;
  kind: keyof typeof LEAVE_KINDS;
  reason: string;
  status: keyof typeof LEAVE_STATUS;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string;
  substitute: { id: string; name: string } | null;
  createdAt: string;
}
export interface DayMark {
  day: string;
  status: Mark;
  in: string | null;
  out: string | null;
}

export function useStaffAccess() {
  const { workspace, can, subscription } = useWorkspace();
  const client = useQueryClient();
  const writes = subscription.access && workspace.status !== 'suspended';
  return {
    workspace,
    base: `/workspaces/${workspace.id}/staff`,
    home: `/w/${workspace.id}/education/staff`,
    tz: workspace.timezone,
    currency: workspace.currency,
    writes,
    view: can('staff:view'),
    manage: writes && can('staff:manage'),
    salary: writes && can('salary:manage'),
    refresh: () => {
      for (const k of ['staff', 'education']) void client.invalidateQueries({ queryKey: [k, workspace.id] });
    },
  };
}
export function useStaffQuery<T>(path: string, enabled = true) {
  const { workspace, base } = useStaffAccess();
  return useQuery({ queryKey: ['staff', workspace.id, path], queryFn: () => api.get<T>(`${base}${path}`), enabled });
}

export const daysText = (n: number): string => (n === 0.5 ? tr('Half a day') : n === 1 ? tr('1 day') : tr('{n} days', { n }));
export const leaveDates = (l: Pick<Leave, 'from' | 'to'>): string => (l.from === l.to ? dayLabel(l.from) : `${dayLabel(l.from)} – ${dayLabel(l.to)}`);
export const LeaveBadge = ({ status }: { status: Leave['status'] }) => <Badge tone={LEAVE_STATUS[status][1]}>{tr(LEAVE_STATUS[status][0])}</Badge>;
export const StaffBadge = ({ status }: { status: StaffStatus }) => <Badge tone={STAFF_STATUS[status][1]}>{tr(STAFF_STATUS[status][0])}</Badge>;

/** The photo, or the first letters of the name. */
export function StaffFace({ staff, big = false }: { staff: Pick<Staff, 'id' | 'name' | 'photoId'>; big?: boolean }) {
  const { workspace, base } = useStaffAccess();
  const q = useQuery({ queryKey: ['private-image', workspace.id, staff.photoId], queryFn: () => api.dataUrl(`${base}/${staff.id}/files/${staff.photoId}`), enabled: !!staff.photoId, staleTime: Infinity });
  const size = big ? 'size-16 rounded-2xl text-lg' : 'size-10 rounded-full text-xs';
  return q.data ? <img src={q.data} alt={tr('Photo of {name}', { name: staff.name })} className={cn(size, 'shrink-0 object-cover')} /> : <span aria-hidden className={cn(size, 'grid shrink-0 place-items-center bg-brand-50 font-semibold text-brand-700')}>{initials(staff.name)}</span>;
}

/** Leave: asked for by the person, or entered by the office. */
export function LeaveDialog({ path, title, onClose }: { path: string; title: string; onClose: () => void }) {
  const { base, tz, refresh } = useStaffAccess();
  const today = todayIn(tz);
  const [f, setF] = useState({ from: today, to: today, halfDay: false, kind: 'casual' as Leave['kind'], reason: '' });
  const save = useMutation({ meta: { done: tr('Leave request saved') }, mutationFn: () => api.post(`${base}${path}`, f), onSuccess: () => (refresh(), onClose()) });
  const err = (k: string) => fieldError(save.error, k);
  const single = f.from === f.to;
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('First day')} htmlFor="lv-from" error={err('from')}>
            <Input id="lv-from" type="date" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to, halfDay: false })} />
          </Field>
          <Field label={tr('Last day')} htmlFor="lv-to" error={err('to')}>
            <Input id="lv-to" type="date" required min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value, halfDay: false })} />
          </Field>
        </div>
        {single && (
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={f.halfDay} onChange={(e) => setF({ ...f, halfDay: e.target.checked })} /> {tr('Only half the day')}
          </label>
        )}
        <Field label={tr('Kind')} htmlFor="lv-kind">
          <Select id="lv-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Leave['kind'] })}>
            {Object.entries(LEAVE_KINDS).map(([k, v]) => (
              <option key={k} value={k}>
                {tr(v)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr('Reason')} htmlFor="lv-why" error={err('reason')}>
          <Input id="lv-why" required minLength={3} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        </Field>
        {save.error != null && !['from', 'to', 'reason'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
