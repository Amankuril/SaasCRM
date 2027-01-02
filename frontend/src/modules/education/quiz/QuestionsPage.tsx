import { useMutation } from '@tanstack/react-query';
import { FileQuestion, FileUp, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { SubjectField, TextArea, useSubjects } from '../academic/parts';
import { ExamsNav } from '../exams/shared';
import { Actions, Pager, SearchBox, useEdu, useEducation } from '../shared';
import { KIND, LETTERS, LEVEL, QuestionBody, QuestionImage, type Level, type Question, type QuestionKind } from './shared';

export interface BankFilter {
  q: string;
  subjectId: string;
  chapter: string;
  level: string;
}
export const NO_FILTER: BankFilter = { q: '', subjectId: '', chapter: '', level: '' };
export const given = (f: BankFilter) => Object.fromEntries(Object.entries(f).filter(([, v]) => v)) as Partial<BankFilter>;
export interface Bank {
  questions: Question[];
  total: number;
  page: number;
  pages: number;
  chapters: string[];
}
/** Search, subject, chapter and level: for the bank and for choosing questions of a test. */
export function BankFilters({ value: f, onChange, chapters }: { value: BankFilter; onChange: (f: BankFilter) => void; chapters: string[] }) {
  const subjects = useSubjects().data?.subjects ?? [];
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      <SearchBox placeholder={tr('Search questions')} onSearch={(q) => onChange({ ...f, q })} />
      <Select className="w-full sm:w-44" aria-label={tr('Subject')} value={f.subjectId} onChange={(e) => onChange({ ...f, subjectId: e.target.value, chapter: '' })}>
        <option value="">{tr('All subjects')}</option>
        {subjects.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      <Select className="w-full sm:w-44" aria-label={tr('Chapter')} value={f.chapter} onChange={(e) => onChange({ ...f, chapter: e.target.value })}>
        <option value="">{tr('All chapters')}</option>
        {chapters.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </Select>
      <Select className="w-full sm:w-36" aria-label={tr('Level')} value={f.level} onChange={(e) => onChange({ ...f, level: e.target.value })}>
        <option value="">{tr('All levels')}</option>
        {(Object.keys(LEVEL) as Level[]).map((l) => (
          <option key={l} value={l}>
            {tr(LEVEL[l])}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** All questions of the institute, used again and again in online and OMR tests. */
export function QuestionsPage() {
  const { base, marks, refresh } = useEducation();
  const toast = useToast();
  const [f, setF] = useState(NO_FILTER);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Question | 'new' | 'import' | null>(null);
  const q = useEdu<Bank>(`/questions?${new URLSearchParams({ ...given(f), page: String(page) })}`);
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${base}/questions/${id}`), onSuccess: refresh, onError: toast.error });
  const filtered = Object.values(f).some(Boolean);
  return (
    <>
      <PageHeader
        title={tr('Question bank')}
        description={tr('Write a question once and use it in every online or OMR test.')}
        actions={
          marks && (
            <>
              <Button variant="secondary" onClick={() => setOpen('import')}>
                <FileUp className="size-4" /> {tr('Upload questions')}
              </Button>
              <Button onClick={() => setOpen('new')}>
                <Plus className="size-4" /> {tr('New question')}
              </Button>
            </>
          )
        }
      />
      <ExamsNav />
      <BankFilters value={f} onChange={(v) => (setF(v), setPage(1))} chapters={q.data?.chapters ?? []} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the questions')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <Card className="overflow-hidden">
            {q.data.questions.length ? (
              <ul className="divide-y divide-slate-100">
                {q.data.questions.map((x) => (
                  <li key={x.id} className="flex items-start gap-3 px-4 py-4">
                    <div className="min-w-0 flex-1">
                      <QuestionBody q={x} />
                      <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        {x.subject && <Badge>{x.subject.name}</Badge>}
                        {x.chapter && <Badge>{x.chapter}</Badge>}
                        <Badge tone={x.level === 'hard' ? 'red' : x.level === 'easy' ? 'green' : 'amber'}>{tr(LEVEL[x.level])}</Badge>
                      </p>
                    </div>
                    {marks && (
                      <span className="flex shrink-0 gap-1">
                        <Button variant="ghost" onClick={() => setOpen(x)}>
                          {tr('Edit')}
                        </Button>
                        <Button variant="ghost" className="px-2" aria-label={tr('Delete question')} onClick={() => confirmThen(tr('Delete this question from the bank? Tests that use it keep it.'), () => remove.mutate(x.id))}>
                          <Trash2 className="size-4" />
                        </Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={<FileQuestion className="size-5" />} title={filtered ? tr('No question fits') : tr('No questions yet')}>
                {!filtered && tr('Write one, or upload many at once from Excel or Word.')}
              </EmptyState>
            )}
          </Card>
          {q.data.total > 0 && <p className="mt-3 text-center text-xs text-slate-500">{tr('{n} questions', { n: q.data.total })}</p>}
          <Pager page={q.data.page} pages={q.data.pages} onPage={setPage} />
        </>
      )}
      {open === 'import' && <ImportDialog onClose={() => setOpen(null)} />}
      {open && open !== 'import' && <QuestionForm key={open === 'new' ? 'new' : open.id} question={open === 'new' ? null : open} start={f} onClose={() => setOpen(null)} />}
    </>
  );
}

export function QuestionForm({ question, start, options = false, onClose, onSaved }: { question: Question | null; /** Subject and chapter to begin with. */ start?: Partial<BankFilter>; /** For a sheet: no numbers. */ options?: boolean; onClose: () => void; onSaved?: (q: Question) => void }) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const empty = { kind: 'single' as QuestionKind, text: '', options: ['', '', '', ''], answer: [] as number[], number: '', tolerance: '0', explanation: '', subjectId: start?.subjectId ?? '', chapter: start?.chapter ?? '', level: (start?.level || 'medium') as Level };
  const [f, setF] = useState(question ? { ...question, options: question.options.length ? question.options : ['', '', '', ''], number: question.number === null ? '' : String(question.number), tolerance: String(question.tolerance), subjectId: question.subject?.id ?? '' } : empty);
  const [image, setImage] = useState<File | 'keep' | null>(question?.imageId ? 'keep' : null);
  const [more, setMore] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      const list = f.options.slice(0, f.options.reduce((n, o, i) => (o.trim() ? i + 1 : n), 0));
      const body = { kind: f.kind, text: f.text, options: list, answer: f.answer, number: f.number === '' ? null : Number(f.number), tolerance: Number(f.tolerance || 0), explanation: f.explanation, subjectId: f.subjectId || null, chapter: f.chapter, level: f.level };
      let r = question ? await api.put<{ question: Question }>(`${base}/questions/${question.id}`, body) : await api.post<{ question: Question }>(`${base}/questions`, body);
      const path = `${base}/questions/${r.question.id}/image`;
      if (image instanceof File) r = await api.upload<{ question: Question }>(path, image);
      else if (!image && question?.imageId) r = await api.delete<{ question: Question }>(path);
      return r.question;
    },
    onSuccess: (q) => {
      refresh();
      toast.success(tr('Saved'));
      onSaved?.(q);
      if (!more) return onClose();
      setF({ ...empty, kind: f.kind, subjectId: f.subjectId, chapter: f.chapter, level: f.level });
      setImage(null);
      document.getElementById('qu-text')?.focus();
    },
  });
  const err = (x: string) => fieldError(save.error, x);
  const option = (i: number, v: string) => setF({ ...f, options: f.options.map((o, n) => (n === i ? v : o)) });
  const drop = (i: number) => setF({ ...f, options: f.options.filter((_, n) => n !== i), answer: f.answer.filter((a) => a !== i).map((a) => (a > i ? a - 1 : a)) });
  return (
    <Modal title={question ? tr('Edit question') : tr('New question')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Question')} htmlFor="qu-text" error={err('text')}>
          <TextArea id="qu-text" required autoFocus rows={3} maxLength={5000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
        </Field>
        <div>
          <input ref={file} type="file" hidden accept="image/jpeg,image/png" onChange={(e) => (setImage(e.target.files?.[0] ?? image), (e.target.value = ''))} />
          {image ? (
            <div className="flex items-start gap-2">
              {image === 'keep' ? <QuestionImage id={question!.imageId!} className="max-h-40" /> : <span className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{image.name}</span>}
              <Button type="button" variant="ghost" className="px-2" aria-label={tr('Remove picture')} onClick={() => setImage(null)}>
                <X className="size-4" />
              </Button>
            </div>
          ) : (
            <Button type="button" variant="secondary" onClick={() => file.current?.click()}>
              <ImagePlus className="size-4" /> {tr('Add picture')}
            </Button>
          )}
        </div>
        <Field label={tr('Answer with')} htmlFor="qu-kind">
          <Select id="qu-kind" className="sm:w-64" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as QuestionKind, answer: e.target.value === 'single' ? f.answer.slice(0, 1) : f.answer })}>
            {(Object.keys(KIND) as QuestionKind[]).filter((k) => !options || (k !== 'number' && k !== 'written')).map((k) => (
              <option key={k} value={k}>
                {tr(KIND[k])}
              </option>
            ))}
          </Select>
        </Field>
        {f.kind === 'written' ? (
          <p className="text-sm text-slate-600">{tr('The student writes the answer, or adds photos or a PDF of the page. You read it and give the marks.')}</p>
        ) : f.kind === 'number' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('Right number')} htmlFor="qu-number" error={err('number')}>
              <Input id="qu-number" type="number" step="any" required value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
            </Field>
            <Field label={tr('May differ by')} htmlFor="qu-tolerance" error={err('tolerance')}>
              <Input id="qu-tolerance" type="number" step="any" min={0} value={f.tolerance} onChange={(e) => setF({ ...f, tolerance: e.target.value })} />
            </Field>
          </div>
        ) : (
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-sm font-medium text-slate-700">{f.kind === 'single' ? tr('Options. Tick the right one.') : tr('Options. Tick all that are right.')}</legend>
            {f.options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type={f.kind === 'single' ? 'radio' : 'checkbox'} name="qu-right" className="size-4 shrink-0" aria-label={tr('{x} is right', { x: LETTERS[i]! })} checked={f.answer.includes(i)} onChange={() => setF({ ...f, answer: f.kind === 'single' ? [i] : f.answer.includes(i) ? f.answer.filter((a) => a !== i) : [...f.answer, i] })} />
                <span className="w-4 text-sm font-medium text-slate-600">{LETTERS[i]}</span>
                <Input aria-label={tr('Option {x}', { x: LETTERS[i]! })} maxLength={1000} value={o} onChange={(e) => option(i, e.target.value)} />
                {f.options.length > 2 && (
                  <Button type="button" variant="ghost" className="px-2" aria-label={tr('Remove option {x}', { x: LETTERS[i]! })} onClick={() => drop(i)}>
                    <X className="size-4" />
                  </Button>
                )}
              </div>
            ))}
            {f.options.length < 6 && (
              <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setF({ ...f, options: [...f.options, ''] })}>
                {tr('Add option')}
              </button>
            )}
            {(err('options') ?? err('answer')) && <p className="text-xs text-red-600">{err('options') ?? err('answer')}</p>}
          </fieldset>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <SubjectField id="qu-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={err('subjectId')} />
          <Field label={tr('Chapter')} htmlFor="qu-chapter">
            <Input id="qu-chapter" maxLength={120} value={f.chapter} onChange={(e) => setF({ ...f, chapter: e.target.value })} />
          </Field>
          <Field label={tr('Level')} htmlFor="qu-level">
            <Select id="qu-level" value={f.level} onChange={(e) => setF({ ...f, level: e.target.value as Level })}>
              {(Object.keys(LEVEL) as Level[]).map((l) => (
                <option key={l} value={l}>
                  {tr(LEVEL[l])}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label={f.kind === 'written' ? tr('Model answer') : tr('Explanation')} htmlFor="qu-why" hint={tr('Students see it with the result.')}>
          <TextArea id="qu-why" rows={2} maxLength={5000} value={f.explanation} onChange={(e) => setF({ ...f, explanation: e.target.value })} />
        </Field>
        {save.error != null && !['text', 'options', 'answer', 'number', 'tolerance', 'subjectId'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          {!question && (
            <Button type="submit" variant="secondary" loading={save.isPending && more} onClick={() => setMore(true)}>
              {tr('Save and write the next')}
            </Button>
          )}
          <Button type="submit" loading={save.isPending && !more} onClick={() => setMore(false)}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

interface Report {
  added: number;
  same: number;
  problems: { at: string; text: string }[];
  unknownSubjects: string[];
  preview: { text: string; options: string[]; answer: number[]; number: number | null }[];
}
/** Excel, CSV, Word or text: first shown, then saved. */
function ImportDialog({ onClose }: { onClose: () => void }) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ subjectId: '', chapter: '' });
  const url = (check: boolean) => `${base}/questions/import?${new URLSearchParams({ ...(f.subjectId ? { subjectId: f.subjectId } : {}), ...(f.chapter ? { chapter: f.chapter } : {}), ...(check ? { check: '1' } : {}) })}`;
  const check = useMutation({ mutationFn: (x: File) => api.upload<Report>(url(true), x) });
  const save = useMutation({ mutationFn: () => api.upload<Report>(url(false), file!), onSuccess: (r) => (refresh(), toast.success(tr('{n} questions added', { n: r.added })), onClose()) });
  const r = check.data;
  const error = check.error ?? save.error;
  return (
    <Modal title={tr('Upload questions')} onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">
          {tr('Excel or CSV with the columns Question, A, B, C, D and Answer. Or a Word or text file with typed questions: "1. Question", "(a) … (b) …", "Ans: b".')}{' '}
          <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => void api.download(`${base}/questions/sample.xlsx`, 'questions-sample.xlsx').catch(toast.error)}>
            {tr('Download a sample')}
          </button>
        </p>
        <Field label={tr('File')} htmlFor="qi-file">
          <Input
            id="qi-file"
            type="file"
            accept=".xlsx,.csv,.docx,.txt"
            onChange={(e) => {
              const x = e.target.files?.[0] ?? null;
              setFile(x);
              save.reset();
              if (x) check.mutate(x);
              else check.reset();
            }}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <SubjectField id="qi-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} />
          <Field label={tr('Chapter')} htmlFor="qi-chapter" hint={tr('Used where the file does not say it.')}>
            <Input id="qi-chapter" maxLength={120} value={f.chapter} onChange={(e) => setF({ ...f, chapter: e.target.value })} />
          </Field>
        </div>
        {check.isPending && <Spinner />}
        {error != null && <Alert>{errorMessage(error)}</Alert>}
        {r && (
          <>
            <Alert tone={r.problems.length ? 'info' : 'success'}>
              {tr('{n} new questions found.', { n: r.added })} {r.same > 0 && tr('{n} are in the bank already.', { n: r.same })} {r.problems.length > 0 && tr('{n} cannot be read and are left out.', { n: r.problems.length })}
            </Alert>
            {r.unknownSubjects.length > 0 && <Alert tone="info">{tr('These subjects do not exist, so the questions get the subject chosen above: {x}', { x: r.unknownSubjects.join(', ') })}</Alert>}
            {r.problems.length > 0 && (
              <ul className="max-h-40 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                {r.problems.map((p, i) => (
                  <li key={i} className="px-3 py-2 text-slate-700">
                    <span className="font-medium">{p.at}:</span> {p.text}
                  </li>
                ))}
              </ul>
            )}
            {r.preview.length > 0 && (
              <ol className="space-y-3 rounded-xl border border-slate-200 p-3">
                {r.preview.map((q, i) => (
                  <li key={i}>
                    <p className="font-medium text-ink">{q.text}</p>
                    <p className="text-slate-600">{q.options.length ? q.options.map((o, n) => <span key={n} className={cn('mr-3', q.answer.includes(n) && 'font-medium text-emerald-700')}>{`${LETTERS[n]}. ${o}`}</span>) : tr('Answer: {x}', { x: q.number ?? '' })}</p>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button disabled={!r?.added} loading={save.isPending} onClick={() => save.mutate()}>
            {r?.added ? tr('Add {n} questions', { n: r.added }) : tr('Add')}
          </Button>
        </Actions>
      </div>
    </Modal>
  );
}
