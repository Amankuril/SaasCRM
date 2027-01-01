import { useMutation } from '@tanstack/react-query';
import { CalendarOff } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, Tabs, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Actions, type SendResult } from '../education/shared';
import { dayLabel } from '../fees/shared';
import { LEAVE_KINDS, LeaveBadge, daysText, leaveDates, useStaffAccess, useStaffQuery, type Leave } from './shared';

type Filter = 'pending' | 'approved' | 'rejected' | 'all';

/** Requests of the team, the open ones first. */
export function LeaveList() {
  const { manage } = useStaffAccess();
  const [status, setStatus] = useState<Filter>('pending');
  const [open, setOpen] = useState<string | null>(null);
  const q = useStaffQuery<{ pending: number; leaves: Leave[] }>(`/leaves${status === 'all' ? '' : `?status=${status}`}`);
  return (
    <>
      <div className="mb-4">
        <Tabs label={tr('Leave status')} value={status} onChange={setStatus} tabs={[{ value: 'pending', label: tr('Waiting') }, { value: 'approved', label: tr('Approved') }, { value: 'rejected', label: tr('Rejected') }, { value: 'all', label: tr('All') }]} />
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the leave requests')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.leaves.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.leaves.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block font-medium text-ink">{l.name}</span>
                    <span className="block text-slate-700">
                      {leaveDates(l)} · {daysText(l.days)} · {tr(LEAVE_KINDS[l.kind])}
                    </span>
                    <span className="block text-xs text-slate-500">{[l.reason, l.substitute && tr('Substitute: {name}', { name: l.substitute.name }), l.decidedBy && tr('Answered by {name}', { name: l.decidedBy }), l.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <LeaveBadge status={l.status} />
                  {manage && l.status === 'pending' && <Button onClick={() => setOpen(l.id)}>{tr('Answer')}</Button>}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<CalendarOff className="size-5" />} title={status === 'pending' ? tr('No requests are waiting') : tr('No leave here')} />
          )}
        </Card>
      )}
      {open && <DecideDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function DecideDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, refresh } = useStaffAccess();
  const toast = useToast();
  const q = useStaffQuery<{ leave: Leave; classes: { batchId: string; name: string; days: string[] }[]; substitutes: { id: string; name: string; away: boolean }[] }>(`/leaves/${id}`);
  const [f, setF] = useState({ note: '', substituteId: '', tell: false });
  const save = useMutation({
    mutationFn: (approve: boolean) => api.post<{ leave: Leave; reply: SendResult; batches: { sent: number; failed: number; reason: string | null } | null }>(`${base}/leaves/${id}/decide`, { ...f, approve, substituteId: f.substituteId || null }),
    onSuccess: (r, approve) => {
      toast.success([approve ? tr('Leave approved.') : tr('Leave rejected.'), r.reply.sent ? tr('The answer was sent on WhatsApp.') : tr('The answer was not sent on WhatsApp: {reason}', { reason: r.reply.reason }), r.batches && tr('Class message: {sent} sent, {failed} not sent.', { sent: r.batches.sent, failed: r.batches.failed })].filter(Boolean).join(' '));
      refresh();
      onClose();
    },
  });
  const d = q.data;
  return (
    <Modal title={tr('Answer a leave request')} onClose={onClose}>
      {q.error ? (
        <LoadError error={q.error} what={tr('this request')} onRetry={() => void q.refetch()} />
      ) : !d ? (
        <Spinner />
      ) : (
        <div className="space-y-4 text-sm">
          <div>
            <p className="font-medium text-ink">{d.leave.name}</p>
            <p className="text-slate-700">
              {leaveDates(d.leave)} · {daysText(d.leave.days)} · {tr(LEAVE_KINDS[d.leave.kind])}
            </p>
            <p className="text-slate-500">{d.leave.reason}</p>
          </div>
          {d.classes.length > 0 && (
            <div className="space-y-3 rounded-xl border border-slate-200 p-3">
              <p className="font-medium text-ink">{tr('Classes on these days')}</p>
              <ul className="space-y-1 text-slate-700">
                {d.classes.map((c) => (
                  <li key={c.batchId}>
                    {c.name}: <span className="text-slate-500">{c.days.slice(0, 5).map(dayLabel).join(', ')}{c.days.length > 5 && ` +${c.days.length - 5}`}</span>
                  </li>
                ))}
              </ul>
              <Field label={tr('Substitute teacher')} htmlFor="ld-sub" error={fieldError(save.error, 'substituteId')} hint={tr('Can open and mark these classes on those days.')}>
                <Select id="ld-sub" value={f.substituteId} onChange={(e) => setF({ ...f, substituteId: e.target.value })}>
                  <option value="">{tr('Nobody')}</option>
                  {d.substitutes.map((s) => (
                    <option key={s.id} value={s.id} disabled={s.away}>
                      {s.name}
                      {s.away && ` (${tr('on leave')})`}
                    </option>
                  ))}
                </Select>
              </Field>
              <label className="flex items-start gap-2 text-slate-700">
                <input type="checkbox" className="mt-1" checked={f.tell} onChange={(e) => setF({ ...f, tell: e.target.checked })} /> {tr('Tell the parents of these classes on WhatsApp')}
              </label>
            </div>
          )}
          <Field label={tr('Note (optional)')} htmlFor="ld-note">
            <Input id="ld-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          {d.leave.status !== 'pending' && <Badge tone="amber">{tr('This request was already answered.')}</Badge>}
          {save.error != null && !fieldError(save.error, 'substituteId') && <Alert>{errorMessage(save.error)}</Alert>}
          <Actions>
            <Button variant="danger" loading={save.isPending && save.variables === false} disabled={save.isPending} onClick={() => save.mutate(false)}>
              {tr('Reject')}
            </Button>
            <Button loading={save.isPending && save.variables === true} disabled={save.isPending} onClick={() => save.mutate(true)}>
              {tr('Approve')}
            </Button>
          </Actions>
        </div>
      )}
    </Modal>
  );
}
