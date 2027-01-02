import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, MessageSquare } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { confirmThen } from '../components/confirm';
import { useToast } from '../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs } from '../components/ui';
import { useWorkspace } from '../layouts/workspaceContext';
import { api } from '../lib/api';
import { t as tr } from '../lib/i18n';
import { Kpi, when } from './calling/shared';

const KINDS = { fee: 'Fee reminder', date: 'Date reminder', sequence: 'Sequence', booking: 'Appointment reminder', broadcast: 'Broadcast', lead: 'Lead follow-up' } as const;
type Kind = keyof typeof KINDS;
interface Item {
  id: string;
  kind: Kind;
  title: string;
  to: string;
  contactId: string | null;
  at: string;
  parentId: string | null;
}
interface Upcoming {
  items: Item[];
  counts: Record<Kind, number>;
  total: number;
  days: number;
  month: { sent: number; charged: number; cost: number; unpriced: number; failed: number };
}
interface Sent {
  id: string;
  to: string;
  contactId: string | null;
  text: string;
  source: string | null;
  status: string;
  error: string | null;
  category: string | null;
  cost: number | null;
  replied: boolean;
  at: string;
}
const rupees = (n: number): string => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const STATE: Record<string, [string, 'green' | 'red' | 'gray' | 'blue']> = { read: ['Read', 'green'], delivered: ['Delivered', 'green'], sent: ['Sent', 'blue'], failed: ['Failed', 'red'] };

/** Everything that goes out by itself: what is coming, and what became of what was sent. */
export function ScheduledPage() {
  const { workspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'sent' ? 'sent' : 'next';
  const q = useQuery({ queryKey: ['scheduled', workspace.id], queryFn: () => api.get<Upcoming>(`/workspaces/${workspace.id}/scheduled`) });
  const m = q.data?.month;
  return (
    <>
      <PageHeader title={tr('Scheduled messages')} />
      {m && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={tr('Messages sent this month')} value={m.sent.toLocaleString('en-IN')} />
          <Kpi label={tr('Charged by WhatsApp')} value={m.charged.toLocaleString('en-IN')} />
          <Kpi label={tr('Estimated cost')} value={rupees(m.cost)} hint={m.unpriced ? tr('{n} without a known price', { n: m.unpriced }) : undefined} />
          <Kpi label={tr('Automatic messages that failed')} value={m.failed.toLocaleString('en-IN')} />
        </div>
      )}
      <div className="mb-4">
        <Tabs label={tr('Scheduled messages')} value={tab} onChange={(v) => setParams(v === 'next' ? {} : { tab: v }, { replace: true })} tabs={[{ value: 'next', label: tr('Coming up') }, { value: 'sent', label: tr('Sent automatically') }]} />
      </div>
      {tab === 'sent' ? <Log /> : q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what={tr('the scheduled messages')} onRetry={() => void q.refetch()} /> : <Next data={q.data} />}
    </>
  );
}

