import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Wallet as WalletIcon } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Spinner, errorMessage } from '../../components/ui';
import { api, type MetaPaymentStatus, type WalletInfo } from '../../lib/api';
import { brandName } from '../../lib/branding';
import { formatDate } from '../../lib/options';
import { loadRazorpay, type RazorpayResult } from '../../lib/razorpay';
import { useWorkspace } from '../../layouts/workspaceContext';

const rupees = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(paise / 100);

export function useWallet(page = 1) {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['wallet', workspace.id, page], queryFn: () => api.get<WalletInfo>(`/workspaces/${workspace.id}/billing/wallet?page=${page}`) });
}

const META: Record<MetaPaymentStatus['status'], { label: string; tone: 'green' | 'red' | 'gray'; text: string }> = {
  working: { label: 'Working', tone: 'green', text: 'Meta charged your WhatsApp account for recent messages without a problem.' },
  problem: { label: 'Payment problem', tone: 'red', text: 'Meta refused a message because of your payment method. Add or fix it in WhatsApp Manager, then send again.' },
  unknown: { label: 'Not known yet', tone: 'gray', text: 'You have not sent a paid message in the last 60 days, so we cannot tell. Check in WhatsApp Manager that a payment method is added.' },
  not_connected: { label: 'Not connected', tone: 'gray', text: 'Connect your WhatsApp number first.' },
};

/** Whether Meta can charge the business, and where to add a card. Card details never enter this app. */
export function MetaPaymentCard() {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['meta-payment', workspace.id], queryFn: () => api.get<MetaPaymentStatus>(`/workspaces/${workspace.id}/billing/meta-payment`) });
  const s = q.data && META[q.data.status];
  return (
    <Card className="flex flex-col p-5">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">WhatsApp message charges (billed by Meta)</h2>
        {s && <Badge tone={s.tone}>{s.label}</Badge>}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <div className="mt-3">
          <Alert>{errorMessage(q.error)}</Alert>
        </div>
      ) : (
        <>
          <p className="mt-2 text-sm text-slate-600">{s!.text}</p>
          {q.data.status === 'problem' && q.data.lastErrorAt && <p className="mt-1 text-xs text-slate-500">Last refused on {formatDate(q.data.lastErrorAt, true)}.</p>}
          {q.data.manageUrl && (
            <>
              <a href={q.data.manageUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex min-h-9 w-fit items-center gap-1.5 rounded-lg border border-slate-300 bg-surface px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
                Add payment method <ExternalLink className="size-3.5" />
              </a>
              <p className="mt-2 text-xs text-slate-500">Opens Meta&apos;s WhatsApp Manager. There, open Billing or Payment settings and add a card. Meta charges it directly; we never see your card.</p>
            </>
          )}
        </>
      )}
    </Card>
  );
}

