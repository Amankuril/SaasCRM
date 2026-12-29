import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, CheckCheck, FlaskConical, ImageIcon, Link2, MessageCircle, RefreshCw, Send, Unplug } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { num } from '../components/charts';
import { ConfirmDialog, Skeleton } from '../components/feedback';
import { TemplatePreview } from '../components/TemplatePreview';
import { ButtonValueInputs, TemplateExtrasFields, emptyExtras, extrasPreview, needsExtras } from '../components/TemplateSendFields';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, cn, errorMessage, fieldError, LoadError } from '../components/ui';
import { ApiError, api, type BusinessProfile, type ChatMessage, type ConnectionPayload, type MessageTemplate, type TemplateExtras, type WhatsAppConnection, type WhatsAppOverview } from '../lib/api';
import { SignupCancelled, SignupFailed, launchEmbeddedSignup } from '../lib/facebook';
import { formatDate } from '../lib/options';
import { useWorkspace } from '../layouts/workspaceContext';
import { useAuth } from '../auth/AuthContext';
import { formatPhone } from '../lib/phone';
import { SpendSection } from './reports/spend';

interface SignupOutcome {
  pin: string | null;
  warning: string | null;
  otherApps: string[];
}

export function WhatsAppPage() {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  // Result of a Facebook signup, kept here because the connect card unmounts once connected.
  const [signup, setSignup] = useState<SignupOutcome | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const query = useQuery({
    queryKey: ['whatsapp', workspace.id],
    queryFn: () => api.get<ConnectionPayload>(`/workspaces/${workspace.id}/whatsapp/connection`),
  });

  const overview = useQuery({
    queryKey: ['whatsapp', workspace.id, 'overview'],
    queryFn: () => api.get<{ overview: WhatsAppOverview | null }>(`/workspaces/${workspace.id}/whatsapp/overview`),
    enabled: !!query.data?.connection,
  });

  if (query.isPending) return <Spinner />;
  if (query.error) return <Alert>{errorMessage(query.error)}</Alert>;
  const { connection, sandbox, embeddedSignup } = query.data;
  const writable = workspace.status !== 'suspended';

  return (
    <>
      <PageHeader title="WhatsApp" description="Your number, business profile, templates and what Meta charges, on one page." />
      {sandbox && user?.isPlatformAdmin && (
        <div className="mb-6">
          <Alert tone="info">
            <strong>Sandbox mode.</strong> The server is using a simulated WhatsApp provider: any credentials work, no real messages are sent, and delivery
            receipts are faked. Set <code>WHATSAPP_PROVIDER=meta</code> to use the real Cloud API.
          </Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          {signup && (
            <Alert tone={signup.warning ? 'error' : 'success'}>
              {signup.warning ? (
                <>WhatsApp is connected, but the number isn&apos;t registered yet. {signup.warning}</>
              ) : (
                <>
                  WhatsApp connected with Facebook.
                  {signup.pin && (
                    <>
                      {' '}
                      We set your number&apos;s two-step verification PIN to <strong className="font-mono">{signup.pin}</strong>. Save it: Meta asks for it if you ever move this
                      number to another app. It won&apos;t be shown again.
                    </>
                  )}
                </>
              )}
              {signup.otherApps.length > 0 && (
                <p className="mt-1">
                  This WhatsApp account is also connected to {signup.otherApps.join(', ')}. Customer messages reach every connected app, so automatic replies there keep running too.
                </p>
              )}
            </Alert>
          )}
          {connection ? (
            <>
              <ConnectionCard connection={connection} canManage={can('provider:manage') && writable} overview={overview.data?.overview ?? null} loading={overview.isPending} reconnecting={reconnecting} onReconnect={() => setReconnecting(!reconnecting)} />
              {reconnecting && can('provider:manage') && writable && (
                <ConnectCard sandbox={sandbox} embeddedSignup={embeddedSignup} onSignedUp={(r) => {
                    setReconnecting(false);
                    setSignup(r);
                  }} />
              )}
            </>
          ) : can('provider:manage') && writable ? (
            <ConnectCard sandbox={sandbox} embeddedSignup={embeddedSignup} onSignedUp={setSignup} />
          ) : (
            <Card className="p-5">
              <EmptyState icon={<MessageCircle className="size-5" />} title="No WhatsApp number connected">
                Ask the workspace owner to connect the business&apos;s WhatsApp number.
              </EmptyState>
            </Card>
          )}
          {connection && <ProfileCard editable={can('provider:manage') && writable} />}
        </div>

        <div className="space-y-6 lg:col-span-2">
          {connection && !sandbox && !connection.lastWebhookAt && (
            <Alert tone="info">
              <strong>No messages received from Meta yet.</strong> Sending works. Customer replies and delivery ticks show up here as soon as the first one arrives. If
              customers have replied and nothing appears, contact support.
            </Alert>
          )}
          {connection && <TemplatesCard overview={overview.data?.overview} error={overview.error} />}
          {connection && <WebhookCard overview={overview.data?.overview} error={overview.error} />}
          {connection && can('messages:send') && writable && <SendTestCard />}
          {connection && sandbox && can('provider:manage') && writable && <SimulateInboundCard />}
        </div>
      </div>

      {connection && can('conversations:view_all') && (
        <div className="mt-8">
          <SpendSection />
        </div>
      )}
      {connection && (
        <div className="mt-6">
          <MessageLog />
        </div>
      )}
    </>
  );
}

interface NumberChoice {
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName: string | null;
  inUse: boolean;
}

type SignupResponse = ({ connection: WhatsAppConnection } & SignupOutcome) | { connection: null; choices: NumberChoice[]; resumeToken: string };

function ConnectCard({
  sandbox,
  embeddedSignup,
  onSignedUp,
}: {
  sandbox: boolean;
  embeddedSignup: ConnectionPayload['embeddedSignup'];
  onSignedUp: (result: SignupOutcome) => void;
}) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [showManual, setShowManual] = useState(!embeddedSignup.enabled);
  // Several numbers in the shared account: the user picks one.
  const [choice, setChoice] = useState<{ numbers: NumberChoice[]; resumeToken: string } | null>(null);
  const finish = (body: object) => api.post<SignupResponse>(`/workspaces/${workspace.id}/whatsapp/connection/embedded-signup`, body);
  const onFinished = (res: SignupResponse) => {
    if (!res.connection) return setChoice({ numbers: res.choices, resumeToken: res.resumeToken });
    setChoice(null);
    onSignedUp({ pin: res.pin, warning: res.warning, otherApps: res.otherApps });
    void queryClient.invalidateQueries({ queryKey: ['whatsapp', workspace.id] });
    void queryClient.invalidateQueries({ queryKey: ['workspace', workspace.id] });
  };
  const facebook = useMutation({
    mutationFn: async (businessApp: boolean) => {
      if (!embeddedSignup.enabled) throw new Error('Facebook signup is not set up.');
      setChoice(null);
      const result = await launchEmbeddedSignup({ appId: embeddedSignup.appId, configId: embeddedSignup.configId, version: embeddedSignup.graphVersion, businessApp }).catch((err: Error) => {
        // Keep what the popup said: nothing about it reaches the server otherwise.
        const details = err instanceof SignupFailed ? err.details : {};
        void api.post(`/workspaces/${workspace.id}/whatsapp/connection/signup-error`, { message: err.message.slice(0, 500), ...details }).catch(() => undefined);
        throw err;
      });
      // The code works once and expires quickly: send it straight away.
      return finish(result);
    },
    onSuccess: onFinished,
  });
  const pick = useMutation({
    mutationFn: (n: NumberChoice) => finish({ resumeToken: choice!.resumeToken, wabaId: n.wabaId, phoneNumberId: n.phoneNumberId }),
    onSuccess: onFinished,
  });
  const facebookError = pick.error ?? facebook.error;
  const [form, setForm] = useState({ wabaId: '', phoneNumberId: '', accessToken: '' });
  const connect = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () => api.put(`/workspaces/${workspace.id}/whatsapp/connection`, form),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['whatsapp', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['workspace', workspace.id] });
    },
  });
  const err = connect.error;
  const isFieldError = err instanceof ApiError && err.code === 'VALIDATION_ERROR';

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    connect.mutate();
  }

  return (
    <Card className="p-5">
      <h2 className="text-sm font-semibold text-ink">Connect your WhatsApp Business number</h2>

      {embeddedSignup.enabled ? (
        <div className="mt-4 rounded-xl border border-slate-200 p-5 text-center">
          <p className="text-sm text-slate-600">Log in with Facebook, pick or create your WhatsApp Business account, and add your number. We do the rest.</p>
          <Button className="mt-4 bg-[#1877F2] hover:bg-[#166FE5]" loading={facebook.isPending && !facebook.variables} disabled={facebook.isPending} onClick={() => facebook.mutate(false)}>
            <FacebookIcon /> Connect WhatsApp with Facebook
          </Button>
          <div className="mt-3">
            <Button variant="secondary" loading={facebook.isPending && facebook.variables} disabled={facebook.isPending} onClick={() => facebook.mutate(true)}>
              My number is on the WhatsApp Business app
            </Button>
          </div>
          <p className="mt-2 text-xs text-slate-500">The second button keeps the number working in the WhatsApp Business app on your phone.</p>
          {facebook.isPending && <p className="mt-2 text-xs text-slate-500">Finish the steps in the Facebook window…</p>}
          {facebookError != null && (
            <div className="mt-3 text-left">
              <Alert tone={facebookError instanceof SignupCancelled ? 'info' : 'error'}>{facebookError instanceof Error && !(facebookError instanceof ApiError) ? facebookError.message : errorMessage(facebookError)}</Alert>
            </div>
          )}
          {choice && (
            <div className="mt-4 text-left">
              <p className="text-sm font-medium text-slate-800">Which number do you want to connect?</p>
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
                {choice.numbers.map((n) => (
                  <li key={n.phoneNumberId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-800">{n.displayPhoneNumber}</span>
                      <span className="block truncate text-xs text-slate-500">{n.inUse ? 'Already connected to another workspace' : n.verifiedName}</span>
                    </span>
                    <Button variant="secondary" loading={pick.isPending && pick.variables.phoneNumberId === n.phoneNumberId} disabled={n.inUse || pick.isPending} onClick={() => pick.mutate(n)}>
                      Connect
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <details className="mt-4 text-left text-sm text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-700">Number not listed, or shown as “Ineligible”?</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>It is used in the WhatsApp Business app: use the second button above.</li>
              <li>It belongs to another business portfolio: log in with the Facebook account that manages that portfolio, and choose the same portfolio in the window.</li>
              <li>It is connected through another provider: choose the WhatsApp Business account that already has the number, instead of adding the number again.</li>
              <li>It is on the normal WhatsApp app: move it to the WhatsApp Business app first.</li>
            </ul>
            <p className="mt-2">Do not delete the number or its WhatsApp account to fix this. Ask support first.</p>
          </details>
        </div>
      ) : (
        <p className="mt-1 text-sm text-slate-500">
          {sandbox ? 'Sandbox mode: any IDs and token work.' : 'Connect with the IDs and a permanent access token from your Meta developer app.'}
        </p>
      )}

      {embeddedSignup.enabled && (
        <div className="my-5 flex items-center gap-3 text-xs font-medium text-slate-400">
          <span className="h-px flex-1 bg-slate-200" /> or <span className="h-px flex-1 bg-slate-200" />
        </div>
      )}
      {embeddedSignup.enabled && !showManual ? (
        <button type="button" onClick={() => setShowManual(true)} className="text-sm font-medium text-brand-700 hover:underline">
          Connect manually with IDs and an access token
        </button>
      ) : (
        <>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-slate-600">
            <li>
              Open <span className="font-medium">developers.facebook.com → your app → WhatsApp → API Setup</span>.
            </li>
            <li>Copy the Phone number ID and the WhatsApp Business Account ID.</li>
            <li>Generate an access token (a System User token for anything long-lived) and paste it below.</li>
          </ol>

          <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
            {err != null && !isFieldError && <Alert>{errorMessage(err)}</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="WhatsApp Business Account ID" htmlFor="waba" error={fieldError(err, 'wabaId')}>
                <Input id="waba" inputMode="numeric" value={form.wabaId} onChange={(e) => setForm({ ...form, wabaId: e.target.value })} placeholder={sandbox ? 'e.g. 102290129340398' : ''} />
              </Field>
              <Field label="Phone number ID" htmlFor="phone-id" error={fieldError(err, 'phoneNumberId')}>
                <Input id="phone-id" inputMode="numeric" value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })} placeholder={sandbox ? 'e.g. 106540352242922' : ''} />
              </Field>
            </div>
            <Field label="Access token" htmlFor="token" error={fieldError(err, 'accessToken')} hint="Stored encrypted. It is never shown again.">
              <Input id="token" type="password" autoComplete="off" value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} />
            </Field>
            <Button type="submit" loading={connect.isPending}>
              Verify and connect
            </Button>
          </form>
        </>
      )}
    </Card>
  );
}

function FacebookIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 fill-current" aria-hidden>
      <path d="M24 12.07C24 5.41 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.1 10.13 24v-8.44H7.08v-3.49h3.04V9.41c0-3.02 1.8-4.7 4.54-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.5c-1.5 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.5h-2.8V24C19.62 23.1 24 18.1 24 12.07Z" />
    </svg>
  );
}

