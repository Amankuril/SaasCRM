import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Alert, LoadError, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';

export interface GoogleAdsHome {
  configured: boolean;
  connection: { status: 'pending' | 'connected' | 'error'; email: string | null; customerId: string | null; customerName: string | null; currency: string; timezone: string | null; lastError: string | null; leadsReadAt: string | null } | null;
}
// Not "google-ads" in the address: ad blockers stop requests that look like Google's ad scripts.
export const googleBase = (workspaceId: string) => `/workspaces/${workspaceId}/google-campaigns`;

export function useGoogleAds() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['google-ads', workspace.id], queryFn: () => api.get<GoogleAdsHome>(googleBase(workspace.id)) });
}

/** Shows its children once an account is connected, and the way to Setup before that. */
export function WhenConnected({ children }: { children: ReactNode }) {
  const { workspace } = useWorkspace();
  const home = useGoogleAds();
  if (home.isPending) return <Spinner />;
  if (home.error) return <LoadError error={home.error} onRetry={() => void home.refetch()} />;
  const c = home.data.connection;
  if (c?.status === 'connected') return children;
  return (
    <Alert tone={c?.status === 'error' ? 'error' : 'info'}>
      {c?.status === 'error' ? 'Google refused the login. Connect again to continue.' : c ? 'Choose your Google Ads account to see your campaigns and leads.' : 'Connect Google Ads to see your campaigns and leads here.'}{' '}
      <Link to={`/w/${workspace.id}/ads-manager/google/setup`} className="font-medium underline">
        Open Setup
      </Link>
    </Alert>
  );
}
