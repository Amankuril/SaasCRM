import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ListPlus, PhoneOutgoing, Square } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, LinkButton, LoadError, PageHeader, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { feeMoney } from '../../modules/fees/shared';
import { NotFoundPage } from '../NotFoundPage';
import { CallNowDialog, ListDialog } from './StartDialogs';
import { CallsView, RunsView } from './CallsView';
import { SetupView } from './SetupView';
import { useAiCalls, useSetAiCalls, type AiCallSettings } from './shared';

type Tab = 'calls' | 'lists' | 'setup';

export function AiCallsPage() {
  const { workspace, can } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<'person' | 'list' | null>(null);
  const q = useAiCalls();
  const setSettings = useSetAiCalls();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('calling:manage');
  const starts = can('campaigns:manage');
  const base = `/workspaces/${workspace.id}/ai-calls`;
  const turnOn = useMutation({ mutationFn: () => api.post<AiCallSettings>(`${base}/on`), onSuccess: setSettings, onError: (e) => toast.error(errorMessage(e)) });
  const stop = useMutation({
    mutationFn: () => api.post<{ stopped: number; talking: number; settings: AiCallSettings }>(`${base}/off`),
    onSuccess: (r) => {
      setSettings(r.settings);
      void queryClient.invalidateQueries({ queryKey: ['ai-calls', workspace.id] });
      toast.success(`AI calls are off. ${r.stopped} stopped.${r.talking ? ` ${r.talking} already in progress will end by themselves.` : ''}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('calling:view')) return <NotFoundPage message="You don't have access to this page." />;
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what="AI calls" onRetry={() => void q.refetch()} />;
  const s = q.data;
  const asked = params.get('tab');
  const tab: Tab = asked === 'lists' && starts ? 'lists' : asked === 'setup' && manage ? 'setup' : 'calls';
  const ready = s.included && s.enabled && workspace.status !== 'suspended';

  return (
    <>
      <PageHeader
        title="AI calls"
        description="An AI assistant calls people who agreed to it, and writes down what they said."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={s.enabled ? 'green' : 'gray'}>{s.enabled ? (s.openNow ? 'On' : 'On, outside calling hours') : 'Off'}</Badge>
            {s.enabled && starts && (
              <Button variant="secondary" loading={stop.isPending} onClick={() => confirmThen('Stop all AI calls? Waiting calls are cancelled. Calls in progress end by themselves.', () => stop.mutate(), 'Stop all calls')}>
                <Square className="size-4" /> Stop all
              </Button>
            )}
            {!s.enabled && s.included && !s.problem && can('provider:manage') && (
              <Button loading={turnOn.isPending} onClick={() => confirmThen('Turn on AI calls? The calls you switched on will be made to real people and cost money.', () => turnOn.mutate(), 'Turn on')}>
                Turn on
              </Button>
            )}
          </div>
        }
      />
      {!s.included && (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <Alert tone="info">AI calls are not in your {s.planName} plan. They come with the Pro plan.</Alert>
          {can('billing:manage') && <LinkButton variant="primary" to={`/w/${workspace.id}/billing`}>See plans</LinkButton>}
        </div>
      )}
      {s.pausedReason && <div className="mb-4"><Alert>Calls were paused. {s.pausedReason}</Alert></div>}
      {!s.pausedReason && s.included && s.problem && <div className="mb-4"><Alert tone="info">{s.problem}{!manage && ' Ask the owner of this workspace.'}</Alert></div>}
      {s.enabled && s.lastError && <div className="mb-4"><Alert>{s.lastError}</Alert></div>}

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Meter label="Calls today" value={String(s.callsToday)} of={String(s.dailyLimit)} share={s.callsToday / s.dailyLimit} />
        <Meter label="Spent this month" value={feeMoney(s.spent, s.currency)} of={s.monthlyCap ? feeMoney(s.monthlyCap, s.currency) : 'no cap chosen'} share={s.monthlyCap ? (s.spent + s.held) / s.monthlyCap : 0} note={s.held ? `${feeMoney(s.held, s.currency)} held for calls in progress` : undefined} />
        <Meter label="Calling hours" value={`${s.hours.start} to ${s.hours.end}`} note={s.openNow ? 'Open now' : 'Closed now. Calls wait.'} />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs label="View" value={tab} onChange={(v) => setParams(v === 'calls' ? {} : { tab: v }, { replace: true })} tabs={[{ value: 'calls', label: 'Calls' }, ...(starts ? [{ value: 'lists' as const, label: 'Lists' }] : []), ...(manage ? [{ value: 'setup' as const, label: 'Setup' }] : [])]} />
        {starts && ready && tab !== 'setup' && (
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setOpen('list')}><ListPlus className="size-4" /> Call a list</Button>
            <Button onClick={() => setOpen('person')}><PhoneOutgoing className="size-4" /> Call a person</Button>
          </div>
        )}
      </div>
      {tab === 'calls' && <CallsView currency={s.currency} canStop={starts} />}
      {tab === 'lists' && <RunsView currency={s.currency} />}
      {tab === 'setup' && s.account && <SetupView settings={s} />}
      {open === 'person' && <CallNowDialog onClose={() => setOpen(null)} />}
      {open === 'list' && <ListDialog currency={s.currency} onClose={() => setOpen(null)} onStarted={() => { setOpen(null); setParams({ tab: 'lists' }, { replace: true }); }} />}
    </>
  );
}

function Meter({ label, value, of, share, note }: { label: string; value: string; of?: string; share?: number; note?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-surface p-4 shadow-card">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold text-ink tabular-nums">
        {value}
        {of && <span className="text-sm font-normal text-slate-500"> of {of}</span>}
      </p>
      {share !== undefined && (
        <div className="mt-2 h-1.5 rounded-full bg-slate-100" aria-hidden>
          <div className={cn('h-full rounded-full', share >= 0.9 ? 'bg-red-500' : 'bg-brand-600')} style={{ width: `${Math.min(100, share * 100)}%` }} />
        </div>
      )}
      {note && <p className="mt-1.5 text-xs text-slate-500">{note}</p>}
    </div>
  );
}