/** Numbers added through Facebook signup must be registered for Cloud API (two-step PIN). */
function RegisterNumber() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [pin, setPin] = useState('');
  const register = useMutation({
    mutationFn: () => api.post(`/workspaces/${workspace.id}/whatsapp/connection/register`, { pin }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['whatsapp', workspace.id] }),
  });
  return (
    <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <p className="font-medium text-amber-900">Register this number to send and receive messages</p>
      <p className="mt-0.5 text-xs text-amber-800">
        Enter a 6-digit PIN. If the number already has two-step verification (Meta Business Settings → WhatsApp accounts → Phone numbers), use that PIN; otherwise this
        becomes its new PIN.
      </p>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          register.mutate();
        }}
      >
        <div className="w-32">
          <Input aria-label="Two-step verification PIN" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="123456" />
        </div>
        <Button type="submit" loading={register.isPending} disabled={pin.length !== 6}>
          Register number
        </Button>
      </form>
      {register.error != null && <p className="mt-2 text-xs text-red-700">{errorMessage(register.error)}</p>}
    </div>
  );
}

const REASON_TEXT: Record<NonNullable<WhatsAppConnection['lastErrorReason']>, string> = {
  token_expired: 'The access token expired.',
  access_revoked: 'Access was removed in Meta: the app was taken off the business portfolio, or a permission was revoked.',
  number_changed: 'The number was moved, deleted or re-registered in Meta.',
  unknown: 'WhatsApp rejected the saved credentials.',
};

