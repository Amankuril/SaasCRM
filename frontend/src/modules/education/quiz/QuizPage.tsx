import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Dices, FileDown, KeyRound, Library, Pencil, Plus, Printer, Send, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { TellBox, TextArea, toldText, type Told } from '../academic/parts';
import { Actions, Pager, useEdu, useEducation, whenLabel } from '../shared';
import { BankFilters, NO_FILTER, QuestionForm, given, type Bank } from './QuestionsPage';
import { QuizForm, type QuizFull } from './QuizzesPage';
import { ScanSheets } from './ScanSheets';
import { LETTERS, LetterPick, QuestionBody, QuestionImage, QuizBadge, answerText, type Question, type Quiz, type QuizItem } from './shared';

type Put = { id: string; marks: number; negative: number } | { questionId: string; marks: number; negative: number } | { options: number; answer: number[]; marks: number; negative: number };
const keep = (i: QuizItem): Put => ({ id: i.id, marks: i.marks, negative: i.negative });
const num = (n: number) => String(Math.round(n * 100) / 100);

export function QuizPage() {
  const { quizId = '' } = useParams();
  const { base, home, tz, key, marks, refresh, workspace } = useEducation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const q = useEdu<QuizFull>(`/quizzes/${quizId}`);
  const [tab, setTab] = useState<'questions' | 'sheets' | 'results' | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'publish' | 'result' | 'print' | null>(null);
  const url = `${base}/quizzes/${quizId}`;
  const saved = (r: QuizFull) => (client.setQueryData(key(`/quizzes/${quizId}`), r), refresh());
  const act = useMutation({ mutationFn: (what: 'unpublish' | 'results/hide') => api.post(`${url}/${what}`), onSuccess: refresh, onError: toast.error });
  const close = useMutation({ meta: { done: tr('The test is closed') }, mutationFn: () => api.patch<QuizFull>(url, { closesAt: new Date().toISOString() }), onSuccess: saved, onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(url), onSuccess: () => (refresh(), navigate(`${home}/education/quizzes`)), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this test')} onRetry={() => void q.refetch()} />;
  const { quiz, items } = q.data;
  const draft = !quiz.publishedAt;
  const out = !!quiz.resultsAt;
  const now = tab ?? (draft ? 'questions' : quiz.mode === 'omr' && !out ? 'sheets' : 'results');
  return (
    <>
      <PageHeader
        title={quiz.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <QuizBadge quiz={quiz} />
            {[quiz.mode === 'omr' ? tr('OMR sheet') : tr('Online'), quiz.batches.map((b) => b.name).join(', '), quiz.subject?.name, quiz.mode === 'omr' ? whenLabel(quiz.opensAt, tz) : tr('{from} to {to}', { from: whenLabel(quiz.opensAt, tz), to: whenLabel(quiz.closesAt, tz) }), tr('{n} minutes', { n: quiz.minutes })].filter(Boolean).join(' · ')}
          </span>
        }
        actions={
          marks && (
            <>
              <Button variant="secondary" onClick={() => setDialog('edit')}>
                <Pencil className="size-4" /> {tr('Edit')}
              </Button>
              {draft ? (
                <Button disabled={!items.length} onClick={() => setDialog('publish')}>
                  {tr('Publish the test')}
                </Button>
              ) : out ? (
                <>
                  <Button variant="secondary" loading={act.isPending} onClick={() => confirmThen(tr('Take the result back? Families no longer see it until you publish it again.'), () => act.mutate('results/hide'), 'Take back')}>
                    <Undo2 className="size-4" /> {tr('Take back')}
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog('result')}>
                    <Send className="size-4" /> {tr('Send the marks')}
                  </Button>
                </>
              ) : (
                <>
                  {quiz.mode === 'online' && quiz.state === 'open' && (
                    <Button variant="secondary" loading={close.isPending} onClick={() => confirmThen(tr('Close the test now? Nobody can start it any more. Those who are writing can finish.'), () => close.mutate(), 'Close now')}>
                      {tr('Close now')}
                    </Button>
                  )}
                  {quiz.taken > 0 && (quiz.mode === 'omr' || quiz.state === 'closed') && <Button onClick={() => setDialog('result')}>{tr('Publish the result')}</Button>}
                </>
              )}
            </>
          )
        }
      />
      {quiz.mode === 'online' && draft && (
        <div className="mb-4">
          <Alert tone="info">
            {workspace.institute?.portal ? tr('Students take the test in the parent portal. Ask the families to sign in there once before the test day.') : tr('The parent portal is switched off. Online tests need it: switch it on under Settings > Institute.')}
          </Alert>
        </div>
      )}
      {!draft && (
        <div className="mb-4">
          <Tabs
            label={quiz.name}
            value={now}
            onChange={setTab}
            tabs={[...(quiz.mode === 'omr' ? [{ value: 'sheets' as const, label: tr('OMR sheets') }] : []), { value: 'results' as const, label: tr('Results'), count: quiz.taken }, { value: 'questions' as const, label: tr('Questions'), count: items.length }]}
          />
        </div>
      )}
      {now === 'questions' ? <Items quiz={quiz} items={items} url={url} onSaved={saved} onPrint={() => setDialog('print')} /> : now === 'sheets' ? <ScanSheets quizId={quiz.id} name={quiz.name} closed={out} /> : <ResultsView quiz={quiz} url={url} />}
      {marks && (
        <div className="mt-4 flex flex-wrap gap-2">
          {!draft && !quiz.taken && (
            <Button variant="ghost" loading={act.isPending} onClick={() => act.mutate('unpublish')}>
              <Undo2 className="size-4" /> {tr('Take the test back to change it')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => confirmThen(quiz.taken ? tr('Delete {name} with the answers and marks of {n} students? This cannot be undone.', { name: quiz.name, n: quiz.taken }) : tr('Delete {name}? This cannot be undone.', { name: quiz.name }), () => remove.mutate())}>
            <Trash2 className="size-4" /> {tr('Delete test')}
          </Button>
        </div>
      )}
      {dialog === 'edit' && <QuizForm quiz={quiz} onClose={() => setDialog(null)} onSaved={(r) => (saved(r), setDialog(null))} />}
      {dialog === 'publish' && <PublishDialog quiz={quiz} url={url} what="test" onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog === 'result' && <PublishDialog quiz={quiz} url={url} what="result" onClose={() => setDialog(null)} onSaved={refresh} />}
      {dialog === 'print' && <PaperPrint quiz={quiz} items={items} onClose={() => setDialog(null)} />}
    </>
  );
}

function PublishDialog({ quiz, url, what, onClose, onSaved }: { quiz: Quiz; url: string; what: 'test' | 'result'; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [tell, setTell] = useState(false);
  const again = what === 'result' && !!quiz.resultsAt;
  const save = useMutation({
    mutationFn: () => api.post<{ told: Told | null }>(`${url}/${what === 'test' ? 'publish' : 'results/publish'}`, { tell: tell || again }),
    onSuccess: (r) => {
      onSaved();
      onClose();
      toast.success([!again && (what === 'test' ? tr('The test is published.') : tr('The result is published.')), toldText(r.told)].filter(Boolean).join(' '));
    },
  });
  return (
    <Modal title={again ? tr('Send the marks') : what === 'test' ? tr('Publish the test') : tr('Publish the result')} onClose={onClose}>
      <div className="space-y-4 text-sm text-slate-700">
        <p>
          {what === 'test'
            ? quiz.mode === 'omr'
              ? tr('The questions are then fixed, and you can print the sheets. You can still correct a wrong answer key later.')
              : tr('The questions are then fixed, and students see the test in the portal. They can start it only between the two times.')
            : again
              ? tr('Parents who were told already get no second message.')
              : tr('Students see marks, rank and right answers in the portal, and the marks are added to the class tests and report cards.')}
        </p>
        {!again && (what === 'result' || quiz.mode === 'online') && <TellBox checked={tell} onChange={setTell} label={what === 'test' ? tr('Tell the families on WhatsApp, with the link to the test') : tr('Send marks and rank to the parents on WhatsApp')} />}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            {again ? tr('Send') : tr('Publish')}
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}

// ---- Questions ----

function Items({ quiz, items, url, onSaved, onPrint }: { quiz: Quiz; items: QuizItem[]; url: string; onSaved: (r: QuizFull) => void; onPrint: () => void }) {
  const { marks: may } = useEducation();
  const toast = useToast();
  const [open, setOpen] = useState<'bank' | 'random' | 'new' | 'key' | QuizItem | null>(null);
  const last = items.at(-1);
  const [p, setP] = useState({ marks: num(last?.marks ?? 4), negative: num(last?.negative ?? 1) });
  const draft = !quiz.publishedAt && may;
  const save = useMutation({ mutationFn: (list: Put[]) => api.put<QuizFull>(`${url}/items`, { items: list }), onSuccess: onSaved, onError: toast.error });
  const points = { marks: Number(p.marks) || 1, negative: Number(p.negative) || 0 };
  const add = (list: Put[]) => save.mutateAsync([...items.map(keep), ...list]).then(() => setOpen(null));
  const addBank = (qs: Question[]) => add(qs.map((x) => ({ questionId: x.id, ...points })));
  const move = (i: number, by: number) => {
    const next = items.map(keep);
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    save.mutate(next);
  };
  const one = (i: number, field: 'marks' | 'negative', v: string) => {
    const n = Number(v);
    if (v === '' || Number.isNaN(n) || n === items[i]![field]) return;
    save.mutate(items.map((x, k) => (k === i ? { ...keep(x), [field]: n } : keep(x))));
  };
  const taken = new Set(items.flatMap((i) => (i.questionId ? [i.questionId] : [])));
  return (
    <div className="space-y-4">
      {draft && (
        <Card className="flex flex-wrap items-end gap-3 p-4">
          <Field label={tr('Marks for a right answer')} htmlFor="qi-marks">
            <Input id="qi-marks" type="number" min={0.25} step="any" className="w-28" value={p.marks} onChange={(e) => setP({ ...p, marks: e.target.value })} />
          </Field>
          <Field label={tr('Minus for a wrong one')} htmlFor="qi-minus">
            <Input id="qi-minus" type="number" min={0} step="any" className="w-28" value={p.negative} onChange={(e) => setP({ ...p, negative: e.target.value })} />
          </Field>
          {items.length > 0 && (
            <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(items.map((i) => ({ id: i.id, ...points })))}>
              {tr('Use for all questions')}
            </Button>
          )}
        </Card>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {draft && (
          <>
            <Button onClick={() => setOpen('bank')}>
              <Library className="size-4" /> {tr('Add from the bank')}
            </Button>
            <Button variant="secondary" onClick={() => setOpen('new')}>
              <Plus className="size-4" /> {tr('New question')}
            </Button>
            <Button variant="secondary" onClick={() => setOpen('random')}>
              <Dices className="size-4" /> {tr('Pick at random')}
            </Button>
            {quiz.mode === 'omr' && (
              <Button variant="secondary" onClick={() => setOpen('key')}>
                <KeyRound className="size-4" /> {tr('Only the answer key')}
              </Button>
            )}
          </>
        )}
        {items.some((i) => i.text) && (
          <Button variant="secondary" onClick={onPrint}>
            <Printer className="size-4" /> {tr('Question paper')}
          </Button>
        )}
        {items.length > 0 && <span className="ml-auto text-sm text-slate-600">{tr('{n} questions, {max} marks', { n: items.length, max: num(quiz.maxMarks) })}</span>}
      </div>
      <Card className="overflow-hidden">
        {items.length ? (
          <ol className="divide-y divide-slate-100">
            {items.map((x, i) => (
              <li key={x.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-4 sm:flex-nowrap">
                <span className="w-8 shrink-0 text-sm font-semibold text-slate-500 tabular-nums">{i + 1}.</span>
                <div className="min-w-0 flex-1 basis-56">
                  <QuestionBody q={x}>{x.bonus && <Badge tone="amber">{tr('Full marks for everybody')}</Badge>}</QuestionBody>
                </div>
                {draft ? (
                  <span className="flex shrink-0 items-center gap-1 max-sm:pl-11">
                    <Input key={`m${x.marks}`} aria-label={tr('Marks of question {n}', { n: i + 1 })} type="number" step="any" min={0.25} className="w-18 px-2 text-center" defaultValue={num(x.marks)} onBlur={(e) => one(i, 'marks', e.target.value)} />
                    <Input key={`n${x.negative}`} aria-label={tr('Minus of question {n}', { n: i + 1 })} type="number" step="any" min={0} className="w-18 px-2 text-center" defaultValue={num(x.negative)} onBlur={(e) => one(i, 'negative', e.target.value)} />
                    <Button variant="ghost" className="px-1.5" disabled={!i || save.isPending} aria-label={tr('Move up')} onClick={() => move(i, -1)}>
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button variant="ghost" className="px-1.5" disabled={i === items.length - 1 || save.isPending} aria-label={tr('Move down')} onClick={() => move(i, 1)}>
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button variant="ghost" className="px-1.5" disabled={save.isPending} aria-label={tr('Remove question {n}', { n: i + 1 })} onClick={() => save.mutate(items.filter((_, k) => k !== i).map(keep))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-2 text-sm text-slate-600 max-sm:pl-11">
                    {`+${num(x.marks)} / -${num(x.negative)}`}
                    {may && (
                      <Button variant="ghost" onClick={() => setOpen(x)}>
                        {tr('Correct the key')}
                      </Button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState icon={<Library className="size-5" />} title={tr('No questions in this test yet')}>
            {quiz.mode === 'omr' ? tr('Add them from the bank, or only the answer key when the question paper exists already.') : tr('Add them from the bank, or write new ones.')}
          </EmptyState>
        )}
      </Card>
      {open === 'bank' && <BankPick taken={taken} omr={quiz.mode === 'omr'} subjectId={quiz.subject?.id ?? ''} busy={save.isPending} onClose={() => setOpen(null)} onAdd={addBank} />}
      {open === 'random' && <RandomPick taken={taken} omr={quiz.mode === 'omr'} subjectId={quiz.subject?.id ?? ''} onClose={() => setOpen(null)} onAdd={addBank} />}
      {open === 'new' && <QuestionForm question={null} start={{ subjectId: quiz.subject?.id ?? '' }} options={quiz.mode === 'omr'} onClose={() => setOpen(null)} onSaved={(x) => save.mutate([...items.map(keep), { questionId: x.id, ...points }])} />}
      {open === 'key' && <KeyDialog from={items.length} busy={save.isPending} onClose={() => setOpen(null)} onAdd={(list) => add(list.map((x) => ({ ...x, ...points })))} />}
      {open && typeof open === 'object' && <CorrectDialog item={open} n={items.indexOf(items.find((i) => i.id === open.id)!) + 1} taken={quiz.taken} url={url} onClose={() => setOpen(null)} onSaved={(r) => (onSaved(r), setOpen(null))} />}
    </div>
  );
}

function BankPick({ taken, omr, subjectId, busy, onClose, onAdd }: { taken: Set<string>; omr: boolean; subjectId: string; busy: boolean; onClose: () => void; onAdd: (q: Question[]) => void }) {
  const [f, setF] = useState({ ...NO_FILTER, subjectId });
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<Question[]>([]);
  const q = useEdu<Bank>(`/questions?${new URLSearchParams({ ...given(f), ...(omr ? { options: '1' } : {}), page: String(page) })}`);
  const toggle = (x: Question) => setChosen((c) => (c.some((y) => y.id === x.id) ? c.filter((y) => y.id !== x.id) : [...c, x]));
  const free = q.data?.questions.filter((x) => !taken.has(x.id)) ?? [];
  const allOn = free.length > 0 && free.every((x) => chosen.some((c) => c.id === x.id));
  return (
    <Modal title={tr('Add from the bank')} onClose={onClose} wide>
      <BankFilters value={f} onChange={(v) => (setF(v), setPage(1))} chapters={q.data?.chapters ?? []} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the questions')} onRetry={() => void q.refetch()} />
      ) : q.data.questions.length ? (
        <>
          <button type="button" className="mb-2 text-sm font-medium text-brand-700 hover:underline disabled:opacity-50" disabled={!free.length} onClick={() => setChosen(allOn ? chosen.filter((c) => !free.some((x) => x.id === c.id)) : [...chosen, ...free.filter((x) => !chosen.some((c) => c.id === x.id))])}>
            {allOn ? tr('Choose none of this page') : tr('Choose all of this page')}
          </button>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {q.data.questions.map((x) => {
              const inTest = taken.has(x.id);
              return (
                <li key={x.id}>
                  <label className={cn('flex gap-3 px-3 py-3', inTest ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50')}>
                    <input type="checkbox" className="mt-0.5 size-4 shrink-0" disabled={inTest} checked={inTest || chosen.some((c) => c.id === x.id)} onChange={() => toggle(x)} />
                    <QuestionBody q={x}>{inTest && <Badge>{tr('In the test already')}</Badge>}</QuestionBody>
                  </label>
                </li>
              );
            })}
          </ul>
          <Pager page={q.data.page} pages={q.data.pages} onPage={setPage} />
        </>
      ) : (
        <EmptyState title={tr('No question fits')}>{tr('Add questions to the question bank first, or change the filter.')}</EmptyState>
      )}
      <div className="sticky -bottom-5 -mx-5 mt-4 border-t border-slate-200 bg-surface px-5 py-3 sm:-bottom-6 sm:-mx-6 sm:px-6">
        <Actions>
          <Button variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button disabled={!chosen.length} loading={busy} onClick={() => onAdd(chosen)}>
            {tr('Add {n} questions', { n: chosen.length })}
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}

function RandomPick({ taken, omr, subjectId, onClose, onAdd }: { taken: Set<string>; omr: boolean; subjectId: string; onClose: () => void; onAdd: (q: Question[]) => Promise<void> }) {
  const { base } = useEducation();
  const toast = useToast();
  const [f, setF] = useState({ ...NO_FILTER, subjectId });
  const [count, setCount] = useState('10');
  const q = useEdu<Bank>(`/questions?${new URLSearchParams({ ...given(f), ...(omr ? { options: '1' } : {}) })}`);
  const pick = useMutation({
    mutationFn: async () => {
      const { questions } = await api.post<{ questions: Question[] }>(`${base}/questions/pick`, { ...given(f), ...(omr ? { options: '1' } : {}), count: Number(count), not: [...taken] });
      if (!questions.length) throw new Error(tr('No other question fits. Change the filter.'));
      await onAdd(questions);
      return questions.length;
    },
    onSuccess: (n) => toast.success(tr('{n} questions added', { n })),
  });
  return (
    <Modal title={tr('Pick at random')} onClose={onClose} wide>
      <BankFilters value={f} onChange={setF} chapters={q.data?.chapters ?? []} />
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), pick.mutate())}>
        <Field label={tr('How many questions?')} htmlFor="rp-n" hint={q.data ? tr('{n} questions fit. Those in the test already are left out.', { n: q.data.total }) : undefined}>
          <Input id="rp-n" type="number" required min={1} max={200} className="w-32" value={count} onChange={(e) => setCount(e.target.value)} />
        </Field>
        {pick.error != null && <Alert>{errorMessage(pick.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={pick.isPending}>
            {tr('Add')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

/** "B C AD" or "1. B 2. C 3. AD": one answer for each question; letters without spaces are one question each. */
export function readKey(text: string, options: number): number[][] {
  const bare = text.toUpperCase().replace(/\d+\s*[.):-]?/g, ' ').trim();
  const parts = /[\s,;]/.test(bare) ? bare.split(/[\s,;]+/) : [...bare];
  return parts.flatMap((p) => {
    const a = [...new Set([...p].map((c) => LETTERS.indexOf(c)).filter((n) => n >= 0 && n < options))].sort();
    return a.length ? [a] : [];
  });
}
function KeyDialog({ from, busy, onClose, onAdd }: { from: number; busy: boolean; onClose: () => void; onAdd: (list: { options: number; answer: number[] }[]) => void }) {
  const [options, setOptions] = useState('4');
  const [count, setCount] = useState('50');
  const [text, setText] = useState('');
  const [key, setKey] = useState<number[][]>([]);
  const n = Math.min(200 - from, Math.max(0, Number(count) || 0));
  const list = Array.from({ length: n }, (_, i) => key[i] ?? []);
  const missing = list.filter((a) => !a.length).length;
  return (
    <Modal title={tr('Only the answer key')} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{tr('For a question paper that exists already. Press the right letters, or type them all at once.')}</p>
        <div className="grid grid-cols-2 gap-4">
          <Field label={tr('Number of questions')} htmlFor="kd-n">
            <Input id="kd-n" type="number" min={1} max={200 - from} value={count} onChange={(e) => setCount(e.target.value)} />
          </Field>
          <Field label={tr('Options for each')} htmlFor="kd-o">
            <Select id="kd-o" value={options} onChange={(e) => setOptions(e.target.value)}>
              {[2, 3, 4, 5, 6].map((o) => (
                <option key={o}>{o}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={tr('Type or paste the key')} htmlFor="kd-t" hint={tr('For example BCAD, or "1. B 2. C 3. AD" where a question has several right options.')}>
          <TextArea
            id="kd-t"
            rows={2}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              const k = readKey(e.target.value, Number(options));
              setKey(k);
              if (k.length) setCount(String(Math.min(200 - from, k.length)));
            }}
          />
        </Field>
        <ol className="grid max-h-80 gap-2 overflow-y-auto sm:grid-cols-2">
          {list.map((a, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <span className="w-9 text-right font-medium text-slate-700 tabular-nums">{from + i + 1}</span>
              <LetterPick count={Number(options)} value={a} multiple onChange={(v) => setKey(list.map((x, k) => (k === i ? v : x)))} label={tr('Question {n}', { n: from + i + 1 })} />
            </li>
          ))}
        </ol>
        {missing > 0 && <p className="text-sm text-slate-600">{tr('{n} questions have no right answer yet.', { n: missing })}</p>}
        <Actions>
          <Button variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button disabled={!n || missing > 0} loading={busy} onClick={() => onAdd(list.map((answer) => ({ options: Number(options), answer })))}>
            {tr('Add {n} questions', { n })}
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}

/** After the test: another right answer, or full marks for a wrong question. */
function CorrectDialog({ item, n, taken, url, onClose, onSaved }: { item: QuizItem; n: number; taken: number; url: string; onClose: () => void; onSaved: (r: QuizFull) => void }) {
  const [f, setF] = useState({ answer: item.answer, number: String(item.number ?? ''), tolerance: String(item.tolerance), bonus: item.bonus });
  const save = useMutation({
    meta: { done: taken ? tr('Saved. All marks were worked out again.') : tr('Saved') },
    mutationFn: () => api.patch<QuizFull>(`${url}/items/${item.id}`, { bonus: f.bonus, ...(item.kind === 'number' ? { number: Number(f.number), tolerance: Number(f.tolerance || 0) } : { answer: f.answer }) }),
    onSuccess: onSaved,
  });
  return (
    <Modal title={tr('Correct question {n}', { n })} onClose={onClose}>
      <div className="space-y-4 text-sm">
        {item.text && <p className="whitespace-pre-wrap text-slate-700">{item.text}</p>}
        {item.kind === 'number' ? (
          <div className="grid grid-cols-2 gap-4">
            <Field label={tr('Right number')} htmlFor="cq-n">
              <Input id="cq-n" type="number" step="any" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
            </Field>
            <Field label={tr('May differ by')} htmlFor="cq-t">
              <Input id="cq-t" type="number" step="any" min={0} value={f.tolerance} onChange={(e) => setF({ ...f, tolerance: e.target.value })} />
            </Field>
          </div>
        ) : (
          <div>
            <p className="mb-1.5 font-medium text-slate-700">{tr('Right answer')}</p>
            <LetterPick count={item.options.length} value={f.answer} multiple={item.kind === 'multiple'} onChange={(answer) => setF({ ...f, answer })} label={tr('Right answer')} />
          </div>
        )}
        <TellBox checked={f.bonus} onChange={(bonus) => setF({ ...f, bonus })} label={tr('The question was wrong: give everybody the full marks')} />
        {taken > 0 && <p className="text-slate-600">{tr('Marks and ranks of {n} students are worked out again. Nobody gets a message.', { n: taken })}</p>}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button disabled={item.kind === 'number' ? f.number === '' : !f.answer.length} loading={save.isPending} onClick={() => save.mutate()}>
            {tr('Save')}
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}

/** The question paper on A4, in two columns, with or without the answers. */
function PaperPrint({ quiz, items, onClose }: { quiz: Quiz; items: QuizItem[]; onClose: () => void }) {
  const { workspace } = useEducation();
  const [key, setKey] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="zc-sheet fixed inset-0 z-50 overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={tr('Question paper')}>
      <div className="no-print mx-auto mb-4 flex max-w-4xl flex-wrap items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3 shadow-xl">
        <h2 className="font-semibold text-ink">{tr('Question paper')}</h2>
        <span className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={key} onChange={(e) => setKey(e.target.checked)} /> {tr('With the answers')}
          </label>
          <Button onClick={() => window.print()} autoFocus>
            <Printer className="size-4" /> {tr('Print or save as PDF')}
          </Button>
          <Button variant="ghost" onClick={onClose} aria-label={tr('Close')}>
            <X className="size-4" />
          </Button>
        </span>
      </div>
      <div className="zc-paper mx-auto max-w-4xl p-8 text-[13px] leading-snug print:p-0">
        <header className="mb-4 border-b-2 border-[#11212d] pb-3 text-center">
          <p className="text-lg font-bold">{workspace.name}</p>
          <p className="text-base font-semibold">{[quiz.name, quiz.subject?.name].filter(Boolean).join(' · ')}</p>
          <p>{`${tr('{n} minutes', { n: quiz.minutes })} · ${tr('{n} questions, {max} marks', { n: items.length, max: num(quiz.maxMarks) })}`}</p>
          {quiz.instructions && <p className="mt-2 text-left whitespace-pre-wrap">{quiz.instructions}</p>}
        </header>
        <ol className="gap-8 sm:columns-2 print:columns-2">
          {items.map((x, i) => (
            <li key={x.id} className="mb-4 break-inside-avoid">
              <p className="whitespace-pre-wrap">
                <b>{i + 1}.</b> {x.text} <span className="text-[11px]">{`[+${num(x.marks)}${x.negative ? `, -${num(x.negative)}` : ''}]`}</span>
              </p>
              {x.imageId && <QuestionImage id={x.imageId} className="my-1 max-h-48" />}
              {x.text && x.kind !== 'number' && (
                <ul className="mt-1 pl-4">
                  {x.options.map((o, k) => (
                    <li key={k} className={cn(key && x.answer.includes(k) && 'font-bold')}>{`(${LETTERS[k]}) ${o}`}</li>
                  ))}
                </ul>
              )}
              {key && <p className="mt-1 pl-4 font-bold">{tr('Answer: {x}', { x: answerText(x) })}</p>}
            </li>
          ))}
        </ol>
      </div>
    </div>,
    document.body,
  );
}

// ---- Results ----

interface Row {
  studentId: string;
  name: string;
  number: number;
  batch: string;
  state: 'done' | 'running' | 'missing';
  score: number | null;
  correct: number;
  wrong: number;
  blank: number;
  left: number;
  rank: number | null;
  batchRank: number | null;
}
interface Results {
  rows: Row[];
  average: number | null;
  best: number | null;
  items: (QuizItem & { right: number; wrong: number; blank: number; chosen: number[] })[];
}
function ResultsView({ quiz, url }: { quiz: Quiz; url: string }) {
  const { home } = useEducation();
  const toast = useToast();
  const q = useEdu<Results>(`/quizzes/${quiz.id}/results`);
  const [open, setOpen] = useState<Row | null>(null);
  const excel = useMutation({ mutationFn: () => api.download(`${url}/results.xlsx`, 'test-result.xlsx'), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the results')} onRetry={() => void q.refetch()} />;
  const { rows, items, average, best } = q.data;
  const done = rows.filter((r) => r.state === 'done').length;
  const many = quiz.batches.length > 1;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-3">
        {[
          [tr('Have taken it'), `${done} / ${rows.length}`],
          [tr('Average'), average === null ? '-' : `${num(average)} / ${num(quiz.maxMarks)}`],
          [tr('Best'), best === null ? '-' : `${num(best)} / ${num(quiz.maxMarks)}`],
        ].map(([label, value]) => (
          <Card key={label} className="p-4">
            <p className="text-xs text-slate-500 sm:text-sm">{label}</p>
            <p className="mt-1 text-lg font-semibold text-ink tabular-nums sm:text-2xl">{value}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <h2 className="font-semibold text-ink">{tr('Marks and ranks')}</h2>
          {done > 0 && (
            <Button variant="secondary" loading={excel.isPending} onClick={() => excel.mutate()}>
              <FileDown className="size-4" /> Excel
            </Button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="px-4 py-2 font-medium">{tr('Rank')}</th>
                <th className="px-2 py-2 font-medium">{tr('Student')}</th>
                <th className="px-2 py-2 text-right font-medium">{tr('Marks')}</th>
                <th className="px-2 py-2 text-right font-medium max-sm:hidden">{tr('Right')}</th>
                <th className="px-2 py-2 text-right font-medium max-sm:hidden">{tr('Wrong')}</th>
                <th className="px-2 py-2 text-right font-medium max-sm:hidden">{tr('Blank')}</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.studentId}>
                  <td className="px-4 py-2.5 font-semibold text-ink tabular-nums">{r.rank ?? '-'}</td>
                  <td className="px-2 py-2.5">
                    <Link to={`${home}/education/students/${r.studentId}`} className="font-medium text-slate-800 hover:underline">
                      {r.name}
                    </Link>
                    <span className="block text-xs text-slate-500">{[`#${r.number}`, many && r.batch, many && r.batchRank && tr('rank {n} in the batch', { n: r.batchRank }), r.left > 0 && tr('left the page {n} times', { n: r.left })].filter(Boolean).join(' · ')}</span>
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums">{r.state === 'done' ? <b className="font-semibold text-ink">{num(r.score ?? 0)}</b> : r.state === 'running' ? <Badge tone="blue">{tr('Writing')}</Badge> : <Badge>{quiz.mode === 'omr' ? tr('No sheet yet') : tr('Not taken')}</Badge>}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600 tabular-nums max-sm:hidden">{r.state === 'done' ? r.correct : ''}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600 tabular-nums max-sm:hidden">{r.state === 'done' ? r.wrong : ''}</td>
                  <td className="px-2 py-2.5 text-right text-slate-600 tabular-nums max-sm:hidden">{r.state === 'done' ? r.blank : ''}</td>
                  <td className="px-4 py-2.5 text-right">
                    {r.state === 'done' && (
                      <Button variant="ghost" onClick={() => setOpen(r)}>
                        {tr('Open')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="px-4 py-6 text-center text-sm text-slate-500">{tr('There are no students in this batch yet.')}</p>}
        </div>
      </Card>
      {done > 0 && (
        <Card className="overflow-hidden">
          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="font-semibold text-ink">{tr('Question by question')}</h2>
            <p className="text-sm text-slate-600">{tr('What the class found hard. The numbers behind the letters say how many chose them.')}</p>
          </div>
          <ol className="divide-y divide-slate-100">
            {items.map((x, i) => {
              const share = Math.round((x.right / Math.max(1, x.right + x.wrong + x.blank)) * 100);
              return (
                <li key={x.id} className="grid gap-x-6 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[1fr_16rem]">
                  <div className="min-w-0">
                    <p className="line-clamp-2 text-ink">
                      <b className="font-semibold">{i + 1}.</b> {x.text}
                    </p>
                    <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-slate-600">{x.kind === 'number' ? tr('Answer: {x}', { x: answerText(x) }) : x.chosen.map((n, o) => <span key={o} className={cn(x.answer.includes(o) && 'font-semibold text-emerald-700')}>{`${LETTERS[o]}: ${n}`}</span>)}</p>
                  </div>
                  <div>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-brand-600" style={{ width: `${share}%` }} />
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{tr('{p}% right, {wrong} wrong, {blank} blank', { p: share, wrong: x.wrong, blank: x.blank })}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      )}
      {open && <StudentDialog row={open} quiz={quiz} url={url} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Reviewed extends QuizItem {
  chosen: number[];
  given: number | null;
  state: 'right' | 'wrong' | 'blank';
  got: number;
}
function StudentDialog({ row, quiz, url, onClose }: { row: Row; quiz: Quiz; url: string; onClose: () => void }) {
  const { marks, refresh } = useEducation();
  const toast = useToast();
  const q = useEdu<{ score: number; maxMarks: number; items: Reviewed[] }>(`/quizzes/${quiz.id}/students/${row.studentId}`);
  const again = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${url}/students/${row.studentId}`), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  return (
    <Modal title={`${row.name}: ${num(row.score ?? 0)} / ${num(quiz.maxMarks)}`} onClose={onClose} wide>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the answers')} onRetry={() => void q.refetch()} />
      ) : (
        <ol className="divide-y divide-slate-100">
          {q.data.items.map((x, i) => (
            <li key={x.id} className="flex items-start gap-3 py-2.5 text-sm">
              <span className="w-8 shrink-0 font-semibold text-slate-500 tabular-nums">{i + 1}.</span>
              <span className="min-w-0 flex-1">
                {x.text && <span className="line-clamp-2 block text-ink">{x.text}</span>}
                <span className="block text-slate-600">
                  {tr('Chose: {x}', { x: x.kind === 'number' ? (x.given ?? '-') : x.chosen.map((o) => LETTERS[o]).join(', ') || '-' })} · {tr('Right: {x}', { x: answerText(x) })}
                </span>
              </span>
              <Badge tone={x.got > 0 ? 'green' : x.state === 'blank' ? 'gray' : 'red'}>{`${x.got > 0 ? '+' : ''}${num(x.got)}`}</Badge>
            </li>
          ))}
        </ol>
      )}
      {marks && !quiz.resultsAt && (
        <div className="mt-4 border-t border-slate-100 pt-4">
          <Button variant="secondary" loading={again.isPending} onClick={() => confirmThen(quiz.mode === 'omr' ? tr('Delete this sheet? You can read it again.') : tr('Delete these answers so that {name} can take the test again?', { name: row.name }), () => again.mutate())}>
            <Undo2 className="size-4" /> {quiz.mode === 'omr' ? tr('Delete this sheet') : tr('Let the student take it again')}
          </Button>
        </div>
      )}
    </Modal>
  );
}
