import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, LoadError, PageHeader, Spinner, Toggle } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { AllowButton, socialBase, useSocialSetup } from './shared';

/** Social > Setup: which Pages take part, and what Facebook allows. */
export function SocialSetupPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('ads:manage');
  const setup = useSocialSetup();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['social', workspace.id] });
  const reload = useMutation({ mutationFn: () => api.post(`${socialBase(workspace.id)}/pages/refresh`), onSuccess: refresh, onError: (e) => toast.error(e), meta: { done: 'Pages are up to date.' } });
  const flip = useMutation({ mutationFn: (v: { id: string; active: boolean }) => api.put(`${socialBase(workspace.id)}/pages/${v.id}`, { active: v.active }), onSuccess: refresh, onError: (e) => toast.error(e), meta: { done: 'Page saved.' } });
  if (setup.isPending) return <Spinner />;
  if (setup.error) return <LoadError error={setup.error} onRetry={() => void setup.refetch()} />;
  const s = setup.data;
  const missing = s.features?.some((f) => f.missing.length);
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Set up Facebook and Instagram" description="Choose the Pages, and allow what you want to use." />
      {!manage && <Alert tone="info">Only an owner or admin can change this.</Alert>}
      {!s.connected && (
        <Alert tone="info">
          <p>{s.status === 'error' ? 'The Facebook login stopped working. Log in again.' : 'Log in with Facebook and choose the ad account first.'}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {manage && <AllowButton label="Continue with Facebook" />}
            <Link to={`/w/${workspace.id}/ads-manager/setup`} className="font-medium underline">
              Open Meta setup
            </Link>
          </div>
        </Alert>
      )}
      {s.error && <Alert>{s.error}</Alert>}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="font-medium text-ink">Pages</h2>
            <p className="text-sm text-slate-500">Comments and messages of a Page arrive only while it is on.</p>
          </div>
          {manage && s.connected && (
            <Button variant="secondary" onClick={() => reload.mutate()} loading={reload.isPending}>
              <RefreshCw className="size-4" /> Refresh
            </Button>
          )}
        </div>
        {!s.pages.length ? (
          <EmptyState title="No Pages yet">{s.connected ? 'Press Refresh to read them from Facebook.' : 'They appear after the Facebook login.'}</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {s.pages.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{p.name}</p>
                  <p className="text-xs text-slate-500">{p.instagram ? `Instagram: ${p.instagram.username ? `@${p.instagram.username}` : p.instagram.id}` : 'No Instagram business account linked'}</p>
                </div>
                <Toggle checked={p.active} label={`Receive comments and messages of ${p.name}`} disabled={!manage || flip.isPending || (!s.connected && !p.active)} onChange={(active) => flip.mutate({ id: p.id, active })} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {s.features && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <h2 className="font-medium text-ink">What Facebook allows</h2>
            {manage && missing && <AllowButton />}
          </div>
          <ul className="divide-y divide-slate-100">
            {s.features.map((f) => (
              <li key={f.key} className="px-4 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{f.label}</span>
                  <Badge tone={f.missing.length ? 'amber' : 'green'}>{f.missing.length ? 'Permission missing' : 'Allowed'}</Badge>
                </p>
                {f.missing.length > 0 && <p className="mt-1 break-words text-slate-600">Missing: {f.missing.join(', ')}</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="space-y-2 p-4 text-sm text-slate-600">
        <h2 className="font-medium text-ink">If a permission stays missing</h2>
        <p>Meta must approve the app for each permission in App Review before people outside the app’s own team can allow it. Until then these features work only for people with a role in the app.</p>
        {s.businessLogin && <p>This installation uses a Facebook Login for Business configuration. The permission must also be added there.</p>}
        <p>
          Webhook address for Page and Instagram events: <span className="font-mono text-xs break-all text-slate-800">{s.webhookUrl}</span>
        </p>
      </Card>
    </div>
  );
}
