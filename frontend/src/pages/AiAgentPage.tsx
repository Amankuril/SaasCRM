import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { confirmThen } from '../components/confirm';
import { useToast } from '../components/feedback';
import { Alert, Badge, Button, LoadError, PageHeader, Spinner, Tabs, cn, errorMessage, segment } from '../components/ui';
import { useWorkspace } from '../layouts/workspaceContext';
import { api, type AiSettings } from '../lib/api';
import { KnowledgeTab } from './ai/KnowledgeTab';
import { QuestionsTab, TestTab, VersionsTab } from './ai/ReviewTabs';
import { BehaviourTab, ProfileTab } from './ai/SettingsTabs';
import { TrainTab } from './ai/TrainTab';
import { useStudio, type AiConfig, type AiMode, type Studio } from './ai/shared';

const TABS = ['train', 'profile', 'knowledge', 'behaviour', 'test', 'questions', 'versions'] as const;
type Tab = (typeof TABS)[number];
const MODES: { value: AiMode; label: string; text: string }[] = [
  { value: 'off', label: 'Off', text: 'The assistant does nothing.' },
  { value: 'suggest', label: 'Suggest only', text: 'It writes suggestions in the inbox and answers inside your flows. Your team sends the replies.' },
  { value: 'auto', label: 'Auto reply', text: 'It answers customers by itself and hands over when it does not know.' },
];

export function AiAgentPage() {
  const { workspace, can } = useWorkspace();
  const manage = can('ai:manage');
  const query = useQuery({ queryKey: ['ai-settings', workspace.id], queryFn: () => api.get<{ settings: AiSettings; provider: string }>(`/workspaces/${workspace.id}/ai/settings`) });
  const studio = useStudio(manage);
  if (query.isPending || (manage && studio.isPending)) return <Spinner />;
  const error = query.error ?? studio.error;
  if (error || !query.data) return <LoadError error={error} what="the AI agent" onRetry={() => { void query.refetch(); if (manage) void studio.refetch(); }} />;
  const { settings, provider } = query.data;
  if (!manage || !studio.data) {
    return (
      <>
        <PageHeader title="AI agent" description="What the assistant answers from. Owners and admins can change it." actions={<Badge tone={settings.enabled ? 'green' : 'gray'}>{!settings.enabled ? 'Off' : settings.autoReply ? 'Auto reply' : 'Suggest only'}</Badge>} />
        <KnowledgeTab />
      </>
    );
  }
  return <StudioPage studio={studio.data} settings={settings} provider={provider} />;
}

