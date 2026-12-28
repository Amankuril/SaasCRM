import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Radio, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Button, Card, EmptyState, LoadError, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { useWorkspace } from '../../layouts/workspaceContext';
import { WhenConnected, googleBase } from './shared';

interface GoogleLead {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  campaign: string | null;
  submittedAt: string;
  contactId: string | null;
  fields: { name: string; value: string }[];
}
const KNOWN = new Set(['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'EMAIL', 'WORK_EMAIL', 'PHONE_NUMBER', 'WORK_PHONE']);
const label = (n: string) => (/^[A-Z_]+$/.test(n) ? n.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : n);

export function GoogleLeadsPage() {
  return (
    <WhenConnected>
      <Leads />
    </WhenConnected>
  );
}

function Leads() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const leads = useQuery({ queryKey: ['google-leads', workspace.id, page], queryFn: () => api.get<{ total: number; leads: GoogleLead[] }>(`${googleBase(workspace.id)}/leads?page=${page}`), placeholderData: keepPreviousData });
  const sync = useMutation({
    mutationFn: () => api.post<{ added: number }>(`${googleBase(workspace.id)}/leads/sync`),
    onSuccess: (r) => {
      for (const key of ['google-leads', 'google-campaigns', 'google-ads']) void queryClient.invalidateQueries({ queryKey: [key, workspace.id] });
      toast.success(r.added ? `${r.added} new ${r.added === 1 ? 'lead' : 'leads'}.` : 'No new leads.');
    },
    onError: (e) => toast.error(e),
  });
  const pages = Math.max(1, Math.ceil((leads.data?.total ?? 0) / 50));
  return (
    <>
      <PageHeader
        title="Google leads"
        description="People who filled in a lead form on your Google ads. They are added to Contacts by themselves."
        actions={
          can('ads:manage') && (
            <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending}>
              <RefreshCw className="size-4" /> Check now
            </Button>
          )
        }
      />
      {leads.isPending ? (
        <Spinner />
      ) : leads.error ? (
        <LoadError error={leads.error} onRetry={() => void leads.refetch()} what="leads" />
      ) : (
        <Card className="overflow-hidden">
          {!leads.data.leads.length ? (
            <EmptyState icon={<Radio className="size-6" strokeWidth={1.5} />} title="No leads yet">
              Add a lead form to a campaign in Google Ads. New leads arrive here within 10 minutes.
            </EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-slate-50 text-left text-xs text-slate-500">
                  <tr>
                    {['Name', 'Phone and email', 'Answers', 'Campaign', 'When'].map((h) => (
                      <th key={h} className="px-4 py-2.5 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.data.leads.map((l) => {
                    const more = l.fields.filter((f) => !KNOWN.has(f.name) && f.value);
                    return (
                      <tr key={l.id} className="align-top">
                        <td className="px-4 py-2.5 font-medium text-slate-800">
                          {l.contactId ? (
                            <Link to={`/w/${workspace.id}/contacts/${l.contactId}`} className="text-brand-700 hover:underline">
                              {l.name ?? 'No name'}
                            </Link>
                          ) : (
                            (l.name ?? 'No name')
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">
                          {l.phone ?? <span className="text-amber-700">No usable number</span>}
                          {l.email && <span className="block text-xs text-slate-500">{l.email}</span>}
                        </td>
                        <td className="max-w-72 px-4 py-2.5 text-slate-600">{more.length ? more.map((f) => <span key={f.name} className="block break-words">{label(f.name)}: {f.value}</span>) : '—'}</td>
                        <td className="px-4 py-2.5 text-slate-600">{l.campaign ?? '—'}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">{formatDate(l.submittedAt, true)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-2 text-sm text-slate-500">
              Page {page} of {pages}
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
