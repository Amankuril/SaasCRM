import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { relativeTime } from '../../components/crm';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { Alert, Button, Card, LoadError, PageHeader, Select, Spinner, errorMessage } from '../../components/ui';
import { api } from '../../lib/api';
import { brandName } from '../../lib/branding';
import { useWorkspace } from '../../layouts/workspaceContext';
import { takeReturn } from '../facebook/hubShared';
import { SetupProgress, SetupStep } from '../facebook/SetupPage';
import { googleBase, useGoogleAds } from './shared';

export function GoogleSetupPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [disconnecting, setDisconnecting] = useState(false);
  const manage = can('ads:manage');
  const base = googleBase(workspace.id);
  const home = useGoogleAds();
  const c = home.data?.connection;
  const refresh = () => {
    for (const key of ['google-ads', 'google-campaigns', 'google-leads', 'google-accounts']) void queryClient.invalidateQueries({ queryKey: [key, workspace.id] });
  };

  useEffect(() => {
    const g = params.get('google');
    const back = takeReturn();
    if (!g) return;
    if (g === 'cancelled') toast.error('Google login was cancelled.');
    if (g === 'expired') toast.error('That login link expired. Try again.');
    if (g === 'error') toast.error(params.get('message') ?? 'Google login failed.');
    setParams({}, { replace: true });
    refresh();
    // The login started on another page, such as Lead sync.
    if (back) void navigate(back, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = useMutation({ mutationFn: () => api.post<{ url: string }>(`${base}/connect`), onSuccess: (r) => window.location.assign(r.url), onError: (e) => toast.error(e) });
  const accounts = useQuery({ queryKey: ['google-accounts', workspace.id], queryFn: () => api.get<{ accounts: { id: string; name: string; currency: string }[] }>(`${base}/accounts`), enabled: manage && !!c && c.status !== 'error', staleTime: 5 * 60_000 });
  const choose = useMutation({ mutationFn: (customerId: string) => api.put(`${base}/account`, { customerId }), onSuccess: () => (refresh(), toast.success('Google Ads account saved.')), onError: (e) => toast.error(e) });
  const disconnect = useMutation({ mutationFn: () => api.delete(`${base}/connection`), onSuccess: () => (setDisconnecting(false), refresh(), toast.success('Google Ads disconnected.')), onError: (e) => toast.error(e) });

  if (home.isPending) return <Spinner />;
  if (home.error) return <LoadError error={home.error} onRetry={() => void home.refetch()} />;
  const loggedIn = !!c && c.status !== 'error';
  const ready = loggedIn && c.status === 'connected';
  return (
    <div className="max-w-2xl">
      <PageHeader title="Set up Google Ads" description="See your Google campaigns, their cost, and the leads from their forms." />
      <SetupProgress done={[loggedIn, ready].filter(Boolean).length} total={2} />
      {!home.data.configured && <div className="mb-4"><Alert tone="info">Google Ads is not switched on for {brandName()} yet. Ask support to enable it.</Alert></div>}
      {c?.lastError && <div className="mb-4"><Alert>{c.lastError}</Alert></div>}
      <Card>
        <ol className="divide-y divide-slate-100">
          <SetupStep n={1} done={loggedIn} title="Continue with Google" text={loggedIn ? `Connected as ${c.email}.` : 'Use the Google login that can open your Google Ads account, and tick the Google Ads permission.'}>
            {manage && !loggedIn && (
              <Button onClick={() => connect.mutate()} loading={connect.isPending} disabled={!home.data.configured}>
                {c ? 'Connect again' : 'Continue with Google'}
              </Button>
            )}
            {manage && c && (
              <Button variant="ghost" onClick={() => setDisconnecting(true)}>
                Disconnect
              </Button>
            )}
          </SetupStep>
          <SetupStep n={2} done={ready} title="Choose the ad account" text={ready ? `${c.customerName} (${c.currency})` : 'Ads are paid from this account, directly to Google.'}>
            {manage && loggedIn && (accounts.isPending ? <Spinner /> : accounts.error ? <Alert>{errorMessage(accounts.error)}</Alert> : !accounts.data.accounts.length ? <p className="text-sm text-slate-600">This login has no Google Ads account. Create one at ads.google.com, then connect again.</p> : (
              <Select aria-label="Google Ads account" className="w-full sm:w-80" value={choose.isPending ? choose.variables : (c.customerId ?? '')} disabled={choose.isPending} onChange={(e) => e.target.value && choose.mutate(e.target.value)}>
                <option value="">Choose an account…</option>
                {accounts.data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </Select>
            ))}
          </SetupStep>
        </ol>
      </Card>
      {ready && (
        <p className="mt-4 text-sm text-slate-600">
          New form leads are read every 10 minutes and added to Contacts with the tag google-lead{c.leadsReadAt ? `. Last read ${relativeTime(c.leadsReadAt)}` : ''}.{' '}
          <Link to=".." relative="path" className="font-medium text-brand-700 hover:underline">
            See campaigns
          </Link>
        </p>
      )}
      {disconnecting && (
        <ConfirmDialog title="Disconnect Google Ads?" confirmLabel="Disconnect" loading={disconnect.isPending} onConfirm={() => disconnect.mutate()} onClose={() => setDisconnecting(false)}>
          Your ads keep running on Google. New leads stop arriving here; contacts you already have stay.
        </ConfirmDialog>
      )}
    </div>
  );
}
