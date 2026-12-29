import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Plus, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { ProviderSettings } from './ProviderSettings';
import { STATUS_COLORS, StatusPill, rmBase, useRmSettings, when, type IntegrationView, type SettingsPayload } from './shared';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check className="size-4" /> : <Copy className="size-4" />}
      {done ? 'Copied' : 'Copy'}
    </Button>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card className="p-5">
      <h2 className="text-base font-medium text-ink">{title}</h2>
      {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

/** Two ways to call: from here through Exotel or Twilio, or with the RMDialer app on staff phones. */
export function CallingSettingsPage() {
  const [tab, setTab] = useState<'calls' | 'rmdialer'>('calls');
  return (
    <>
      <PageHeader title="Calling settings" description="Where calls go through, and the rules they follow." />
      <div className="mb-6">
        <Tabs label="Calling settings" value={tab} onChange={setTab} tabs={[{ value: 'calls', label: 'Calls from here' }, { value: 'rmdialer', label: 'RMDialer app' }]} />
      </div>
      {tab === 'calls' ? <ProviderSettings /> : <RmdialerSettings />}
    </>
  );
}

function RmdialerSettings() {
  const { workspace } = useWorkspace();
  const settings = useRmSettings();
  if (settings.isLoading) return <Spinner />;
  if (settings.error) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  return <SettingsForm key={workspace.id} data={settings.data!} />;
}

function SettingsForm({ data }: { data: SettingsPayload }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const base = rmBase(workspace.id);
  const i = data.integration;
  const refresh = () => void qc.invalidateQueries({ queryKey: ['rm-settings', workspace.id] });
  // Poll while a sync is running.
  useEffect(() => {
    if (!i.syncRunning) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  });

  const [keys, setKeys] = useState({ apiToken: '', clickToCallKey: '', customWebhookUrl: '' });
  const saveKeys = useMutation({
    meta: { done: 'Saved' },
    mutationFn: () => api.put(`${base}/settings`, Object.fromEntries(Object.entries(keys).filter(([, v]) => v.trim()))),
    onSuccess: () => (setKeys({ apiToken: '', clickToCallKey: '', customWebhookUrl: '' }), refresh()),
  });
  const removeKey = useMutation({ meta: { done: 'Saved' }, mutationFn: (k: 'apiToken' | 'clickToCallKey' | 'customWebhookUrl') => api.put(`${base}/settings`, { [k]: null }), onSuccess: refresh });
  const test = useMutation({ mutationFn: () => api.post<{ message: string }>(`${base}/test-connection`), onSettled: refresh });
  const sync = useMutation({ mutationFn: (mode: 'full' | 'delta') => api.post(`${base}/sync`, { mode }), onSuccess: () => setTimeout(refresh, 800) });
  const testPush = useMutation({ mutationFn: () => api.post<{ ok: boolean; httpStatus: number; result: string | null; response: string }>(`${base}/test-push`) });
  const rotate = useMutation({ mutationFn: () => api.post(`${base}/settings/rotate-secret`), onSuccess: refresh });

  const [form, setForm] = useState({
    statuses: i.statuses,
    lineLabels: i.lineLabels,
    workingHours: i.workingHours,
    links: i.links,
    pushNewLeads: i.pushNewLeads,
    pushStatusChanges: i.pushStatusChanges,
    speedToLeadMinutes: i.speedToLeadMinutes,
    dailySummary: i.dailySummary,
  });
  const saveForm = useMutation({ meta: { done: 'Saved' }, mutationFn: () => api.put(`${base}/settings`, form), onSuccess: refresh });
  const pause = useMutation({ meta: { done: 'Saved' }, mutationFn: (paused: boolean) => api.put(`${base}/settings`, { paused }), onSuccess: refresh });
  const mapEmployee = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; userId: string | null }) => api.put(`${base}/employees/${p.id}`, { userId: p.userId }), onSuccess: refresh });

  const tone = data.health.state === 'connected' ? 'green' : data.health.state === 'setup' || data.health.state === 'paused' ? 'gray' : 'red';
  const label = { setup: 'Not connected', connected: 'Connected', webhook_paused: 'Live updates stopped', token_error: 'Token error', plan_expired: 'Plan expired', paused: 'Paused' }[data.health.state];

  return (
    <>
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-500"><Badge tone={tone}>{label}</Badge> Optional. Calls, leads, follow-ups and recordings from the RMDialer app flow in on their own.</p>
      <div className="space-y-6">
        <Section title="1. Keys from RMDialer" description="Only the workspace owner or an admin sees this page. Keys are stored encrypted and never shown again.">
          <div className="grid gap-4 lg:grid-cols-3">
            <KeyField
              id="k-token"
              label="Outbound API token"
              hint="RMDialer → Developer API → Outbound API → Generate token"
              saved={i.hasApiToken}
              value={keys.apiToken}
              onChange={(v) => setKeys({ ...keys, apiToken: v })}
              onRemove={() => removeKey.mutate('apiToken')}
              error={fieldError(saveKeys.error, 'apiToken')}
            />
            <KeyField
              id="k-c2c"
              label="Click-to-Call key"
              hint="RMDialer → Developer API → Click to Call → API key"
              saved={i.hasClickToCallKey}
              value={keys.clickToCallKey}
              onChange={(v) => setKeys({ ...keys, clickToCallKey: v })}
              onRemove={() => removeKey.mutate('clickToCallKey')}
            />
            <KeyField
              id="k-hook"
              label="Custom Webhook URL"
              hint="RMDialer → Developer API → Custom Webhook → copy the link"
              saved={i.hasCustomWebhookUrl}
              value={keys.customWebhookUrl}
              onChange={(v) => setKeys({ ...keys, customWebhookUrl: v })}
              onRemove={() => removeKey.mutate('customWebhookUrl')}
              error={fieldError(saveKeys.error, 'customWebhookUrl')}
              placeholder="https://"
            />
          </div>
          {saveKeys.error && !fieldError(saveKeys.error, 'customWebhookUrl') && <div className="mt-3"><Alert>{errorMessage(saveKeys.error)}</Alert></div>}
          {saveKeys.isSuccess && <div className="mt-3"><Alert tone="success">Saved. {i.lastFullSyncAt ? '' : 'The first import has started; it can take a few minutes.'}</Alert></div>}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => saveKeys.mutate()} loading={saveKeys.isPending} disabled={!Object.values(keys).some((v) => v.trim())}>
              <KeyRound className="size-4" /> Save keys
            </Button>
            <Button variant="secondary" onClick={() => test.mutate()} loading={test.isPending} disabled={!i.hasApiToken}>Test connection</Button>
            <Button variant="secondary" onClick={() => testPush.mutate()} loading={testPush.isPending} disabled={!i.hasCustomWebhookUrl}>Send a test lead</Button>
          </div>
          {test.isSuccess && <div className="mt-3"><Alert tone="success">{test.data.message}</Alert></div>}
          {test.error && <div className="mt-3"><Alert>{errorMessage(test.error)}</Alert></div>}
          {testPush.data && <div className="mt-3"><Alert tone={testPush.data.ok ? 'success' : 'error'}>{testPush.data.ok ? `RMDialer accepted the test lead (${testPush.data.result ?? 'OK'}). Look for "Zeta Connect test lead" in RMDialer and delete it.` : `RMDialer answered ${testPush.data.httpStatus || 'nothing'}: ${testPush.data.response}`}</Alert></div>}
          {testPush.error && <div className="mt-3"><Alert>{errorMessage(testPush.error)}</Alert></div>}
        </Section>

        <Section title="2. Paste these links in RMDialer → Post Data" description="One link per event. Method POST. Turn on every event you see here. If RMDialer shows an event as paused, press Resume.">
          {!i.webhookUrls.length ? (
            <p className="text-sm text-slate-500">Save a key first; the links appear here.</p>
          ) : (
            <ul className="space-y-2">
              {i.webhookUrls.map((w) => (
                <li key={w.event} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <span className="w-52 shrink-0 text-sm font-medium text-slate-700">{w.label}</span>
                  <Input readOnly value={w.url} className="font-mono text-xs" onFocus={(e) => e.target.select()} aria-label={`${w.label} link`} />
                  <CopyButton text={w.url} />
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-slate-500">
            <span>Last update from RMDialer: {when(i.lastEventAt)}</span>
            {i.webhookUrls.length > 0 && (
              <Button variant="ghost" onClick={() => confirm('Make new links? The old links stop working, and you must paste the new ones in RMDialer.') && rotate.mutate()}>
                <RotateCcw className="size-4" /> Make new links
              </Button>
            )}
          </div>
        </Section>

        <Section title="3. Import and sync" description="The first import brings all old data once. After that, live updates come through the links above, and a catch-up runs every night.">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => sync.mutate('full')} loading={sync.isPending && sync.variables === 'full'} disabled={!i.hasApiToken || i.syncRunning}>Full import</Button>
            <Button variant="secondary" onClick={() => sync.mutate('delta')} loading={sync.isPending && sync.variables === 'delta'} disabled={!i.hasApiToken || i.syncRunning}>
              <RefreshCw className="size-4" /> Sync now
            </Button>
            {i.syncRunning && <Badge tone="blue">Sync running…</Badge>}
            <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
              <Toggle checked={i.status === 'paused'} onChange={(v) => pause.mutate(v)} label="Pause sync" /> Pause sync
            </label>
          </div>
          {sync.error && <div className="mt-3"><Alert>{errorMessage(sync.error)}</Alert></div>}
          {i.lastError && <div className="mt-3"><Alert>{i.lastError}</Alert></div>}
          <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
            {i.syncState.map((s) => (
              <div key={s.resource} className="rounded-lg bg-slate-50 p-3">
                <dt className="text-xs text-slate-500">{s.resource}</dt>
                <dd className="font-medium tabular-nums">{s.count ?? 0}</dd>
                <dd className="text-xs text-slate-400">{when(s.lastRunAt)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-slate-500">Full import: {when(i.lastFullSyncAt)} · Last sync: {when(i.lastDeltaSyncAt)}</p>
        </Section>

        <Section title="Phone lines and clinic details">
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="SIM 1 name" htmlFor="sim0"><Input id="sim0" value={form.lineLabels.sim0} onChange={(e) => setForm({ ...form, lineLabels: { ...form.lineLabels, sim0: e.target.value } })} /></Field>
            <Field label="SIM 2 name" htmlFor="sim1"><Input id="sim1" value={form.lineLabels.sim1} onChange={(e) => setForm({ ...form, lineLabels: { ...form.lineLabels, sim1: e.target.value } })} /></Field>
            <Field label="Ads number is on" htmlFor="ads" hint="Calls on this SIM are marked as from ads.">
              <Select id="ads" value={form.lineLabels.adsSim} onChange={(e) => setForm({ ...form, lineLabels: { ...form.lineLabels, adsSim: e.target.value as IntegrationView['lineLabels']['adsSim'] } })}>
                <option value="0">SIM 1</option>
                <option value="1">SIM 2</option>
                <option value="none">No ads number</option>
              </Select>
            </Field>
            <Field label="Working hours from" htmlFor="wh1"><Input id="wh1" type="time" value={form.workingHours.start} onChange={(e) => setForm({ ...form, workingHours: { ...form.workingHours, start: e.target.value } })} /></Field>
            <Field label="to" htmlFor="wh2"><Input id="wh2" type="time" value={form.workingHours.end} onChange={(e) => setForm({ ...form, workingHours: { ...form.workingHours, end: e.target.value } })} /></Field>
            <div>
              <p className="mb-1.5 text-sm font-medium text-slate-700">Open days</p>
              <div className="flex flex-wrap gap-1">
                {DAYS.map((d, n) => {
                  const on = form.workingHours.days.includes(n);
                  return (
                    <button key={d} type="button" aria-pressed={on} onClick={() => setForm({ ...form, workingHours: { ...form.workingHours, days: on ? form.workingHours.days.filter((x) => x !== n) : [...form.workingHours.days, n].sort() } })} className={on ? 'rounded-md bg-brand-600 px-2 py-1 text-xs text-white' : 'rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600'}>
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
            <Field label="Google Maps link" htmlFor="map" hint="{{map_link}} in messages"><Input id="map" value={form.links.map} onChange={(e) => setForm({ ...form, links: { ...form.links, map: e.target.value } })} /></Field>
            <Field label="Google review link" htmlFor="review" hint="{{review_link}} in messages"><Input id="review" value={form.links.review} onChange={(e) => setForm({ ...form, links: { ...form.links, review: e.target.value } })} /></Field>
            <Field label="Doctor name" htmlFor="doc" hint="{{doctor}} when the appointment has none"><Input id="doc" value={form.links.doctor} onChange={(e) => setForm({ ...form, links: { ...form.links, doctor: e.target.value } })} /></Field>
          </div>
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <label className="flex items-center gap-2 text-sm"><Toggle checked={form.pushNewLeads} onChange={(v) => setForm({ ...form, pushNewLeads: v })} label="Push new leads" /> Send new leads (ads, forms, WhatsApp) to RMDialer</label>
            <label className="flex items-center gap-2 text-sm"><Toggle checked={form.pushStatusChanges} onChange={(v) => setForm({ ...form, pushStatusChanges: v })} label="Push status changes" /> Send status changes made here to RMDialer</label>
            <Field label="Alert if a new lead is not called within (minutes)" htmlFor="stl"><Input id="stl" type="number" min={1} max={240} value={form.speedToLeadMinutes} onChange={(e) => setForm({ ...form, speedToLeadMinutes: Number(e.target.value) })} /></Field>
          </div>
          <div className="mt-5 rounded-lg border border-slate-200 p-4">
            <label className="flex items-center gap-2 text-sm font-medium"><Toggle checked={form.dailySummary.enabled} onChange={(v) => setForm({ ...form, dailySummary: { ...form.dailySummary, enabled: v } })} label="Daily summary" /> Daily summary to the owner</label>
            {form.dailySummary.enabled && (
              <div className="mt-3 grid gap-4 md:grid-cols-3">
                <Field label="Owner WhatsApp number" htmlFor="ds-phone"><Input id="ds-phone" value={form.dailySummary.phone} onChange={(e) => setForm({ ...form, dailySummary: { ...form.dailySummary, phone: e.target.value } })} /></Field>
                <Field label="Template" htmlFor="ds-tpl" hint="Body {{1}} gets the summary. Also emailed to owners.">
                  <Select id="ds-tpl" value={form.dailySummary.templateId ?? ''} onChange={(e) => setForm({ ...form, dailySummary: { ...form.dailySummary, templateId: e.target.value || null } })}>
                    <option value="">Email only</option>
                    {data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </Field>
                <Field label="Send at (hour)" htmlFor="ds-hour">
                  <Select id="ds-hour" value={form.dailySummary.hour} onChange={(e) => setForm({ ...form, dailySummary: { ...form.dailySummary, hour: Number(e.target.value) } })}>
                    {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`}</option>)}
                  </Select>
                </Field>
              </div>
            )}
          </div>
        </Section>

        <Section title="Lead statuses" description="Use the same names as in RMDialer, so status changes match on both sides.">
          <ul className="space-y-2">
            {form.statuses.map((s, n) => (
              <li key={n} className="flex items-center gap-2">
                <Input className="w-64" value={s.name} aria-label="Status name" onChange={(e) => setForm({ ...form, statuses: form.statuses.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)) })} />
                <Select className="w-32" value={s.color} aria-label="Colour" onChange={(e) => setForm({ ...form, statuses: form.statuses.map((x, k) => (k === n ? { ...x, color: e.target.value } : x)) })}>
                  {STATUS_COLORS.map((c) => <option key={c}>{c}</option>)}
                </Select>
                <StatusPill status={s.name} statuses={form.statuses} />
                <Button variant="ghost" aria-label="Remove status" onClick={() => setForm({ ...form, statuses: form.statuses.filter((_, k) => k !== n) })}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" className="mt-2" onClick={() => setForm({ ...form, statuses: [...form.statuses, { name: '', color: 'gray' }] })}><Plus className="size-4" /> Add status</Button>
        </Section>

        <div className="flex justify-end">
          {saveForm.error && <div className="mr-3"><Alert>{errorMessage(saveForm.error)}</Alert></div>}
          {saveForm.isSuccess && <span className="mr-3 self-center text-sm text-brand-700">Saved</span>}
          <Button onClick={() => saveForm.mutate()} loading={saveForm.isPending}>Save settings</Button>
        </div>

        <Section title="RMDialer employees" description="Link each RMDialer employee to their Zeta Connect login. Agents then see only their own leads and calls.">
          {!data.employees.length ? (
            <p className="text-sm text-slate-500">Employees are imported when you test the connection.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.employees.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                  <span className="min-w-0 flex-1"><span className="font-medium">{e.name}</span> <span className="text-xs text-slate-500">{e.mobile}</span></span>
                  <Select className="w-64" aria-label={`Login for ${e.name}`} value={e.userId ?? ''} onChange={(ev) => mapEmployee.mutate({ id: e.id, userId: ev.target.value || null })}>
                    <option value="">Not linked</option>
                    {data.members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
                  </Select>
                </li>
              ))}
            </ul>
          )}
          {mapEmployee.error && <Alert>{errorMessage(mapEmployee.error)}</Alert>}
        </Section>

        <DeliveryLog />
      </div>
    </>
  );
}

function KeyField(p: { id: string; label: string; hint: string; saved: boolean; value: string; onChange: (v: string) => void; onRemove: () => void; error?: string; placeholder?: string }) {
  return (
    <Field label={<span className="flex items-center gap-2">{p.label} {p.saved ? <Badge tone="green">Saved</Badge> : <Badge>Not set</Badge>}</span>} htmlFor={p.id} hint={p.hint} error={p.error}>
      <div className="flex gap-2">
        <Input id={p.id} type={p.placeholder ? 'url' : 'password'} autoComplete="off" placeholder={p.saved ? '•••••••• (paste to replace)' : (p.placeholder ?? 'Paste here')} value={p.value} onChange={(e) => p.onChange(e.target.value)} />
        {p.saved && <Button type="button" variant="ghost" aria-label={`Remove ${p.label}`} onClick={() => confirm(`Remove the ${p.label}?`) && p.onRemove()}><Trash2 className="size-4" /></Button>}
      </div>
    </Field>
  );
}

function DeliveryLog() {
  const { workspace } = useWorkspace();
  const [kind, setKind] = useState<'in' | 'out'>('in');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['rm-log', workspace.id, kind], queryFn: () => api.get<{ items: { id: string; event?: string; kind?: string; status: string; result?: string | null; error?: string | null; httpStatus?: number | null; response?: string | null; at: string; body?: unknown; payload?: unknown }[] }>(`${rmBase(workspace.id)}/delivery-log?kind=${kind}`) });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`${rmBase(workspace.id)}/delivery-log/${id}/retry`), onSuccess: () => void q.refetch() });
  return (
    <Section title="Delivery log" description="What RMDialer sent us, and what we sent to RMDialer (last 200).">
      <Tabs label="Direction" value={kind} onChange={setKind} tabs={[{ value: 'in', label: 'From RMDialer' }, { value: 'out', label: 'To RMDialer' }]} />
      {retry.error && <div className="mt-3"><Alert>{errorMessage(retry.error)}</Alert></div>}
      <ul className="mt-2 divide-y divide-slate-100 text-sm">
        {(q.data?.items ?? []).map((r) => (
          <li key={r.id} className="py-2">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone={r.status === 'failed' ? 'red' : r.status === 'processed' || r.status === 'sent' ? 'green' : 'gray'}>{r.status}</Badge>
              <button className="min-w-0 flex-1 truncate text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
                {r.event ?? r.kind} {r.result && <span className="text-slate-500">· {r.result}</span>} {r.httpStatus ? <span className="text-slate-500">· HTTP {r.httpStatus}</span> : null}
                {r.error && <span className="text-red-600"> · {r.error}</span>}
              </button>
              <span className="text-xs text-slate-500">{when(r.at)}</span>
              {r.status === 'failed' && <Button variant="ghost" onClick={() => retry.mutate(r.id)}>Retry</Button>}
            </div>
            {open === r.id && <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">{JSON.stringify(r.body ?? r.payload, null, 2)}</pre>}
          </li>
        ))}
        {!q.data?.items.length && <li className="py-6 text-center text-slate-400">Nothing yet.</li>}
      </ul>
    </Section>
  );
}
