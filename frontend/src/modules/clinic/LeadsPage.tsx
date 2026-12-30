import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { BellRing, CalendarPlus, LayoutGrid, List, Plus, Search, UserRoundPlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthContext';
import { whenIn } from '../../components/booking';
import { Modal, STAGE_TONE, StageBadge } from '../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Toggle, cn, fieldError, segment } from '../../components/ui';
import { canChat } from '../../config/panels';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type PipelineStage } from '../../lib/api';
import { useMembers, useStages } from '../../lib/hooks';
import { zonedLocalToIso } from '../../lib/options';
import { formatPhone } from '../../lib/phone';
import { BookDialog, PatientForm } from './dialogs';
import { firstError, useClinic, type PatientRef } from './shared';

interface Lead {
  id: string;
  name: string;
  phone: string;
  stage: string;
  source: string;
  campaign: string | null;
  owner: { id: string; name: string } | null;
  next: { id: string; dueAt: string; note: string } | null;
  lostReason: string;
  patients: PatientRef[];
  appointmentAt: string | null;
  createdAt: string;
}
interface Filters {
  q: string;
  ads: boolean;
  owner: string;
}
type Action = { kind: 'book' | 'patient' | 'next' | 'lost'; lead: Lead } | null;
const LOST_REASONS = ['Too expensive', 'Too far', 'Chose another clinic', 'No answer', 'Not needed any more'];

function useLeads(stage: string | null, f: Filters) {
  const { base, key } = useClinic();
  const params = { ...(stage ? { stage } : {}), ...(f.q ? { q: f.q } : {}), ...(f.ads ? { ads: 'true' } : {}), ...(f.owner ? { owner: f.owner } : {}) };
  return useInfiniteQuery({
    queryKey: key('leads', params),
    queryFn: ({ pageParam }) => api.get<{ leads: Lead[]; total: number; pages: number }>(`${base}/leads?${new URLSearchParams({ ...params, page: String(pageParam) })}`),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (all.length < last.pages ? all.length + 1 : undefined),
  });
}

