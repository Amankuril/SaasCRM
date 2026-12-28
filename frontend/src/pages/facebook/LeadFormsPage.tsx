import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, Copy, FileText, FlaskConical, RefreshCw, Sparkles, Webhook } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { relativeTime } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, LoadError, PageHeader, Select, Spinner, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { api, type LeadForm, type LeadFormMode, type LeadSetup, type LeadTemplate } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { NewLeadFormDialog } from './NewLeadFormDialog';
import { useAdsSetup } from './SetupPage';
import { MODE_OPTIONS, TemplateParams, useLeadTemplates } from './leadShared';

/** Automation > Facebook Leads > Lead forms: Pages to subscribe, and what each form's leads get. */
export function LeadFormsPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('ads:manage');
  const base = `/workspaces/${workspace.id}/facebook-ads`;
  const setup = useQuery({ queryKey: ['lead-setup', workspace.id], queryFn: () => api.get<LeadSetup>(`${base}/lead-setup`) });
  const templates = useLeadTemplates();
  const adsSetup = useAdsSetup();
  const [newForm, setNewForm] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['lead-setup', workspace.id] });

  const refreshPages = useMutation({
    mutationFn: () => api.post(`${base}/lead-pages/refresh`),
    onSuccess: () => void refresh(),
    onError: (err) => toast.error(err),
  });
  const subscribe = useMutation({
    mutationFn: (v: { pageId: string; subscribed: boolean }) => api.post(`${base}/lead-pages/${v.pageId}/subscription`, { subscribed: v.subscribed }),
    onSuccess: (_r, v) => {
      void refresh();
      toast.success(v.subscribed ? 'Page subscribed. New leads from its forms will arrive here.' : 'Page unsubscribed.');
    },
    onError: (err) => toast.error(err),
  });

  // First visit: read the login's Pages once, so the list is not empty.
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current && manage && setup.data?.connected && setup.data.pages.length === 0) {
      asked.current = true;
      refreshPages.mutate();
    }
  }, [manage, setup.data, refreshPages]);

  if (setup.isPending) return <Spinner />;
  if (setup.error) return <LoadError error={setup.error} onRetry={() => void setup.refetch()} />;
  const s = setup.data;

  if (!s.connected) {
    return (
      <>
        <PageHeader title="Lead forms" description="Follow up every Facebook Instant Form lead on WhatsApp, cleaned up and scored by AI." />
        <Card>
          <EmptyState icon={<FileText className="size-6" strokeWidth={1.5} />} title={s.connectionStatus === 'error' ? 'Reconnect Facebook first' : 'Connect Facebook first'}>
            Lead Ads uses the same Facebook connection as Ads.{' '}
            <Link to="../setup" className="font-medium text-brand-700 hover:underline">
              Open Setup
            </Link>
          </EmptyState>
        </Card>
      </>
    );
  }

  const subscribedPages = s.pages.filter((p) => p.subscribed);
  const pageName = (id: string | null) => s.pages.find((p) => p.id === id)?.name ?? 'Unknown Page';
  const forms = s.forms.filter((f) => subscribedPages.some((p) => p.id === f.pageId) || (f.leads ?? 0) > 0);

  return (
    <>
      <PageHeader
        title="Lead forms"
        description="Follow up every Facebook Instant Form lead on WhatsApp, cleaned up and scored by AI."
        actions={manage && s.pages.some((p) => p.subscribed) && <Button onClick={() => setNewForm(true)}>New form</Button>}
      />
      {newForm && <NewLeadFormDialog pageId={adsSetup.data?.page?.id ?? s.pages.find((p) => p.subscribed)!.id} onClose={() => setNewForm(false)} />}

      <div className="mb-5 grid gap-3 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-2">
          <p className="mb-2 flex items-center gap-2 text-sm font-medium text-ink">
            <Sparkles className="size-4 text-brand-600" /> How it works
          </p>
          <ol className="grid gap-2 text-sm text-slate-600 sm:grid-cols-2">
            {[
              'Someone submits your Instant Form on Facebook or Instagram.',
              'AI fixes the name and phone (+91 by default), detects the language, checks for spam and scores the lead.',
              'The lead becomes a contact tagged fb-lead and the form name. Those tags can start a Sequence.',
              'Each form either sends your approved template right away, or leaves an AI draft in the Team Inbox.',
            ].map((t, i) => (
              <li key={i} className="flex gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-medium text-slate-600">{i + 1}</span>
                {t}
              </li>
            ))}
          </ol>
        </Card>
        <Card className="p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-ink">
            <Bot className="size-4 text-brand-600" /> AI credits this period
          </p>
          <p className={cn('mt-2 text-2xl font-semibold tabular-nums', s.credits.remaining === 0 ? 'text-red-600' : 'text-ink')}>
            {s.credits.remaining === null ? 'Unlimited' : s.credits.remaining.toLocaleString('en-IN')}
            {s.credits.limit !== null && <span className="text-sm font-normal text-slate-500"> left of {s.credits.limit.toLocaleString('en-IN')}</span>}
          </p>
          <p className="mt-1 text-xs text-slate-500">Each lead uses one credit (shared with AI replies). With none left, leads still become contacts, without the AI clean-up, score or draft.</p>
        </Card>
      </div>

      {s.provider === 'meta' && manage && <WebhookHint url={s.webhookUrl} />}

      <Card className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="font-medium text-ink">Facebook Pages</h2>
            <p className="text-xs text-slate-500">Subscribe a Page to receive the leads from all its Instant Forms.</p>
          </div>
          {manage && (
            <Button variant="secondary" onClick={() => refreshPages.mutate()} loading={refreshPages.isPending}>
              <RefreshCw className="size-4" /> Refresh Pages
            </Button>
          )}
        </div>
        {s.pages.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate-500">{refreshPages.isPending ? 'Reading your Pages…' : 'No Pages found for this Facebook login. Make sure you allowed access to your Pages when connecting.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {s.pages.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-800">{p.name}</p>
                  <p className="text-xs text-slate-500">{p.subscribed ? `Receiving leads${p.subscribedAt ? ` since ${relativeTime(p.subscribedAt)}` : ''}` : `Page ID ${p.id}`}</p>
                </div>
                <Toggle checked={p.subscribed} label={`Receive leads from ${p.name}`} disabled={!manage || (subscribe.isPending && subscribe.variables?.pageId === p.id)} onChange={(v) => subscribe.mutate({ pageId: p.id, subscribed: v })} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <h2 className="mb-2 font-medium text-ink">Instant Forms</h2>
      {forms.length === 0 ? (
        <Card>
          <EmptyState icon={<FileText className="size-6" strokeWidth={1.5} />} title={subscribedPages.length ? 'No forms on the subscribed Pages' : 'Subscribe a Page to see its forms'}>
            {subscribedPages.length ? 'Create an Instant Form in Meta Ads Manager, then refresh the Pages.' : 'Turn on a Page above. Its Instant Forms show here with their follow-up settings.'}
          </EmptyState>
        </Card>
      ) : templates.error ? (
        <Alert>{errorMessage(templates.error)}</Alert>
      ) : (
        <div className="space-y-3">
          {forms.map((f) => (
            <FormCard key={f.id} form={f} pageName={pageName(f.pageId)} templates={templates.data?.templates ?? []} manage={manage} />
          ))}
        </div>
      )}
    </>
  );
}