/** Prepaid balance for the plan here. */
export function WalletCard({ manage, razorpayKeyId, onChange }: { manage: boolean; razorpayKeyId: string | null; onChange: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [alerting, setAlerting] = useState(false);
  const [amount, setAmount] = useState('1000');
  const [limit, setLimit] = useState('');
  const [sandbox, setSandbox] = useState<{ orderId: string; amount: number } | null>(null);
  const wallet = useWallet(page);
  const base = `/workspaces/${workspace.id}/billing/wallet`;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['wallet', workspace.id] });
    onChange();
  };

  const confirm = useMutation({
    mutationFn: (r: RazorpayResult) => api.post<{ completed: boolean }>(`${base}/confirm`, r),
    onSuccess: ({ completed }) => (completed ? toast.success('Money added to your wallet.') : toast.success('Payment received. The balance updates when the bank confirms it.')),
    onSettled: refresh,
  });
  const recharge = useMutation({
    mutationFn: async () => {
      const order = await api.post<{ orderId: string; amount: number; currency: string; provider: string; razorpayKeyId: string | null }>(`${base}/recharge`, { amount: Math.round(Number(amount) * 100) });
      if (order.provider === 'razorpay') await loadRazorpay();
      return order;
    },
    onSuccess: (order) => {
      setAdding(false);
      refresh();
      if (order.provider !== 'razorpay') return setSandbox(order);
      const rzp = new window.Razorpay!({
        key: order.razorpayKeyId ?? razorpayKeyId ?? '',
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: brandName(),
        description: 'Wallet recharge',
        prefill: { email: user?.email, name: user?.name },
        theme: { color: '#080808' },
        handler: (r) => confirm.mutate(r),
        modal: { ondismiss: refresh },
      });
      rzp.on('payment.failed', (r) => toast.error(r.error?.description ?? 'The payment did not go through.'));
      rzp.open();
    },
  });
  const finishSandbox = useMutation({
    mutationFn: (outcome: 'success' | 'failure') => api.post(`${base}/sandbox/complete`, { orderId: sandbox!.orderId, outcome }),
    onSuccess: () => {
      setSandbox(null);
      refresh();
    },
  });
  const saveLimit = useMutation({
    mutationFn: () => api.patch(base, { lowBalanceAt: limit.trim() === '' ? null : Math.round(Number(limit) * 100) }),
    onSuccess: () => {
      setAlerting(false);
      refresh();
    },
  });

  const w = wallet.data;
  return (
    <Card className="p-5 lg:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">{brandName()} wallet</h2>
          <p className="text-xs text-slate-500">Pays for your {brandName()} plan only. It does not pay Meta for WhatsApp messages.</p>
        </div>
        {manage && (
          <div className="flex gap-2">
            <Button variant="secondary" disabled={!w} onClick={() => (setLimit(w?.lowBalanceAt == null ? '' : String(w.lowBalanceAt / 100)), setAlerting(true))}>
              Low balance alert
            </Button>
            <Button onClick={() => setAdding(true)} disabled={!w}>
              Add money
            </Button>
          </div>
        )}
      </div>
      {wallet.isPending ? (
        <Spinner />
      ) : wallet.error ? (
        <div className="mt-3">
          <Alert>{errorMessage(wallet.error)}</Alert>
        </div>
      ) : (
        <>
          <p className="mt-3 text-2xl font-semibold text-ink tabular-nums">{rupees(w!.balance)}</p>
          <p className="text-xs text-slate-500">{w!.lowBalanceAt == null ? 'No low balance alert is set.' : `Owners get an email when it falls below ${rupees(w!.lowBalanceAt)}.`}</p>
          {w!.low && (
            <div className="mt-3">
              <Alert>Your balance is low. Add money so your plan renews on time.</Alert>
            </div>
          )}
          {confirm.error != null && (
            <div className="mt-3">
              <Alert>{errorMessage(confirm.error)}</Alert>
            </div>
          )}
          {w!.transactions.length === 0 ? (
            <EmptyState icon={<WalletIcon className="size-5" />} title="No transactions yet" />
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Date</th>
                    <th className="py-2 pr-4 font-medium">Type</th>
                    <th className="py-2 pr-4 text-right font-medium">Amount</th>
                    <th className="py-2 pr-4 text-right font-medium">Balance</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {w!.transactions.map((t) => (
                    <tr key={t.id}>
                      <td className="py-2 pr-4 whitespace-nowrap">{formatDate(t.createdAt, true)}</td>
                      <td className="py-2 pr-4" title={t.reference ?? undefined}>
                        {t.description}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {t.amount > 0 ? '+' : '−'}
                        {rupees(Math.abs(t.amount))}
                      </td>
                      <td className="py-2 pr-4 text-right text-slate-500 tabular-nums">{t.balanceAfter == null ? '—' : rupees(t.balanceAfter)}</td>
                      <td className="py-2">
                        <Badge tone={t.status === 'success' ? 'green' : t.status === 'failed' ? 'red' : 'amber'}>{t.status === 'success' ? 'Done' : t.status === 'failed' ? 'Not paid' : 'Waiting'}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {w!.pages > 1 && (
                <div className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-500">
                  <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Newer
                  </Button>
                  Page {page} of {w!.pages}
                  <Button variant="secondary" disabled={page >= w!.pages} onClick={() => setPage(page + 1)}>
                    Older
                  </Button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {adding && w && (
        <Modal title="Add money" onClose={() => setAdding(false)}>
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), recharge.mutate())}>
            {recharge.error != null && <Alert>{errorMessage(recharge.error)}</Alert>}
            <Field label="Amount (₹)" htmlFor="wl-amount" hint={`${rupees(w.minRecharge)} to ${rupees(w.maxRecharge)}`}>
              <Input id="wl-amount" type="number" min={w.minRecharge / 100} max={w.maxRecharge / 100} step="1" required value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" loading={recharge.isPending}>
                Continue to payment
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {alerting && (
        <Modal title="Low balance alert" onClose={() => setAlerting(false)}>
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), saveLimit.mutate())}>
            {saveLimit.error != null && <Alert>{errorMessage(saveLimit.error)}</Alert>}
            <Field label="Email owners when the balance falls below (₹)" htmlFor="wl-limit" hint="Leave empty for no alert.">
              <Input id="wl-limit" type="number" min={0} value={limit} onChange={(e) => setLimit(e.target.value)} />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" loading={saveLimit.isPending}>
                Save
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {sandbox && (
        <Modal title="Sandbox checkout" onClose={() => setSandbox(null)}>
          <div className="space-y-4 text-sm">
            <p>Wallet recharge of {rupees(sandbox.amount)}. This stands in for Razorpay&apos;s payment page. Nothing is charged.</p>
            {finishSandbox.error != null && <Alert>{errorMessage(finishSandbox.error)}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={finishSandbox.isPending} onClick={() => finishSandbox.mutate('failure')}>
                Decline payment
              </Button>
              <Button loading={finishSandbox.isPending} onClick={() => finishSandbox.mutate('success')}>
                Pay {rupees(sandbox.amount)}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}
