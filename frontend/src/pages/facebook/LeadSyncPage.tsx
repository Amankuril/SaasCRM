import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type ApiError } from '../../lib/api';
import { formatInZone } from '../../lib/options';
import { useSocialSetup } from '../social/shared';
import { rememberReturn } from './hubShared';
import { money } from './shared';

type StepKey = 'qualified' | 'booked' | 'converted';
type Status = 'waiting' | 'sending' | 'checking' | 'sent' | 'skipped' | 'failed';
interface Sync {
  meta: { enabled: boolean; datasetId: string | null; datasetName: string | null; connected: boolean; status: string | null };
  google: { enabled: boolean; actions: Record<StepKey, string | null>; configured: boolean; connected: boolean; allowed: boolean };
  whatsapp: { enabled: boolean; connected: boolean; steps: string[] };
  formConsent: boolean;
  confirmed: boolean;
  mapping: Record<string, StepKey>;
  stages: { key: string; name: string }[];
  eventNames: Record<'lead' | StepKey, string>;
  counts: Record<Status, number>;
}
interface Options {
  datasets: { id: string; name: string }[];
  datasetsError: string | null;
  actions: { id: string; name: string }[];
  actionsError: string | null;
}
interface SyncEvent {
  id: string;
  platform: 'meta' | 'google' | 'whatsapp';
  canRetry: boolean;
  name: string;
  contactId: string;
  contact: string | null;
  status: Status;
  reason: string | null;
  occurredAt: string;
  sentAt: string | null;
  nextAt: string | null;
  value: number | null;
  currency: string | null;
}
const STATUS: Record<Status, { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  waiting: { label: 'Waiting', tone: 'amber' },
  sending: { label: 'Sending', tone: 'blue' },
  checking: { label: 'Google is checking', tone: 'blue' },
  sent: { label: 'Sent', tone: 'green' },
  skipped: { label: 'Not sent on purpose', tone: 'gray' },
  failed: { label: 'Failed', tone: 'red' },
};
const KEYS: StepKey[] = ['qualified', 'booked', 'converted'];

/** Ads Manager > All online > Lead sync: tells Meta and Google which leads turned out well. */
export function LeadSyncPage() {
  const { workspace } = useWorkspace();
  const sync = useQuery({ queryKey: ['ads-hub', workspace.id, 'sync'], queryFn: () => api.get<Sync>(`/workspaces/${workspace.id}/ads-hub/sync`) });
  if (sync.isPending) return <Spinner />;
  if (sync.error) return <LoadError error={sync.error} onRetry={() => void sync.refetch()} />;
  return (
    <>
      <PageHeader title="Lead sync" description="Tell Meta and Google which leads turned out well, so they look for more people like them." />
      <Settings key={JSON.stringify([sync.data.meta, sync.data.google, sync.data.whatsapp, sync.data.mapping, sync.data.formConsent])} s={sync.data} />
      <Events counts={sync.data.counts} />
    </>
  );
}

