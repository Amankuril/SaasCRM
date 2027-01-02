import { useMutation } from '@tanstack/react-query';
import { MonitorCheck, Plus, ScanLine, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Modal } from '../../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { zonedLocalToIso } from '../../../lib/options';
import { BatchChoice, SubjectField, TextArea } from '../academic/parts';
import { ExamsNav } from '../exams/shared';
import { Actions, useBatches, useEdu, useEducation, whenLabel } from '../shared';
import { OffNote, QuizBadge, localIn, type Quiz, type QuizItem, type QuizMessages } from './shared';
import type { PrivateFile } from '../academic/parts';

export interface QuizFull {
  quiz: Quiz;
  items: QuizItem[];
  papers: PrivateFile[];
  messages: QuizMessages;
}

/** Online tests in the parent portal, and tests on OMR sheets. */
export function QuizzesPage() {
  const { home, marks, tz } = useEducation();
  const navigate = useNavigate();
  const [batchId, setBatchId] = useState('');
  const [adding, setAdding] = useState(false);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ quizzes: Quiz[]; messages: QuizMessages }>(`/quizzes${batchId ? `?batchId=${batchId}` : ''}`);
  return (
    <>
      <PageHeader
        title={tr('Online and OMR tests')}
        description={tr('Students take the test on a phone, or on an OMR sheet that you scan with yours. Marks and ranks come by themselves.')}
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setAdding(true)}>
              <Plus className="size-4" /> {tr('New test')}
            </Button>
          )
        }
      />
      <ExamsNav />
      <Select className="mb-4 w-full sm:w-72" aria-label={tr('Batch')} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
        <option value="">{tr('All batches')}</option>
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the tests')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.quizzes.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.quizzes.map((x) => (
                <li key={x.id}>
                  <Link to={`${home}/education/quizzes/${x.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-slate-50">
                    <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600">{x.mode === 'omr' ? <ScanLine className="size-4" aria-label="OMR" /> : <Smartphone className="size-4" aria-label={tr('Online')} />}</span>
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">{x.name}</span>
                      <span className="block text-xs text-slate-500">{[x.batches.map((b) => b.name).join(', '), whenLabel(x.opensAt, tz), tr('{n} questions', { n: x.questions })].join(' · ')}</span>
                    </span>
                    {x.toMark > 0 && <Badge tone="amber">{tr('{n} to mark', { n: x.toMark })}</Badge>}
                    {x.taken > 0 && <span className="text-xs text-slate-600">{tr('Taken by {n}', { n: x.taken })}</span>}
                    <QuizBadge quiz={x} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<MonitorCheck className="size-5" />} title={tr('No online tests yet')}>
              {batches.length ? tr('Make a test, add questions and publish it.') : tr('Tests belong to a batch. There is no batch yet.')}
            </EmptyState>
          )}
        </Card>
      )}
      {adding && <QuizForm quiz={null} initial={batchId} messages={q.data?.messages} onClose={() => setAdding(false)} onSaved={(r) => navigate(`${home}/education/quizzes/${r.quiz.id}`)} />}
    </>
  );
}

/** Name, batches and time. Once published, only the words and the closing time can change. */
export function QuizForm({ quiz, initial = '', messages, onClose, onSaved }: { quiz: Quiz | null; initial?: string; messages?: QuizMessages; onClose: () => void; onSaved: (r: QuizFull) => void }) {
  const { base, tz, refresh, workspace } = useEducation();
  const day = (h: number) => localIn(new Date(Math.ceil((Date.now() + h * 3_600_000) / 900_000) * 900_000).toISOString(), tz);
  const [f, setF] = useState(
    quiz
      ? { name: quiz.name, mode: quiz.mode, batchIds: quiz.batches.map((b) => b.id), subjectId: quiz.subject?.id ?? '', instructions: quiz.instructions, opens: localIn(quiz.opensAt, tz), closes: localIn(quiz.closesAt, tz), minutes: String(quiz.minutes), shuffle: quiz.shuffle, show: quiz.show, onPhone: quiz.onPhone, autoResult: quiz.autoResult }
      : { name: '', mode: 'online' as Quiz['mode'], batchIds: initial ? [initial] : ([] as string[]), subjectId: '', instructions: '', opens: day(0), closes: day(24), minutes: '60', shuffle: true, show: 'later' as Quiz['show'], onPhone: true, autoResult: true },
  );
  const live = !!quiz?.publishedAt;
  const online = f.mode === 'online';
  /** Written in the portal, with a clock. */
  const portal = online || f.onPhone;
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const words = { name: f.name, instructions: f.instructions, show: f.show, autoResult: portal && f.autoResult };
      const closesAt = zonedLocalToIso(f.closes, tz);
      if (quiz && live) return api.patch<QuizFull>(`${base}/quizzes/${quiz.id}`, { ...words, ...(quiz.resultsAt || f.closes === localIn(quiz.closesAt, tz) ? {} : { closesAt }) });
      const opensAt = zonedLocalToIso(f.opens, tz);
      // A paper test has one day; its sheets are read whenever there is time.
      const body = { ...words, mode: f.mode, onPhone: !online && f.onPhone, batchIds: f.batchIds, subjectId: f.subjectId || null, opensAt, closesAt: portal ? closesAt : new Date(Date.parse(opensAt) + Number(f.minutes) * 60_000).toISOString(), minutes: Number(f.minutes), shuffle: f.shuffle };
      return quiz ? api.patch<QuizFull>(`${base}/quizzes/${quiz.id}`, body) : api.post<QuizFull>(`${base}/quizzes`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r)),
  });
  const err = (x: string) => fieldError(save.error, x);
  return (
    <Modal title={quiz ? tr('Edit test') : tr('New test')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {!quiz && (
          <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label={tr('How do students take it?')}>
            {([['online', Smartphone, 'Online', 'Questions on a phone or computer: options, numbers, written answers and photos.'], ['omr', ScanLine, 'OMR sheet', 'A question paper with circles to fill: on the phone, or on printed sheets.']] as const).map(([mode, Icon, title, text]) => (
              <button key={mode} type="button" role="radio" aria-checked={f.mode === mode} onClick={() => setF({ ...f, mode })} className={cn('flex gap-3 rounded-2xl border p-4 text-left', f.mode === mode ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200 hover:border-slate-300')}>
                <Icon className="size-5 shrink-0 text-brand-700" aria-hidden />
                <span>
                  <span className="block text-sm font-semibold text-ink">{tr(title)}</span>
                  <span className="block text-xs text-slate-600">{tr(text)}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {!online && !live && (
          <Field label={tr('Where do students fill the circles?')} htmlFor="qz-fill">
            <Select id="qz-fill" value={f.onPhone ? 'phone' : 'paper'} onChange={(e) => setF({ ...f, onPhone: e.target.value === 'phone' })}>
              <option value="phone">{tr('On their phone, in the portal')}</option>
              <option value="paper">{tr('On printed sheets that I scan')}</option>
            </Select>
          </Field>
        )}
        {portal && !live && !workspace.institute?.portal && <Alert tone="info">{tr('The parent portal is switched off. Online tests need it: switch it on under Settings > Institute.')}</Alert>}
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
          <Field label={tr('Name')} htmlFor="qz-name" error={err('name')}>
            <Input id="qz-name" required autoFocus maxLength={120} placeholder={tr('Mock test 1')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          {!live && <SubjectField id="qz-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={err('subjectId')} batchIds={f.batchIds} />}
        </div>
        {!live && <BatchChoice value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />}
        <div className="grid gap-4 sm:grid-cols-3">
          {!live && (
            <Field label={portal ? tr('Can be started from') : tr('Day and time')} htmlFor="qz-opens" error={err('opensAt')}>
              <Input id="qz-opens" type="datetime-local" required value={f.opens} onChange={(e) => setF({ ...f, opens: e.target.value })} />
            </Field>
          )}
          {portal && !quiz?.resultsAt && (
            <Field label={tr('Closes at')} htmlFor="qz-closes" error={err('closesAt')}>
              <Input id="qz-closes" type="datetime-local" required value={f.closes} onChange={(e) => setF({ ...f, closes: e.target.value })} />
            </Field>
          )}
          {!live && (
            <Field label={tr('Time in minutes')} htmlFor="qz-minutes" error={err('minutes')} hint={portal ? tr('The clock runs on the phone. When it is over, the test is handed in by itself.') : undefined}>
              <Input id="qz-minutes" type="number" required min={1} max={600} value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} />
            </Field>
          )}
        </div>
        <Field label={tr('Instructions')} htmlFor="qz-text">
          <TextArea id="qz-text" rows={2} maxLength={3000} value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} />
        </Field>
        {portal && !quiz?.resultsAt && (
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={f.autoResult} onChange={(e) => setF({ ...f, autoResult: e.target.checked })} />
            <span>
              <span className="block font-medium text-ink">{tr('Publish the result by itself and send it on WhatsApp')}</span>
              <span className="block text-slate-600">{tr('As soon as the test has closed. Written answers need your marks first.')}</span>
            </span>
          </label>
        )}
        {portal && !quiz?.resultsAt && f.autoResult && <OffNote what="marks" messages={messages} />}
        {portal && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('Students see their marks')} htmlFor="qz-show" hint={tr('Right answers are shown only after the test has closed.')}>
              <Select id="qz-show" value={f.show} onChange={(e) => setF({ ...f, show: e.target.value as Quiz['show'] })}>
                <option value="later">{tr('When the result is published')}</option>
                <option value="now">{tr('Right after handing in')}</option>
              </Select>
            </Field>
            {!live && online && (
              <label className="flex items-start gap-2 text-sm text-slate-700 sm:mt-7">
                <input type="checkbox" className="mt-0.5" checked={f.shuffle} onChange={(e) => setF({ ...f, shuffle: e.target.checked })} /> {tr('Every student gets the questions in another order')}
              </label>
            )}
          </div>
        )}
        {save.error != null && !['name', 'batchIds', 'subjectId', 'opensAt', 'closesAt', 'minutes'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {quiz ? tr('Save') : tr('Next: questions')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
