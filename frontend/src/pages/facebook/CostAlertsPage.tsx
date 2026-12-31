import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, X } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatInZone } from '../../lib/options';
import { lastDays } from './InsightsPage';

interface Guard {
  enabled: boolean;
  autoPause: boolean;
  limit: number | null;
  days: number;
  campaigns: { key: string; name: string; limit: number }[];
  currency: string;
  checkedAt: string | null;
  error: string | null;
  alerts: { id: string; name: string; platform: 'meta' | 'google'; text: string; pause: 'off' | 'done' | 'failed'; pauseError: string | null; emailed: boolean; at: string }[];
}

/** Ads Manager > All online > Cost alerts. */
export function CostAlertsPage() {
  const { workspace } = useWorkspace();
  const guard = useQuery({ queryKey: ['ads-hub', workspace.id, 'guard'], queryFn: () => api.get<Guard>(`/workspaces/${workspace.id}/ads-hub/guard`) });
  if (guard.isPending) return <Spinner />;
  if (guard.error) return <LoadError error={guard.error} onRetry={() => void guard.refetch()} />;
  const g = guard.data;
  return (
    <>
      <PageHeader title="Cost alerts" description="Hear about it when a campaign pays too much for its leads." />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <GuardForm key={JSON.stringify([g.enabled, g.autoPause, g.limit, g.days, g.campaigns])} g={g} />
        <Card className="overflow-hidden">
          <h2 className="border-b border-slate-200 px-4 py-3 font-medium text-ink">Alerts so far</h2>
          {g.error && <div className="p-4 pb-0"><Alert>{g.error}</Alert></div>}
          {!g.alerts.length ? (
            <EmptyState icon={<BellRing className="size-6" strokeWidth={1.5} />} title="No alerts">
              {g.enabled ? (g.checkedAt ? `Last checked ${formatInZone(g.checkedAt, workspace.timezone)}.` : 'The first check runs within the hour.') : 'Alerts are switched off.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {g.alerts.map((a) => (
                <li key={a.id} className="px-4 py-3 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{a.name}</span>
                    <Badge tone={a.pause === 'done' ? 'amber' : a.pause === 'failed' ? 'red' : 'gray'}>{a.pause === 'done' ? 'Paused' : a.pause === 'failed' ? 'Not paused' : 'Still running'}</Badge>
                  </p>
                  <p className="mt-1 text-slate-600">{a.text}</p>
                  {a.pauseError && <p className="mt-1 text-red-700">{a.pauseError}</p>}
                  <p className="mt-1 text-xs text-slate-500">
                    {a.platform === 'meta' ? 'Meta' : 'Google'} · {formatInZone(a.at, workspace.timezone)} · {a.emailed ? 'Owner emailed' : 'Email not sent'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function GuardForm({ g }: { g: Guard }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const manage = can('ads:manage');
  const base = `/workspaces/${workspace.id}/ads-hub`;
  const [v, setV] = useState({ enabled: g.enabled, autoPause: g.autoPause, limit: g.limit === null ? '' : String(g.limit / 100), days: String(g.days), campaigns: g.campaigns.map((c) => ({ ...c, limit: String(c.limit / 100) })) });
  const range = lastDays(30);
  const known = useQuery({ queryKey: ['ads-hub', workspace.id, 'report', 'campaign-names'], queryFn: () => api.get<{ campaigns: { key: string; name: string | null }[] }>(`${base}/report?from=${range.from}&to=${range.to}`), enabled: manage, staleTime: 5 * 60_000 });
  const free = (known.data?.campaigns ?? []).filter((c) => /^(meta|google):/.test(c.key) && !v.campaigns.some((x) => x.key === c.key));
  const save = useMutation({
    mutationFn: () => api.put(`${base}/guard`, { enabled: v.enabled, autoPause: v.autoPause, limit: v.limit ? Number(v.limit) : null, days: Number(v.days), campaigns: v.campaigns.map((c) => ({ ...c, limit: Number(c.limit) })) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id, 'guard'] }),
    meta: { done: 'Cost alerts saved.' },
  });
  const preview = useMutation({ mutationFn: () => api.post<{ over: { key: string; name: string; text: string }[]; warnings: string[] }>(`${base}/guard/preview`) });
  const field = ['limit', 'campaigns'].find((k) => fieldError(save.error, k));
  return (
    <Card className="p-4 sm:p-5">
      <fieldset disabled={!manage} className="space-y-4">
        {!manage && <Alert tone="info">Only an owner or admin can change this.</Alert>}
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-medium text-ink">Tell the owner</h2>
            <p className="text-sm text-slate-500">By email and in the bell, at most once a day per campaign.</p>
          </div>
          <Toggle checked={v.enabled} onChange={(enabled) => setV({ ...v, enabled, autoPause: enabled && v.autoPause })} label="Cost alerts" disabled={!manage} />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={`Highest cost per lead (${g.currency})`} htmlFor="limit" error={fieldError(save.error, 'limit')}>
            <Input id="limit" type="number" min={1} step="any" inputMode="decimal" value={v.limit} onChange={(e) => setV({ ...v, limit: e.target.value })} />
          </Field>
          <Field label="Look at the last" htmlFor="days">
            <Select id="days" value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })}>
              {[1, 3, 7, 14, 30].map((n) => (
                <option key={n} value={n}>
                  {n === 1 ? 'day' : `${n} days`}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="text-sm text-slate-500">Leads are counted as Meta or Google report them, or as they arrived here, whichever is more. So the cost can be lower than in the report.</p>
        <div>
          <p className="text-sm font-medium text-slate-700">Other limits for single campaigns</p>
          <ul className="mt-2 space-y-2">
            {v.campaigns.map((c) => (
              <li key={c.key} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-slate-700">{c.name || c.key}</span>
                <Input aria-label={`Limit for ${c.name}`} type="number" min={1} step="any" className="w-28" value={c.limit} onChange={(e) => setV({ ...v, campaigns: v.campaigns.map((x) => (x.key === c.key ? { ...x, limit: e.target.value } : x)) })} />
                <button type="button" aria-label={`Remove the limit for ${c.name}`} className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => setV({ ...v, campaigns: v.campaigns.filter((x) => x.key !== c.key) })}>
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          {fieldError(save.error, 'campaigns') && <p className="mt-1 text-xs text-red-600">{fieldError(save.error, 'campaigns')}</p>}
          <Select aria-label="Add a campaign" className="mt-2" value="" disabled={!free.length} onChange={(e) => { const c = free.find((x) => x.key === e.target.value); if (c) setV({ ...v, campaigns: [...v.campaigns, { key: c.key, name: c.name ?? '', limit: v.limit }] }); }}>
            <option value="">{known.isPending && manage ? 'Loading campaigns…' : free.length ? 'Add a campaign…' : 'No more campaigns'}</option>
            {free.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name ?? c.key}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <div>
            <h2 className="font-medium text-ink">Also pause the campaign</h2>
            <p className="text-sm text-slate-500">Off means you only hear about it. A paused campaign stays paused until you start it.</p>
          </div>
          <Toggle
            tone="red"
            checked={v.autoPause}
            disabled={!manage || !v.enabled}
            label="Pause campaigns over the limit"
            onChange={(on) => (on ? confirmThen('Let this pause your ads? A campaign over the limit stops without asking you first.', () => setV((x) => ({ ...x, autoPause: true })), 'Allow') : setV({ ...v, autoPause: false }))}
          />
        </div>
        {save.error && !field && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button>
          <Button variant="secondary" onClick={() => preview.mutate()} loading={preview.isPending} disabled={g.limit === null && !g.campaigns.length}>Check now</Button>
        </div>
        {preview.error && <Alert>{errorMessage(preview.error)}</Alert>}
        {preview.data && (
          <Alert tone={preview.data.over.length ? 'error' : 'info'}>
            {preview.data.warnings.map((w) => <p key={w}>{w}</p>)}
            {preview.data.over.length ? preview.data.over.map((o) => <p key={o.key}><strong>{o.name}</strong>: {o.text}</p>) : !preview.data.warnings.length && 'No running campaign is over the saved limit.'}
            <p className="mt-1 text-xs">This check pauses nothing and sends no email.</p>
          </Alert>
        )}
      </fieldset>
    </Card>
  );
}
