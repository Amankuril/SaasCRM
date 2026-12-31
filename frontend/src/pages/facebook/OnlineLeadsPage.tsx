import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatInZone } from '../../lib/options';
import { JUNK, RangePicker, SOURCES, junkLabel, sourceLabel, stepLabel, useHubFilter, type Step } from './hubShared';
import { money } from './shared';

interface Lead {
  id: string;
  contactId: string | null;
  name: string | null;
  phone: string | null;
  source: string;
  campaign: string | null;
  ad: string | null;
  at: string;
  duplicate: boolean;
  junk: boolean;
  junkReason: string | null;
  step: Step;
  stage: string | null;
  owner: string | null;
  revenue: number;
}
const STEPS: Step[] = ['lead', 'connected', 'qualified', 'booked', 'won', 'paid'];

/** Every online lead of a time, with how far it came. */
export function OnlineLeadsPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const f = useHubFilter();
  const [marking, setMarking] = useState<Lead | null>(null);
  const page = Number(f.params.get('page') ?? 1);
  const step = (f.params.get('step') ?? 'lead') as Step;
  const only = f.params.get('junk') === 'true' ? 'junk' : f.params.get('duplicate') === 'true' ? 'duplicate' : '';
  const campaign = f.params.get('campaign');
  const query = `${f.query}&step=${step}${only ? `&${only}=true` : ''}${campaign ? `&campaign=${encodeURIComponent(campaign)}` : ''}`;
  const base = `/workspaces/${workspace.id}/ads-hub`;
  const valid = f.from <= f.to;
  const list = useQuery({ queryKey: ['ads-hub', workspace.id, 'leads', query, page], queryFn: () => api.get<{ total: number; leads: Lead[] }>(`${base}/leads?${query}&page=${page}`), enabled: valid, placeholderData: keepPreviousData });
  const csv = useMutation({ mutationFn: () => api.download(`${base}/leads.csv?${query}`, 'online-leads.csv'), onError: (e) => toast.error(e) });
  const undo = useMutation({ mutationFn: (id: string) => api.put(`${base}/leads/${id}/junk`, { junk: false }), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id] }), onError: (e) => toast.error(e), meta: { done: 'No longer junk.' } });
  const filter = (v: Record<string, string | null>) => f.set({ page: null, ...v });

  return (
    <>
      <Link to={`..?${f.query}`} relative="path" className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
        <ArrowLeft className="size-4" /> Back to the report
      </Link>
      <PageHeader
        title="Lead list"
        description="People who came from an ad or your website."
        actions={
          can('contacts:export') && (
            <Button variant="secondary" onClick={() => csv.mutate()} loading={csv.isPending} disabled={!list.data?.total}>
              <Download className="size-4" /> Export CSV
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <RangePicker from={f.from} to={f.to} onChange={(v) => filter(v)} />
        <Select aria-label="Source" className="w-auto" value={f.source} onChange={(e) => filter({ source: e.target.value })}>
          {SOURCES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
        <Select aria-label="How far they came" className="w-auto" value={step} onChange={(e) => filter({ step: e.target.value })}>
          {STEPS.map((s) => (
            <option key={s} value={s}>
              {s === 'lead' ? 'Every step' : `At least: ${stepLabel(s, workspace.panel)}`}
            </option>
          ))}
        </Select>
        <Select aria-label="Junk and repeats" className="w-auto" value={only} onChange={(e) => filter({ junk: e.target.value === 'junk' ? 'true' : null, duplicate: e.target.value === 'duplicate' ? 'true' : null })}>
          <option value="">All leads</option>
          <option value="junk">Junk only</option>
          <option value="duplicate">Came in twice</option>
        </Select>
        {campaign && (
          <Button variant="ghost" onClick={() => filter({ campaign: null })}>
            Show every campaign
          </Button>
        )}
      </div>
      {!valid ? (
        <Alert>The start date must be before the end date.</Alert>
      ) : (
        <Card className="overflow-hidden">
          {list.isPending ? (
            <SkeletonRows />
          ) : list.error ? (
            <LoadError error={list.error} onRetry={() => void list.refetch()} what="the leads" />
          ) : !list.data.leads.length ? (
            <EmptyState icon={<UsersRound className="size-6" strokeWidth={1.5} />} title="No leads here">
              Change the dates or the filter.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {list.data.leads.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex flex-wrap items-center gap-2">
                      {l.contactId ? (
                        <Link to={`/w/${workspace.id}/contacts/${l.contactId}`} className="font-medium text-ink hover:underline">
                          {l.name ?? l.phone ?? 'No name'}
                        </Link>
                      ) : (
                        <span className="font-medium text-ink">{l.name ?? 'No name'}</span>
                      )}
                      {l.junk && <Badge tone="red">Junk: {junkLabel(l.junkReason)}</Badge>}
                      {l.duplicate && <Badge>Came in before</Badge>}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">{[l.phone, formatInZone(l.at, workspace.timezone)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <p className="min-w-0 flex-1 basis-48 text-slate-600">
                    {sourceLabel(l.source)}
                    <span className="block truncate text-xs text-slate-500">{[l.campaign, l.ad].filter(Boolean).join(' · ') || 'No campaign'}</span>
                  </p>
                  <p className="basis-32 text-slate-600">
                    {stepLabel(l.step, workspace.panel) === 'Leads' ? 'New lead' : stepLabel(l.step, workspace.panel)}
                    <span className="block text-xs text-slate-500">{l.revenue ? money(l.revenue / 100, workspace.currency) : (l.stage ?? '')}</span>
                  </p>
                  <p className="basis-24 truncate text-slate-600">{l.owner ?? 'Nobody'}</p>
                  {can('contacts:manage') && l.contactId && (
                    <Button variant="ghost" onClick={() => (l.junk && l.junkReason ? undo.mutate(l.contactId!) : setMarking(l))}>
                      {l.junk && l.junkReason ? 'Not junk' : 'Mark as junk'}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {list.data && list.data.total > 50 && (
        <div className="mt-3 flex items-center justify-between text-sm text-slate-500">
          <span>{list.data.total} leads</span>
          <span className="flex gap-2">
            <Button variant="secondary" disabled={page <= 1} onClick={() => f.set({ page: String(page - 1) })}>Previous</Button>
            <Button variant="secondary" disabled={page * 50 >= list.data.total} onClick={() => f.set({ page: String(page + 1) })}>Next</Button>
          </span>
        </div>
      )}
      {marking && <JunkDialog lead={marking} onClose={() => setMarking(null)} />}
    </>
  );
}

function JunkDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api.put(`/workspaces/${workspace.id}/ads-hub/leads/${lead.contactId}/junk`, { junk: true, reason: reason || null, note }),
    onSuccess: () => (void queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id] }), onClose()),
    meta: { done: 'Marked as junk.' },
  });
  return (
    <Modal title={`Mark ${lead.name ?? 'this lead'} as junk`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">The reason stays here. Meta and Google get no positive step for this lead.</p>
        <Field label="Reason" htmlFor="junk-reason" error={fieldError(save.error, 'reason')}>
          <Select id="junk-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Choose a reason</option>
            {JUNK.map((j) => (
              <option key={j.value} value={j.value}>
                {j.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Note (optional)" htmlFor="junk-note">
          <Input id="junk-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {save.error && !fieldError(save.error, 'reason') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Mark as junk</Button>
        </div>
      </form>
    </Modal>
  );
}