function Settings({ s }: { s: Sync }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('ads:manage');
  const base = `/workspaces/${workspace.id}`;
  const [meta, setMeta] = useState({ enabled: s.meta.enabled, datasetId: s.meta.datasetId, datasetName: s.meta.datasetName });
  const [google, setGoogle] = useState({ enabled: s.google.enabled, actions: s.google.actions });
  const [whatsapp, setWhatsapp] = useState(s.whatsapp.enabled);
  const [formConsent, setFormConsent] = useState(s.formConsent);
  const [confirmed, setConfirmed] = useState(s.confirmed);
  const [mapping, setMapping] = useState(s.mapping);
  const [code, setCode] = useState('');
  const options = useQuery({ queryKey: ['ads-hub', workspace.id, 'sync-options'], queryFn: () => api.get<Options>(`${base}/ads-hub/sync/options`), enabled: manage && (s.meta.connected || s.google.connected), staleTime: 5 * 60_000 });
  const setup = useSocialSetup(manage && s.meta.connected);
  const missing = setup.data?.features?.find((f) => f.key === 'lead_sync')?.missing ?? [];
  const save = useMutation({ mutationFn: () => api.put(`${base}/ads-hub/sync`, { meta, google, ...(whatsapp !== s.whatsapp.enabled || whatsapp ? { whatsapp: { enabled: whatsapp } } : {}), formConsent, confirmed, mapping }), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id, 'sync'] }), meta: { done: 'Lead sync saved.' } });
  const test = useMutation<{ message: string }, ApiError, 'meta' | 'google'>({ mutationFn: (platform) => api.post(`${base}/ads-hub/sync/test`, { platform, testCode: platform === 'meta' ? code : '' }), onSuccess: (r) => toast.success(r.message) });
  const allow = useMutation({ mutationFn: () => api.post<{ url: string }>(`${base}/google-campaigns/connect`, { leadSync: true }), onSuccess: (r) => (rememberReturn(), window.location.assign(r.url)), onError: (e) => toast.error(e) });
  // Fields the server can point at; anything else is shown as a message.
  const known = ['confirmed', 'datasetId', 'actions', 'mapping'].find((k) => fieldError(save.error, k));

  return (
    <div className="mb-6 space-y-4">
      {!manage && <Alert tone="info">Only an owner or admin can change this.</Alert>}
      <fieldset disabled={!manage} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="space-y-4 p-4 sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium text-ink">Meta</h2>
              <p className="text-sm text-slate-500">For leads from Facebook and Instagram forms.</p>
            </div>
            <Toggle checked={meta.enabled} onChange={(enabled) => setMeta({ ...meta, enabled })} label="Send lead results to Meta" disabled={!manage || (!s.meta.connected && !meta.enabled)} />
          </div>
          {!s.meta.connected && (
            <Alert tone="info">
              {s.meta.status === 'error' ? 'The Facebook login stopped working. ' : 'Facebook is not connected yet. '}
              <Link to="../../setup" relative="path" className="font-medium underline">
                Open Meta setup
              </Link>
            </Alert>
          )}
          {missing.length > 0 && <Alert>Facebook has not given these permissions yet: {missing.join(', ')}. Events fail until it does.</Alert>}
          <Field label="Dataset in Events Manager" htmlFor="dataset" error={fieldError(save.error, 'datasetId') ?? (s.meta.connected ? options.data?.datasetsError : null) ?? undefined} hint="Meta calls a pixel a dataset. Results show up there.">
            <Select
              id="dataset"
              value={meta.datasetId ?? ''}
              disabled={!s.meta.connected || options.isPending}
              onChange={(e) => setMeta({ ...meta, datasetId: e.target.value || null, datasetName: options.data?.datasets.find((d) => d.id === e.target.value)?.name ?? null })}
            >
              <option value="">{options.isPending && s.meta.connected ? 'Loading…' : 'Choose a dataset'}</option>
              {meta.datasetId && !options.data?.datasets.some((d) => d.id === meta.datasetId) && <option value={meta.datasetId}>{meta.datasetName ?? meta.datasetId}</option>}
              {options.data?.datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <Field label="Test code" htmlFor="test-code" error={fieldError(test.error, 'testCode')} hint="In Events Manager, open Test events and copy the code.">
                <Input id="test-code" value={code} placeholder="TEST12345" onChange={(e) => setCode(e.target.value.trim())} />
              </Field>
            </div>
            <Button type="button" variant="secondary" className="mb-5" disabled={!s.meta.datasetId || !s.confirmed || !code} loading={test.isPending && test.variables === 'meta'} onClick={() => test.mutate('meta')}>
              Send a test
            </Button>
          </div>
        </Card>

        <Card className="space-y-4 p-4 sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium text-ink">Google Ads</h2>
              <p className="text-sm text-slate-500">For lead forms, and website leads that kept their Google click.</p>
            </div>
            <Toggle checked={google.enabled} onChange={(enabled) => setGoogle({ ...google, enabled })} label="Send lead results to Google" disabled={!manage || ((!s.google.connected || !s.google.allowed) && !google.enabled)} />
          </div>
          {!s.google.connected ? (
            <Alert tone="info">
              Google Ads is not connected yet.{' '}
              <Link to="../../google/setup" relative="path" className="font-medium underline">
                Open Google setup
              </Link>
            </Alert>
          ) : (
            !s.google.allowed && (
              <Alert tone="info">
                <p>Google asks for one more permission before it takes lead results.</p>
                <Button type="button" variant="secondary" className="mt-2" onClick={() => allow.mutate()} loading={allow.isPending}>
                  Allow lead sync
                </Button>
              </Alert>
            )
          )}
          {KEYS.map((k) => (
            <Field key={k} label={`Conversion action for ${s.eventNames[k]}`} htmlFor={`action-${k}`} error={k === 'qualified' ? (fieldError(save.error, 'actions') ?? (s.google.connected ? options.data?.actionsError : null) ?? undefined) : undefined}>
              <Select id={`action-${k}`} value={google.actions[k] ?? ''} disabled={!s.google.connected || options.isPending} onChange={(e) => setGoogle({ ...google, actions: { ...google.actions, [k]: e.target.value || null } })}>
                <option value="">Do not send</option>
                {google.actions[k] && !options.data?.actions.some((a) => a.id === google.actions[k]) && <option value={google.actions[k]!}>Action {google.actions[k]}</option>}
                {options.data?.actions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          ))}
          <p className="text-xs text-slate-500">Make them in Google Ads under Goals, as “Import from clicks”.</p>
          <Button type="button" variant="secondary" disabled={!s.google.allowed || !s.confirmed || !KEYS.some((k) => s.google.actions[k])} loading={test.isPending && test.variables === 'google'} onClick={() => test.mutate('google')}>
            Check with Google
          </Button>
        </Card>

        <Card className="space-y-3 p-4 sm:p-5 lg:col-span-2">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium text-ink">Click to WhatsApp</h2>
              <p className="text-sm text-slate-500">For chats that began with a tap on your Facebook or Instagram ad.</p>
            </div>
            <Toggle checked={whatsapp} onChange={setWhatsapp} label="Send chats from ads to Meta" disabled={!manage || (!s.whatsapp.connected && !whatsapp)} />
          </div>
          {!s.whatsapp.connected && <Alert tone="info">WhatsApp is not connected yet.</Alert>}
          <p className="text-sm text-slate-600">
            Sends {s.whatsapp.steps.join(' and ')}, once per person, with Meta’s click number and your WhatsApp account number. No name, phone or message. {workspace.panel === 'clinic' ? 'Visits are not sent.' : 'Meta has no event here for bookings and admissions, so those are not sent.'}
          </p>
          <p className="text-sm text-slate-500">Only people with their own consent on record are included. Meta must approve the app for whatsapp_business_manage_events.</p>
        </Card>

        <Card className="p-4 sm:p-5">
          <h2 className="font-medium text-ink">When a lead moves to a stage</h2>
          <p className="mt-0.5 mb-3 text-sm text-slate-500">Only the step on the right is sent, never the name of your stage.</p>
          <ul className="space-y-2">
            {s.stages.map((stage) => (
              <li key={stage.key} className="flex items-center gap-3 text-sm">
                <label htmlFor={`map-${stage.key}`} className="min-w-0 flex-1 truncate text-slate-700">
                  {stage.name}
                </label>
                <Select
                  id={`map-${stage.key}`}
                  className="w-48"
                  value={mapping[stage.key] ?? ''}
                  onChange={(e) => {
                    const { [stage.key]: _old, ...rest } = mapping;
                    setMapping(e.target.value ? { ...rest, [stage.key]: e.target.value as StepKey } : rest);
                  }}
                >
                  <option value="">Send nothing</option>
                  {KEYS.map((k) => (
                    <option key={k} value={k}>
                      {s.eventNames[k]}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
          {fieldError(save.error, 'mapping') && <p className="mt-2 text-xs text-red-600">{fieldError(save.error, 'mapping')}</p>}
        </Card>

        <Card className="space-y-4 p-4 sm:p-5">
          <h2 className="font-medium text-ink">Consent</h2>
          <label className="flex items-start gap-3 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>People are told, in our privacy policy and forms, that their details may be shared with Meta and Google to measure ads.</span>
          </label>
          {fieldError(save.error, 'confirmed') && <p className="text-xs text-red-600">{fieldError(save.error, 'confirmed')}</p>}
          <label className="flex items-start gap-3 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={formConsent} onChange={(e) => setFormConsent(e.target.checked)} />
            <span>Our lead forms ask for this permission, so leads without a consent note may be included too.</span>
          </label>
          <p className="text-sm text-slate-500">
            People who opted out, blocked contacts and patients who said no are never included. Meta gets its own lead number and the step. Google gets the click number, and the phone and email in scrambled form. {workspace.panel === 'clinic' ? 'Illness, treatment, service and doctor are never sent.' : 'Notes and other details are never sent.'}
          </p>
          <p className="text-sm text-slate-500">Results are no promise. Compare the cost per qualified lead 4 to 6 weeks before and after.</p>
        </Card>
      </fieldset>
      {test.error && !fieldError(test.error, 'testCode') && <Alert>{errorMessage(test.error)}</Alert>}
      {save.error && !known && <Alert>{errorMessage(save.error)}</Alert>}
      {manage && (
        <Button onClick={() => save.mutate()} loading={save.isPending}>
          Save
        </Button>
      )}
    </div>
  );
}

function Events({ counts }: { counts: Record<Status, number> }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<Status | 'all'>('all');
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [status]);
  const base = `/workspaces/${workspace.id}/ads-hub/sync/events`;
  const list = useQuery({ queryKey: ['ads-hub', workspace.id, 'sync-events', status, page], queryFn: () => api.get<{ total: number; events: SyncEvent[] }>(`${base}?page=${page}${status === 'all' ? '' : `&status=${status}`}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });
  const retry = useMutation({ mutationFn: (id: string | null) => api.post<{ queued: number }>(`${base}/retry`, { id }), onSuccess: (r) => (void queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id] }), toast.success(`${r.queued} waiting to be sent again.`)), onError: (e) => toast.error(e) });
  const manage = can('ads:manage');
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <h2 className="font-medium text-ink">Events</h2>
        {manage && counts.failed > 0 && (
          <Button variant="secondary" onClick={() => retry.mutate(null)} loading={retry.isPending && retry.variables === null}>
            <RefreshCw className="size-4" /> Try all failed again
          </Button>
        )}
      </div>
      <div className="px-4 pt-3">
        <Tabs label="Status" value={status} onChange={setStatus} tabs={[{ value: 'all', label: 'All' }, ...(['sent', 'waiting', 'checking', 'failed', 'skipped'] as const).map((k) => ({ value: k, label: STATUS[k].label, count: counts[k] }))]} />
      </div>
      {list.isPending ? (
        <SkeletonRows />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} what="the events" />
      ) : !list.data.events.length ? (
        <EmptyState title="Nothing here">Events appear when a lead from an ad moves to one of the stages above.</EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100">
          {list.data.events.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-64">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{e.name}</span>
                  <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
                  {e.value !== null && <span className="text-slate-600">{money(e.value / 100, e.currency)}</span>}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {{ meta: 'Meta', google: 'Google', whatsapp: 'Meta, WhatsApp chat' }[e.platform]} · {e.contact ? <Link to={`/w/${workspace.id}/contacts/${e.contactId}`} className="hover:underline">{e.contact}</Link> : 'Deleted contact'} · {formatInZone(e.occurredAt, workspace.timezone)}
                </p>
                {e.reason && <p className="mt-1 text-xs text-slate-600">{e.reason}</p>}
                {e.status === 'waiting' && e.nextAt && <p className="mt-1 text-xs text-slate-500">Goes out after {formatInZone(e.nextAt, workspace.timezone)}</p>}
              </div>
              {manage && e.canRetry && (
                <Button variant="ghost" onClick={() => retry.mutate(e.id)} loading={retry.isPending && retry.variables === e.id}>
                  Try again
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.data && list.data.total > 50 && (
        <div className="flex justify-end gap-2 border-t border-slate-100 px-4 py-3">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button variant="secondary" disabled={page * 50 >= list.data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </Card>
  );
}
