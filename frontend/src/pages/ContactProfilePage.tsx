import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarCheck, CalendarClock, Check, MessageSquare, PhoneCall, Plus, StickyNote, ShoppingCart } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { MetricCard, num } from '../components/charts';
import { ContactDetails } from '../components/ContactDetails';
import { StageBadge, initials } from '../components/crm';
import { StatusBadge } from '../components/feedback';
import { Alert, Button, Card, LoadError, Spinner, cn, errorMessage } from '../components/ui';
import { useWorkspace } from '../layouts/workspaceContext';
import { ApiError, api, type Contact, type ContactProfile } from '../lib/api';
import { formatDate } from '../lib/options';
import { formatPhone } from '../lib/phone';
import { FollowUpDialog } from './inbox/ContactPanel';

const CALL_TYPE: Record<string, string> = { incoming: 'Incoming call', outgoing: 'Outgoing call', missed: 'Missed call', rejected: 'Rejected call' };
const talk = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
const words = (v: string) => v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Everything about one customer in one place. */
export function ContactProfilePage() {
  const { contactId } = useParams();
  const { workspace, can } = useWorkspace();
  const base = `/w/${workspace.id}`;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const contact = useQuery({ queryKey: ['contact', workspace.id, contactId], queryFn: () => api.get<{ contact: Contact }>(`/workspaces/${workspace.id}/contacts/${contactId}`) });
  const profile = useQuery({ queryKey: ['contact-profile', workspace.id, contactId], queryFn: () => api.get<ContactProfile>(`/workspaces/${workspace.id}/contacts/${contactId}/profile`) });
  const done = useMutation({
    mutationFn: (id: string) => api.patch(`/workspaces/${workspace.id}/follow-ups/${id}`, { done: true }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['contact-profile', workspace.id, contactId] });
      void queryClient.invalidateQueries({ queryKey: ['follow-ups', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard', workspace.id] });
    },
  });

  if (contact.isPending) return <Spinner />;
  if (contact.error) return <LoadError error={contact.error instanceof ApiError && contact.error.status === 404 ? new Error('This customer does not exist any more.') : contact.error} what="this customer" onRetry={() => void contact.refetch()} />;
  const c = contact.data.contact;
  const p = profile.data;
  const editable = can('contacts:manage') && workspace.status !== 'suspended';
  const open = p?.followUps.filter((f) => f.status === 'open') ?? [];
  const next = p?.appointments.filter((a) => new Date(a.startAt) > new Date() && !['cancelled', 'no_show'].includes(a.status)).at(-1);

  return (
    <>
      <button type="button" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(`${base}/audience`))} className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-ink">
        <ArrowLeft className="size-4" /> Back
      </button>
      <Card className="mb-6 flex flex-wrap items-center gap-4 p-5">
        <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-brand-100 text-lg font-medium text-brand-700">{initials(c.displayName)}</span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-medium text-ink">{c.displayName}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500 tabular-nums">
            {formatPhone(c.phone)} <StageBadge stage={c.lifecycleStage} />
          </p>
        </div>
        {p?.chat && (
          <Link to={`${base}/inbox?c=${p.chat.id}`} className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700">
            <MessageSquare className="size-4" /> Open chat
          </Link>
        )}
      </Card>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <MetricCard icon={MessageSquare} tone="green" label="Messages" loading={profile.isPending} value={p?.chat ? p.chat.sent + p.chat.received : p?.chatHidden ? null : (p && 0) ?? null} hint={p?.chat ? `${num(p.chat.sent)} sent, ${num(p.chat.received)} received` : p?.chatHidden ? 'This chat belongs to a teammate' : 'No chat yet'} />
        <MetricCard icon={PhoneCall} tone="amber" label="Calls" loading={profile.isPending} value={p?.callCount ?? null} hint={p?.calls[0] ? `Last ${formatDate(p.calls[0].at)}` : 'No calls'} />
        <MetricCard icon={CalendarCheck} tone="sky" label="Appointments" loading={profile.isPending} value={p?.appointments.length ?? null} hint={next ? `Next ${formatDate(next.startAt, true)}` : 'None planned'} />
        <MetricCard icon={CalendarClock} tone="violet" label="Open follow-ups" loading={profile.isPending} value={p ? open.length : null} hint={open[0] ? `Due ${formatDate(open[0].dueAt, true)}` : 'Nothing due'} />
      </div>

      <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-3">
        <Card className="p-5">
          <h2 className="mb-4 text-base font-medium text-ink">Details</h2>
          <ContactDetails contact={c} compact />
        </Card>
        <div className="space-y-6 lg:col-span-2">
          {profile.error != null ? (
            <Card>
              <LoadError error={profile.error} what="the history" onRetry={() => void profile.refetch()} />
            </Card>
          ) : !p ? (
            <Spinner />
          ) : (
            <>
              <Section title="Chat" icon={MessageSquare} empty={p.chatHidden ? 'This chat is assigned to a teammate.' : 'No WhatsApp messages yet.'}>
                {p.chat && [
                  <li key="chat">
                  <Link to={`${base}/inbox?c=${p.chat.id}`} className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-slate-50">
                    <span className="min-w-0 flex-1 truncate text-slate-700">{p.chat.lastMessagePreview ?? 'Open the chat'}</span>
                    <StatusBadge status={p.chat.status === 'open' ? 'active' : p.chat.status === 'resolved' ? 'completed' : 'pending'} label={words(p.chat.status)} />
                    <span className="shrink-0 text-xs text-slate-500">{p.chat.lastMessageAt ? formatDate(p.chat.lastMessageAt) : ''}</span>
                  </Link>
                  </li>,
                ]}
              </Section>
              {done.error != null && <Alert>{errorMessage(done.error)}</Alert>}
              <Section
                title="Follow-ups"
                icon={CalendarClock}
                empty="No follow-ups."
                action={
                  editable && (
                    <Button variant="ghost" onClick={() => setAdding(true)}>
                      <Plus className="size-4" /> Add
                    </Button>
                  )
                }
              >
                {p.followUps.map((f) => (
                  <Row key={f.id} title={f.note || 'Follow-up'} detail={formatDate(f.dueAt, true)} late={f.status === 'open' && new Date(f.dueAt) < new Date()}>
                    {f.status === 'done' ? (
                      <StatusBadge status="completed" label="Done" />
                    ) : (
                      editable && (
                        <Button variant="secondary" loading={done.isPending && done.variables === f.id} onClick={() => done.mutate(f.id)}>
                          <Check className="size-4" /> Done
                        </Button>
                      )
                    )}
                  </Row>
                ))}
              </Section>
              <Section title="Appointments" icon={CalendarCheck} empty="No appointments.">
                {p.appointments.map((a) => (
                  <Row key={a.id} title={a.service} detail={formatDate(a.startAt, true)}>
                    <StatusBadge status={a.status === 'no_show' || a.status === 'cancelled' ? 'failed' : a.status === 'completed' ? 'completed' : 'active'} label={words(a.status)} />
                  </Row>
                ))}
              </Section>
              <Section title="Orders" icon={ShoppingCart} empty="No orders.">
                {p.orders.map((o) => (
                  <Row key={o.id} title={`${o.number} · ${o.total}`} detail={`${o.items} item(s) · ${formatDate(o.at, true)}`}>
                    <Link to={`/w/${workspace.id}/orders?open=${o.id}`} className="text-sm text-brand-700 hover:underline">{words(o.status)}</Link>
                  </Row>
                ))}
              </Section>
              <Section title="Calls" icon={PhoneCall} empty="No calls." note={p.callCount > p.calls.length ? `Last ${p.calls.length} of ${num(p.callCount)}` : undefined}>
                {p.calls.map((k) => (
                  <Row key={k.id} title={CALL_TYPE[k.type] ?? words(k.type)} detail={[formatDate(k.at, true), k.by].filter(Boolean).join(' · ')}>
                    <span className="text-xs text-slate-500 tabular-nums">{k.connected ? talk(k.seconds) : 'Not connected'}</span>
                  </Row>
                ))}
              </Section>
              <Section title="Notes" icon={StickyNote} empty={p.chatHidden ? 'The notes of this chat are visible to the teammate it is assigned to.' : 'No notes. Write one in the chat, only your team sees it.'}>
                {p.notes.map((n) => (
                  <li key={n.id} className="px-5 py-3 text-sm">
                    <p className="break-words whitespace-pre-wrap text-slate-800">{n.body}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {n.by} · {formatDate(n.at, true)}
                    </p>
                  </li>
                ))}
              </Section>
            </>
          )}
        </div>
      </div>
      {adding && <FollowUpDialog contact={c} onClose={() => setAdding(false)} />}
    </>
  );
}

function Section({ title, icon: Icon, note, empty, action, children }: { title: string; icon: typeof Check; note?: string; empty: string; action?: ReactNode; children: ReactNode[] | null }) {
  return (
    <Card className="overflow-hidden">
      <div className="flex min-h-13 items-center gap-2 px-5 py-2">
        <Icon className="size-4 text-slate-400" strokeWidth={1.75} />
        <h2 className="text-base font-medium text-ink">{title}</h2>
        {note && <span className="text-xs text-slate-500">{note}</span>}
        <span className="ml-auto">{action}</span>
      </div>
      {children?.length ? <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100">{children}</ul> : <p className="border-t border-slate-100 px-5 py-4 text-sm text-slate-500">{empty}</p>}
    </Card>
  );
}

function Row({ title, detail, late, children }: { title: string; detail: string; late?: boolean; children?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-5 py-2.5 text-sm">
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-slate-800">{title}</span>
        <span className={cn('block text-xs', late ? 'text-red-600' : 'text-slate-500')}>{late ? `Late, ${detail}` : detail}</span>
      </span>
      {children}
    </li>
  );
}
