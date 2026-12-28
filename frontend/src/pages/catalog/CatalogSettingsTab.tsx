import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, Field, Input, LoadError, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type MessageTemplate } from '../../lib/api';
import { STATUS_LABEL, UPDATE_KEYS, useCatalogSettings, type CatalogSettings, type UpdateKey } from './shared';

function Section({ title, description, badge, children }: { title: string; description: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2"><h2 className="text-base font-medium text-ink">{title}</h2>{badge}</div>
      <p className="mt-1 max-w-3xl text-sm text-slate-500">{description}</p>
      <div className="mt-4">{children}</div>
    </Card>
  );
}

function useSave(done?: () => void) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (body: object) => api.patch<CatalogSettings>(`/workspaces/${workspace.id}/catalog/settings`, body),
    onSuccess: (d) => {
      qc.setQueryData(['catalog-settings', workspace.id], d);
      toast.success('Saved.');
      done?.();
    },
  });
}

export function CatalogSettingsTab() {
  const { workspace } = useWorkspace();
  const q = useCatalogSettings();
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-6" key={workspace.id}>
      <MetaCatalog s={q.data} />
      <Payments s={q.data} />
      <Updates s={q.data} />
    </div>
  );
}

function MetaCatalog({ s }: { s: CatalogSettings }) {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/catalog`;
  const owner = can('workspace:update');
  const [id, setId] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [storeUrl, setStoreUrl] = useState(s.storeUrl);
  const list = useQuery({ queryKey: ['meta-catalogs', workspace.id], queryFn: () => api.get<{ catalogs: { id: string; name: string }[] }>(`${base}/meta-catalogs`), enabled: !s.catalog && s.whatsappConnected && owner, retry: false });
  const done = (d: CatalogSettings) => {
    qc.setQueryData(['catalog-settings', workspace.id], d);
    void qc.invalidateQueries({ queryKey: ['products', workspace.id] });
  };
  const connect = useMutation({ mutationFn: (catalogId: string) => api.post<CatalogSettings>(`${base}/connect`, { catalogId }), onSuccess: (d) => (done(d), toast.success('Catalog connected. Your products are on their way to Meta.')) });
  const leave = useMutation({ mutationFn: () => api.post<CatalogSettings>(`${base}/disconnect`), onSuccess: (d) => (done(d), setLeaving(false)) });
  const save = useSave();
  return (
    <Section title="Meta catalog" badge={s.catalog ? <Badge tone="green">Connected</Badge> : <Badge>Not connected</Badge>} description="WhatsApp shows products from a Meta Commerce catalog. Connect one, and every product you add or change here is sent to it.">
      {s.catalog ? (
        <div className="space-y-4 text-sm">
          <p className="text-slate-700">{s.catalog.name} <span className="text-slate-500 tabular-nums">({s.catalog.id})</span></p>
          <p className="text-slate-500">{s.sync.waiting ? `${s.sync.waiting} product(s) being checked by Meta.` : s.sync.failed ? `${s.sync.failed} product(s) need a fix.` : 'Everything is up to date.'}</p>
          <form className="flex max-w-xl items-end gap-2" onSubmit={(e) => (e.preventDefault(), save.mutate({ storeUrl }))}>
            <div className="flex-1"><Field label="Your shop's website (optional)" htmlFor="cs-url" hint="Used for products without their own page. Empty uses a link to your WhatsApp number." error={fieldError(save.error, 'storeUrl')}><Input id="cs-url" type="url" placeholder="https://" value={storeUrl} onChange={(e) => setStoreUrl(e.target.value)} /></Field></div>
            <Button type="submit" variant="secondary" className="mb-6" loading={save.isPending} disabled={storeUrl === s.storeUrl}>Save</Button>
          </form>
          {owner && <Button variant="danger" onClick={() => setLeaving(true)}>Disconnect catalog</Button>}
          {leaving && (
            <ConfirmDialog title="Disconnect this catalog?" danger={false} confirmLabel="Disconnect" loading={leave.isPending} onConfirm={() => leave.mutate()} onClose={() => setLeaving(false)}>
              Changes here stop reaching WhatsApp, and products cannot be sent in chats. Nothing is deleted, here or at Meta.
              {leave.error && <div className="mt-3"><Alert>{errorMessage(leave.error)}</Alert></div>}
            </ConfirmDialog>
          )}
        </div>
      ) : !s.whatsappConnected ? (
        <Alert tone="info">Connect your WhatsApp number first.</Alert>
      ) : !owner ? (
        <Alert tone="info">Ask the workspace owner or an admin to connect the catalog.</Alert>
      ) : (
        <div className="max-w-xl space-y-4">
          {list.isPending && <p className="text-sm text-slate-500">Looking for catalogs on your WhatsApp account…</p>}
          {list.error && <Alert>{errorMessage(list.error)}</Alert>}
          {list.data?.catalogs.map((c) => (
            <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <span className="min-w-0"><span className="block truncate font-medium text-ink">{c.name}</span><span className="text-xs text-slate-500 tabular-nums">{c.id}</span></span>
              <Button loading={connect.isPending && connect.variables === c.id} onClick={() => connect.mutate(c.id)}>Use this</Button>
            </div>
          ))}
          <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), connect.mutate(id))}>
            <Field label={list.data?.catalogs.length ? 'Or enter another catalog ID' : 'Catalog ID'} htmlFor="cs-id" hint="No catalog yet? In Meta Commerce Manager choose Add catalog → Ecommerce, in the same business as your WhatsApp account. Then copy its ID from Settings." error={fieldError(connect.error, 'catalogId')}>
              <Input id="cs-id" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value.replace(/\D/g, ''))} />
            </Field>
            {connect.error && !fieldError(connect.error, 'catalogId') && <Alert>{errorMessage(connect.error)}</Alert>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!id} loading={connect.isPending && connect.variables === id}>Connect</Button>
              <a href="https://business.facebook.com/commerce" target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center px-2 text-sm text-brand-700 hover:underline">Open Commerce Manager</a>
            </div>
          </form>
        </div>
      )}
    </Section>
  );
}

function Payments({ s }: { s: CatalogSettings }) {
  const { can } = useWorkspace();
  const [f, setF] = useState({ codEnabled: s.codEnabled, online: s.online, paymentLink: s.paymentLink, razorpayKeyId: s.razorpay.keyId, razorpaySecret: '', askAddress: s.askAddress });
  const save = useSave(() => setF((x) => ({ ...x, razorpaySecret: '' })));
  const owner = can('workspace:update');
  const submit = () => {
    const { razorpayKeyId, razorpaySecret, online, ...rest } = f;
    save.mutate({ ...rest, ...(online !== s.online ? { online } : {}), ...(online === 'razorpay' && owner ? { razorpayKeyId, razorpaySecret } : {}) });
  };
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Section title="Payment and delivery" description="Money goes straight to your own account. When both ways are on, the customer picks one with a button after ordering.">
      <form className="max-w-xl space-y-4" onSubmit={(e) => (e.preventDefault(), submit())}>
        <div className="flex items-center gap-3 text-sm"><Toggle checked={f.codEnabled} onChange={(codEnabled) => setF({ ...f, codEnabled })} label="Cash on delivery" /> Cash on delivery</div>
        <Field label="Online payment" htmlFor="pay-online">
          <Select id="pay-online" value={f.online} disabled={!owner && s.online === 'razorpay'} onChange={(e) => setF({ ...f, online: e.target.value as CatalogSettings['online'] })}>
            <option value="none">Off</option>
            {(owner || s.online === 'razorpay') && <option value="razorpay">Razorpay: a payment link for each order</option>}
            <option value="link">My own payment link: the same for every order</option>
          </Select>
        </Field>
        {f.online === 'link' && <Field label="Payment link" htmlFor="pay-link" hint="You mark these orders as paid yourself." error={err('paymentLink')}><Input id="pay-link" type="url" placeholder="https://" value={f.paymentLink} onChange={(e) => setF({ ...f, paymentLink: e.target.value })} /></Field>}
        {f.online === 'razorpay' && owner && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Razorpay key ID" htmlFor="rzp-id" error={err('razorpayKeyId')}><Input id="rzp-id" autoComplete="off" value={f.razorpayKeyId} onChange={(e) => setF({ ...f, razorpayKeyId: e.target.value })} /></Field>
              <Field label="Razorpay key secret" htmlFor="rzp-secret" error={err('razorpaySecret')}><Input id="rzp-secret" type="password" autoComplete="off" placeholder={s.razorpay.saved ? 'Saved. Type to replace.' : ''} value={f.razorpaySecret} onChange={(e) => setF({ ...f, razorpaySecret: e.target.value })} /></Field>
            </div>
            {s.razorpay.webhookSecret && (
              <div className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm">
                <p className="text-slate-600">For instant payment updates, add this in Razorpay → Settings → Webhooks with the event payment_link.paid. Without it, payments show up within five minutes.</p>
                <Input readOnly aria-label="Webhook URL" className="font-mono text-xs" value={s.razorpay.webhookUrl} onFocus={(e) => e.target.select()} />
                <Input readOnly aria-label="Webhook secret" className="font-mono text-xs" value={s.razorpay.webhookSecret} onFocus={(e) => e.target.select()} />
              </div>
            )}
          </>
        )}
        <div className="flex items-center gap-3 text-sm"><Toggle checked={f.askAddress} onChange={(askAddress) => setF({ ...f, askAddress })} label="Ask for the delivery address" /> Ask for the delivery address after each order</div>
        {save.error && !['paymentLink', 'razorpayKeyId', 'razorpaySecret'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Button type="submit" loading={save.isPending}>Save</Button>
      </form>
    </Section>
  );
}

function Updates({ s }: { s: CatalogSettings }) {
  const { workspace } = useWorkspace();
  const templates = useQuery({ queryKey: ['templates', workspace.id, 'approved'], queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`) });
  const [u, setU] = useState(s.updates);
  const save = useSave();
  const set = (k: UpdateKey, patch: Partial<CatalogSettings['updates'][UpdateKey]>) => setU({ ...u, [k]: { ...u[k], ...patch } });
  return (
    <Section title="Automatic WhatsApp updates" description="Sent when an order changes. Within 24 hours of the customer's last message the text goes out as written; after that WhatsApp only allows a template.">
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate({ updates: u }))}>
        <p className="text-xs text-slate-500">You can use {'{{name}}, {{order}}, {{total}}, {{items}} and {{tracking}}'}. A template gets its values in this order: name, order number, total, tracking.</p>
        <ul className="divide-y divide-slate-100">
          {UPDATE_KEYS.map((k) => (
            <li key={k} className="grid gap-3 py-4 md:grid-cols-[9rem_minmax(0,1fr)_14rem]">
              <div className="flex items-center gap-3 self-start text-sm font-medium text-ink"><Toggle checked={u[k].enabled} onChange={(enabled) => set(k, { enabled })} label={`Send "${k}" update`} /> {k === 'paid' ? 'Paid' : k === 'new' ? 'Order placed' : STATUS_LABEL[k]}</div>
              <textarea aria-label={`Message for ${k}`} rows={k === 'new' ? 4 : 2} maxLength={900} disabled={!u[k].enabled} value={u[k].text} onChange={(e) => set(k, { text: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500" />
              <div>
                <Select aria-label={`Template for ${k}`} disabled={!u[k].enabled} value={u[k].templateId ?? ''} onChange={(e) => set(k, { templateId: e.target.value || null })}>
                  <option value="">After 24 hours: do not send</option>
                  {templates.data?.templates.filter((t) => t.status === 'APPROVED').map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                </Select>
                {fieldError(save.error, `updates.${k}`) && <p className="mt-1 text-xs text-red-600">{fieldError(save.error, `updates.${k}`)}</p>}
              </div>
            </li>
          ))}
        </ul>
        {save.error && !UPDATE_KEYS.some((k) => fieldError(save.error, `updates.${k}`)) && <Alert>{errorMessage(save.error)}</Alert>}
        <Button type="submit" loading={save.isPending}>Save messages</Button>
      </form>
    </Section>
  );
}