function StudioPage({ studio, settings, provider }: { studio: Studio; settings: AiSettings; provider: string }) {
  const { workspace } = useWorkspace();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') as Tab;
  // The institute design starts with the training page, the earlier one where it always did.
  const first: Tab = workspace.institute?.newUi ? 'train' : 'profile';
  const tab = TABS.includes(asked) ? asked : first;
  const base = `/workspaces/${workspace.id}/ai`;
  /** Only what was typed here and not saved yet. */
  const [typed, setTyped] = useState<Partial<AiConfig>>({});
  const form = { ...studio.draft, ...typed };
  const dirty = Object.keys(typed).length > 0;
  const show = (s: Studio) => queryClient.setQueryData(['ai-studio', workspace.id], s);
  const set = (patch: Partial<AiConfig>) => setTyped((t) => ({ ...t, ...patch }));
  const editable = workspace.status !== 'suspended';

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const saveTyped = async () => {
    if (!dirty) return;
    const sent = typed;
    show(await api.put<Studio>(`${base}/studio/draft`, sent));
    // Keep what was typed while the request ran.
    setTyped((now) => Object.fromEntries(Object.entries(now).filter(([k, v]) => sent[k as keyof AiConfig] !== v)));
  };
  const save = useMutation({ meta: { done: 'Draft saved' }, mutationFn: saveTyped });
  const publish = useMutation({
    mutationFn: async () => {
      await saveTyped();
      return api.post<Studio>(`${base}/studio/publish`, {});
    },
    onSuccess: (s) => {
      show(s);
      toast.success(`Version ${s.liveVersion} is live.`);
    },
  });
  const discard = useMutation({
    mutationFn: () => api.delete<Studio>(`${base}/studio/draft`),
    onSuccess: (s) => {
      setTyped({});
      show(s);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const mode = useMutation({
    mutationFn: async (m: AiMode) => {
      // The first time: customers get what is on this page, not the defaults.
      if (m !== 'off' && !studio.liveVersion) {
        await saveTyped();
        await api.post(`${base}/studio/publish`, {});
      }
      return api.put<{ settings: AiSettings }>(`${base}/settings`, m === 'off' ? { enabled: false } : { enabled: true, autoReply: m === 'auto' });
    },
    onSuccess: ({ settings: s }) => {
      queryClient.setQueryData(['ai-settings', workspace.id], { provider, settings: s });
      void queryClient.invalidateQueries({ queryKey: ['ai-studio', workspace.id] });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void queryClient.invalidateQueries({ queryKey: ['ai-studio', workspace.id] });
    },
  });
  const usage = useQuery({ queryKey: ['ai-usage', workspace.id], queryFn: () => api.get<{ total: number; byOutcome: Record<string, number> }>(`${base}/usage`) });
  const u = usage.data;
  const waiting = dirty || studio.hasDraft;
  const error = publish.error ?? save.error;
  const chosen = MODES.find((m) => m.value === studio.mode)!;
  const choose = (m: AiMode) => {
    if (m === studio.mode) return;
    if (m === 'auto') confirmThen('Let the assistant answer customers by itself?', () => mode.mutate(m), 'Turn on auto reply');
    else mode.mutate(m);
  };

  return (
    <>
      <PageHeader title="AI agent" description="Teach your assistant, try it, then let it answer customers." />
      {/* Server setup notes are for the platform team only, never for businesses. */}
      {provider === 'sandbox' && user?.isPlatformAdmin && (
        <div className="mb-4">
          <Alert tone="info">
            <strong>Sandbox AI (visible to platform admins only).</strong> The server uses a simulated model that replies with the best matching knowledge snippet. Set <code>AI_PROVIDER=anthropic</code> to use Claude.
          </Alert>
        </div>
      )}
      <div className="mb-6 grid grid-cols-1 gap-4 rounded-2xl border border-slate-200 bg-surface p-4 shadow-card md:grid-cols-[auto_1fr] md:items-center">
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="Mode">
          {MODES.map((m) => <button key={m.value} type="button" disabled={!editable || mode.isPending} aria-pressed={studio.mode === m.value} onClick={() => choose(m.value)} className={cn('min-h-9 flex-1 px-3 text-sm whitespace-nowrap', segment(studio.mode === m.value))}>{m.label}</button>)}
        </div>
        <div className="text-sm text-slate-600">
          <p>{chosen.text}</p>
          {!!u?.total && <p className="text-xs text-slate-500 tabular-nums">Last 30 days: {u.byOutcome.answered ?? 0} answered, {(u.byOutcome.handoff ?? 0) + (u.byOutcome.escalated ?? 0) + (u.byOutcome.capped ?? 0)} handed over, {u.byOutcome.error ?? 0} errors.</p>}
        </div>
      </div>

      {studio.live && !studio.live.strict && (
        <div className="mb-4"><Alert tone="info">Your assistant works the way it did before. From the first version you publish here, it answers only from your knowledge, shows its sources and hands over when it does not know.</Alert></div>
      )}
      {(waiting || !studio.liveVersion) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>{studio.liveVersion ? 'You have changes that customers do not see yet.' : 'Nothing is published yet.'}</span>
          <div className="flex flex-wrap gap-2">
            {waiting && <Button variant="secondary" loading={discard.isPending} onClick={() => confirmThen('Throw away the changes since the last published version?', () => discard.mutate(), 'Throw away')}>Discard</Button>}
            {dirty && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate()}>Save draft</Button>}
            <Button disabled={!editable} loading={publish.isPending} onClick={() => publish.mutate()}>Publish</Button>
          </div>
        </div>
      )}
      {error != null && <div className="mb-4"><Alert>{errorMessage(error)}</Alert></div>}

      <div className="mb-4">
        <Tabs
          label="AI agent"
          value={tab}
          onChange={(v) => setParams(v === first ? {} : { tab: v }, { replace: true })}
          tabs={[
            { value: 'train', label: 'Train' },
            { value: 'profile', label: 'Business profile' },
            { value: 'knowledge', label: 'Knowledge' },
            { value: 'behaviour', label: 'Behaviour' },
            { value: 'test', label: 'Test chat' },
            { value: 'questions', label: 'Unanswered', ...(studio.openQuestions ? { count: studio.openQuestions } : {}) },
            { value: 'versions', label: 'Versions' },
          ]}
        />
      </div>
      <fieldset disabled={!editable} className="min-w-0">
        {tab === 'train' && <TrainTab studio={studio} form={form} set={set} error={error} saveDraft={saveTyped} />}
        {tab === 'profile' && <ProfileTab form={form} set={set} error={error} studio={studio} />}
        {tab === 'behaviour' && <BehaviourTab form={form} set={set} error={error} studio={studio} settings={settings} provider={provider} />}
        {tab === 'knowledge' && <KnowledgeTab />}
        {tab === 'test' && <TestTab studio={studio} saveDraft={saveTyped} />}
        {tab === 'questions' && <QuestionsTab />}
        {tab === 'versions' && <VersionsTab studio={studio} onChanged={(s) => { setTyped({}); show(s); }} />}
      </fieldset>
    </>
  );
}
