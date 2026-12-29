import { useQuery } from '@tanstack/react-query';
import { Target } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, Card, EmptyState, LinkButton, LoadError, PageHeader, Spinner } from '../../components/ui';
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
    <>
      <PageHeader title="Google Ads" description="Your Google campaigns, what they cost, and the leads from their forms." />
      {c?.status === 'error' && (
        <div className="mb-4">
          <Alert>Google refused the login. Connect again to continue.</Alert>
        </div>
      )}
      <Card>
        <EmptyState icon={<Target className="size-5" />} title={c && c.status !== 'error' ? 'Choose your Google Ads account' : 'Connect Google Ads'}>
          Your campaigns and leads show up here after that.
        </EmptyState>
        <div className="-mt-4 flex justify-center pb-8">
          <LinkButton variant="primary" to={`/w/${workspace.id}/ads-manager/google/setup`}>
            Open setup
          </LinkButton>
        </div>
      </Card>
    </>
  );
}
