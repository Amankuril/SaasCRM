import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { StatusBadge } from '../../components/feedback';
import { Alert } from '../../components/ui';
import { api, type ConnectionPayload, type TemplateType } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { typeInfo } from './templateForm';

export function TemplatesHeader({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return (
    <div className="px-4 pt-3 sm:px-6">
      <PageHeader title={title} description={description} actions={actions} className="mb-1" />
    </div>
  );
}

/** The WhatsApp connection, which every template call to Meta needs. */
export function useConnection() {
  const { workspace } = useWorkspace();
  const query = useQuery({
    queryKey: ['whatsapp', workspace.id],
    queryFn: () => api.get<ConnectionPayload>(`/workspaces/${workspace.id}/whatsapp/connection`),
  });
  return { ...query, connected: query.data?.connection?.status === 'connected', loaded: !!query.data };
}

export function NotConnectedAlert() {
  const { workspace } = useWorkspace();
  const { data } = useConnection();
  const lost = data?.connection?.status === 'error';
  return (
    <Alert tone={lost ? 'error' : 'info'}>
      {lost ? 'WhatsApp is disconnected, so template statuses cannot refresh and new templates cannot be submitted.' : 'Connect a WhatsApp number to create and sync templates.'}{' '}
      <Link to={`/w/${workspace.id}/whatsapp`} className="font-medium underline">
        {lost ? 'Reconnect WhatsApp' : 'Go to WhatsApp setup'}
      </Link>
    </Alert>
  );
}

/** Every status Meta can return keeps its own name; only APPROVED is green. */
const STATUS_BADGE: Record<string, string> = {
  APPROVED: 'approved',
  PENDING: 'pending',
  IN_APPEAL: 'pending',
  REJECTED: 'rejected',
  PAUSED: 'paused',
  LIMIT_EXCEEDED: 'paused',
  LOCKED: 'paused',
  DISABLED: 'failed',
  PENDING_DELETION: 'failed',
  DELETED: 'failed',
};

export function StatusPill({ status }: { status: string }) {
  return <StatusBadge status={STATUS_BADGE[status] ?? 'draft'} label={humanize(status)} />;
}

export function TypePill({ type }: { type: TemplateType }) {
  return <span className="whitespace-nowrap text-slate-600">{type === 'CUSTOM' ? 'Custom' : typeInfo(type).label}</span>;
}

export const humanize = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ');
