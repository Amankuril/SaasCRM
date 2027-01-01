import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Modal } from '../../components/crm';
import { Alert, Button, Field, Input, Select, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Actions, BranchField } from '../education/shared';
import { KINDS, STAFF_STATUS, useStaffAccess, type Staff } from './shared';

const TEXT = [
  ['designation', 'Designation', 80],
  ['department', 'Department', 80],
  ['phone', 'Mobile', 30],
  ['email', 'Email', 254],
  ['subjects', 'Subjects (separate with commas)', 600],
  ['qualification', 'Qualification', 160],
  ['experience', 'Experience', 80],
  ['employeeId', 'Employee ID', 30],
  ['emergencyName', 'Emergency contact', 120],
  ['emergencyPhone', 'Emergency number', 30],
] as const;

/** A person's record. Somebody new without a login, or changes to an existing one. */
export function StaffDialog({ staff: s, onClose }: { staff?: Staff; onClose: () => void }) {
  const { base, home, refresh } = useStaffAccess();
  const navigate = useNavigate();
  const [f, setF] = useState({
    name: s?.name ?? '',
    kind: s?.kind ?? 'teaching',
    status: s?.status ?? 'active',
    designation: s?.designation ?? '',
    department: s?.department ?? '',
    phone: s?.phone ?? '',
    email: s?.email ?? '',
    subjects: s?.subjects.join(', ') ?? '',
    qualification: s?.qualification ?? '',
    experience: s?.experience ?? '',
    employeeId: s?.employeeId ?? '',
    emergencyName: s?.emergencyName ?? '',
    emergencyPhone: s?.emergencyPhone ?? '',
    address: s?.address ?? '',
    branchId: s?.branchId ?? '',
    joinedOn: s?.joinedOn ?? '',
    leftOn: s?.leftOn ?? '',
  });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, subjects: f.subjects.split(',').map((x) => x.trim()).filter(Boolean), branchId: f.branchId || null, joinedOn: f.joinedOn || null, leftOn: f.status === 'resigned' ? f.leftOn || null : null };
      return s ? api.patch<{ staff: Staff }>(`${base}/${s.id}`, body) : api.post<{ staff: Staff }>(`${base}/`, body);
    },
    onSuccess: (r) => {
      refresh();
      onClose();
      if (!s) void navigate(`${home}/${r.staff.id}`);
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const shown = ['name', 'branchId', 'joinedOn', 'leftOn', ...TEXT.map(([k]) => k)].some(err);
  return (
    <Modal title={s ? tr('Edit {name}', { name: s.name }) : tr('Add staff')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {!s && <Alert tone="info">{tr('For people who do not log in, like drivers or helpers. Invite teachers and office staff under Team: they appear here by themselves.')}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Name')} htmlFor="st-name" error={err('name')}>
            <Input id="st-name" required autoFocus maxLength={120} value={f.name} onChange={set('name')} />
          </Field>
          <Field label={tr('Kind of work')} htmlFor="st-kind">
            <Select id="st-kind" value={f.kind} onChange={set('kind')}>
              {Object.entries(KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </Select>
          </Field>
          {TEXT.map(([k, label, max]) => (
            <Field key={k} label={tr(label)} htmlFor={`st-${k}`} error={err(k)}>
              <Input id={`st-${k}`} type={k === 'email' ? 'email' : k === 'phone' || k === 'emergencyPhone' ? 'tel' : 'text'} maxLength={max} value={f[k]} onChange={set(k)} />
            </Field>
          ))}
          <Field label={tr('Joined on')} htmlFor="st-joined" error={err('joinedOn')}>
            <Input id="st-joined" type="date" value={f.joinedOn} onChange={set('joinedOn')} />
          </Field>
          <BranchField value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} error={err('branchId')} />
          {s && (
            <Field label={tr('Status')} htmlFor="st-status" hint={s.userId && f.status !== 'active' ? tr('This does not stop the login. Remove the person under Team for that.') : undefined}>
              <Select id="st-status" value={f.status} onChange={set('status')}>
                {Object.entries(STAFF_STATUS).map(([k, [v]]) => (
                  <option key={k} value={k}>
                    {tr(v)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {f.status === 'resigned' && (
            <Field label={tr('Last day at work')} htmlFor="st-left" error={err('leftOn')}>
              <Input id="st-left" type="date" value={f.leftOn} onChange={set('leftOn')} />
            </Field>
          )}
        </div>
        <Field label={tr('Address')} htmlFor="st-address">
          <Input id="st-address" maxLength={500} value={f.address} onChange={set('address')} />
        </Field>
        {save.error != null && !shown && <Alert>{errorMessage(save.error)}</Alert>}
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
