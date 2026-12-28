import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Mail, RotateCcw, Save } from 'lucide-react';
import { useState } from 'react';
import { AButton, AdminHeader, Panel, Switch, useConfirm } from '../../components/admin';
import { Alert, Badge, Field, Input, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';

type Group = 'urls' | 'meta' | 'razorpay' | 'email' | 'ai' | 'google' | 'calling';

interface ConfigField {
  key: string;
  group: Group;
  label: string;
  kind: 'text' | 'url' | 'number' | 'boolean' | 'list' | 'select';
  secret: boolean;
  hint: string | null;
  placeholder: string | null;
  options: { value: string; label: string }[] | null;
  source: 'admin' | 'env' | 'unset';
  value: string | null;
  last4: string | null;
}

interface ConfigPayload {
  fields: ConfigField[];
  callbacks: { whatsappWebhook: string; leadgenWebhook: string; adsOAuthRedirect: string; razorpayWebhook: string; googleOAuthRedirect: string; googleAdsRedirect: string };
  serverOnly: { key: string; value: string }[];
}

const GROUPS: { group: Group; title: string; description: string }[] = [
  { group: 'urls', title: 'Public URL', description: 'The server address external services call. Change it when you move from a tunnel to your real domain.' },
  { group: 'meta', title: 'Meta app (WhatsApp, Embedded Signup, Facebook Ads)', description: 'One Meta app serves every business. Businesses connect their own WhatsApp number through Embedded Signup and pay Meta directly.' },
  { group: 'razorpay', title: 'Razorpay (subscriptions and one-time payments)', description: 'Where businesses pay you for their plan.' },
  { group: 'email', title: 'Email (SMTP)', description: 'Sends login codes and billing reminders.' },
  { group: 'ai', title: 'AI agent', description: 'Platform-wide Anthropic key used when a business has not added its own.' },
  { group: 'calling', title: 'Calling', description: 'The company that carries calls made from Calling. Businesses use their own account with it.' },
  { group: 'google', title: 'Google (Sheets, Calendar and Ads)', description: 'OAuth client so businesses can connect their Google account, and the developer token for Google Ads.' },
];

const SOURCE_BADGE = {
  admin: <Badge tone="green">Set here</Badge>,
  env: <Badge tone="blue">From .env</Badge>,
  unset: <Badge tone="amber">Not set</Badge>,
} as const;

/** /admin/configurations: env values the owner manages without editing the server. */
export function AdminConfigPage() {
  const query = useQuery({ queryKey: ['admin', 'config'], queryFn: () => api.get<ConfigPayload>('/admin/config') });
  return (
    <>
      <AdminHeader
        eyebrow="Platform"
        title="Configurations"
        description="Keys and URLs for Meta, Razorpay, email, AI and Google. A value saved here overrides the server's .env; reset it to go back to .env. Secrets are stored encrypted and never shown again."
      />
      {query.error ? <Alert>{errorMessage(query.error)}</Alert> : !query.data ? <Spinner /> : <ConfigBody data={query.data} />}
    </>
  );
}

function ConfigBody({ data }: { data: ConfigPayload }) {
  return (
    <div className="space-y-5">
      <CallbacksPanel callbacks={data.callbacks} />
      {GROUPS.map((g) => (
        <GroupPanel key={g.group} {...g} fields={data.fields.filter((f) => f.group === g.group)} />
      ))}
      <Panel title="Server-only settings" description="Read at start-up, so they stay in the server's .env file. Change them there and restart the API and worker.">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {data.serverOnly.map((s) => (
            <div key={s.key} className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5">
              <dt className="font-mono text-xs text-slate-500">{s.key}</dt>
              <dd className="truncate font-medium text-slate-800">{s.value}</dd>
            </div>
          ))}
        </dl>
      </Panel>
    </div>
  );
}

function CallbacksPanel({ callbacks }: { callbacks: ConfigPayload['callbacks'] }) {
  const rows: [string, string, string][] = [
    ['WhatsApp webhook', callbacks.whatsappWebhook, 'Meta app → WhatsApp → Configuration. Subscribe to messages and message_template_status_update.'],
    ['Lead Ads webhook', callbacks.leadgenWebhook, 'Meta app → Webhooks → Page object, field leadgen.'],
    ['Facebook Ads login redirect', callbacks.adsOAuthRedirect, 'Facebook Login for Business → Settings → Valid OAuth Redirect URIs.'],
    ['Razorpay webhook', callbacks.razorpayWebhook, 'Razorpay → Settings → Webhooks. Events: subscription.* and order.paid.'],
    ['Google OAuth redirect', callbacks.googleOAuthRedirect, 'Google Cloud → Credentials → your OAuth client → Authorized redirect URIs.'],
    ['Google Ads redirect', callbacks.googleAdsRedirect, 'The same place. Needed for Ads Manager → Google Ads.'],
  ];
  return (
    <Panel title="URLs to paste" description="Set these once in each provider's dashboard. They are built from the Public API URL.">
      <div className="space-y-3">
        {rows.map(([label, url, where]) => (
          <div key={label}>
            <p className="text-sm font-medium text-slate-800">{label}</p>
            <div className="mt-1 flex gap-2">
              <Input readOnly value={url} onFocus={(e) => e.target.select()} className="font-mono text-xs" />
              <CopyButton text={url} />
            </div>
            <p className="mt-1 text-xs text-slate-500">{where}</p>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <AButton
      icon={done ? Check : Copy}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </AButton>
  );
}

function GroupPanel({ group, title, description, fields }: { group: Group; title: string; description: string; fields: ConfigField[] }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  // Only fields the admin touched; secrets start empty (empty = keep the saved one).
  const [draft, setDraft] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: (values: Record<string, string | null>) => api.patch<ConfigPayload & { changed: string[] }>('/admin/config', { values }),
    onSuccess: (data) => {
      queryClient.setQueryData(['admin', 'config'], data);
      setDraft({});
    },
  });
  const testEmail = useMutation({ mutationFn: () => api.post<{ sentTo: string }>('/admin/config/test-email') });

  const dirty = Object.fromEntries(Object.entries(draft).filter(([k, v]) => {
    const f = fields.find((x) => x.key === k)!;
    return f.secret ? v.trim() !== '' : v !== (f.value ?? '');
  }));
  const hasChanges = Object.keys(dirty).length > 0;

  return (
    <Panel
      title={title}
      description={description}
      actions={
        <AButton variant="primary" icon={Save} disabled={!hasChanges} loading={save.isPending} onClick={() => save.mutate(dirty)}>
          Save
        </AButton>
      }
    >
      <div className="space-y-4">
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        {save.isSuccess && <Alert tone="success">{save.data.changed.length ? 'Saved. It takes effect right away (the worker picks it up within 30 seconds).' : 'Nothing changed.'}</Alert>}
        <div className="grid gap-4 md:grid-cols-2">
          {fields.map((f) => {
            const value = draft[f.key] ?? (f.secret ? '' : (f.value ?? ''));
            const set = (v: string) => setDraft({ ...draft, [f.key]: v });
            const label = (
              <span className="inline-flex flex-wrap items-center gap-2">
                {f.label} {SOURCE_BADGE[f.source]}
                {f.source === 'admin' && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs font-normal text-slate-500 hover:text-slate-800"
                    onClick={async () => {
                      if ((await confirm({ title: `Reset ${f.label}?`, message: 'The value saved here is removed and the server .env value is used again (or none, if .env has none).', confirmLabel: 'Reset to .env' })) === null) return;
                      save.mutate({ [f.key]: null });
                    }}
                  >
                    <RotateCcw className="size-3" /> Use .env
                  </button>
                )}
              </span>
            );
            return (
              <div key={f.key} className={f.kind === 'url' || f.key === 'MAIL_FROM' || f.key === 'OTP_BYPASS_EMAILS' ? 'md:col-span-2' : undefined}>
                <Field label={label} htmlFor={`cfg-${f.key}`} hint={`${f.key}${f.hint ? ` · ${f.hint}` : ''}`} error={fieldError(save.error, f.key)}>
                  {f.kind === 'boolean' ? (
                    <Switch label={f.label} checked={value === 'true'} onChange={(v) => set(String(v))} />
                  ) : f.options ? (
                    <Select id={`cfg-${f.key}`} value={value} onChange={(e) => set(e.target.value)}>
                      {!f.options.some((o) => o.value === value) && <option value={value}>{value}</option>}
                      {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  ) : (
                    <div className="flex gap-2">
                      <Input
                        id={`cfg-${f.key}`}
                        type={f.secret ? 'password' : f.kind === 'number' ? 'number' : 'text'}
                        autoComplete="off"
                        className={f.secret || f.kind === 'url' ? 'font-mono text-xs' : undefined}
                        placeholder={f.secret ? (f.last4 ? `Saved, ends in ${f.last4}. Type to replace.` : 'Not set') : (f.placeholder ?? undefined)}
                        value={value}
                        onChange={(e) => set(e.target.value)}
                      />
                      {f.key === 'META_WEBHOOK_VERIFY_TOKEN' && (
                        <AButton icon={KeyRound} onClick={() => set(crypto.randomUUID().replace(/-/g, ''))}>
                          Generate
                        </AButton>
                      )}
                    </div>
                  )}
                </Field>
                {f.key === 'META_WEBHOOK_VERIFY_TOKEN' && draft[f.key] && <p className="mt-1 font-mono text-xs break-all text-slate-600">Copy before saving: {draft[f.key]}</p>}
              </div>
            );
          })}
        </div>
        {group === 'email' && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 text-sm">
            <AButton icon={Mail} loading={testEmail.isPending} disabled={hasChanges} onClick={() => testEmail.mutate()}>
              Send test email
            </AButton>
            {hasChanges && <span className="text-slate-500">Save first, then test.</span>}
            {testEmail.data && <span className="text-emerald-700">Sent to {testEmail.data.sentTo}. Check the inbox (and spam).</span>}
            {testEmail.error != null && <span className="text-red-600">{errorMessage(testEmail.error)}</span>}
          </div>
        )}
      </div>
    </Panel>
  );
}