export function LeadsPage() {
  const { workspace, base, manage, refresh } = useClinic();
  const { can } = useWorkspace();
  const stages = useStages(workspace.id);
  const members = useMembers(workspace.id, can('members:read'));
  const [f, setF] = useState<Filters>({ q: '', ads: false, owner: '' });
  const [view, setView] = useState<'board' | 'list'>('board');
  const [action, setAction] = useState<Action>(null);
  const [adding, setAdding] = useState(false);
  const change = useMutation({ mutationFn: ({ id, ...body }: { id: string; stage?: string; ownerId?: string | null }) => api.patch(`${base}/leads/${id}`, body), onSettled: refresh });
  const move = (lead: Lead, stage: string) => (stage === 'lost' ? setAction({ kind: 'lost', lead }) : change.mutate({ id: lead.id, stage }));
  const team = (members.data ?? []).filter((m) => canChat(m.role)).map((m) => ({ id: m.userId, name: m.name }));
  const card = (lead: Lead) => <LeadCard key={lead.id} lead={lead} stages={stages.data ?? []} team={team} editable={manage} onMove={move} onOwner={(ownerId) => change.mutate({ id: lead.id, ownerId })} onAction={(kind) => setAction({ kind, lead })} showStage={view === 'list'} />;
  const close = () => setAction(null);
  return (
    <>
      <PageHeader
        title="Leads"
        actions={
          manage && (
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" /> Add lead
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
          <Input type="search" className="w-full pl-9" aria-label="Search leads" placeholder="Name or phone" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        </div>
        <Select className="w-44" aria-label="Owner" value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
          <option value="">Any owner</option>
          <option value="me">Mine</option>
          <option value="none">No owner</option>
          {team.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
        <span className="flex items-center gap-2 text-sm text-slate-600">
          From ads <Toggle label="Only leads from ads" checked={f.ads} onChange={(ads) => setF({ ...f, ads })} />
        </span>
        <div className="ml-auto inline-flex rounded-xl bg-slate-200/60 p-1" role="group" aria-label="View">
          {([['board', LayoutGrid, 'Board'], ['list', List, 'List']] as const).map(([v, Icon, label]) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn('flex items-center gap-1.5 px-3 py-1.5 text-sm', segment(view === v))}>
              <Icon className="size-4" aria-hidden /> {label}
            </button>
          ))}
        </div>
      </div>
      {change.error && (
        <div className="mb-4">
          <Alert>{firstError(change.error)}</Alert>
        </div>
      )}
      {stages.isPending ? (
        <Spinner />
      ) : stages.error ? (
        <LoadError error={stages.error} what="the pipeline" onRetry={() => void stages.refetch()} />
      ) : view === 'board' ? (
        <div className="-mx-1 flex snap-x items-start gap-4 overflow-x-auto px-1 pb-4">
          {stages.data.map((s) => (
            <Column key={s.key} stage={s} filters={f} card={card} />
          ))}
        </div>
      ) : (
        <LeadList filters={f} card={card} />
      )}
      {action?.kind === 'book' && <BookDialog who={action.lead.patients.length === 1 ? { name: action.lead.patients[0]!.name, patientId: action.lead.patients[0]!.id } : { name: action.lead.name, contactId: action.lead.id }} onClose={close} />}
      {action?.kind === 'patient' && <PatientForm contact={action.lead} onClose={close} onSaved={close} />}
      {action?.kind === 'next' && <NextDialog lead={action.lead} onClose={close} />}
      {action?.kind === 'lost' && <LostDialog lead={action.lead} onClose={close} />}
      {adding && <AddLead onClose={() => setAdding(false)} />}
    </>
  );
}

function Column({ stage, filters, card }: { stage: PipelineStage; filters: Filters; card: (l: Lead) => ReactNode }) {
  const q = useLeads(stage.key, filters);
  const leads = q.data?.pages.flatMap((p) => p.leads) ?? [];
  const tone = STAGE_TONE[stage.color] ?? STAGE_TONE.gray;
  return (
    <section className="w-[17.5rem] shrink-0 snap-start rounded-2xl border border-slate-200 bg-slate-50" aria-label={stage.name}>
      <header className={cn('flex items-center gap-2 rounded-t-2xl px-3 py-2.5', tone.soft)}>
        <span className={cn('size-2 rounded-full', tone.dot)} aria-hidden />
        <h2 className="flex-1 truncate text-sm font-semibold">{stage.name}</h2>
        <span className="text-xs font-semibold tabular-nums">{q.data?.pages[0]?.total ?? ''}</span>
      </header>
      <div className="space-y-2 p-2">
        {q.isPending ? <Spinner label="" /> : q.error ? <LoadError error={q.error} what="leads" onRetry={() => void q.refetch()} /> : leads.length ? leads.map(card) : <p className="py-8 text-center text-sm text-slate-500">No leads here</p>}
        {q.hasNextPage && (
          <Button variant="ghost" className="w-full" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            Show more
          </Button>
        )}
      </div>
    </section>
  );
}

function LeadList({ filters, card }: { filters: Filters; card: (l: Lead) => ReactNode }) {
  const q = useLeads(null, filters);
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="leads" onRetry={() => void q.refetch()} />;
  const leads = q.data.pages.flatMap((p) => p.leads);
  if (!leads.length)
    return (
      <Card>
        <EmptyState icon={<UserRoundPlus className="size-5" />} title="No leads found">
          People who write on WhatsApp, answer an ad or book online show up here.
        </EmptyState>
      </Card>
    );
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{leads.map(card)}</div>
      {q.hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            Show more
          </Button>
        </div>
      )}
    </>
  );
}

function LeadCard({ lead: l, stages, team, editable, onMove, onOwner, onAction, showStage }: { lead: Lead; stages: PipelineStage[]; team: { id: string; name: string }[]; editable: boolean; onMove: (l: Lead, stage: string) => void; onOwner: (id: string | null) => void; onAction: (kind: 'book' | 'patient' | 'next') => void; showStage: boolean }) {
  const { home, tz } = useClinic();
  const { user } = useAuth();
  const late = !!l.next && new Date(l.next.dueAt).getTime() < Date.now();
  // The front desk cannot see the member list: they can take a lead or let it go.
  const people = team.length ? team : user ? [{ id: user.id, name: 'Me' }] : [];
  const owners = l.owner && !people.some((p) => p.id === l.owner!.id) ? [...people, l.owner] : people;
  return (
    <article className="rounded-xl border border-slate-200 bg-surface p-3 shadow-card">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`${home}/contacts/${l.id}`} className="block truncate text-sm font-medium text-ink hover:underline">
            {l.name}
          </Link>
          <p className="text-xs text-slate-500 tabular-nums">{formatPhone(l.phone)}</p>
        </div>
        {showStage ? <StageBadge stage={l.stage} /> : <Badge>{l.source}</Badge>}
      </div>
      <div className="mt-1.5 space-y-0.5 text-xs text-slate-600">
        {(showStage || l.campaign) && <p className="truncate">{[showStage && l.source, l.campaign].filter(Boolean).join(' · ')}</p>}
        {l.appointmentAt && <p className="text-emerald-700">Booked {whenIn(l.appointmentAt, tz)}</p>}
        {l.next && (
          <p className={cn('truncate', late && 'font-medium text-red-600')}>
            {late ? 'Was due' : 'Next'} {whenIn(l.next.dueAt, tz)}
            {l.next.note && `: ${l.next.note}`}
          </p>
        )}
        {l.lostReason && <p>Lost: {l.lostReason}</p>}
        {l.patients.map((p) => (
          <Link key={p.id} to={`${home}/practice/patients/${p.id}`} className="block truncate font-medium text-ink underline">
            Patient {p.number}: {p.name}
          </Link>
        ))}
      </div>
      {editable && (
        <>
          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            <Select className="w-full" aria-label={`Stage of ${l.name}`} value={l.stage} onChange={(e) => onMove(l, e.target.value)}>
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Select className="w-full" aria-label={`Owner of ${l.name}`} value={l.owner?.id ?? ''} onChange={(e) => onOwner(e.target.value || null)}>
              <option value="">No owner</option>
              {owners.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <Button variant="ghost" className="px-2 text-xs" onClick={() => onAction('book')}>
              <CalendarPlus className="size-3.5" /> Book
            </Button>
            <Button variant="ghost" className="px-2 text-xs" onClick={() => onAction('patient')}>
              <UserRoundPlus className="size-3.5" /> {l.patients.length ? 'Add family' : 'Make patient'}
            </Button>
            <Button variant="ghost" className="px-2 text-xs" onClick={() => onAction('next')}>
              <BellRing className="size-3.5" /> Next step
            </Button>
          </div>
        </>
      )}
    </article>
  );
}

