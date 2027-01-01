import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleHelp, Send } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, cn, errorMessage, fieldError, segment } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type AgentDecision } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { textarea, type AiConfig, type AiVersionRow, type Studio } from './shared';

type Version = 'draft' | 'live';

/** `saveDraft`: what is typed but not saved yet is tested too. */
export function TestTab({ studio, saveDraft, onFix }: { studio: Studio; saveDraft: () => Promise<unknown>; /** Teaches the right answer to this question. */ onFix?: (question: string) => void }) {
  const { workspace } = useWorkspace();
  const [question, setQuestion] = useState('');
  const [version, setVersion] = useState<Version>('draft');
  const [history, setHistory] = useState<{ q: string; v: Version; d: AgentDecision }[]>([]);
  const test = useMutation({
    mutationFn: async (x: { q: string; v: Version }) => {
      if (x.v === 'draft') await saveDraft();
      return api.post<{ decision: AgentDecision }>(`/workspaces/${workspace.id}/ai/test`, { question: x.q, version: x.v });
    },
    onSuccess: ({ decision }, x) => {
      setHistory((h) => [...h, { ...x, d: decision }]);
      setQuestion('');
    },
  });
  return (
    <Card className="mx-auto max-w-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-3">
        <p className="text-sm text-slate-600">Nothing is sent to anyone.</p>
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
          <button type="button" aria-pressed={version === 'draft'} onClick={() => setVersion('draft')} className={cn('min-h-8 px-3 text-sm', segment(version === 'draft'))}>Your draft</button>
          <button type="button" aria-pressed={version === 'live'} disabled={!studio.liveVersion} onClick={() => setVersion('live')} className={cn('min-h-8 px-3 text-sm disabled:opacity-50', segment(version === 'live'))}>What customers get</button>
        </div>
      </div>
      <div className="max-h-[28rem] min-h-48 space-y-3 overflow-y-auto bg-slate-50 p-4">
        {!history.length && <p className="py-10 text-center text-sm text-slate-500">Ask something a customer would ask.</p>}
        {history.map(({ q, v, d }, i) => (
          <div key={i} className="space-y-1.5">
            <div className="flex justify-end"><p className="max-w-[80%] rounded-xl rounded-tr-sm bg-surface px-3 py-2 text-sm break-words shadow-sm">{q}</p></div>
            <div className="flex justify-start">
              <div className={cn('max-w-[85%] rounded-xl rounded-tl-sm px-3 py-2 text-sm shadow-sm', d.outcome === 'answered' ? 'bg-brand-100' : 'border border-amber-200 bg-amber-50')}>
                {d.outcome === 'answered' ? <p className="whitespace-pre-wrap">{d.answer}</p> : <p className="font-medium text-amber-800">Hands over to your team</p>}
                {d.outcome !== 'answered' && d.reason && <p className="mt-1 text-xs text-slate-600">{d.reason}</p>}
                <p className="mt-1 text-xs text-slate-500">{d.sources.length ? `Source: ${d.sources.map((s) => s.title).join(', ')}` : 'No source used'}. {v === 'draft' ? 'Draft' : 'Live version'}.{onFix && <>{' '}<button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => onFix(q)}>Correct this answer</button></>}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      <form className="flex gap-2 border-t border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); if (question.trim() && !test.isPending) test.mutate({ q: question.trim(), v: version }); }}>
        <Input aria-label="Test question" maxLength={1000} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="What is the fee for the evening batch?" />
        <Button type="submit" aria-label="Send test question" loading={test.isPending}><Send className="size-4" /></Button>
      </form>
      {test.error != null && <div className="px-3 pb-3"><Alert>{errorMessage(test.error)}</Alert></div>}
    </Card>
  );
}

interface Question {
  id: string;
  question: string;
  reason: string;
  count: number;
  lastAskedAt: string;
  status: 'open' | 'answered' | 'dismissed';
  answer: string;
  approvedBy: string | null;
  approvedAt: string | null;
}

export function QuestionsTab() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<Question['status']>('open');
  const [open, setOpen] = useState<Question | null>(null);
  const base = `/workspaces/${workspace.id}/ai/questions`;
  const q = useQuery({ queryKey: ['ai-questions', workspace.id, status], queryFn: () => api.get<{ questions: Question[] }>(`${base}?status=${status}`) });
  const refresh = () => {
    for (const key of ['ai-questions', 'ai-studio', 'ai-knowledge']) void queryClient.invalidateQueries({ queryKey: [key, workspace.id] });
  };
  const move = useMutation({ mutationFn: (x: { id: string; action: 'dismiss' | 'reopen' }) => api.post(`${base}/${x.id}/${x.action}`), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  return (
    <>
      <Select aria-label="Show" className="mb-3 w-full sm:w-52" value={status} onChange={(e) => setStatus(e.target.value as Question['status'])}>
        <option value="open">Waiting for an answer</option>
        <option value="answered">Answered</option>
        <option value="dismissed">Not needed</option>
      </Select>
      <Card>
        {q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} what="the questions" onRetry={() => void q.refetch()} /> : !q.data.questions.length ? (
          <EmptyState icon={<CircleHelp className="size-5" />} title="No questions here">When the assistant cannot answer a customer, the question is listed here. Your answer then becomes knowledge.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.data.questions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-medium break-words text-ink">{x.question}</p>
                  <p className="text-xs text-slate-500">Asked {x.count === 1 ? 'once' : `${x.count} times`}, last {formatDate(x.lastAskedAt, true)}{x.approvedBy && x.status === 'answered' ? `. Approved by ${x.approvedBy}` : ''}</p>
                  {x.answer ? <p className="mt-1 break-words whitespace-pre-wrap text-slate-600">{x.answer}</p> : <p className="mt-1 text-xs text-slate-500">{x.reason}</p>}
                </div>
                <div className="flex gap-2">
                  {x.status === 'open' && <Button onClick={() => setOpen(x)}>Answer</Button>}
                  {x.status === 'open' && <Button variant="secondary" onClick={() => move.mutate({ id: x.id, action: 'dismiss' })}>Not needed</Button>}
                  {x.status === 'dismissed' && <Button variant="secondary" onClick={() => move.mutate({ id: x.id, action: 'reopen' })}>Move back</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {open && <AnswerDialog base={base} question={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); refresh(); }} />}
    </>
  );
}

function AnswerDialog({ base, question: x, onClose, onSaved }: { base: string; question: Question; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [question, setQuestion] = useState(x.question);
  const [answer, setAnswer] = useState(x.answer);
  const save = useMutation({
    mutationFn: (approve: boolean) => api.put(`${base}/${x.id}`, { question, answer, approve }),
    onSuccess: (_, approve) => {
      toast.success(approve ? 'Approved. The assistant uses this answer now.' : 'Saved. It is not used until you approve it.');
      onSaved();
    },
  });
  const err = save.error;
  return (
    <Modal title="Answer this question" onClose={onClose}>
      <div className="space-y-4">
        {err != null && !fieldError(err, 'question') && !fieldError(err, 'answer') && <Alert>{errorMessage(err)}</Alert>}
        <Field label="Question" htmlFor="q-q" hint="Take out names and numbers of the customer." error={fieldError(err, 'question')}><Input id="q-q" maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)} /></Field>
        <Field label="Answer" htmlFor="q-a" error={fieldError(err, 'answer')}><textarea id="q-a" rows={5} maxLength={5000} className={textarea} value={answer} onChange={(e) => setAnswer(e.target.value)} /></Field>
        <div className="flex flex-wrap gap-2">
          <Button className="flex-1" loading={save.isPending && save.variables} onClick={() => save.mutate(true)}>Approve and use</Button>
          <Button variant="secondary" loading={save.isPending && !save.variables} onClick={() => save.mutate(false)}>Save for later</Button>
        </div>
      </div>
    </Modal>
  );
}

const KIND = { initial: 'First version', publish: 'Published', settings: 'Changed in settings', restore: 'Restored' };

export function VersionsTab({ studio, onChanged }: { studio: Studio; onChanged: (s: Studio) => void }) {
  const { workspace } = useWorkspace();
  const toast = useToast();
  const [open, setOpen] = useState<AiVersionRow | null>(null);
  const restore = useMutation({
    mutationFn: (n: number) => api.post<Studio>(`/workspaces/${workspace.id}/ai/studio/versions/${n}/restore`),
    onSuccess: (s, n) => {
      onChanged(s);
      toast.success(`Version ${n} is live again, as version ${s.liveVersion}.`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!studio.versions.length) return <Card><EmptyState title="Nothing published yet">Publish your draft to make the first version.</EmptyState></Card>;
  return (
    <>
      <Card>
        <ul className="divide-y divide-slate-100">
          {studio.versions.map((v) => (
            <li key={v.number} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex items-center gap-2 font-medium text-ink">Version {v.number} {v.live && <Badge tone="green">Live</Badge>}</p>
                <p className="text-xs text-slate-500">{KIND[v.kind]}{v.by ? ` by ${v.by}` : ''}, {formatDate(v.at, true)}{v.note ? `. ${v.note}` : ''}</p>
              </div>
              <Button variant="secondary" onClick={() => setOpen(v)}>Look</Button>
              {!v.live && <Button variant="secondary" loading={restore.isPending && restore.variables === v.number} onClick={() => confirmThen(`Make version ${v.number} live again? Your draft is replaced. Knowledge stays as it is.`, () => restore.mutate(v.number), 'Make live')}>Make live again</Button>}
            </li>
          ))}
        </ul>
      </Card>
      {open && <VersionDialog version={open} studio={studio} onClose={() => setOpen(null)} />}
    </>
  );
}

function VersionDialog({ version, studio, onClose }: { version: AiVersionRow; studio: Studio; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['ai-studio', workspace.id, 'version', version.number], queryFn: () => api.get<{ version: { config: AiConfig } }>(`/workspaces/${workspace.id}/ai/studio/versions/${version.number}`) });
  const c = q.data?.version.config;
  const rows: [string, string][] = c
    ? [
        ['Name', c.name],
        ['Tone', c.tone],
        ['Language', c.language === 'auto' ? 'The language the customer writes in' : c.language],
        ['About your business', c.businessContext],
        ...studio.profileFields.map((f): [string, string] => [f.label, c.profile?.[f.key] ?? '']),
        ['Extra instructions', c.instructions],
        ['Never say', (c.neverSay ?? []).join(', ')],
        ['Hand over in these cases', c.handoffRules],
        ['Words that go straight to a person', c.escalationKeywords.join(', ')],
        ['Answers only from knowledge', c.strict ? 'Yes' : 'The older way'],
      ]
    : [];
  return (
    <Modal title={`Version ${version.number}`} onClose={onClose} wide>
      {q.error ? <Alert>{errorMessage(q.error)}</Alert> : !c ? <Spinner /> : (
        <dl className="space-y-3 text-sm">{rows.filter(([, v]) => v).map(([l, v]) => <div key={l}><dt className="text-xs text-slate-500">{l}</dt><dd className="break-words whitespace-pre-wrap text-slate-800">{v}</dd></div>)}</dl>
      )}
    </Modal>
  );
}
