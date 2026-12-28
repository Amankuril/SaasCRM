import { useQuery } from '@tanstack/react-query';
import { MessageSquare, PhoneCall, PhoneMissed } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, Card, EmptyState, LoadError, PageHeader, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { useClickToCall } from './CallPanel';
import { LeadDrawer } from './LeadDrawer';
import { Bars, CALL_TYPE_LABEL, CALL_TYPE_TONE, Kpi, duration, rmBase, useCallingSettings, when, type CallRow, type Health } from './shared';

interface Dashboard {
  health: Health;
  kpis: Record<'contacts' | 'calls' | 'connected' | 'missed' | 'talkSeconds' | 'newLeads', { value: number; prev: number }> & { followupsDue: number; appointmentsToday: number };
  missedNotCalledBack: { id: string; contactId: string | null; name: string; phone: string; callAt: string; line: string | null; whatsappSent: boolean }[];
  byHour: { hour: number; calls: number }[];
  byLine: { line: string; calls: number; missed: number }[];
  latest: CallRow[];
}

export function CallingDashboardPage() {
  const { workspace, can } = useWorkspace();
  const provider = useCallingSettings();
  const q = useQuery({ queryKey: ['rm-dash', workspace.id], queryFn: () => api.get<Dashboard>(`${rmBase(workspace.id)}/dashboard`), refetchInterval: 30_000 });
  const call = useClickToCall();
  const [open, setOpen] = useState<string | null>(null);
  const base = `/w/${workspace.id}/calling`;
  if (q.isLoading) return <Spinner />;
  if (q.error) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data!;
  if (d.health.state === 'setup' && !d.latest.length && provider.data && !provider.data.provider.connected) {
    return (
      <>
        <PageHeader title="Calling" description="Call your leads from here, with a log, recordings and follow-ups." />
        <Card>
          <EmptyState icon={<PhoneCall className="size-5" />} title="Set up calling">
            <p>Add the keys of your {provider.data.provider.label} account, then import or add the people you want to call.</p>
            {can('calling:manage') ? (
              <Link to={`${base}/settings`}>
                <Button>Open settings</Button>
              </Link>
            ) : (
              <p>Ask the workspace owner to connect it.</p>
            )}
          </EmptyState>
        </Card>
      </>
    );
  }
  const k = d.kpis;
  const peak = Math.max(1, ...d.byHour.map((h) => h.calls));
  return (
    <>
      <PageHeader title="Calling today" description="Updates as calls happen." />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        <Kpi label="Contacts" value={k.contacts.value} prev={k.contacts.prev} />
        <Kpi label="Calls" value={k.calls.value} prev={k.calls.prev} />
        <Kpi label="Connected" value={k.connected.value} prev={k.connected.prev} />
        <Kpi label="Missed" value={k.missed.value} prev={k.missed.prev} />
        <Kpi label="Talk time" value={duration(k.talkSeconds.value)} />
        <Kpi label="New leads" value={k.newLeads.value} prev={k.newLeads.prev} />
        <Link to={`${base}/followups`}><Kpi label="Follow-ups due" value={k.followupsDue} hint="today + overdue" /></Link>
        <Link to={`${base}/front-desk`}><Kpi label="Appointments" value={k.appointmentsToday} hint="today" /></Link>
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <PhoneMissed className="size-4 text-red-600" />
            <h2 className="text-sm font-medium text-ink">Missed calls not called back</h2>
            <Badge tone={d.missedNotCalledBack.length ? 'red' : 'green'}>{d.missedNotCalledBack.length}</Badge>
          </div>
          {call.error && <div className="mb-2"><Alert>{errorMessage(call.error)}</Alert></div>}
          {call.isSuccess && <div className="mb-2"><Alert tone="success">{call.data?.message ?? 'Ringing your phone.'}</Alert></div>}
          {d.missedNotCalledBack.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-400">Everyone has been called back.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {d.missedNotCalledBack.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                  <button className="min-w-0 flex-1 text-left" onClick={() => m.contactId && setOpen(m.contactId)}>
                    <span className="block truncate font-medium text-ink">{m.name}</span>
                    <span className="text-xs text-slate-500">
                      {formatPhone(m.phone)} · {when(m.callAt)}
                      {m.line && ` · ${m.line}`}
                    </span>
                  </button>
                  {m.whatsappSent && (
                    <span className="inline-flex items-center gap-1 text-xs text-brand-700">
                      <MessageSquare className="size-3.5" /> WhatsApp sent
                    </span>
                  )}
                  {can('messages:send') && (
                    <Button variant="secondary" onClick={() => call.mutate({ number: m.phone })} loading={call.isPending && call.variables?.number === m.phone}>
                      <PhoneCall className="size-4" /> Call back
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="space-y-6">
          <Card className="p-4">
            <h2 className="mb-3 text-sm font-medium text-ink">Calls by hour</h2>
            <div className="flex h-28 items-end gap-0.5" aria-label="Calls by hour">
              {d.byHour.slice(7, 23).map((h) => (
                <div key={h.hour} className="flex flex-1 flex-col items-center gap-1" title={`${h.hour}:00 — ${h.calls} call(s)`}>
                  <div className="w-full rounded-t bg-brand-600/80" style={{ height: `${(h.calls / peak) * 88}px` }} />
                  <span className="text-[10px] text-slate-400 tabular-nums">{h.hour}</span>
                </div>
              ))}
            </div>
          </Card>
          <Card className="p-4">
            <h2 className="mb-3 text-sm font-medium text-ink">By line</h2>
            <Bars rows={d.byLine.map((l) => ({ label: l.line, value: l.calls, sub: l.missed ? `${l.missed} missed` : undefined }))} />
          </Card>
        </div>
      </div>

      <Card className="mt-6 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-medium text-ink">Latest calls</h2>
          <Link className="text-sm text-brand-700 hover:underline" to={`${base}/calls`}>
            All call logs
          </Link>
        </div>
        <ul className="divide-y divide-slate-100">
          {d.latest.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2 text-sm">
              <span className={`w-20 shrink-0 text-xs font-medium ${CALL_TYPE_TONE[c.type] ?? ''}`}>{CALL_TYPE_LABEL[c.type] ?? c.type}</span>
              <button className="min-w-0 flex-1 truncate text-left text-ink" onClick={() => c.contactId && setOpen(c.contactId)}>
                {c.name}
              </button>
              <span className="hidden text-slate-500 sm:inline">{c.employee}</span>
              <span className="w-16 text-right text-slate-500 tabular-nums">{c.connected ? duration(c.duration) : '—'}</span>
              <span className="w-32 text-right text-xs text-slate-500">{when(c.at)}</span>
            </li>
          ))}
          {d.latest.length === 0 && <li className="py-6 text-center text-sm text-slate-400">No calls yet. They appear when staff phones sync with RMDialer.</li>}
        </ul>
      </Card>
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
