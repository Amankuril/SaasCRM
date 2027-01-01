import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Spinner, Tabs, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { when } from '../../pages/calling/shared';
import { InvoiceDrawer } from './InvoiceDrawer';
import { useFeeAccess, type FeeApproval } from './shared';

const WHAT = { discount: 'Discount of {x}', refund: 'Refund of {x}', cancel: 'Cancel a bill of {x}' } as const;
export const approvalText = (a: FeeApproval): string => (a.kind === 'refund' && a.mistake ? tr('Remove a payment of {x}', { x: a.text }) : tr(WHAT[a.kind], { x: a.text }));
export const ApprovalBadge = ({ status }: { status: FeeApproval['status'] }) => <Badge tone={status === 'approved' ? 'green' : status === 'rejected' ? 'red' : 'amber'}>{status === 'approved' ? tr('Approved') : status === 'rejected' ? tr('Rejected') : tr('Waiting')}</Badge>;

export function useApprovals(status: string, enabled = true) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['fees', workspace.id, 'approvals', status], queryFn: () => api.get<{ pending: number; mayDecide: boolean; approvals: FeeApproval[] }>(`/workspaces/${workspace.id}/fees/approvals?status=${status}`), enabled });
}

/** Discounts, refunds and cancellations that wait for the owner or an admin. */
export function Approvals() {
  const access = useFeeAccess();
  const [status, setStatus] = useState<FeeApproval['status']>('pending');
  const [answer, setAnswer] = useState<FeeApproval | null>(null);
  const [billId, setBillId] = useState<string | null>(null);
  const q = useApprovals(status);
  return (
    <>
      <div className="mb-4">
        <Tabs label={tr('Approval status')} value={status} onChange={setStatus} tabs={[{ value: 'pending', label: tr('Waiting') }, { value: 'approved', label: tr('Approved') }, { value: 'rejected', label: tr('Rejected') }]} />
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the requests')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.approvals.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {q.data.approvals.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <span className="min-w-0 flex-1 basis-60">
                    <span className="block font-medium text-ink">{approvalText(a)}</span>
                    <button type="button" className="block text-left text-slate-700 hover:underline" onClick={() => setBillId(a.invoiceId)}>
                      {a.subjectName} · #{a.number} {a.title}
                    </button>
                    <span className="block text-xs text-slate-500">{[a.reason, tr('asked by {name}', { name: a.by }), when(a.at), a.decidedBy && tr('answered by {name}', { name: a.decidedBy }), a.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  {a.status === 'pending' && q.data.mayDecide && access.manage ? <Button onClick={() => setAnswer(a)}>{tr('Answer')}</Button> : <ApprovalBadge status={a.status} />}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<ShieldCheck className="size-5" />} title={status === 'pending' ? tr('Nothing is waiting for approval') : tr('Nothing here')}>
              {status === 'pending' && tr('Requests for discounts, refunds and cancelled bills appear here, when approval is switched on under Settings, Automatic messages.')}
            </EmptyState>
          )}
        </Card>
      )}
      {answer && <AnswerDialog a={answer} onClose={() => setAnswer(null)} />}
      {billId && <InvoiceDrawer id={billId} onClose={() => setBillId(null)} />}
    </>
  );
}

function AnswerDialog({ a, onClose }: { a: FeeApproval; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const [note, setNote] = useState('');
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: (approve: boolean) => api.post(`/workspaces/${workspace.id}/fees/approvals/${a.id}/decide`, { approve, note }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['fees', workspace.id] });
      onClose();
    },
  });
  return (
    <Modal title={approvalText(a)} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-slate-700">
          {a.subjectName} · #{a.number} {a.title}
        </p>
        <p className="text-slate-700">
          {tr('{name} writes:', { name: a.by })} {a.reason}
        </p>
        {a.kind === 'refund' && !a.mistake && <Alert tone="info">{tr('This only records the refund. Give the money back yourself in cash, by UPI or in Razorpay.')}</Alert>}
        <Field label={tr('Note (optional)')} htmlFor="ap-note">
          <Input id="ap-note" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="danger" disabled={save.isPending} loading={save.isPending && !save.variables} onClick={() => save.mutate(false)}>
            {tr('Reject')}
          </Button>
          <Button disabled={save.isPending} loading={save.isPending && save.variables} onClick={() => save.mutate(true)}>
            {tr('Approve')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
