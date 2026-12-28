import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, MessageCircle, Radio, RotateCw, Search, Send, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { relativeTime } from '../../components/crm';
import { Dialog } from '../../components/Dialog';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { api, type LeadDetail, type LeadRow } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { useWorkspace } from '../../layouts/workspaceContext';
import { LeadWaBadge, QualityBadge, TemplateParams, useLeadTemplates } from './leadShared';

const WA_FILTERS = [
  { value: 'all', label: 'Any follow-up' },
  { value: 'draft', label: 'Waiting for approval' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
];
const QUALITY_FILTERS = [
  { value: 'all', label: 'Any quality' },
  { value: 'high', label: 'High (70+)' },
  { value: 'medium', label: 'Medium (40-69)' },
  { value: 'low', label: 'Low (under 40)' },
  { value: 'spam', label: 'Spam' },
];

/** Ads Manager > Meta Ads > Leads: every Instant Form lead with its AI score and WhatsApp follow-up. */
export function LeadsPage() {
  const { workspace } = useWorkspace();
  const [search, setSearch] = useSearchParams();
  const [q, setQ] = useState(search.get('q') ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const form = search.get('form') ?? '';
  const wa = search.get('wa') ?? 'all';
  const quality = search.get('quality') ?? 'all';
  const page = Number(search.get('page') ?? 1);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(search);
    if (v && v !== 'all') next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setSearch(next, { replace: true });
  };
  const params = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(form ? { form } : {}), wa, quality, page: String(page) });
  const list = useQuery({
    queryKey: ['fb-leads', workspace.id, params.toString()],
    queryFn: () => api.get<{ rows: LeadRow[]; forms: { id: string; name: string }[]; total: number; page: number; pages: number }>(`/workspaces/${workspace.id}/facebook-ads/leads?${params}`),
    placeholderData: keepPreviousData,
    // Leads still being processed update by themselves.
    refetchInterval: (query) => (query.state.data?.rows.some((r) => r.status === 'received' || r.status === 'processing') ? 3000 : false),
  });

  return (
    <>
      <Link to=".." relative="path" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
        <ArrowLeft className="size-4" /> Back to overview
      </Link>
      <PageHeader
        title="Leads"
        description={list.data ? `${list.data.total.toLocaleString('en-IN')} Instant Form lead${list.data.total === 1 ? '' : 's'}, cleaned up and scored by AI` : 'Instant Form leads, cleaned up and scored by AI'}
        actions={
          <Link to="../../lead-forms" relative="path" className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-300 bg-surface px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <Settings2 className="size-4" /> Lead form settings
          </Link>
        }
      />

      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" />
          <Input
            aria-label="Search leads"
            placeholder="Search name, phone, email or ad"
            className="pl-9"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && set('q', q.trim())}
          />
        </div>
        <Select aria-label="Form" className="w-auto" value={form} onChange={(e) => set('form', e.target.value)}>
          <option value="">All forms</option>
          {(list.data?.forms ?? []).map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Follow-up" className="w-auto" value={wa} onChange={(e) => set('wa', e.target.value)}>
          {WA_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Quality" className="w-auto" value={quality} onChange={(e) => set('quality', e.target.value)}>
          {QUALITY_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
      </div>

      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.rows.length === 0 ? (
        <Card>
          <EmptyState icon={<Radio className="size-6" strokeWidth={1.5} />} title={params.has('q') || form || wa !== 'all' || quality !== 'all' ? 'No leads match' : 'No leads yet'}>
            {params.has('q') || form || wa !== 'all' || quality !== 'all' ? (
              'Try other filters.'
            ) : (
              <>
                Subscribe your Facebook Page in{' '}
                <Link to="../../lead-forms" relative="path" className="font-medium text-brand-700 hover:underline">
                  Lead form settings
                </Link>{' '}
                and send a test lead to see the AI follow-up.
              </>
            )}
          </EmptyState>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500">
                <tr>
                  {['Name', 'Phone', 'Form', 'Ad', 'Quality', 'WhatsApp', 'Created'].map((h) => (
                    <th key={h} className="px-4 py-2.5 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.rows.map((r) => (
                  <tr key={r.id} className="cursor-pointer hover:bg-slate-50/70" onClick={() => setOpen(r.id)}>
                    <td className="px-4 py-2.5">
                      <button type="button" className="text-left font-medium text-ink hover:underline" onClick={() => setOpen(r.id)}>
                        {r.name ?? <span className="text-slate-400">No name</span>}
                      </button>
                      <span className="flex gap-1.5 text-xs text-slate-500">
                        {r.language && <span>{r.language}</span>}
                        {r.isTest && <Badge tone="blue">Test</Badge>}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-slate-700">{r.phone ?? <span className="text-slate-400">Invalid</span>}</td>
                    <td className="max-w-44 truncate px-4 py-2.5 text-slate-700">{r.form?.name ?? '—'}</td>
                    <td className="max-w-44 truncate px-4 py-2.5 text-slate-700">{r.ad ?? <span className="text-slate-400">Organic</span>}</td>
                    <td className="px-4 py-2.5">
                      <QualityBadge score={r.qualityScore} spam={r.spam} />
                    </td>
                    <td className="px-4 py-2.5">
                      <LeadWaBadge lead={r} />
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-500" title={formatDate(r.createdAt, true)}>
                      {relativeTime(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.data.pages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-2.5 text-sm text-slate-600">
              <span>
                Page {list.data.page} of {list.data.pages}
              </span>
              <span className="flex gap-2">
                <Button variant="secondary" disabled={page <= 1} onClick={() => set('page', String(page - 1))}>
                  Previous
                </Button>
                <Button variant="secondary" disabled={page >= list.data.pages} onClick={() => set('page', String(page + 1))}>
                  Next
                </Button>
              </span>
            </div>
          )}
        </Card>
      )}
      {open && <LeadDialog leadId={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One lead: answers, AI summary and the "Send WhatsApp" action. Also opened from the Team Inbox. */
export function LeadDialog({ leadId, onClose }: { leadId: string; onClose: () => void }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/facebook-ads`;
  const lead = useQuery({ queryKey: ['fb-lead', workspace.id, leadId], queryFn: () => api.get<{ lead: LeadDetail }>(`${base}/leads/${leadId}`) });
  const retry = useMutation({
    mutationFn: () => api.post(`${base}/leads/${leadId}/retry`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fb-leads', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['fb-lead', workspace.id, leadId] });
      toast.success('Trying again.');
    },
    onError: (err) => toast.error(err),
  });
  const l = lead.data?.lead;
  return (
    <Dialog icon={<Radio className="size-5" strokeWidth={1.5} />} title={l?.name ?? 'Lead'} subtitle={l ? `${l.form?.name ?? 'Instant Form'} · ${formatDate(l.createdAt, true)}` : 'Loading…'} width="max-w-2xl" onClose={onClose}>
      {lead.isPending ? (
        <Spinner />
      ) : lead.error ? (
        <Alert>{errorMessage(lead.error)}</Alert>
      ) : (
        <div className="space-y-5">
          {l!.status === 'failed' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              <span>{l!.error ?? 'This lead could not be processed.'}</span>
              {can('ads:manage') && (
                <Button variant="secondary" onClick={() => retry.mutate()} loading={retry.isPending}>
                  <RotateCw className="size-4" /> Try again
                </Button>
              )}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Quality">
              <QualityBadge score={l!.qualityScore} spam={l!.spam} />
            </Stat>
            <Stat label="Language">{l!.language ?? '—'}</Stat>
            <Stat label="WhatsApp">
              <LeadWaBadge lead={l!} />
            </Stat>
            <Stat label="Phone">{l!.phone ?? <span className="text-red-600">Not valid</span>}</Stat>
          </div>
          {l!.aiStatus === 'no_credits' && <Alert tone="info">No AI credits were left when this lead arrived, so it was saved without the AI clean-up, score and draft.</Alert>}
          {l!.aiStatus === 'failed' && <Alert tone="info">The AI step failed for this lead, so only the basic clean-up was done.</Alert>}
          {(l!.qualityReason || l!.spamReason) && <p className="text-sm text-slate-600">{l!.spamReason ?? l!.qualityReason}</p>}

          <div>
            <h3 className="mb-2 text-sm font-medium text-ink">Form answers</h3>
            <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
              {l!.fields.length === 0 ? (
                <p className="px-3 py-2 text-slate-500">Not read from Facebook yet.</p>
              ) : (
                l!.fields.map((f, i) => (
                  <div key={i} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 px-3 py-2">
                    <dt className="truncate text-slate-500">{f.name.replace(/_/g, ' ')}</dt>
                    <dd className="break-words text-slate-800">{f.value}</dd>
                  </div>
                ))
              )}
            </dl>
            <p className="mt-1.5 text-xs text-slate-500">
              {l!.ad ? `Ad “${l!.ad}”` : 'Organic'}
              {l!.campaign ? ` · campaign “${l!.campaign}”` : ''}
              {l!.conversationId && (
                <>
                  {' · '}
                  <Link to={`/w/${workspace.id}/inbox?c=${l!.conversationId}`} className="text-brand-700 hover:underline">
                    Open chat
                  </Link>
                </>
              )}
            </p>
          </div>

          {l!.waStatus === 'queued' && l!.messageStatus !== 'failed' ? (
            <Alert tone="success">The WhatsApp follow-up was sent. Replies show in the Team Inbox.</Alert>
          ) : l!.contactId && l!.status === 'done' && can('messages:send') ? (
            <SendLead lead={l!} />
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2">
      <p className="text-xs text-slate-500">{label}</p>
      <div className="mt-0.5 text-sm text-slate-800">{children}</div>
    </div>
  );
}

/**
 * Approve the follow-up: free text (the AI draft, editable) only inside the
 * 24-hour window; otherwise an approved template, as WhatsApp requires.
 */
function SendLead({ lead }: { lead: LeadDetail }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const templates = useLeadTemplates();
  const [text, setText] = useState(lead.aiDraft ?? '');
  const [templateId, setTemplateId] = useState<string | null>(lead.formSettings?.templateId ?? null);
  const [params, setParams] = useState<string[]>(lead.formSettings?.bodyParams ?? []);
  const send = useMutation({
    mutationFn: () => api.post(`/workspaces/${workspace.id}/facebook-ads/leads/${lead.id}/send`, lead.canSendText ? { text } : { templateId, bodyParams: params }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fb-leads', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['fb-lead', workspace.id] });
      toast.success('WhatsApp message sent.');
    },
  });
  const spam = !!lead.spam;
  return (
    <div className={cn('rounded-xl border p-4', spam ? 'border-amber-200 bg-amber-50/50' : 'border-brand-200 bg-brand-50/40')}>
      <h3 className="mb-1 flex items-center gap-2 text-sm font-medium text-ink">
        <MessageCircle className="size-4 text-brand-600" /> Send WhatsApp
      </h3>
      {spam && <p className="mb-2 text-xs text-amber-800">The AI marked this lead as spam. Check it before you send.</p>}
      {lead.canSendText ? (
        <Field label="Message" htmlFor="lead-text" hint="This lead has messaged you in the last 24 hours, so you can send the AI draft as it is or edit it." error={fieldError(send.error, 'text')}>
          <textarea id="lead-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none" />
        </Field>
      ) : (
        <>
          {lead.aiDraft && (
            <div className="mb-3">
              <p className="text-xs font-medium text-slate-500">AI draft, in the lead's language</p>
              <p className="mt-1 rounded-lg bg-surface px-3 py-2 text-sm whitespace-pre-wrap text-slate-700 ring-1 ring-slate-200">{lead.aiDraft}</p>
              <p className="mt-1 text-xs text-slate-500">This lead hasn't messaged you yet, so WhatsApp only allows an approved template first. Use the draft once they reply.</p>
            </div>
          )}
          {templates.isPending ? <Spinner /> : templates.error ? <Alert>{errorMessage(templates.error)}</Alert> : <TemplateParams idPrefix="lead-send" templates={templates.data.templates} templateId={templateId} params={params} onChange={(t, p) => { setTemplateId(t); setParams(p); }} error={fieldError(send.error, 'templateId')} />}
        </>
      )}
      {send.error != null && !fieldError(send.error, 'templateId') && !fieldError(send.error, 'text') && (
        <div className="mt-3">
          <Alert>{errorMessage(send.error)}</Alert>
        </div>
      )}
      <div className="mt-3 flex justify-end">
        <Button onClick={() => send.mutate()} loading={send.isPending} disabled={lead.canSendText ? !text.trim() : !templateId}>
          <Send className="size-4" /> Send WhatsApp
        </Button>
      </div>
    </div>
  );
}
