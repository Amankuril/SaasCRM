import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Copy, Link2, Pencil, Printer } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { Drawer, when } from '../../pages/calling/shared';
import { printReceipt } from './receipt';
import { FeeBadge, METHOD_LABEL, dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn, useFeeAccess, type FeeInvoice, type FeeMethod, type InvoiceDetail } from './shared';

/** One bill: items, payments, and everything that can be done with it. */
export function InvoiceDrawer({ id, onOpen, onClose }: { id: string; /** Opens another installment of the same plan. */ onOpen?: (id: string) => void; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['fees', workspace.id, 'invoice', id], queryFn: () => api.get<InvoiceDetail>(`/workspaces/${workspace.id}/fees/invoices/${id}`) });
  return (
    <Drawer title={q.data ? `Bill #${q.data.invoice.number}` : 'Bill'} onClose={onClose}>
      <div className="p-4 sm:p-5">{q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what="this bill" onRetry={() => void q.refetch()} /> : <Detail data={q.data} onOpen={onOpen} />}</div>
    </Drawer>
  );
}

function Detail({ data: { invoice: i, payments }, onOpen }: { data: InvoiceDetail; onOpen?: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const access = useFeeAccess();
  const qc = useQueryClient();
  const toast = useToast();
  const [dialog, setDialog] = useState<'payment' | 'refund' | 'edit' | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const base = `/workspaces/${workspace.id}/fees/invoices/${i.id}`;
  const m = (n: number) => feeMoney(n, i.currency);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['fees', workspace.id] });

  const cancel = useMutation({ mutationFn: () => api.post<InvoiceDetail>(`${base}/cancel`), onSuccess: () => (refresh(), toast.success('Bill cancelled.')) });
  const link = useMutation({ mutationFn: () => api.post<{ url: string }>(`${base}/link`), onSuccess: (r) => (setUrl(r.url), refresh()) });
  const remind = useMutation({
    mutationFn: () => api.post<{ sent: boolean; reason?: string; link: string | null }>(`${base}/remind`),
    onSuccess: (r) => {
      if (r.sent) toast.success('Reminder sent on WhatsApp.');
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
          {i.balance > 0 && <p className={cn('mt-1', i.overdue ? 'text-red-600' : 'text-slate-500')}>Due on {dayLabel(i.dueDate)}</p>}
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
        {i.discount > 0 && <div><dt>Discount</dt><dd>−{m(i.discount)}</dd></div>}
        {i.lateFee > 0 && <div><dt>Late fee</dt><dd>{m(i.lateFee)}</dd></div>}
        <div className="font-medium text-ink"><dt>Total</dt><dd>{m(i.total)}</dd></div>
        {i.paid > 0 && <div><dt>Paid</dt><dd>{m(i.paid)}</dd></div>}
        {i.refunded > 0 && <div><dt>Refunded</dt><dd>−{m(i.refunded)}</dd></div>}
        {open && <div className="font-medium text-ink"><dt>Left to pay</dt><dd>{m(i.balance)}</dd></div>}
      </dl>

      {error && <Alert>{errorMessage(error)}</Alert>}
      {notSent && <Alert>The reminder was not sent. {notSent}</Alert>}
      {url && (
        <div className="flex gap-2">
          <Input readOnly aria-label="Payment link" value={url} onFocus={(e) => e.target.select()} />
          <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success('Link copied.'), toast.error)}>
            <Copy className="size-4" /> Copy
          </Button>
        </div>
      )}

      {((access.manage && (open || refundable > 0)) || (access.link && i.balance > 0)) && (
        <div className="flex flex-wrap gap-2">
          {access.manage && i.balance > 0 && <Button onClick={() => run(() => setDialog('payment'))}>Record payment</Button>}
          {access.link && i.balance > 0 && (
            <>
              <Button variant="secondary" loading={remind.isPending} onClick={() => run(() => remind.mutate())}><BellRing className="size-4" /> Send reminder</Button>
              <Button variant="secondary" loading={link.isPending} onClick={() => run(() => link.mutate())}><Link2 className="size-4" /> Payment link</Button>
            </>
          )}
          {access.manage && open && <Button variant="secondary" onClick={() => run(() => setDialog('edit'))}><Pencil className="size-4" /> Edit</Button>}
          {access.manage && refundable > 0 && <Button variant="secondary" onClick={() => run(() => setDialog('refund'))}>Refund</Button>}
          {access.manage && open && refundable === 0 && (
            <Button variant="danger" loading={cancel.isPending} onClick={() => confirmThen(`Cancel bill #${i.number}? It stays in the list as cancelled.`, () => run(() => cancel.mutate()))}>Cancel bill</Button>
          )}
        </div>
      )}
      {i.remindedAt && i.balance > 0 && <p className="text-xs text-slate-500">Last reminder: {when(i.remindedAt)}</p>}

      {i.sourceId && <Installments invoice={i} onOpen={onOpen} />}

      <section>
        <h3 className="mb-2 font-medium text-ink">Payments</h3>
        {!payments.length ? (
          <p className="text-slate-500">Nothing received yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-ink">{p.mistake ? 'Correction' : p.type === 'refund' ? 'Refund' : 'Received'} · {METHOD_LABEL[p.method]}</span>
                  <span className="block truncate text-xs text-slate-500">{[dayLabel(p.day), `receipt ${p.receipt}`, p.reference, p.note, p.by].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="shrink-0 tabular-nums">{p.type === 'refund' && '−'}{m(p.amount)}</span>
                <button type="button" aria-label={`Print receipt ${p.receipt}`} title="Print receipt" className="shrink-0 rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={() => printReceipt(workspace.name, i, p) || toast.error('Your browser blocked the receipt window. Allow pop-ups for this site and try again.')}>
                  <Printer className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 font-medium text-ink">History</h3>
        <ol className="space-y-2">
          {[...i.history].reverse().map((h, n) => (
            <li key={n} className="flex justify-between gap-3">
              <span className="text-slate-700">{h.text}{h.by && <span className="text-slate-500"> by {h.by}</span>}</span>
              <span className="shrink-0 text-xs text-slate-500">{when(h.at)}</span>
            </li>
          ))}
        </ol>
      </section>

      {(dialog === 'payment' || dialog === 'refund') && <MoneyDialog kind={dialog} invoice={i} max={dialog === 'payment' ? i.balance : refundable} onClose={() => setDialog(null)} onDone={() => (setDialog(null), setUrl(null), refresh())} />}
      {dialog === 'edit' && <EditDialog invoice={i} onClose={() => setDialog(null)} onDone={() => (setDialog(null), setUrl(null), refresh())} />}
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
      <h3 className="mb-2 font-medium text-ink">Installments</h3>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {list.map((x) => (
          <li key={x.id}>
            <button type="button" disabled={!onOpen || x.id === invoice.id} onClick={() => onOpen?.(x.id)} className={cn('flex w-full items-center gap-3 px-3 py-2 text-left', x.id === invoice.id ? 'bg-slate-50' : 'enabled:hover:bg-slate-50')}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{x.title}</span>
                <span className="block text-xs text-slate-500">{x.id === invoice.id ? 'This bill' : `Due ${dayLabel(x.dueDate)}`}</span>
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

function MoneyDialog({ kind, invoice: i, max, onClose, onDone }: { kind: 'payment' | 'refund'; invoice: FeeInvoice; max: number; onClose: () => void; onDone: () => void }) {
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
      toast.success(mistake ? 'Payment removed. The amount is due again.' : refund ? 'Refund recorded.' : r.receipt?.sent ? 'Payment recorded. Receipt sent on WhatsApp.' : 'Payment recorded.');
      if (r.receipt && !r.receipt.sent) toast.info(`The receipt was not sent: ${r.receipt.reason}`);
      onDone();
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={refund ? 'Record a refund' : 'Record a payment'} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {refund && (
          <Field label="What happened" htmlFor="fee-why">
            <Select id="fee-why" value={mistake ? 'mistake' : 'refund'} onChange={(e) => setMistake(e.target.value === 'mistake')}>
              <option value="refund">Money was given back</option>
              <option value="mistake">The payment was entered by mistake</option>
            </Select>
          </Field>
        )}
        {refund && <Alert tone="info">{mistake ? 'The payment is taken off this bill and the amount is due again.' : 'This only records the refund. Give the money back yourself in cash, by UPI or in Razorpay.'}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Amount (${i.currency})`} htmlFor="fee-amount" error={err('amount')} hint={`Up to ${feeMoney(max, i.currency)}`}>
            <Input id="fee-amount" type="number" inputMode="decimal" required min={moneyStep(i.currency)} step={moneyStep(i.currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label="Method" htmlFor="fee-method">
            <Select id="fee-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as FeeMethod })}>
              {Object.entries(METHOD_LABEL).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </Select>
          </Field>
          <Field label="Date" htmlFor="fee-day" error={err('day')}>
            <Input id="fee-day" type="date" required max={today} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label="Reference (optional)" htmlFor="fee-ref">
            <Input id="fee-ref" maxLength={100} placeholder="UPI or cheque number" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
          </Field>
        </div>
        <Field label={refund ? 'Reason (optional)' : 'Note (optional)'} htmlFor="fee-note">
          <Input id="fee-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        {save.error && !err('amount') && !err('day') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{mistake ? 'Remove payment' : refund ? 'Record refund' : 'Record payment'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function EditDialog({ invoice: i, onClose, onDone }: { invoice: FeeInvoice; onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const [f, setF] = useState({ title: i.title, discount: fromMinor(i.discount, i.currency), lateFee: fromMinor(i.lateFee, i.currency), dueDate: i.dueDate });
  const save = useMutation({
    mutationFn: () => api.patch<InvoiceDetail>(`/workspaces/${workspace.id}/fees/invoices/${i.id}`, { title: f.title, dueDate: f.dueDate, discount: toMinor(f.discount, i.currency), lateFee: toMinor(f.lateFee, i.currency) }),
    onSuccess: () => (toast.success('Bill changed.'), onDone()),
  });
  const err = (k: string) => fieldError(save.error, k);
  const total = i.subtotal - toMinor(f.discount, i.currency) + toMinor(f.lateFee, i.currency);
  return (
    <Modal title={`Edit bill #${i.number}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Title" htmlFor="fe-title" error={err('title')}><Input id="fe-title" required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={`Discount (${i.currency})`} htmlFor="fe-discount" error={err('discount')}><Input id="fe-discount" type="number" inputMode="decimal" required min={0} step={moneyStep(i.currency)} value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} /></Field>
          <Field label={`Late fee (${i.currency})`} htmlFor="fe-late" error={err('lateFee')}><Input id="fe-late" type="number" inputMode="decimal" required min={0} step={moneyStep(i.currency)} value={f.lateFee} onChange={(e) => setF({ ...f, lateFee: e.target.value })} /></Field>
        </div>
        <Field label="Due date" htmlFor="fe-due" error={err('dueDate')}><Input id="fe-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        {total >= 0 && <p className="flex justify-between text-sm font-medium text-ink"><span>New total</span><span className="tabular-nums">{feeMoney(total, i.currency)}</span></p>}
        {save.error && !['title', 'discount', 'lateFee', 'dueDate'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
