import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Badge, Button, Field, Input, LoadError, Spinner, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { useCatalogSettings, type CatalogSettings } from '../catalog/shared';
import { Section } from './shared';

/** Razorpay keys for fee links. The same account the catalog uses; here without the shop around it. */
export function PaymentsTab() {
  const q = useCatalogSettings();
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the payment settings')} onRetry={() => void q.refetch()} />;
  return <Razorpay s={q.data} />;
}

function Razorpay({ s }: { s: CatalogSettings }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const [keyId, setKeyId] = useState(s.razorpay.keyId);
  const [secret, setSecret] = useState('');
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: (body: object) => api.patch<CatalogSettings>(`/workspaces/${workspace.id}/catalog/settings`, body),
    onSuccess: (d) => (client.setQueryData(['catalog-settings', workspace.id], d), setSecret('')),
  });
  const on = s.online === 'razorpay' && s.razorpay.saved;
  const known = ['razorpayKeyId', 'razorpaySecret'].some((k) => fieldError(save.error, k));
  return (
    <Section title={tr('Razorpay')} description={tr('Fee payment links use your own Razorpay account. The money goes straight to your bank; we never hold it.')}>
      <form className="max-w-xl space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate({ online: 'razorpay', razorpayKeyId: keyId, razorpaySecret: secret }))}>
        <Badge tone={on ? 'green' : 'gray'}>{on ? tr('Connected') : tr('Not connected')}</Badge>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Key ID')} htmlFor="pt-id" error={fieldError(save.error, 'razorpayKeyId')}>
            <Input id="pt-id" required autoComplete="off" value={keyId} onChange={(e) => setKeyId(e.target.value)} />
          </Field>
          <Field label={tr('Key secret')} htmlFor="pt-secret" error={fieldError(save.error, 'razorpaySecret')}>
            <Input id="pt-secret" type="password" autoComplete="new-password" required={!s.razorpay.saved} placeholder={s.razorpay.saved ? tr('Saved. Type to replace.') : ''} value={secret} onChange={(e) => setSecret(e.target.value)} />
          </Field>
        </div>
        {s.razorpay.webhookSecret && (
          <div className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
            <p className="text-slate-600">{tr('For instant updates, add this in Razorpay → Settings → Webhooks with the event payment_link.paid. Without it, payments show up within five minutes.')}</p>
            <Input readOnly aria-label={tr('Webhook address')} className="font-mono text-xs" value={s.razorpay.webhookUrl} onFocus={(e) => e.target.select()} />
            <Input readOnly aria-label={tr('Webhook secret')} className="font-mono text-xs" value={s.razorpay.webhookSecret} onFocus={(e) => e.target.select()} />
          </div>
        )}
        {save.error != null && !known && <Alert>{errorMessage(save.error)}</Alert>}
        <Button type="submit" loading={save.isPending}>
          {on ? tr('Save') : tr('Connect')}
        </Button>
      </form>
    </Section>
  );
}
