import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { todayIn } from '../fees/shared';
import { Actions, STATUS_LABEL, useBatches, useEducation, type StudentStatus } from './shared';
import type { StudentDetail } from './studentTypes';

const MEANS: Record<StudentStatus, string> = {
  active: 'The student attends again.',
  suspended: 'The seat and the bills stay as they are.',
  completed: 'All courses end and the seats become free. Unpaid bills stay open.',
  left: 'All courses end and the seats become free. Unpaid bills stay open.',
  transferred: 'All courses end and the seats become free. Unpaid bills stay open.',
  dropout: 'All courses end and the seats become free. Unpaid bills stay open.',
};

export function StatusDialog({ student: s, url, onClose, onSaved }: { student: StudentDetail['student']; url: string; onClose: () => void; onSaved: (d: StudentDetail) => void }) {
  const [status, setStatus] = useState<StudentStatus | ''>('');
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.post<StudentDetail>(`${url}/status`, { status, reason }), onSuccess: (d) => (onSaved(d), onClose()) });
  const needsReason = status !== '' && !['active', 'completed'].includes(status);
  return (
    <Modal title={tr('Change status of {name}', { name: s.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('New status')} htmlFor="ss-status" hint={status ? tr(MEANS[status]) : undefined}>
          <Select id="ss-status" required value={status} onChange={(e) => setStatus(e.target.value as StudentStatus)}>
            <option value="">{tr('Choose a status')}</option>
            {(Object.keys(STATUS_LABEL) as StudentStatus[])
              .filter((k) => k !== s.status)
              .map((k) => (
                <option key={k} value={k}>
                  {tr(STATUS_LABEL[k])}
                </option>
              ))}
          </Select>
        </Field>
        {status && (
          <Field label={needsReason ? tr('Reason') : tr('Reason (optional)')} htmlFor="ss-reason" error={fieldError(save.error, 'reason')}>
            <Input id="ss-reason" required={needsReason} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
        {save.error != null && !fieldError(save.error, 'reason') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" disabled={!status} loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

interface Pupil {
  id: string;
  name: string;
  number: number;
}
/** Moves a whole batch, or part of it, to the next one. */
export function PromoteDialog({ from: first, onClose }: { from: string; onClose: () => void }) {
  const { base, key, tz, refresh } = useEducation();
  const toast = useToast();
  const batches = useBatches().data?.batches ?? [];
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState('');
  const [startedOn, setStartedOn] = useState(todayIn(tz));
  const [left, setLeft] = useState<Set<string>>(new Set());
  const students = useQuery({
    queryKey: key('promote', from),
    enabled: !!from,
    queryFn: async () => {
      const all: Pupil[] = [];
      for (let page = 1, pages = 1; page <= pages && page <= 10; page++) {
        const r = await api.get<{ students: Pupil[]; pages: number }>(`${base}/students?${new URLSearchParams({ status: 'active', batchId: from, page: String(page) })}`);
        all.push(...r.students);
        pages = r.pages;
      }
      return all;
    },
  });
  const chosen = (students.data ?? []).filter((s) => !left.has(s.id));
  const save = useMutation({
    mutationFn: () => api.post<{ moved: number; failed: { id: string; name: string; reason: string }[] }>(`${base}/students/promote`, { fromBatchId: from, toBatchId: to, studentIds: chosen.map((s) => s.id), startedOn }),
    onSuccess: (r) => {
      refresh();
      toast.success(tr('{n} students moved.', { n: r.moved }));
      if (!r.failed.length) onClose();
    },
  });
  const target = batches.find((b) => b.id === to);
  return (
    <Modal title={tr('Move students to the next batch')} onClose={onClose} wide>
      {save.data?.failed.length ? (
        <div className="space-y-4">
          <Alert>{tr('{n} students were not moved:', { n: save.data.failed.length })}</Alert>
          <ul className="divide-y divide-slate-100 text-sm">
            {save.data.failed.map((f) => (
              <li key={f.id} className="flex justify-between gap-4 py-2">
                <span className="font-medium text-ink">{f.name}</span>
                <span className="text-slate-600">{f.reason}</span>
              </li>
            ))}
          </ul>
          <Actions>
            <Button onClick={onClose}>{tr('Close')}</Button>
          </Actions>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={tr('From')} htmlFor="pm-from">
              <Select id="pm-from" required value={from} onChange={(e) => (setFrom(e.target.value), setLeft(new Set()))}>
                <option value="">{tr('Choose a batch')}</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={tr('To')} htmlFor="pm-to" hint={target ? tr('{n} seats free', { n: Math.max(0, target.seats - target.taken) }) : undefined} error={fieldError(save.error, 'toBatchId')}>
              <Select id="pm-to" required value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">{tr('Choose a batch')}</option>
                {batches
                  .filter((b) => b.id !== from)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.course.name})
                    </option>
                  ))}
              </Select>
            </Field>
            <Field label={tr('Starts on')} htmlFor="pm-start">
              <Input id="pm-start" type="date" required value={startedOn} onChange={(e) => setStartedOn(e.target.value)} />
            </Field>
          </div>
          {from && students.isPending && <Spinner />}
          {students.error && <LoadError error={students.error} what={tr('the students')} onRetry={() => void students.refetch()} />}
          {students.data &&
            (students.data.length ? (
              <fieldset className="rounded-xl border border-slate-200">
                <legend className="sr-only">{tr('Students')}</legend>
                <label className="flex items-center gap-3 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm font-medium text-ink">
                  <input type="checkbox" checked={!left.size} onChange={(e) => setLeft(e.target.checked ? new Set() : new Set(students.data.map((s) => s.id)))} />
                  {tr('{a} of {b} chosen', { a: chosen.length, b: students.data.length })}
                </label>
                <ul className="max-h-64 overflow-y-auto">
                  {students.data.map((s) => (
                    <li key={s.id}>
                      <label className="flex items-center gap-3 px-3.5 py-2 text-sm text-slate-800 hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={!left.has(s.id)}
                          onChange={(e) => {
                            const next = new Set(left);
                            if (e.target.checked) next.delete(s.id);
                            else next.add(s.id);
                            setLeft(next);
                          }}
                        />
                        {s.name} <span className="text-slate-500">#{s.number}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </fieldset>
            ) : (
              <p className="text-sm text-slate-500">{tr('No active students in this batch.')}</p>
            ))}
          <p className="text-sm text-slate-600">{tr('A batch of another course completes the old course. Fee plans are not made here: add them on the student’s page.')}</p>
          {save.error != null && !fieldError(save.error, 'toBatchId') && <Alert>{errorMessage(save.error)}</Alert>}
          <Actions>
            <Button type="button" variant="secondary" onClick={onClose}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" disabled={!to || !chosen.length} loading={save.isPending}>
              {tr('Move {n} students', { n: chosen.length })}
            </Button>
          </Actions>
        </form>
      )}
    </Modal>
  );
}
