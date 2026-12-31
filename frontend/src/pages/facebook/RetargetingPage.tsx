import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, LoadError, PageHeader, Select, Spinner, Toggle, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type ApiError } from '../../lib/api';
import { formatInZone } from '../../lib/options';

type Kind = 'form_dropoff' | 'no_show';
interface Audience {
  kind: Kind;
  enabled: boolean;
  days: number;
  confirmed: boolean;
  made: boolean;
  forms: number;
  onList: number;
  ready: number | null;
  left: { noConsent: number; junk: number; done: number } | null;
  syncedAt: string | null;
  error: string | null;
  blocked: string | null;
}
interface Data {
  connected: boolean;
  forms: number;
  audiences: Audience[];
  runs: { id: string; kind: Kind; added: number; removed: number; total: number; error: string | null; by: string | null; at: string }[];
}

/** Ads Manager > All online > Retargeting: show ads again to people who almost became a customer. */
export function RetargetingPage() {
  const { workspace, can } = useWorkspace();
  const manage = can('ads:manage');
  const data = useQuery({ queryKey: ['ads-hub', workspace.id, 'retargeting'], queryFn: () => api.get<Data>(`/workspaces/${workspace.id}/ads-hub/retargeting`), enabled: manage });
  const title = (k: Kind) => (k === 'form_dropoff' ? 'Opened the form, did not send it' : workspace.panel === 'education' ? 'Booked a demo, did not come' : 'Booked an appointment, did not come');
  return (
    <>
      <PageHeader title="Retargeting" description="Audiences at Meta that you can choose when you make an ad. Both are off until you switch them on." />
      {!manage ? (
        <Alert tone="info">Only an owner or admin can see this.</Alert>
      ) : data.isPending ? (
        <Spinner />
      ) : data.error ? (
        <LoadError error={data.error} onRetry={() => void data.refetch()} />
      ) : (
        <div className="space-y-4">
          {!data.data.connected && (
            <Alert tone="info">
              Facebook is not connected, so nothing is updated.{' '}
              <Link to={`/w/${workspace.id}/ads-manager/setup`} className="font-medium underline">
                Open Meta setup
              </Link>
            </Alert>
          )}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {data.data.audiences.map((a) => <AudienceCard key={`${a.kind}${a.enabled}${a.days}`} a={a} title={title(a.kind)} connected={data.data.connected} forms={data.data.forms} />)}
          </div>
          <Card className="overflow-hidden">
            <h2 className="border-b border-slate-200 px-4 py-3 font-medium text-ink">What was synced</h2>
            {!data.data.runs.length ? (
              <EmptyState title="Nothing yet">Every change to an audience is listed here, in numbers only.</EmptyState>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.data.runs.map((r) => (
                  <li key={r.id} className="px-4 py-3 text-sm">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{title(r.kind)}</span>
                      <Badge tone={r.error ? 'red' : 'green'}>{r.error ? 'Failed' : 'Done'}</Badge>
                    </p>
                    {r.kind === 'no_show' && <p className="mt-0.5 text-slate-600">{r.added} added, {r.removed} removed, {r.total} on the list</p>}
                    {r.error && <p className="mt-0.5 text-red-700">{r.error}</p>}
                    <p className="mt-0.5 text-xs text-slate-500">{formatInZone(r.at, workspace.timezone)}, {r.by ?? 'automatic'}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </>
  );
}

function AudienceCard({ a, title, connected, forms }: { a: Audience; title: string; connected: boolean; forms: number }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/ads-hub/retargeting/${a.kind}`;
  const [days, setDays] = useState(a.days);
  const [confirmed, setConfirmed] = useState(a.confirmed);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id, 'retargeting'] });
  const save = useMutation<{ error: string | null }, ApiError, boolean>({
    mutationFn: (enabled) => api.put(base, { enabled, days, confirmed }),
    onSuccess: (r, enabled) => (r.error ? toast.error(`Saved, but Meta was not updated: ${r.error}`) : toast.success(enabled ? 'Switched on.' : 'Switched off.')),
    onError: (e) => !fieldError(e, 'confirmed') && toast.error(e),
    onSettled: refresh,
  });
  const sync = useMutation({ mutationFn: () => api.post(`${base}/sync`), onSettled: refresh, onError: (e) => toast.error(e), meta: { done: 'Up to date.' } });
  const list = a.kind === 'no_show';
  if (a.blocked) {
    return (
      <Card className="space-y-2 p-4 sm:p-5">
        <h2 className="font-medium text-ink">{title}</h2>
        <Badge>Not for clinics</Badge>
        <p className="text-sm text-slate-600">{a.blocked}</p>
      </Card>
    );
  }
  const off = () => confirmThen(list ? 'Switch this off? Everybody is taken off the list at Meta.' : 'Switch this off? The audience is deleted at Meta, and ads that use it lose it.', () => save.mutate(false), 'Switch off');
  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium text-ink">{title}</h2>
          <p className="text-sm text-slate-500">{list ? 'A list of phone numbers in scrambled form, kept up to date every hour.' : 'Meta keeps this list itself. We send the form numbers and nobody’s details.'}</p>
        </div>
        <Toggle checked={a.enabled} label={title} disabled={save.isPending || (!connected && !a.enabled)} onChange={(on) => (on ? save.mutate(true) : off())} />
      </div>
      <Field label={list ? 'Missed in the last' : 'Opened in the last'} htmlFor={`days-${a.kind}`} hint={a.enabled ? 'Switch it off to change the days.' : undefined}>
        <Select id={`days-${a.kind}`} className="w-40" value={days} disabled={a.enabled} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n} days</option>)}
        </Select>
      </Field>
      {list ? (
        <>
          <label className="flex items-start gap-3 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={confirmed} disabled={a.enabled} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>These people agreed that we may use their phone number to show them ads on Facebook and Instagram, and I accept Meta’s terms for customer lists.</span>
          </label>
          {fieldError(save.error, 'confirmed') && <p className="text-xs text-red-600">{fieldError(save.error, 'confirmed')}</p>}
          <p className="text-sm text-slate-600">
            {a.enabled ? `${a.onList} on the list now. ` : ''}{a.ready ?? 0} may be on it. Left out: {a.left?.noConsent ?? 0} without consent, {a.left?.junk ?? 0} junk, {a.left?.done ?? 0} already came, joined or booked again.
          </p>
          <p className="text-sm text-slate-500">Whoever opts out, is deleted, is marked as junk or joins is taken off within about an hour.</p>
        </>
      ) : (
        <p className="text-sm text-slate-600">
          {a.made ? `Made from ${a.forms} ${a.forms === 1 ? 'form' : 'forms'}. ` : ''}People who sent the form are left out by Meta.{a.made && forms > a.forms ? ' You have new forms: switch it off and on again to include them.' : ''}
        </p>
      )}
      {a.error && <Alert>{a.error}</Alert>}
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
        {a.enabled && (
          <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending} disabled={!connected}>
            <RefreshCw className="size-4" /> Sync now
          </Button>
        )}
        {a.syncedAt && <span>Last synced {formatInZone(a.syncedAt, workspace.timezone)}</span>}
      </div>
      {a.enabled && <p className="text-xs text-slate-500">Meta may not show ads to a very small audience.</p>}
    </Card>
  );
}