const Buttons = ({ onClose, label, loading, danger }: { onClose: () => void; label: string; loading: boolean; danger?: boolean }) => (
  <div className="flex justify-end gap-2">
    <Button type="button" variant="secondary" onClick={onClose}>
      Cancel
    </Button>
    <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={loading}>
      {label}
    </Button>
  </div>
);

function NextDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { workspace, tz, refresh } = useClinic();
  const [note, setNote] = useState('');
  const [at, setAt] = useState('');
  const path = `/workspaces/${workspace.id}/follow-ups`;
  const ok = () => (refresh(), onClose());
  const add = useMutation({ meta: { done: 'Next step saved' }, mutationFn: () => api.post(path, { contactId: lead.id, note, dueAt: zonedLocalToIso(at, tz) }), onSuccess: ok });
  const done = useMutation({ meta: { done: 'Marked as done' }, mutationFn: () => api.patch(`${path}/${lead.next!.id}`, { done: true }), onSuccess: refresh });
  const [finished, setFinished] = useState(false);
  return (
    <Modal title={`Next step: ${lead.name}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), add.mutate())}>
        {(add.error ?? done.error) && <Alert>{firstError(add.error ?? done.error)}</Alert>}
        {lead.next && !finished && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm">
            <span>
              {lead.next.note || 'Follow up'}, {whenIn(lead.next.dueAt, tz)}
            </span>
            <Button type="button" variant="secondary" loading={done.isPending} onClick={() => done.mutate(undefined, { onSuccess: () => setFinished(true) })}>
              Mark done
            </Button>
          </div>
        )}
        <Field label="What to do" htmlFor="nx-note">
          <Input id="nx-note" required maxLength={1000} placeholder="Call about the price" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="When" htmlFor="nx-at">
          <Input id="nx-at" type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} />
        </Field>
        <Buttons onClose={onClose} label="Save" loading={add.isPending} />
      </form>
    </Modal>
  );
}

function LostDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { base, refresh } = useClinic();
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: 'Marked as lost' }, mutationFn: () => api.patch(`${base}/leads/${lead.id}`, { stage: 'lost', lostReason: reason }), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={`Why was ${lead.name} lost?`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        <div className="flex flex-wrap gap-2">
          {LOST_REASONS.map((r) => (
            <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={cn('border border-slate-200 px-3 py-1.5 text-sm', segment(reason === r))}>
              {r}
            </button>
          ))}
        </div>
        <Field label="Reason" htmlFor="ls-reason">
          <Input id="ls-reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Buttons onClose={onClose} label="Mark as lost" loading={save.isPending} />
      </form>
    </Modal>
  );
}

function AddLead({ onClose }: { onClose: () => void }) {
  const { workspace, refresh } = useClinic();
  const [f, setF] = useState({ name: '', phone: '' });
  const save = useMutation({ meta: { done: 'Lead added' }, mutationFn: () => api.post(`/workspaces/${workspace.id}/contacts`, f), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title="Add lead" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && !fieldError(save.error, 'phone') && <Alert>{firstError(save.error)}</Alert>}
        <Field label="Name" htmlFor="al-name">
          <Input id="al-name" required autoFocus maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Phone" htmlFor="al-phone" error={fieldError(save.error, 'phone')}>
          <Input id="al-phone" type="tel" required value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </Field>
        <Buttons onClose={onClose} label="Add lead" loading={save.isPending} />
      </form>
    </Modal>
  );
}
