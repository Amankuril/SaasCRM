import { useQuery } from '@tanstack/react-query';
import { Radio } from 'lucide-react';
import { useState } from 'react';
import { api, type LeadDetail } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { LeadDialog } from '../facebook/LeadsPage';
import { LeadWaBadge } from '../facebook/leadShared';

/**
 * Above a chat that came from a Facebook Instant Form: the lead's score and,
 * for drafts, a button to review and send the AI follow-up.
 */
export function LeadStrip({ contactId }: { contactId: string }) {
  const { workspace, can } = useWorkspace();
  const [open, setOpen] = useState(false);
  const lead = useQuery({
    queryKey: ['fb-lead-by-contact', workspace.id, contactId],
    queryFn: () => api.get<{ lead: LeadDetail | null }>(`/workspaces/${workspace.id}/facebook-ads/leads/by-contact/${contactId}`),
    enabled: can('messages:send'),
    staleTime: 30_000,
  });
  const l = lead.data?.lead;
  if (!l) return null;
  const pending = l.waStatus === 'draft' || l.waStatus === 'no_template';
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-sky-50/60 px-4 py-2 text-xs text-slate-700">
        <Radio className="size-3.5 text-sky-700" />
        <span className="min-w-0 flex-1 truncate">
          Facebook lead from <strong className="font-medium">{l.form?.name ?? 'an Instant Form'}</strong>
          {l.qualityScore !== null && ` · quality ${l.qualityScore}/100`}
          {l.language && ` · ${l.language}`}
        </span>
        <LeadWaBadge lead={l} />
        <button type="button" onClick={() => setOpen(true)} className="rounded-md bg-surface px-2 py-1 font-medium text-sky-800 ring-1 ring-sky-200 hover:bg-sky-50">
          {pending ? 'Review & send' : 'View lead'}
        </button>
      </div>
      {open && (
        <LeadDialog
          leadId={l.id}
          onClose={() => {
            setOpen(false);
            void lead.refetch();
          }}
        />
      )}
    </>
  );
}
