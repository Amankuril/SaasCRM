import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { when } from '../../pages/calling/shared';
import { fallbackText, holdText, runText, type BillCollection as Data, type Mandate } from './collections';
import { feeMoney, fromMinor, moneyStep, toMinor, todayIn, useFeeAccess, type FeeInvoice } from './shared';

const MANDATE_TEXT: Record<Mandate['status'], string> = { link_sent: 'Waiting for the payer to approve', pending: 'Approved by the payer, waiting for the bank', approved: 'Approved', paused: 'Paused by the payer', cancelling: 'Being cancelled', cancelled: 'Cancelled', expired: 'Ended', failed: 'Could not be set up' };
const CHARGE_TEXT = { planned: 'Planned', notified: 'The payer was told by the bank', debiting: 'Waiting for the bank', paid: 'Paid', failed: 'Failed', cancelled: 'Not collected' };

/** Automatic reminders, a promise to pay and UPI AutoPay of one bill. */
export function BillCollection({ invoice: i }: { invoice: FeeInvoice }) {
  const { workspace } = useWorkspace();
  const access = useFeeAccess();
  const toast = useToast();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'hold' | 'autopay' | null>(null);
  const base = `/workspaces/${workspace.id}/fees/collections`;
  const q = useQuery({ queryKey: ['fees', workspace.id, 'collection', i.id], queryFn: () => api.get<Data>(`${base}/bills/${i.id}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['fees', workspace.id] });
  const resume = useMutation({ mutationFn: () => api.put(`${base}/bills/${i.id}/hold`, {}), onSuccess: () => (refresh(), toast.success(tr('Reminders go on from the due date.'))) });
  const stop = useMutation({ mutationFn: (id: string) => api.post(`${base}/mandates/${id}/cancel`), onSuccess: () => (refresh(), toast.success(tr('AutoPay cancelled.'))) });
  const retry = useMutation({ mutationFn: () => api.post(`${base}/bills/${i.id}/autopay/retry`), onSuccess: () => (refresh(), toast.success(tr('A new debit is planned. The payer is told 24 hours before.'))) });
  if (!q.data) return null;
  const { remindersOn, autopayOn, runs, mandate, charges, limits } = q.data;
  const open = i.balance > 0 && (i.status === 'open' || i.status === 'partial');
  const live = mandate && ['link_sent', 'pending', 'approved', 'paused', 'cancelling'].includes(mandate.status);
  const last = charges[0];
  const showAutopay = i.currency === 'INR' && (live || charges.length > 0 || (autopayOn && open));
  if (!open && !runs.length && !showAutopay) return null;
  const error = resume.error ?? stop.error ?? retry.error;
  return (
    <>
      {error && <Alert>{errorMessage(error)}</Alert>}
      {(open || runs.length > 0) && (
        <section>
          <h3 className="mb-2 font-medium text-ink">{tr('Automatic reminders')}</h3>
          {open && <p className="text-slate-500">{i.hold ? <>{holdText(i.hold)}.{i.hold.note && ` ${i.hold.note}.`}{i.hold.by && ` ${tr('Set by {by}.', { by: i.hold.by })}`}</> : remindersOn ? tr('On for this bill.') : tr('Switched off in Settings. A promise is still kept here.')}</p>}
          {open && access.link && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setDialog('hold')}>{i.hold ? tr('Change') : tr('Promise or pause')}</Button>
              {i.hold && <Button variant="secondary" loading={resume.isPending} onClick={() => resume.mutate()}>{tr('Remove')}</Button>}
            </div>
          )}
          {runs.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {runs.map((r) => {
                const s = runText(r);
                return (
                  <li key={r.id} className="flex items-start gap-3 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs text-slate-500">{when(r.at)}</span>
                      {r.reason && <span className="block text-slate-700">{r.reason}</span>}
                    </span>
                    <Badge tone={s.tone}>{s.text}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {showAutopay && (
        <section>
          <h3 className="mb-2 font-medium text-ink">{tr('UPI AutoPay')}</h3>
          {mandate ? (
            <p className="text-slate-500">
              {tr('{x}, up to {amount} for each bill.', { x: tr(MANDATE_TEXT[mandate.status]), amount: feeMoney(mandate.maxAmount, 'INR') })}{mandate.error && ` ${mandate.error}`}
            </p>
          ) : (
            <p className="text-slate-500">{tr('The payer approves once in their UPI app. Bills are then collected on the due date.')}</p>
          )}
          {live && !autopayOn && <p className="mt-1 text-slate-500">{tr('AutoPay is switched off in Settings, so no new debit starts.')}</p>}
          {mandate?.linkUrl && <Input readOnly className="mt-2" aria-label={tr('Approval link')} value={mandate.linkUrl} onFocus={(e) => e.target.select()} />}
          {access.manage && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!live && autopayOn && open && <Button variant="secondary" onClick={() => setDialog('autopay')}>{tr('Ask for AutoPay')}</Button>}
              {mandate?.status === 'approved' && autopayOn && open && last?.status === 'failed' && <Button variant="secondary" loading={retry.isPending} onClick={() => confirmThen(tr('Try to collect {amount} again? The payer is told 24 hours before.', { amount: feeMoney(i.balance, i.currency) }), () => retry.mutate(), 'Try again')}>{tr('Try again')}</Button>}
              {live && mandate.status !== 'cancelling' && <Button variant="danger" loading={stop.isPending} onClick={() => confirmThen(tr('Cancel AutoPay for {subjectName}? A debit that is already with the bank may still go through.', { subjectName: i.subjectName }), () => stop.mutate(mandate.id), 'Cancel AutoPay')}>{tr('Cancel AutoPay')}</Button>}
            </div>
          )}
          {charges.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
              {charges.map((c) => (
                <li key={c.id} className="flex items-start gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block text-ink">{tr(CHARGE_TEXT[c.status])}</span>
                    <span className="block text-xs text-slate-500">{[c.status === 'notified' && c.debitAfter ? tr('Debit after {date}', { date: when(c.debitAfter) }) : when(c.at), c.reason, c.status === 'failed' && fallbackText(c)].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">{feeMoney(c.amount, c.currency)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {dialog === 'hold' && <HoldDialog invoice={i} onClose={() => setDialog(null)} onDone={() => (setDialog(null), refresh())} />}
      {dialog === 'autopay' && <AutopayDialog invoice={i} limits={limits} onClose={() => setDialog(null)} onDone={() => (setDialog(null), refresh())} />}
    </>
  );
}

function HoldDialog({ invoice: i, onClose, onDone }: { invoice: FeeInvoice; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const today = todayIn(workspace.timezone);
  const [f, setF] = useState({ promise: i.hold?.promise ?? '', paused: i.hold?.paused ?? false, until: i.hold?.until ?? '', note: i.hold?.note ?? '' });
  const save = useMutation({ mutationFn: () => api.put(`/workspaces/${workspace.id}/fees/collections/bills/${i.id}/hold`, { paused: f.paused, until: f.paused && f.until ? f.until : null, promise: f.promise || null, note: f.note }), onSuccess: onDone });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={tr('Promise or pause')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Promised to pay on (optional)')} htmlFor="fh-promise" error={err('promise')} hint={tr('Reminders wait for this day and then start again from it.')}>
          <Input id="fh-promise" type="date" min={today} value={f.promise} onChange={(e) => setF({ ...f, promise: e.target.value })} />
        </Field>
        <div className="flex items-center justify-between gap-4 text-sm font-medium text-slate-700">
          {tr('Pause reminders for this bill')}{' '}<Toggle label={tr('Pause reminders for this bill')} checked={f.paused} onChange={(paused) => setF({ ...f, paused })} />
        </div>
        {f.paused && (
          <Field label={tr('Until (optional)')} htmlFor="fh-until" error={err('until')} hint={tr('Empty: until someone removes the pause.')}>
            <Input id="fh-until" type="date" min={today} value={f.until} onChange={(e) => setF({ ...f, until: e.target.value })} />
          </Field>
        )}
        <Field label={tr('Note (optional)')} htmlFor="fh-note"><Input id="fh-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {save.error && !err('promise') && !err('until') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Cancel')}</Button>
          <Button type="submit" loading={save.isPending} disabled={!f.promise && !f.paused}>{tr('Save')}</Button>
        </div>
      </form>
    </Modal>
  );
}

function AutopayDialog({ invoice: i, limits, onClose, onDone }: { invoice: FeeInvoice; limits: Data['limits']; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const m = (n: number) => feeMoney(n, 'INR');
  const [f, setF] = useState({ email: '', maxAmount: fromMinor(Math.min(i.balance, limits.maxAmount), 'INR'), months: '12' });
  const save = useMutation({
    mutationFn: () => api.post<{ message: { sent: boolean; reason?: string } | null }>(`/workspaces/${workspace.id}/fees/collections/bills/${i.id}/autopay`, { email: f.email, maxAmount: toMinor(f.maxAmount, 'INR'), months: Number(f.months) }),
    onSuccess: ({ message }) => {
      if (message?.sent) toast.success(tr('Approval link sent on WhatsApp.'));
      else toast.info(tr('The approval link was made but not sent. Copy it from the bill. {x}', { x: message?.reason ?? '' }));
      onDone();
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={tr('Ask for UPI AutoPay')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Alert tone="info">{tr('The payer gets a link and approves in their UPI app with a payment of {x}. That payment is not counted on any bill. You can only collect bills you have already made, and the bank tells the payer 24 hours before each debit.', { x: m(100) })}</Alert>
        <Field label={tr("Payer's email")} htmlFor="fa-email" error={err('email')} hint={tr('Razorpay needs it.')}><Input id="fa-email" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={tr('Most for one bill (INR)')} htmlFor="fa-max" error={err('maxAmount')} hint={tr('Up to {x}. Above {x2} the payer enters the UPI PIN each time.', { x: m(limits.maxAmount), x2: m(limits.pinFree) })}>
            <Input id="fa-max" type="number" inputMode="decimal" required min={1} max={fromMinor(limits.maxAmount, 'INR')} step={moneyStep('INR')} value={f.maxAmount} onChange={(e) => setF({ ...f, maxAmount: e.target.value })} />
          </Field>
          <Field label={tr('Valid for (months)')} htmlFor="fa-months" error={err('months')}>
            <Input id="fa-months" type="number" required min={1} max={36} value={f.months} onChange={(e) => setF({ ...f, months: e.target.value })} />
          </Field>
        </div>
        {save.error && !['email', 'maxAmount', 'months'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{tr('Send approval link')}</Button>
        </div>
      </form>
    </Modal>
  );
}