function WebhookHint({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mb-5 flex flex-wrap items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
      <Webhook className="mt-0.5 size-4 shrink-0 text-slate-500" />
      <div className="min-w-0 flex-1">
        <p>
          One-time setup in your Meta app: under <strong className="font-medium">Webhooks → Page</strong>, use this callback URL with your verify token, and subscribe to the <code className="rounded bg-surface px-1">leadgen</code> field.
        </p>
        <p className="mt-1 truncate font-mono text-xs text-slate-600">{url}</p>
      </div>
      <Button
        variant="secondary"
        onClick={() => {
          void navigator.clipboard.writeText(url).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy URL'}
      </Button>
    </div>
  );
}

function FormCard({ form, pageName, templates, manage }: { form: LeadForm; pageName: string; templates: LeadTemplate[]; manage: boolean }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/facebook-ads`;
  const [mode, setMode] = useState<LeadFormMode>(form.mode);
  const [templateId, setTemplateId] = useState<string | null>(form.templateId);
  const [params, setParams] = useState<string[]>(form.bodyParams);
  const dirty = mode !== form.mode || templateId !== form.templateId || params.join('\u0000') !== form.bodyParams.join('\u0000');

  const save = useMutation({
    mutationFn: () => api.patch(`${base}/lead-forms/${form.id}`, { mode, templateId, bodyParams: params }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lead-setup', workspace.id] });
      toast.success(`Saved “${form.name}”.`);
    },
  });
  const test = useMutation({
    mutationFn: () => api.post<{ via: 'meta' | 'sandbox' }>(`${base}/lead-forms/${form.id}/test-lead`),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['lead-setup', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['fb-leads', workspace.id] });
      toast.success(r.via === 'sandbox' ? 'Test lead created. Open Leads to see what the AI did with it.' : 'Facebook is sending a test lead. It shows under Leads within a few seconds.');
    },
    onError: (err) => toast.error(err),
  });
  const hint = MODE_OPTIONS.find((m) => m.value === mode)?.hint;

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium text-ink">
            {form.name}
            {form.status && form.status !== 'ACTIVE' && <Badge tone="gray">{form.status.toLowerCase()}</Badge>}
          </p>
          <p className="text-xs text-slate-500">
            {pageName} · {form.leads ?? 0} lead{form.leads === 1 ? '' : 's'}
            {form.lastLeadAt ? ` · last ${relativeTime(form.lastLeadAt)}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <Link to={`../meta/leads?form=${form.id}`} className="inline-flex min-h-9 items-center rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100">
            View leads
          </Link>
          {manage && (
            <Button variant="secondary" onClick={() => test.mutate()} loading={test.isPending}>
              <FlaskConical className="size-4" /> Send test lead
            </Button>
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <Field label="WhatsApp follow-up" htmlFor={`mode-${form.id}`} hint={hint}>
          <Select id={`mode-${form.id}`} value={mode} disabled={!manage} onChange={(e) => setMode(e.target.value as LeadFormMode)}>
            {MODE_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        {mode !== 'off' && (
          <div>
            <TemplateParams
              idPrefix={`form-${form.id}`}
              templates={templates}
              templateId={templateId}
              params={params}
              onChange={(t, p) => {
                setTemplateId(t);
                setParams(p);
              }}
              error={fieldError(save.error, 'templateId') ?? fieldError(save.error, 'bodyParams')}
            />
            {mode === 'draft' && <p className="mt-2 text-xs text-slate-500">Optional for drafts: the person approving sends this template unless the lead has already messaged you.</p>}
          </div>
        )}
      </div>

      {save.error != null && !fieldError(save.error, 'templateId') && !fieldError(save.error, 'bodyParams') && (
        <div className="mt-3">
          <Alert>{errorMessage(save.error)}</Alert>
        </div>
      )}
      {manage && dirty && (
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setMode(form.mode);
              setTemplateId(form.templateId);
              setParams(form.bodyParams);
              save.reset();
            }}
          >
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </div>
      )}
    </Card>
  );
}
