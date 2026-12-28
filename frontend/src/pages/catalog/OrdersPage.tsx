import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, MessageSquare, Plus, ShoppingCart } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Modal } from '../../components/crm';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { Drawer, when } from '../calling/shared';
import { ORDER_STATUSES, OrderBadge, ProductPicker, STATUS_LABEL, money, type Order, type OrderStatus, type Product } from './shared';

const PayBadge = ({ o }: { o: Order }) => (o.payment.status === 'paid' ? <Badge tone="green">Paid</Badge> : o.payment.status === 'refunded' ? <Badge>Refunded</Badge> : <Badge tone="amber">{o.payment.method === 'cod' ? 'Cash on delivery' : o.payment.method === 'online' ? 'Waiting for payment' : 'Not paid'}</Badge>);

export function OrdersPage() {
  const { workspace, can } = useWorkspace();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const base = `/workspaces/${workspace.id}/orders`;
  const openId = params.get('open');
  const query = new URLSearchParams(params);
  query.delete('open');
  const q = useQuery({ queryKey: ['orders', workspace.id, query.toString()], queryFn: () => api.get<{ orders: Order[]; total: number; counts: Partial<Record<OrderStatus, number>> }>(`${base}?${query}`), placeholderData: keepPreviousData });
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    if (k !== 'page' && k !== 'open') p.delete('page');
    setParams(p, { replace: true });
  };
  const status = (params.get('status') ?? '') as OrderStatus | '';
  const counts = q.data?.counts ?? {};
  const page = Number(params.get('page') ?? 1);
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / 50));
  return (
    <>
      <PageHeader
        title="Orders"
        description="Carts customers send on WhatsApp, from new to delivered."
        actions={
          <>
            {can('contacts:export') && <Button variant="secondary" onClick={() => void api.download(`${base}/export?${query}`, 'orders.csv').catch(toast.error)}><Download className="size-4" /> Export</Button>}
            {can('orders:manage') && <Button onClick={() => setAdding(true)}><Plus className="size-4" /> Add order</Button>}
          </>
        }
      />
      <Tabs label="Order status" value={status} onChange={(v) => set('status', v)} tabs={[{ value: '' as const, label: 'All', count: Object.values(counts).reduce((a, b) => a + b, 0) }, ...ORDER_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s], count: counts[s] ?? 0 }))]} />
      <div className="my-4 flex flex-wrap gap-2">
        <Input type="search" className="w-full sm:w-64" aria-label="Search orders" placeholder="Order number, name or phone" value={params.get('q') ?? ''} onChange={(e) => set('q', e.target.value)} />
        <Select className="w-40" aria-label="Payment" value={params.get('payment') ?? ''} onChange={(e) => set('payment', e.target.value)}><option value="">Any payment</option><option value="paid">Paid</option><option value="unpaid">Not paid</option></Select>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="relative overflow-x-auto">
          {!q.data.orders.length ? (
            <EmptyState icon={<ShoppingCart className="size-5" />} title={query.size ? 'No orders match' : 'No orders yet'}>{query.size ? 'Try another status or search.' : 'When a customer sends a cart on WhatsApp, it appears here.'}</EmptyState>
          ) : (
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500"><tr>{['Order', 'Customer', 'Items', 'Total', 'Payment', 'Status', 'Placed'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {q.data.orders.map((o) => (
                  <tr key={o.id} className="cursor-pointer hover:bg-slate-50" onClick={() => set('open', o.id)}>
                    <td className="px-3 py-2"><button className="font-medium text-brand-700 hover:underline">{o.number}</button></td>
                    <td className="px-3 py-2"><span className="block max-w-48 truncate text-ink">{o.contact?.name ?? 'Deleted contact'}</span><span className="text-xs text-slate-500">{formatPhone(o.contact?.phone ?? null)}</span></td>
                    <td className="max-w-64 px-3 py-2"><span className="block truncate text-slate-600">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</span>{o.items.some((i) => i.short) && <span className="text-xs text-red-600">Not enough stock</span>}</td>
                    <td className="px-3 py-2 tabular-nums">{money(o.total, o.currency)}</td>
                    <td className="px-3 py-2"><PayBadge o={o} /></td>
                    <td className="px-3 py-2"><OrderBadge status={o.status} /></td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-500">{when(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {pages > 1 && <div className="mt-4 flex items-center justify-end gap-2 text-sm"><Button variant="secondary" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>Previous</Button><span>Page {page} of {pages}</span><Button variant="secondary" disabled={page >= pages} onClick={() => set('page', String(page + 1))}>Next</Button></div>}
      {openId && <OrderDrawer key={openId} id={openId} onClose={() => set('open', '')} />}
      {adding && <NewOrder onClose={() => setAdding(false)} onDone={(id) => (setAdding(false), set('open', id))} />}
    </>
  );
}

function OrderDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['order', workspace.id, id], queryFn: () => api.get<{ order: Order }>(`/workspaces/${workspace.id}/orders/${id}`) });
  return (
    <Drawer title={q.data ? `Order ${q.data.order.number}` : 'Order'} onClose={onClose}>
      <div className="p-4 sm:p-5">{q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what="this order" onRetry={() => void q.refetch()} /> : <OrderDetails o={q.data.order} />}</div>
    </Drawer>
  );
}

function OrderDetails({ o }: { o: Order }) {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const edit = can('orders:manage');
  const [tracking, setTracking] = useState(o.trackingUrl);
  const [address, setAddress] = useState(o.address);
  const [notify, setNotify] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const base = `/workspaces/${workspace.id}/orders/${o.id}`;
  const done = (d: { order: Order }) => {
    qc.setQueryData(['order', workspace.id, o.id], d);
    void qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
    void qc.invalidateQueries({ queryKey: ['products', workspace.id] });
    setAddress(d.order.address);
  };
  const save = useMutation({ mutationFn: (b: object) => api.patch<{ order: Order }>(base, b), onSuccess: (d) => (done(d), setCancelling(false)) });
  const pay = useMutation({ mutationFn: () => api.post<{ order: Order }>(`${base}/payment-link`), onSuccess: (d) => (done(d), toast.success('Payment link sent.')) });
  const at = ORDER_STATUSES.indexOf(o.status);
  const next = o.status === 'cancelled' || o.status === 'delivered' ? null : ORDER_STATUSES[at + 1]!;
  return (
    <div className="space-y-6 text-sm">
      <div className="flex flex-wrap items-center gap-2"><OrderBadge status={o.status} /><PayBadge o={o} /><span className="text-slate-500">{when(o.createdAt)}</span></div>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0"><p className="truncate font-medium text-ink">{o.contact?.name ?? 'Deleted contact'}</p><p className="text-slate-500">{formatPhone(o.contact?.phone ?? null)}</p></div>
        {o.contact && <Link to={`/w/${workspace.id}/contacts/${o.contact.id}`}><Button variant="secondary"><MessageSquare className="size-4" /> Customer</Button></Link>}
      </div>
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {o.items.map((i) => (
          <li key={i.sku} className="flex justify-between gap-3 px-3 py-2"><span className="min-w-0"><span className="block text-ink">{i.quantity} × {i.name}</span>{i.short && <span className="text-xs text-red-600">Not enough stock</span>}</span><span className="tabular-nums">{money(i.price * i.quantity, o.currency)}</span></li>
        ))}
        <li className="flex justify-between px-3 py-2 font-medium text-ink"><span>Total</span><span className="tabular-nums">{money(o.total, o.currency)}</span></li>
      </ul>
      {o.customerNote && <div><p className="font-medium text-ink">Customer's note</p><p className="text-slate-600">{o.customerNote}</p></div>}
      {(save.error ?? pay.error) && !fieldError(save.error, 'trackingUrl') && <Alert>{errorMessage(save.error ?? pay.error)}</Alert>}
      {edit && next && (
        <div className="space-y-3">
          {(next === 'shipped' || o.status === 'shipped') && <Field label="Tracking link (optional)" htmlFor="o-track" error={fieldError(save.error, 'trackingUrl')}><Input id="o-track" type="url" placeholder="https://" value={tracking} onChange={(e) => setTracking(e.target.value)} /></Field>}
          <label className="flex items-center gap-2"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Tell the customer on WhatsApp</label>
          <div className="flex flex-wrap gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate({ status: next, notify, ...(tracking !== o.trackingUrl ? { trackingUrl: tracking } : {}) })}>Mark as {STATUS_LABEL[next].toLowerCase()}</Button>
            <Button variant="danger" onClick={() => setCancelling(true)}>Cancel order</Button>
          </div>
        </div>
      )}
      {edit && o.status !== 'cancelled' && (
        <div className="flex flex-wrap gap-2">
          {o.payment.status !== 'paid' && <Button variant="secondary" loading={pay.isPending} onClick={() => pay.mutate()}>Send payment link</Button>}
          {o.payment.status !== 'paid' && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate({ paymentStatus: 'paid' })}>Mark as paid</Button>}
          {o.payment.status === 'paid' && <Button variant="ghost" loading={save.isPending} onClick={() => save.mutate({ paymentStatus: 'refunded' })}>Mark as refunded</Button>}
        </div>
      )}
      <form onSubmit={(e) => (e.preventDefault(), save.mutate({ address }))}>
        <Field label="Delivery address" htmlFor="o-addr"><textarea id="o-addr" rows={3} disabled={!edit} maxLength={1000} value={address} onChange={(e) => setAddress(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:outline-none disabled:bg-slate-100" /></Field>
        {edit && address !== o.address && <Button type="submit" variant="secondary" className="mt-2" loading={save.isPending}>Save address</Button>}
      </form>
      <div>
        <h3 className="mb-2 font-medium text-ink">History</h3>
        <ol className="space-y-2">{[...o.history].reverse().map((h, i) => <li key={i} className="flex justify-between gap-3"><span className="text-slate-700">{h.text}{h.by && <span className="text-slate-500"> by {h.by}</span>}</span><span className="shrink-0 text-xs text-slate-500">{when(h.at)}</span></li>)}</ol>
      </div>
      {cancelling && (
        <ConfirmDialog title={`Cancel order ${o.number}?`} confirmLabel="Cancel order" cancelLabel="Keep it" loading={save.isPending} onConfirm={() => save.mutate({ status: 'cancelled', notify })} onClose={() => setCancelling(false)}>
          The items go back into stock{notify ? ' and the customer is told on WhatsApp' : ''}.{o.payment.status === 'paid' && ' This order is paid: refund the customer yourself.'}
        </ConfirmDialog>
      )}
    </div>
  );
}

function NewOrder({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [f, setF] = useState({ phone: '', name: '', address: '', note: '' });
  const [ids, setIds] = useState<string[]>([]);
  const [known, setKnown] = useState<Record<string, Product>>({});
  const [qty, setQty] = useState<Record<string, number>>({});
  const save = useMutation({
    mutationFn: () => api.post<{ order: Order }>(`/workspaces/${workspace.id}/orders`, { ...f, items: ids.map((productId) => ({ productId, quantity: qty[productId] || 1 })) }),
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['orders', workspace.id] }), onDone(r.order.id)),
  });
  const total = ids.reduce((n, i) => n + (known[i]?.salePrice ?? known[i]?.price ?? 0) * (qty[i] || 1), 0);
  return (
    <Modal wide title="Add order" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Customer's phone" htmlFor="no-phone" error={fieldError(save.error, 'phone')}><Input id="no-phone" required inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Name (optional)" htmlFor="no-name"><Input id="no-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        </div>
        <ProductPicker by="id" max={50} value={ids} onChange={(v, products) => (setIds(v), setKnown((k) => ({ ...k, ...Object.fromEntries(products.map((p) => [p.id, p])) })))} />
        {ids.length > 0 && (
          <ul className="space-y-2 text-sm">
            {ids.map((i) => <li key={i} className="flex items-center gap-3"><span className="min-w-0 flex-1 truncate">{known[i]?.name}</span><Input type="number" min={1} max={9999} className="w-20" aria-label={`Quantity of ${known[i]?.name}`} value={qty[i] ?? 1} onChange={(e) => setQty({ ...qty, [i]: Math.max(1, Math.round(Number(e.target.value)) || 1) })} /></li>)}
            <li className="flex justify-between font-medium text-ink"><span>Total</span><span className="tabular-nums">{money(total, workspace.currency)}</span></li>
          </ul>
        )}
        <Field label="Delivery address (optional)" htmlFor="no-addr"><Input id="no-addr" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Note (optional)" htmlFor="no-note"><Input id="no-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {save.error && !fieldError(save.error, 'phone') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={!ids.length} loading={save.isPending}>Add order</Button></div>
      </form>
    </Modal>
  );
}