const QUALITY: Record<string, { label: string; tone: 'green' | 'amber' | 'red' }> = { GREEN: { label: 'High', tone: 'green' }, YELLOW: { label: 'Medium', tone: 'amber' }, RED: { label: 'Low', tone: 'red' } };

function ConnectionCard({ connection, overview: o, loading, canManage, reconnecting, onReconnect }: { connection: WhatsAppConnection; overview: WhatsAppOverview | null; loading: boolean; canManage: boolean; reconnecting: boolean; onReconnect: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['whatsapp', workspace.id] });
    void queryClient.invalidateQueries({ queryKey: ['workspace', workspace.id] });
  };
  const refresh = useMutation({ mutationFn: () => api.post(`/workspaces/${workspace.id}/whatsapp/connection/refresh`), onSuccess: invalidate });
  const disconnect = useMutation({ meta: { done: 'Deleted' }, mutationFn: () => api.delete(`/workspaces/${workspace.id}/whatsapp/connection`), onSuccess: invalidate });
  const error = refresh.error ?? disconnect.error;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="rounded-full bg-brand-50 p-2.5 text-brand-700">
            <MessageCircle className="size-5" />
          </div>
          <div>
            <p className="font-semibold text-ink">{connection.displayPhoneNumber ?? connection.phoneNumberId}</p>
            <p className="text-sm text-slate-500">{connection.verifiedName}</p>
          </div>
        </div>
        {connection.status === 'connected' ? <Badge tone="green">Connected</Badge> : <Badge tone="red">Needs attention</Badge>}
      </div>

      {canManage && connection.connectedVia === 'embedded_signup' && !connection.registered && !connection.onBusinessApp && <RegisterNumber />}
      {connection.status === 'error' && (
        <div className="mt-4">
          <Alert>
            <p className="font-medium">
              Disconnected{connection.lastErrorAt ? ` on ${formatDate(connection.lastErrorAt, true)}` : ''}. {REASON_TEXT[connection.lastErrorReason ?? 'unknown']}
            </p>
            <p className="mt-1">Messages, broadcasts and automations are paused until you reconnect. Use Connect with Facebook, or a permanent System User token: temporary tokens stop working after 24 hours.</p>
            {connection.lastError && <p className="mt-1 text-xs opacity-80">Meta said: {connection.lastError}</p>}
            {canManage && (
              <Button className="mt-3" onClick={onReconnect}>
                <RefreshCw className="size-4" /> Reconnect
              </Button>
            )}
          </Alert>
        </div>
      )}
      {error != null && (
        <div className="mt-4">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}

      {o?.error && (
        <div className="mt-4">
          <Alert>{o.error}</Alert>
        </div>
      )}
      <dl className="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <Stat label="Quality rating">
          {connection.qualityRating && QUALITY[connection.qualityRating] ? <Badge tone={QUALITY[connection.qualityRating]!.tone}>{QUALITY[connection.qualityRating]!.label}</Badge> : 'Not rated yet'}
        </Stat>
        <Stat label="Messaging limit">{o?.limit.unlimited ? 'Unlimited' : o?.limit.max ? `${num(o.limit.max)} customers a day` : (connection.messagingLimitTier?.replace('TIER_', '') ?? 'Not available')}</Stat>
        <Stat label="Business verification">
          <MetaStatus value={o?.businessVerification} loading={loading} />
        </Stat>
        <Stat label="Sending">
          <MetaStatus value={o?.canSendMessage} loading={loading} />
        </Stat>
        <Stat label="Number status">
          <MetaStatus value={o?.phoneStatus} loading={loading} />
        </Stat>
        <Stat label="Display name">
          <MetaStatus value={o?.nameStatus} loading={loading} />
        </Stat>
      </dl>
      {o && (
        <div className="mt-4">
          <p className="flex flex-wrap justify-between gap-2 text-xs text-slate-500">
            <span>Customers messaged with a template in the last 24 hours</span>
            <span className="tabular-nums">
              {num(o.limit.used)}
              {o.limit.max ? ` of ${num(o.limit.max)}` : ''}
            </span>
          </p>
          {o.limit.max && (
            <div className="mt-1.5 h-2 rounded-full bg-slate-100" role="meter" aria-label="Messaging limit used" aria-valuenow={o.limit.used} aria-valuemin={0} aria-valuemax={o.limit.max}>
              <div className={cn('h-full rounded-full', o.limit.used >= o.limit.max ? 'bg-red-500' : o.limit.used >= o.limit.max * 0.8 ? 'bg-amber-500' : 'bg-brand-600')} style={{ width: `${Math.min(100, (o.limit.used / o.limit.max) * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      {o?.issues.map((issue, n) => (
        <p key={n} className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <strong className="font-medium">{issue.entity}:</strong> {issue.message}
          {issue.solution && <span className="block text-amber-800">{issue.solution}</span>}
        </p>
      ))}
      <p className="mt-3 text-xs text-slate-400">
        Phone number ID {connection.phoneNumberId} · WABA {connection.wabaId} · {connection.connectedVia === 'embedded_signup' ? 'connected with Facebook' : 'connected manually'}
        {connection.onBusinessApp && ' · also used in the WhatsApp Business app'}
        {connection.lastSyncAt && ` · checked ${formatDate(connection.lastSyncAt, true)}`}
      </p>

      {canManage && (
        <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" loading={refresh.isPending} onClick={() => refresh.mutate()}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
          {connection.status !== 'error' && (
            <Button variant="secondary" aria-expanded={reconnecting} onClick={onReconnect}>
              <Link2 className="size-4" /> {reconnecting ? 'Close reconnect' : 'Reconnect'}
            </Button>
          )}
          <Button
            variant="danger"
            loading={disconnect.isPending}
            onClick={() => setConfirming(true)}
          >
            <Unplug className="size-4" /> Disconnect
          </Button>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          title="Disconnect this number?"
          confirmLabel="Disconnect"
          danger={false}
          loading={disconnect.isPending}
          onClose={() => setConfirming(false)}
          onConfirm={() => disconnect.mutate(undefined, { onSettled: () => setConfirming(false) })}
        >
          Sending, broadcasts and automations stop, and new customer messages do not arrive here until you connect again. Your chats, contacts and templates stay saved. The number is not deleted at Meta.
        </ConfirmDialog>
      )}
    </Card>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-1 font-medium text-slate-800">{children}</dd>
    </div>
  );
}

const META_TONE: Record<string, 'green' | 'amber' | 'red'> = {
  verified: 'green', approved: 'green', available_without_review: 'green', connected: 'green', available: 'green',
  pending: 'amber', pending_review: 'amber', limited: 'amber', flagged: 'amber', not_verified: 'amber',
  rejected: 'red', declined: 'red', blocked: 'red', banned: 'red', restricted: 'red', disconnected: 'red', failed: 'red',
};

/** A status as Meta reports it, in plain words. */
function MetaStatus({ value, loading }: { value: string | null | undefined; loading: boolean }) {
  if (loading) return <Skeleton className="h-5 w-20" />;
  if (!value) return <span className="font-normal text-slate-500">Not available</span>;
  const words = value.replace(/_/g, ' ').toLowerCase();
  return <Badge tone={META_TONE[value.toLowerCase()] ?? 'gray'}>{words[0]!.toUpperCase() + words.slice(1)}</Badge>;
}

const PHOTO_TYPES = 'image/jpeg,image/png';

/** What customers see when they open the business in WhatsApp. */
function ProfileCard({ editable }: { editable: boolean }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const url = `/workspaces/${workspace.id}/whatsapp/profile`;
  const key = ['whatsapp', workspace.id, 'profile'];
  // Not refetched behind the form: that would throw away what is being typed.
  const query = useQuery({ queryKey: key, queryFn: () => api.get<{ profile: BusinessProfile }>(url), staleTime: Infinity });
  const [draft, setDraft] = useState<Partial<BusinessProfile>>({});
  const save = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () => api.put<{ profile: BusinessProfile }>(url, { ...draft, ...(draft.websites ? { websites: draft.websites.map((w) => w.trim()).filter(Boolean) } : {}) }),
    onSuccess: (d) => {
      queryClient.setQueryData(key, d);
      setDraft({});
    },
  });
  const photo = useMutation({ mutationFn: (file: File) => api.upload<{ profile: BusinessProfile }>(`${url}/photo`, file), onSuccess: (d) => queryClient.setQueryData(key, d) });
  const saved = query.data?.profile;
  const err = save.error;
  const websites = draft.websites ?? saved?.websites ?? [];
  const set = (patch: Partial<BusinessProfile>) => {
    save.reset();
    setDraft({ ...draft, ...patch });
  };
  const text = (field: 'about' | 'description' | 'address' | 'email', label: string, max: number, hint?: string) => (
    <Field label={label} htmlFor={`wp-${field}`} hint={hint} error={fieldError(err, field)}>
      <Input id={`wp-${field}`} maxLength={max} disabled={!editable} value={draft[field] ?? saved![field]} onChange={(e) => set({ [field]: e.target.value })} />
    </Field>
  );
  return (
    <Card className="p-5">
      <h2 className="text-sm font-semibold text-ink">Business profile</h2>
      <p className="mt-0.5 text-sm text-slate-500">What customers see when they open your business in WhatsApp.</p>
      {query.isPending ? (
        <Skeleton className="mt-4 h-48 w-full" />
      ) : query.error ? (
        <div className="mt-4 space-y-3">
          <Alert>{errorMessage(query.error)}</Alert>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <form
          className="mt-4 space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="flex items-center gap-4">
            {saved!.photoUrl ? <img src={saved!.photoUrl} alt="Current profile picture" className="size-16 rounded-full border border-slate-200 object-cover" /> : <span className="flex size-16 items-center justify-center rounded-full bg-slate-100 text-slate-400"><ImageIcon className="size-6" /></span>}
            {editable && (
              <div>
                <label className={cn('inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-surface px-3.5 text-sm font-medium text-slate-700 focus-within:ring-3 focus-within:ring-brand-600/30 hover:bg-slate-100', photo.isPending && 'pointer-events-none opacity-60')}>
                  {photo.isPending ? 'Uploading…' : 'Change picture'}
                  <input
                    type="file"
                    accept={PHOTO_TYPES}
                    className="sr-only"
                    disabled={photo.isPending}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) photo.mutate(file);
                    }}
                  />
                </label>
                <p className="mt-1 text-xs text-slate-500">Square JPG or PNG, at least 640 by 640 pixels, up to 5 MB.</p>
              </div>
            )}
          </div>
          {photo.error != null && <Alert>{errorMessage(photo.error)}</Alert>}
          {err != null && !(err instanceof ApiError && err.code === 'VALIDATION_ERROR') && <Alert>{errorMessage(err)}</Alert>}
          {(save.isSuccess || photo.isSuccess) && Object.keys(draft).length === 0 && <Alert tone="success">Saved. WhatsApp can take a few minutes to show it.</Alert>}
          {text('about', 'About', 139, 'The short line under your name.')}
          <Field label="Description" htmlFor="wp-description" error={fieldError(err, 'description')}>
            <textarea id="wp-description" rows={3} maxLength={512} disabled={!editable} value={draft.description ?? saved!.description} onChange={(e) => set({ description: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none disabled:bg-slate-100" />
          </Field>
          {text('address', 'Address', 256)}
          <div className="grid gap-4 sm:grid-cols-2">
            {text('email', 'Email', 128)}
            {[0, 1].map((n) => (
              <Field key={n} label={n ? 'Second website' : 'Website'} htmlFor={`wp-site-${n}`} error={n === 0 ? fieldError(err, 'websites') : undefined}>
                <Input id={`wp-site-${n}`} type="url" maxLength={256} disabled={!editable} placeholder="https://" value={websites[n] ?? ''} onChange={(e) => set({ websites: [0, 1].map((k) => (k === n ? e.target.value : (websites[k] ?? ''))) })} />
              </Field>
            ))}
          </div>
          {editable ? (
            <Button type="submit" loading={save.isPending} disabled={Object.keys(draft).length === 0}>
              Save profile
            </Button>
          ) : (
            <p className="text-xs text-slate-500">Only the workspace owner can change this.</p>
          )}
        </form>
      )}
    </Card>
  );
}

function TemplatesCard({ overview: o, error }: { overview: WhatsAppOverview | null | undefined; error: unknown }) {
  const { workspace } = useWorkspace();
  const t = o?.templates;
  const rows = t ? [['Approved', t.approved, 'bg-emerald-500'], ['In review', t.pending, 'bg-amber-500'], ['Rejected', t.rejected, 'bg-red-500'], ...(t.other ? [['Paused or draft', t.other, 'bg-slate-400']] : [])] as [string, number, string][] : [];
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">Templates</h2>
        <Link to={`/w/${workspace.id}/templates`} className="text-sm font-medium text-brand-700 hover:underline">
          Open
        </Link>
      </div>
      {error ? (
        <p className="mt-3 text-sm text-slate-500">Could not be loaded: {errorMessage(error)}</p>
      ) : !t ? (
        <Skeleton className="mt-3 h-20 w-full" />
      ) : t.total === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No templates yet. You need an approved one to start a chat with a customer.</p>
      ) : (
        <>
          <div className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full">
            {rows.filter(([, n]) => n > 0).map(([label, n, color]) => (
              <div key={label} className={color} style={{ flexGrow: n }} title={`${label}: ${n}`} />
            ))}
          </div>
          <ul className="mt-3 space-y-1.5 text-sm">
            {rows.map(([label, n, color]) => (
              <li key={label} className="flex items-center gap-2 text-slate-600">
                <span className={cn('size-2 rounded-full', color)} /> {label}
                <span className="ml-auto font-medium text-ink tabular-nums">{num(n)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function WebhookCard({ overview: o, error }: { overview: WhatsAppOverview | null | undefined; error: unknown }) {
  const w = o?.webhook;
  const problem = w && (w.messagesSubscribed === false || w.accountSubscribed === false);
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink">Webhook health</h2>
        {w && <Badge tone={problem ? 'red' : w.lastEventAt ? 'green' : 'gray'}>{problem ? 'Problem' : w.lastEventAt ? 'Working' : 'No events yet'}</Badge>}
      </div>
      <p className="mt-0.5 text-sm text-slate-500">How messages and delivery ticks reach this app.</p>
      {error ? (
        <p className="mt-3 text-sm text-slate-500">Could not be loaded: {errorMessage(error)}</p>
      ) : !w ? (
        <Skeleton className="mt-3 h-20 w-full" />
      ) : (
        <>
          {problem && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">Meta is not sending customer messages to this app. Press Reconnect, or contact support.</p>}
          <dl className="mt-3 space-y-2 text-sm">
            {[
              ['Last event', w.lastEventAt ? formatDate(w.lastEventAt, true) : 'None yet'],
              ['Account linked', w.accountSubscribed === null ? 'Could not be checked' : w.accountSubscribed ? 'Yes' : 'No'],
              ['Customer messages', w.messagesSubscribed === null ? 'Could not be checked' : w.messagesSubscribed ? 'Received' : 'Not received'],
              ['Received, last 24 hours', num(w.received24h)],
              ['Failed to send, last 24 hours', num(w.failed24h)],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="text-slate-500">{label}</dt>
                <dd className="text-right font-medium text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </Card>
  );
}

function SendTestCard() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'template' | 'text'>('template');
  const [to, setTo] = useState('');
  const [text, setText] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [headerParams, setHeaderParams] = useState<string[]>([]);
  const [bodyParams, setBodyParams] = useState<string[]>([]);
  const [buttonParams, setButtonParams] = useState<string[]>([]);
  const [extras, setExtras] = useState<TemplateExtras>({});
  const [sent, setSent] = useState(false);

  const templates = useQuery({
    queryKey: ['templates', workspace.id, 'APPROVED'],
    queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`),
  });
  const template = templates.data?.templates.find((t) => t.id === templateId);

  const send = useMutation({
    mutationFn: () =>
      api.post(
        `/workspaces/${workspace.id}/messages`,
        mode === 'text' ? { type: 'text', to, text } : { type: 'template', to, templateId, headerParams, bodyParams, buttonParams, extras },
      ),
    onSuccess: () => {
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: ['messages', workspace.id] });
    },
  });
  const err = send.error;
  const isFieldError = err instanceof ApiError && err.code === 'VALIDATION_ERROR';

  function pickTemplate(id: string) {
    setTemplateId(id);
    const t = templates.data?.templates.find((x) => x.id === id);
    setHeaderParams(Array(t?.variables.header ?? 0).fill(''));
    setBodyParams(Array(t?.variables.body ?? 0).fill(''));
    setButtonParams(Array(t?.requirements.buttons.length ?? 0).fill(''));
    setExtras(emptyExtras(t?.requirements));
  }

  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <Send className="size-4" /> Send a test message
      </h2>
      <form
        className="mt-4 space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setSent(false);
          send.mutate();
        }}
      >
        {err != null && !isFieldError && <Alert>{errorMessage(err)}</Alert>}
        {sent && <Alert tone="success">Queued. Watch its status update in the message log below.</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Recipient phone" htmlFor="to" error={fieldError(err, 'to')} hint="With country code, e.g. +91 98765 43210">
            <Input id="to" type="tel" value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Message type" htmlFor="mode">
            <Select id="mode" value={mode} onChange={(e) => setMode(e.target.value as 'template' | 'text')}>
              <option value="template">Approved template</option>
              <option value="text">Free text (24h window only)</option>
            </Select>
          </Field>
        </div>

        {mode === 'text' ? (
          <Field label="Message" htmlFor="text" error={fieldError(err, 'text')} hint="Only works if this customer messaged you in the last 24 hours.">
            <textarea
              id="text"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/40 focus:outline-none"
            />
          </Field>
        ) : templates.data?.templates.length === 0 ? (
          <Alert tone="info">No approved templates yet. Sync or create one on the Templates page.</Alert>
        ) : (
          <>
            <Field label="Template" htmlFor="tpl" error={fieldError(err, 'templateId')}>
              <Select id="tpl" value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
                <option value="">Choose an approved template</option>
                {templates.data?.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language})
                  </option>
                ))}
              </Select>
            </Field>
            {template && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-3">
                  {headerParams.map((v, i) => (
                    <Field key={`h${i}`} label={`Header {{${i + 1}}}`} htmlFor={`h${i}`} error={i === 0 ? fieldError(err, 'headerParams') : undefined}>
                      <Input id={`h${i}`} value={v} onChange={(e) => setHeaderParams(headerParams.map((x, j) => (j === i ? e.target.value : x)))} />
                    </Field>
                  ))}
                  {bodyParams.map((v, i) => (
                    <Field key={`b${i}`} label={`Body {{${i + 1}}}`} htmlFor={`b${i}`} error={i === 0 ? fieldError(err, 'bodyParams') : undefined}>
                      <Input id={`b${i}`} value={v} onChange={(e) => setBodyParams(bodyParams.map((x, j) => (j === i ? e.target.value : x)))} />
                    </Field>
                  ))}
                  <ButtonValueInputs requirements={template.requirements} values={buttonParams} onChange={setButtonParams} error={err} />
                  <TemplateExtrasFields templateId={template.id} requirements={template.requirements} value={extras} onChange={setExtras} error={err} />
                  {headerParams.length + bodyParams.length + buttonParams.length === 0 && !needsExtras(template.requirements) && (
                    <p className="text-sm text-slate-500">This template has no variables.</p>
                  )}
                </div>
                <TemplatePreview components={template.components} headerParams={headerParams} bodyParams={bodyParams} {...extrasPreview(extras, template.requirements)} />
              </div>
            )}
          </>
        )}

        <Button type="submit" loading={send.isPending} disabled={mode === 'template' && !templateId}>
          Send
        </Button>
      </form>
    </Card>
  );
}