function Next({ data }: { data: Upcoming }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<Kind | ''>('');
  const base = `/workspaces/${workspace.id}`;
  // The server sends at most 200 of all kinds together, so a chosen kind is asked for by itself.
  const only = useQuery({ queryKey: ['scheduled', workspace.id, kind], queryFn: () => api.get<Upcoming>(`${base}/scheduled?kind=${kind}`), enabled: !!kind, placeholderData: keepPreviousData });
  const items = kind ? (only.data?.items.filter((i) => i.kind === kind) ?? []) : data.items;
  const stop = useMutation({
    meta: { done: tr('Stopped') },
    mutationFn: (i: Item) => api.post(i.kind === 'lead' ? `${base}/scheduled/leads/${i.id}/stop` : `${base}/reminders/setups/${i.parentId}/records/${i.id}/pause`),
    onSuccess: () => {
      for (const k of ['scheduled', 'reminders']) void client.invalidateQueries({ queryKey: [k, workspace.id] });
    },
    onError: toast.error,
  });
  const home = `/w/${workspace.id}`;
  /** Where each kind is changed or stopped. */
  const place: Record<Kind, (i: Item) => string> = {
    fee: (i) => `${home}/fees?bill=${i.parentId}`,
    date: (i) => `${home}/reminders/${i.parentId}`,
    sequence: (i) => `${home}/sequences/${i.parentId}/contacts`,
    booking: () => `${home}/audience/appointments`,
    broadcast: (i) => `${home}/broadcast/campaigns/${i.parentId}`,
    lead: (i) => `${home}/contacts/${i.contactId}`,
  };
  const total = kind ? data.counts[kind] : data.total;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Select className="w-full sm:w-64" aria-label={tr('Show')} value={kind} onChange={(e) => setKind(e.target.value as Kind | '')}>
          <option value="">
            {tr('All')} ({data.total})
          </option>
          {(Object.keys(KINDS) as Kind[])
            .filter((k) => data.counts[k] || k === kind)
            .map((k) => (
              <option key={k} value={k}>
                {tr(KINDS[k])} ({data.counts[k]})
              </option>
            ))}
        </Select>
        <p className="text-sm text-slate-500">{tr('Fee reminders are worked out for the next {n} days. They stop when the bill is paid.', { n: data.days })}</p>
      </div>
      <Card className="overflow-hidden">
        {kind && only.isPending ? (
          <Spinner />
        ) : items.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {items.map((i) => (
              <li key={`${i.kind}:${i.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <span className="w-36 shrink-0 text-slate-700 tabular-nums">{when(i.at)}</span>
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block truncate font-medium text-ink">{i.to || i.title}</span>
                  <span className="block truncate text-xs text-slate-500">{[tr(KINDS[i.kind]), i.to && i.title].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="flex gap-2">
                  {(i.kind === 'date' || i.kind === 'lead') && (
                    <Button variant="ghost" loading={stop.isPending && stop.variables?.id === i.id} onClick={() => confirmThen(tr('Stop the messages to {name}?', { name: i.to }), () => stop.mutate(i), tr('Stop'))}>
                      {tr('Stop')}
                    </Button>
                  )}
                  <LinkButton to={place[i.kind](i)}>{tr('Open')}</LinkButton>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<CalendarClock className="size-5" />} title={tr('Nothing is scheduled')}>
            {tr('Fee reminders, date reminders, sequences, appointment reminders, broadcasts and lead follow-ups appear here.')}
          </EmptyState>
        )}
      </Card>
      {total > items.length && items.length > 0 && <p className="mt-3 text-sm text-slate-500">{tr('The next {n} of {total} are shown.', { n: items.length, total })}</p>}
    </>
  );
}

function Log() {
  const { workspace } = useWorkspace();
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['scheduled', workspace.id, 'log', status, page], queryFn: () => api.get<{ more: boolean; messages: Sent[] }>(`/workspaces/${workspace.id}/scheduled/log?${new URLSearchParams({ status, page: String(page) })}`), placeholderData: keepPreviousData });
  return (
    <>
      <div className="mb-3">
        <Select className="w-full sm:w-52" aria-label={tr('Show')} value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))}>
          <option value="all">{tr('All')}</option>
          <option value="delivered">{tr('Delivered')}</option>
          <option value="failed">{tr('Failed')}</option>
        </Select>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the sent messages')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.messages.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {q.data.messages.map((m) => {
                const [label, tone] = STATE[m.status] ?? ['On its way', 'gray'];
                return (
                  <li key={m.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3">
                    <span className="min-w-0 flex-1 basis-60">
                      {m.contactId ? (
                        <Link className="font-medium text-ink hover:underline" to={`/w/${workspace.id}/contacts/${m.contactId}`}>
                          {m.to}
                        </Link>
                      ) : (
                        <span className="font-medium text-ink">{m.to}</span>
                      )}
                      <span className="line-clamp-2 break-words text-slate-600">{m.text}</span>
                      {m.error && <span className="block text-xs text-red-600">{m.error}</span>}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      {m.replied && <Badge tone="blue">{tr('Replied')}</Badge>}
                      <Badge tone={tone}>{tr(label)}</Badge>
                      <span className="tabular-nums">{m.cost === null ? tr('Cost not known') : m.cost === 0 ? tr('Free') : rupees(m.cost)}</span>
                      <span className="w-28 text-right tabular-nums">{when(m.at)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <EmptyState icon={<MessageSquare className="size-5" />} title={tr('No automatic messages here')} />
          )}
        </Card>
      )}
      {(page > 1 || q.data?.more) && (
        <div className="mt-4 flex justify-center gap-3">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tr('Previous')}
          </Button>
          <Button variant="secondary" disabled={!q.data?.more} onClick={() => setPage(page + 1)}>
            {tr('Next')}
          </Button>
        </div>
      )}
      <div className="mt-4">
        <Alert tone="info">{tr('Costs are estimates from the WhatsApp price list. Your WhatsApp bill is what counts.')}</Alert>
      </div>
    </>
  );
}
