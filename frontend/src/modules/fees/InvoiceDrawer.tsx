import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Copy, Download, Link2, Pencil, Printer } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Drawer, when } from '../../pages/calling/shared';
import { ApprovalBadge, approvalText } from './Approvals';
import { BillCollection } from './BillCollection';
import { printReceipt } from './receipt';
import { FeeBadge, METHOD_LABEL, dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn, useFeeAccess, type FeeInvoice, type FeeMethod, type InvoiceDetail } from './shared';

/** One bill: items, payments, and everything that can be done with it. */
export function InvoiceDrawer({ id, onOpen, onClose }: { id: string; /** Opens another installment of the same plan. */ onOpen?: (id: string) => void; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['fees', workspace.id, 'invoice', id], queryFn: () => api.get<InvoiceDetail>(`/workspaces/${workspace.id}/fees/invoices/${id}`) });
  return (
    <Drawer title={q.data ? tr('Bill #{number}', { number: q.data.invoice.number }) : tr('Bill')} onClose={onClose}>
      <div className="p-4 sm:p-5">{q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what={tr('this bill')} onRetry={() => void q.refetch()} /> : <Detail data={q.data} onOpen={onOpen} />}</div>
    </Drawer>
  );
}

function Detail({ data: { invoice: i, payments, approvals, needsApproval }, onOpen }: { data: InvoiceDetail; onOpen?: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const access = useFeeAccess();
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState<'payment' | 'refund' | 'edit' | 'cancel' | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const base = `/workspaces/${workspace.id}/fees/invoices/${i.id}`;
  const m = (n: number) => feeMoney(n, i.currency);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['fees', workspace.id] });

  const cancel = useMutation({ mutationFn: () => api.post<InvoiceDetail>(`${base}/cancel`), onSuccess: () => (refresh(), toast.success(tr('Bill cancelled.'))) });
  const link = useMutation({ mutationFn: () => api.post<{ url: string }>(`${base}/link`), onSuccess: (r) => (setUrl(r.url), refresh()) });
  const remind = useMutation({
    mutationFn: () => api.post<{ sent: boolean; reason?: string; link: string | null }>(`${base}/remind`),
    onSuccess: (r) => {
      if (r.sent) toast.success(tr('Reminder sent on WhatsApp.'));
      else if (r.link) setUrl(r.link);
      refresh();
    },
  });
  // An old message must not stay next to the result of the next action.
  const run = (action: () => void) => {
    for (const m of [cancel, link, remind]) m.reset();
    setUrl(null);
    action();
  };
  const notSent = remind.data && !remind.data.sent ? remind.data.reason : null;
  const error = cancel.error ?? link.error ?? remind.error;
  const open = i.status === 'open' || i.status === 'partial';
  const refundable = i.paid - i.refunded;

  return (
    <div className="space-y-6 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-base font-medium text-ink">{i.subjectName}</p>
          <p className="text-slate-500">{i.title}</p>
          {i.balance > 0 && <p className={cn('mt-1', i.overdue ? 'text-red-600' : 'text-slate-500')}>{tr('Due on {date}', { date: dayLabel(i.dueDate) })}</p>}
        </div>
        <FeeBadge invoice={i} />
      </div>

      <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&>div]:px-3 [&>div]:py-2 [&_dd]:tabular-nums">
        {i.items.map((x, n) => (
          <div key={n}>
            <dt className="text-ink">{x.quantity > 1 ? `${x.quantity} × ${x.name}` : x.name}</dt>
            <dd>{m(x.price * x.quantity)}</dd>
          </div>
        ))}
        {i.discount > 0 && <div><dt>{tr('Discount')}</dt><dd>−{m(i.discount)}</dd></div>}
        {i.lateFee > 0 && <div><dt>{tr('Late fee')}</dt><dd>{m(i.lateFee)}</dd></div>}
        <div className="font-medium text-ink"><dt>{tr('Total')}</dt><dd>{m(i.total)}</dd></div>
        {i.paid > 0 && <div><dt>{tr('Paid')}</dt><dd>{m(i.paid)}</dd></div>}
        {i.refunded > 0 && <div><dt>{tr('Refunded')}</dt><dd>−{m(i.refunded)}</dd></div>}
        {open && <div className="font-medium text-ink"><dt>{tr('Left to pay')}</dt><dd>{m(i.balance)}</dd></div>}
      </dl>

      {error && <Alert>{errorMessage(error)}</Alert>}
      {notSent && <Alert>{tr('The reminder was not sent. {notSent}', { notSent })}</Alert>}
      {url && (
        <div className="flex gap-2">
          <Input readOnly aria-label={tr('Payment link')} value={url} onFocus={(e) => e.target.select()} />
          <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success(tr('Link copied.')), toast.error)}>
            <Copy className="size-4" />{' '}{tr('Copy')}
          </Button>
        </div>
      )}

      {((access.manage && (open || refundable > 0)) || (access.link && i.balance > 0)) && (
        <div className="flex flex-wrap gap-2">
          {access.manage && i.balance > 0 && <Button onClick={() => run(() => setDialog('payment'))}>{tr('Record payment')}</Button>}
          {access.link && i.balance > 0 && (
            <>
              <Button variant="secondary" loading={remind.isPending} onClick={() => run(() => remind.mutate())}><BellRing className="size-4" />{' '}{tr('Send reminder')}</Button>
              <Button variant="secondary" loading={link.isPending} onClick={() => run(() => link.mutate())}><Link2 className="size-4" />{' '}{tr('Payment link')}</Button>
            </>
          )}
          {access.manage && open && <Button variant="secondary" onClick={() => run(() => setDialog('edit'))}><Pencil className="size-4" />{' '}{tr('Edit')}</Button>}
          {access.manage && refundable > 0 && <Button variant="secondary" onClick={() => run(() => setDialog('refund'))}>{tr('Refund')}</Button>}
          {access.manage && open && refundable === 0 && (
            <Button variant="danger" loading={cancel.isPending} onClick={() => needsApproval ? run(() => setDialog('cancel')) : confirmThen(tr('Cancel bill #{number}? It stays in the list as cancelled.', { number: i.number }), () => run(() => cancel.mutate()))}>{tr('Cancel bill')}</Button>
          )}
        </div>
      )}
      {i.remindedAt && i.balance > 0 && <p className="text-xs text-slate-500">{tr('Last reminder: {date}', { date: when(i.remindedAt) })}</p>}

      {approvals.length > 0 && (
        <section>
          <h3 className="mb-2 font-medium text-ink">{tr('Approvals')}</h3>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {approvals.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-ink">{approvalText(a)}</span>
                  <span className="block text-xs text-slate-500">{[a.reason, tr('asked by {name}', { name: a.by }), a.decidedBy && tr('answered by {name}', { name: a.decidedBy }), a.note].filter(Boolean).join(' · ')}</span>
                </span>
                <ApprovalBadge status={a.status} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <BillCollection invoice={i} />

      {i.sourceId && <Installments invoice={i} onOpen={onOpen} />}

      <section>
        <h3 className="mb-2 font-medium text-ink">{tr('Payments')}</h3>
        {!payments.length ? (
          <p className="text-slate-500">{tr('Nothing received yet.')}</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-ink">{p.mistake ? tr('Correction') : p.type === 'refund' ? tr('Refund') : tr('Received')} · {tr(METHOD_LABEL[p.method])}</span>
                  <span className="block truncate text-xs text-slate-500">{[dayLabel(p.day), tr('receipt {number}', { number: p.receipt }), p.reference, p.note, p.by].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="shrink-0 tabular-nums">{p.type === 'refund' && '−'}{m(p.amount)}</span>
                <button type="button" aria-label={tr('Print receipt {receipt}', { receipt: p.receipt })} title={tr('Print receipt')} className="shrink-0 rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={() => printReceipt(workspace.name, i, p) || toast.error(tr('Your browser blocked the receipt window. Allow pop-ups for this site and try again.'))}>
                  <Printer className="size-4" />
                </button>
                <button type="button" aria-label={tr('Download receipt {receipt}', { receipt: p.receipt })} title={tr('Download PDF')} className="shrink-0 rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={() => void api.download(`/workspaces/${workspace.id}/fees/payments/${p.id}/receipt.pdf`, `receipt-${p.receipt}.pdf`).catch(toast.error)}>
                  <Download className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 font-medium text-ink">{tr('History')}</h3>
        <ol className="space-y-2">
          {[...i.history].reverse().map((h, n) => (
            <li key={n} className="flex justify-between gap-3">
              <span className="text-slate-700">{h.text}{h.by && <span className="text-slate-500">{' '}{tr('by {by}', { by: h.by })}</span>}</span>
              <span className="shrink-0 text-xs text-slate-500">{when(h.at)}</span>
            </li>
          ))}
        </ol>
      </section>

      {(dialog === 'payment' || dialog === 'refund') && <MoneyDialog kind={dialog} asks={needsApproval && dialog === 'refund'} invoice={i} max={dialog === 'payment' ? i.balance : refundable} onClose={() => setDialog(null)} onDone={() => (setDialog(null), setUrl(null), refresh())} />}
      {dialog === 'cancel' && <CancelDialog invoice={i} onClose={() => setDialog(null)} onDone={() => (setDialog(null), refresh())} />}
      {dialog === 'edit' && <EditDialog asks={needsApproval} invoice={i} onClose={() => setDialog(null)} onDone={() => (setDialog(null), setUrl(null), refresh())} />}
    </div>
  );
}

/** The other bills made together with this one. */
function Installments({ invoice, onOpen }: { invoice: FeeInvoice; onOpen?: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['fees', workspace.id, 'source', invoice.sourceId], queryFn: () => api.get<{ invoices: FeeInvoice[] }>(`/workspaces/${workspace.id}/fees/invoices?sourceId=${invoice.sourceId}`) });
  const list = q.data?.invoices ?? [];
  if (list.length < 2) return null;
  return (
    <section>
      <h3 className="mb-2 font-medium text-ink">{tr('Installments')}</h3>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {list.map((x) => (
          <li key={x.id}>
            <button type="button" disabled={!onOpen || x.id === invoice.id} onClick={() => onOpen?.(x.id)} className={cn('flex w-full items-center gap-3 px-3 py-2 text-left', x.id === invoice.id ? 'bg-slate-50' : 'enabled:hover:bg-slate-50')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{x.title}</span>
                <span className="block text-xs text-slate-500">{x.id === invoice.id ? tr('This bill') : tr('Due {date}', { date: dayLabel(x.dueDate) })}</span>
              </span>
              <span className="tabular-nums">{feeMoney(x.total, x.currency)}</span>
              <FeeBadge invoice={x} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const asksText = (): string => tr('This goes to the owner or an admin for approval first.');

/** Somebody who has to ask cannot cancel a bill alone. */
function CancelDialog({ invoice: i, onClose, onDone }: { invoice: FeeInvoice; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: tr('Sent for approval') }, mutationFn: () => api.post<InvoiceDetail>(`/workspaces/${workspace.id}/fees/invoices/${i.id}/cancel`, { reason }), onSuccess: onDone });
  return (
    <Modal title={tr('Cancel bill #{number}', { number: i.number })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Alert tone="info">{asksText()}</Alert>
        <Field label={tr('Reason')} htmlFor="fc-why" error={fieldError(save.error, 'reason')}><Input id="fc-why" required autoFocus maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {save.error && !fieldError(save.error, 'reason') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Close')}</Button>
          <Button type="submit" loading={save.isPending}>{tr('Ask for approval')}</Button>
        </div>
      </form>
    </Modal>
  );
}

function MoneyDialog({ kind, asks, invoice: i, max, onClose, onDone }: { kind: 'payment' | 'refund'; /** Needs approval. */ asks: boolean; invoice: FeeInvoice; max: number; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const today = todayIn(workspace.timezone);
  // One key per form: pressing twice, or again after a lost connection, counts once.
  const [key] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
  const [f, setF] = useState({ amount: fromMinor(max, i.currency), method: 'cash' as FeeMethod, reference: '', note: '', day: today });
  const [mistake, setMistake] = useState(false);
  const refund = kind === 'refund';
  const save = useMutation({
    mutationFn: () => api.post<InvoiceDetail & { receipt?: { sent: boolean; reason?: string } | null }>(`/workspaces/${workspace.id}/fees/invoices/${i.id}/${kind}s`, { ...f, amount: toMinor(f.amount, i.currency), key, ...(refund ? { mistake } : {}) }),
    onSuccess: (r) => {
      if (asks) return toast.success(tr('Sent for approval')), onDone();
      toast.success(mistake ? tr('Payment removed. The amount is due again.') : refund ? tr('Refund recorded.') : r.receipt?.sent ? tr('Payment recorded. Receipt sent on WhatsApp.') : tr('Payment recorded.'));
      if (r.receipt && !r.receipt.sent) toast.info(tr('The receipt was not sent: {reason}', { reason: r.receipt.reason ?? '' }));
      onDone();
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={refund ? tr('Record a refund') : tr('Record a payment')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {refund && (
          <Field label={tr('What happened')} htmlFor="fee-why">
            <Select id="fee-why" value={mistake ? 'mistake' : 'refund'} onChange={(e) => setMistake(e.target.value === 'mistake')}>
              <option value="refund">{tr('Money was given back')}</option>
              <option value="mistake">{tr('The payment was entered by mistake')}</option>
            </Select>
          </Field>
        )}
        {refund && <Alert tone="info">{mistake ? tr('The payment is taken off this bill and the amount is due again.') : tr('This only records the refund. Give the money back yourself in cash, by UPI or in Razorpay.')}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Amount ({currency})', { currency: i.currency })} htmlFor="fee-amount" error={err('amount')} hint={tr('Up to {amount}', { amount: feeMoney(max, i.currency) })}>
            <Input id="fee-amount" type="number" inputMode="decimal" required min={moneyStep(i.currency)} step={moneyStep(i.currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label={tr('Method')} htmlFor="fee-method">
            <Select id="fee-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as FeeMethod })}>
              {Object.entries(METHOD_LABEL).map(([v, label]) => <option key={v} value={v}>{tr(label)}</option>)}
            </Select>
          </Field>
          <Field label={tr('Date')} htmlFor="fee-day" error={err('day')}>
            <Input id="fee-day" type="date" required max={today} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label={tr('Reference (optional)')} htmlFor="fee-ref">
            <Input id="fee-ref" maxLength={100} placeholder={tr('UPI or cheque number')} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
          </Field>
        </div>
        {asks && <Alert tone="info">{asksText()}</Alert>}
        <Field label={asks ? tr('Reason') : refund ? tr('Reason (optional)') : tr('Note (optional)')} htmlFor="fee-note" error={err('reason')}>
          <Input id="fee-note" required={asks} maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        {save.error && !err('amount') && !err('day') && !err('reason') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{asks ? tr('Ask for approval') : mistake ? tr('Remove payment') : refund ? tr('Record refund') : tr('Record payment')}</Button>
        </div>
      </form>
    </Modal>
  );
}

function EditDialog({ asks, invoice: i, onClose, onDone }: { asks: boolean; invoice: FeeInvoice; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const [f, setF] = useState({ title: i.title, discount: fromMinor(i.discount, i.currency), lateFee: fromMinor(i.lateFee, i.currency), dueDate: i.dueDate, reason: '' });
  const more = toMinor(f.discount, i.currency) > i.discount;
  const waits = asks && more;
  const save = useMutation({
    mutationFn: () => api.patch<InvoiceDetail>(`/workspaces/${workspace.id}/fees/invoices/${i.id}`, { title: f.title, dueDate: f.dueDate, discount: toMinor(f.discount, i.currency), lateFee: toMinor(f.lateFee, i.currency), ...(f.reason.trim() ? { reason: f.reason } : {}) }),
    onSuccess: () => (toast.success(waits ? tr('The discount was sent for approval.') : tr('Bill changed.')), onDone()),
  });
  const err = (k: string) => fieldError(save.error, k);
  const total = i.subtotal - toMinor(f.discount, i.currency) + toMinor(f.lateFee, i.currency);
  return (
    <Modal title={tr('Edit bill #{number}', { number: i.number })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Title')} htmlFor="fe-title" error={err('title')}><Input id="fe-title" required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Discount ({currency})', { currency: i.currency })} htmlFor="fe-discount" error={err('discount')}><Input id="fe-discount" type="number" inputMode="decimal" required min={0} step={moneyStep(i.currency)} value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} /></Field>
          <Field label={tr('Late fee ({currency})', { currency: i.currency })} htmlFor="fe-late" error={err('lateFee')}><Input id="fe-late" type="number" inputMode="decimal" required min={0} step={moneyStep(i.currency)} value={f.lateFee} onChange={(e) => setF({ ...f, lateFee: e.target.value })} /></Field>
        </div>
        <Field label={tr('Due date')} htmlFor="fe-due" error={err('dueDate')}><Input id="fe-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        {waits && <Alert tone="info">{tr('The discount goes to the owner or an admin for approval first. Other changes are saved now.')}</Alert>}
        {more && <Field label={waits ? tr('Reason for the discount') : tr('Reason for the discount (optional)')} htmlFor="fe-why" error={err('reason')} hint={tr('For example: scholarship, brother or sister, fee waiver.')}><Input id="fe-why" required={waits} maxLength={200} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>}
        {total >= 0 && <p className="flex justify-between text-sm font-medium text-ink"><span>{tr('New total')}</span><span className="tabular-nums">{feeMoney(total, i.currency)}</span></p>}
        {save.error && !['title', 'discount', 'lateFee', 'dueDate', 'reason'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{tr('Save')}</Button>
        </div>
      </form>
    </Modal>
  );
}