function SimulateInboundCard() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [from, setFrom] = useState('+91 98111 12222');
  const [text, setText] = useState('Hi, I would like to book an appointment');
  const simulate = useMutation({
    mutationFn: () => api.post(`/workspaces/${workspace.id}/whatsapp/simulate-inbound`, { from, text, profileName: 'Test Customer' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['messages', workspace.id] }),
  });

  return (
    <Card className="p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <FlaskConical className="size-4" /> Simulate a customer message
      </h2>
      <p className="mt-1 text-sm text-slate-500">Development only. Opens the 24-hour window for this number so you can test free-text replies.</p>
      <div className="mt-4 space-y-3">
        {simulate.error != null && <Alert>{errorMessage(simulate.error)}</Alert>}
        <Field label="Customer phone" htmlFor="sim-from">
          <Input id="sim-from" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Message" htmlFor="sim-text">
          <Input id="sim-text" value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button variant="secondary" loading={simulate.isPending} onClick={() => simulate.mutate()}>
          Receive message
        </Button>
      </div>
    </Card>
  );
}

const STATUS_TONE = { queued: 'gray', submitted: 'gray', sent: 'blue', delivered: 'blue', read: 'green', failed: 'red', received: 'green' } as const;
const PENDING_STATUSES = new Set(['queued', 'submitted', 'sent', 'delivered']);

function MessageLog() {
  const { workspace } = useWorkspace();
  const query = useQuery({
    queryKey: ['messages', workspace.id],
    queryFn: () => api.get<{ messages: ChatMessage[] }>(`/workspaces/${workspace.id}/messages?limit=25`),
    // Poll while receipts may still arrive (realtime updates come with the inbox in Phase 3).
    refetchInterval: (q) => (q.state.data?.messages.some((m) => PENDING_STATUSES.has(m.status)) ? 2_000 : 10_000),
  });

  return (
    <Card>
      <div className="border-b border-slate-100 px-5 py-4">
        <h2 className="text-sm font-semibold text-ink">Recent messages</h2>
      </div>
      {query.isPending ? (
        <Spinner />
      ) : query.error ? (
            <LoadError error={query.error} what="this list" onRetry={() => void query.refetch()} />
          ) : query.data.messages.length === 0 ? (
        <EmptyState icon={<MessageCircle className="size-5" />} title="No messages yet">
          Send a test message or wait for a customer to write in.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100">
          {query.data.messages.map((m) => (
            <li key={m.id} className="flex items-start gap-3 px-5 py-3 text-sm">
              <span className={m.direction === 'inbound' ? 'mt-0.5 text-brand-600' : 'mt-0.5 text-sky-600'} title={m.direction}>
                {m.direction === 'inbound' ? <ArrowDownLeft className="size-4" /> : <ArrowUpRight className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-800">
                  {m.contact?.name ?? formatPhone(m.contact?.phone)}{' '}
                  {m.contact?.name && <span className="font-normal text-slate-400">{formatPhone(m.contact.phone)}</span>}
                </p>
                <p className="truncate text-slate-600">{summary(m)}</p>
                {m.error && <p className="mt-0.5 text-xs text-red-600">{m.error.title}: {m.error.message}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={STATUS_TONE[m.status]}>
                  {m.status === 'read' && <CheckCheck className="mr-1 size-3" />}
                  {m.status}
                </Badge>
                <time className="text-xs text-slate-400">{formatDate(m.createdAt, true)}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function summary(m: ChatMessage): string {
  const c = m.content as { text?: string; preview?: string; template?: { name: string }; caption?: string; title?: string };
  if (m.type === 'template') return `Template ${c.template?.name}: ${c.preview ?? ''}`;
  return c.text ?? c.caption ?? c.title ?? `[${m.type}]`;
}
