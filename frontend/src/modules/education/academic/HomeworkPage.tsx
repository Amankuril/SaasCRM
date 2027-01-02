import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellRing, Check, ChevronDown, Download, NotebookPen, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { askFirst, confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, Tabs, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, todayIn } from '../../fees/shared';
import { Actions, useBatches, useEdu, useEducation, whenLabel } from '../shared';
import { AcademicsNav, BatchChoice, FileList, ListFilter, SubjectField, TellBox, TextArea, toldText, type Named, type PrivateFile, type Told } from './parts';

interface Homework {
  id: string;
  title: string;
  text: string;
  subject: Named | null;
  batches: Named[];
  dueOn: string;
  overdue: boolean;
  maxMarks: number | null;
  publishedAt: string | null;
  by: string;
  files: PrivateFile[];
  students: number;
  submitted: number;
  checked: number;
  pending: number;
}
interface Submission {
  status: 'submitted' | 'checked' | 'redo';
  via: 'portal' | 'paper' | 'whatsapp';
  text: string;
  submittedAt: string;
  late: boolean;
  marks: number | null;
  feedback: string;
  checkedBy: string | null;
  files: PrivateFile[];
}
interface Detail {
  homework: Homework;
  students: { id: string; name: string; number: number; submission: Submission | null }[];
}

export function HomeworkPage() {
  const { marks, tz } = useEducation();
  const [params, setParams] = useSearchParams();
  const [batchId, setBatchId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [adding, setAdding] = useState(false);
  const openId = params.get('id');
  const open = (id: string | null) => setParams(id ? { id } : {}, { replace: true });
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ homework: Homework[] }>(`/homework?${new URLSearchParams({ ...(batchId ? { batchId } : {}), ...(subjectId ? { subjectId } : {}) })}`);
  const today = todayIn(tz);
  const all = q.data?.homework ?? [];
  const parts = ([['Drafts', all.filter((h) => !h.publishedAt)], ['Running', all.filter((h) => h.publishedAt && h.dueOn >= today).reverse()], ['Past', all.filter((h) => h.publishedAt && h.dueOn < today)]] as const).filter(([, l]) => l.length);
  return (
    <>
      <PageHeader
        title={tr('Homework')}
        description={tr('Give it, see who handed it in, check it, and remind the rest.')}
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setAdding(true)}>
              <Plus className="size-4" /> {tr('New homework')}
            </Button>
          )
        }
      />
      <AcademicsNav />
      <ListFilter batchId={batchId} subjectId={subjectId} onBatch={setBatchId} onSubject={setSubjectId} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the homework')} onRetry={() => void q.refetch()} />
      ) : parts.length ? (
        <div className="space-y-4">
          {parts.map(([name, list]) => (
            <section key={name} aria-label={tr(name)}>
              <h2 className="mb-2 text-sm font-semibold text-ink">{tr(name)}</h2>
              <Card className="overflow-hidden">
                <ul className="divide-y divide-slate-100">
                  {list.map((h) => (
                    <li key={h.id}>
                      <button type="button" onClick={() => open(h.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-left hover:bg-slate-50">
                        <span className="min-w-0 flex-1 basis-56">
                          <span className="block truncate text-sm font-medium text-ink">{h.title}</span>
                          <span className="block truncate text-xs text-slate-500">{[h.subject?.name, h.batches.map((b) => b.name).join(', ')].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="text-xs text-slate-600">{tr('Due {date}', { date: dayLabel(h.dueOn) })}</span>
                        {h.publishedAt ? <Progress h={h} /> : <Badge tone="amber">{tr('Draft')}</Badge>}
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState icon={<NotebookPen className="size-5" />} title={tr('No homework yet')}>
            {batches.length ? tr('Write what to do and until when, add a file if you like, and publish it.') : tr('Homework belongs to a batch. There is no batch yet.')}
          </EmptyState>
        </Card>
      )}
      {adding && <HomeworkForm homework={null} initial={batchId} onClose={() => setAdding(false)} onSaved={(h) => (setAdding(false), open(h.id))} />}
      {openId && !adding && <HomeworkView key={openId} id={openId} onClose={() => open(null)} />}
    </>
  );
}

function Progress({ h }: { h: Homework }) {
  const pct = h.students ? Math.round((h.submitted / h.students) * 100) : 0;
  return (
    <span className="w-40">
      <span className="flex justify-between text-xs text-slate-600">
        <span>{tr('{n} of {all} handed in', { n: h.submitted, all: h.students })}</span>
      </span>
      <span className="mt-1 block h-1.5 rounded-full bg-slate-100">
        <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
      </span>
      {h.submitted > h.checked && <span className="mt-1 block text-xs font-medium text-amber-700">{tr('{n} to check', { n: h.submitted - h.checked })}</span>}
    </span>
  );
}

function HomeworkForm({ homework: h, initial = '', onClose, onSaved }: { homework: Homework | null; initial?: string; onClose: () => void; onSaved: (h: Homework) => void }) {
  const { base, tz, refresh } = useEducation();
  const today = todayIn(tz);
  const [f, setF] = useState({ title: h?.title ?? '', text: h?.text ?? '', subjectId: h?.subject?.id ?? '', batchIds: h?.batches.map((b) => b.id) ?? (initial ? [initial] : []), dueOn: h?.dueOn ?? '', maxMarks: h?.maxMarks ? String(h.maxMarks) : '' });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, subjectId: f.subjectId || null, maxMarks: f.maxMarks ? Number(f.maxMarks) : null };
      return h ? api.patch<{ homework: Homework }>(`${base}/homework/${h.id}`, body) : api.post<{ homework: Homework }>(`${base}/homework`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r.homework)),
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={h ? tr('Edit homework') : tr('New homework')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Title')} htmlFor="hw-title" error={err('title')}>
          <Input id="hw-title" required autoFocus maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
        <Field label={tr('What to do')} htmlFor="hw-text">
          <TextArea id="hw-text" maxLength={10000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
        </Field>
        <BatchChoice value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />
        <div className="grid gap-4 sm:grid-cols-3">
          <SubjectField id="hw-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={err('subjectId')} batchIds={f.batchIds} />
          <Field label={tr('Last date')} htmlFor="hw-due" error={err('dueOn')}>
            <Input id="hw-due" type="date" required min={h ? undefined : today} value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} />
          </Field>
          <Field label={tr('Highest marks')} htmlFor="hw-max" error={err('maxMarks')} hint={tr('Empty: no marks.')}>
            <Input id="hw-max" type="number" min={1} max={1000} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: e.target.value })} />
          </Field>
        </div>
        {!h && <p className="text-xs text-slate-500">{tr('You add files in the next step. Families see nothing before you publish.')}</p>}
        {save.error != null && !['title', 'batchIds', 'subjectId', 'dueOn', 'maxMarks'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {h ? tr('Save') : tr('Next: files')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function HomeworkView({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, key, marks, refresh } = useEducation();
  const client = useQueryClient();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [tell, setTell] = useState(false);
  const [show, setShow] = useState<'all' | 'pending' | 'check' | 'done'>('all');
  const [openStudent, setOpenStudent] = useState<string | null>(null);
  const path = `${base}/homework/${id}`;
  const q = useEdu<Detail>(`/homework/${id}`);
  const publish = useMutation({ mutationFn: () => api.post<{ told: Told | null }>(`${path}/publish`, { tell }), onSuccess: (r) => (toast.success([tr('Published.'), toldText(r.told)].filter(Boolean).join(' ')), setTell(false), refresh()), onError: toast.error });
  const remind = useMutation({
    mutationFn: async (n: number) => ((await askFirst(tr('Remind {n} families on WhatsApp that this homework is not handed in yet?', { n }), tr('Send'))) ? api.post<{ told: Told }>(`${path}/remind`) : null),
    onSuccess: (r) => r && (toast.success(toldText(r.told)), refresh()),
    onError: toast.error,
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(path), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  const saved = (d: Detail) => (client.setQueryData(key(`/homework/${id}`), d), refresh());
  const h = q.data?.homework;
  if (edit && h) return <HomeworkForm homework={h} onClose={() => setEdit(false)} onSaved={() => setEdit(false)} />;
  const students = q.data?.students ?? [];
  const isPending = (s: Detail['students'][number]) => !s.submission || s.submission.status === 'redo';
  const lists = { all: students, pending: students.filter(isPending), check: students.filter((s) => s.submission?.status === 'submitted'), done: students.filter((s) => s.submission?.status === 'checked') };
  return (
    <Modal title={h?.title ?? tr('Homework')} onClose={onClose} wide>
      {!q.data || !h ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this homework')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-5">
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            {!h.publishedAt && <Badge tone="amber">{tr('Draft')}</Badge>}
            {[h.subject?.name, h.batches.map((b) => b.name).join(', '), tr('Due {date}', { date: dayLabel(h.dueOn) }), h.maxMarks && tr('Out of {max} marks', { max: h.maxMarks }), tr('by {name}', { name: h.by })].filter(Boolean).join(' · ')}
          </p>
          {h.text && <p className="text-sm break-words whitespace-pre-wrap text-slate-800">{h.text}</p>}
          <FileList files={h.files} path={`${path}/files`} edit={marks} onChange={refresh} />
          {h.publishedAt && (
            <section aria-label={tr('Students')}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <Tabs label={tr('Students')} value={show} onChange={setShow} tabs={[{ value: 'all', label: tr('All'), count: lists.all.length }, { value: 'pending', label: tr('Not handed in'), count: lists.pending.length }, { value: 'check', label: tr('To check'), count: lists.check.length }, { value: 'done', label: tr('Checked'), count: lists.done.length }]} />
                {marks && lists.pending.length > 0 && (
                  <Button variant="secondary" loading={remind.isPending} onClick={() => remind.mutate(lists.pending.length)}>
                    <BellRing className="size-4" /> {tr('Remind')}
                  </Button>
                )}
              </div>
              {lists[show].length ? (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {lists[show].map((s) => (
                    <StudentRow key={s.id} s={s} h={h} path={path} may={marks} open={openStudent === s.id} onOpen={() => setOpenStudent(openStudent === s.id ? null : s.id)} onSaved={saved} />
                  ))}
                </ul>
              ) : (
                <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">{students.length ? tr('Nobody here.') : tr('There are no students in this batch yet.')}</p>
              )}
            </section>
          )}
          {marks && (
            <>
              <TellBox checked={tell} onChange={setTell} label={h.publishedAt ? tr('Tell the families on WhatsApp now. Who was told already gets nothing.') : tr('Also tell the families on WhatsApp')} />
              <Actions>
                <Button variant="ghost" className="mr-auto" aria-label={tr('Delete homework')} onClick={() => confirmThen(tr('Delete {name}? This cannot be undone.', { name: h.title }), () => remove.mutate())}>
                  <Trash2 className="size-4" />
                </Button>
                <Button variant="secondary" onClick={() => setEdit(true)}>
                  {tr('Edit')}
                </Button>
                {(!h.publishedAt || tell) && (
                  <Button loading={publish.isPending} onClick={() => publish.mutate()}>
                    {h.publishedAt ? tr('Send') : tr('Publish')}
                  </Button>
                )}
              </Actions>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

const STATUS = { submitted: ['To check', 'blue'], checked: ['Checked', 'green'], redo: ['Do again', 'amber'] } as const;

/** One student: what was handed in, and marks with a word of feedback. */
function StudentRow({ s, h, path, may, open, onOpen, onSaved }: { s: Detail['students'][number]; h: Homework; path: string; may: boolean; open: boolean; onOpen: () => void; onSaved: (d: Detail) => void }) {
  const { tz } = useEducation();
  const toast = useToast();
  const x = s.submission;
  const [marks, setMarks] = useState(x?.marks === null || x?.marks === undefined ? '' : String(x.marks));
  const [feedback, setFeedback] = useState(x?.feedback ?? '');
  const url = `${path}/students/${s.id}`;
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: (status: Submission['status']) => api.put<Detail>(url, { status, marks: marks.trim() === '' ? null : Number(marks), feedback }), onSuccess: onSaved });
  const undo = useMutation({ mutationFn: () => api.delete<Detail>(url), onSuccess: (d) => (setMarks(''), setFeedback(''), onSaved(d)), onError: toast.error });
  return (
    <li className="text-sm">
      <button type="button" aria-expanded={open} onClick={onOpen} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50">
        <span className="min-w-0 flex-1 truncate text-slate-800">
          {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
        </span>
        {x?.late && <Badge tone="amber">{tr('Late')}</Badge>}
        {x && x.marks !== null && <span className="font-medium text-ink tabular-nums">{`${x.marks} / ${h.maxMarks}`}</span>}
        {x ? <Badge tone={STATUS[x.status][1]}>{tr(STATUS[x.status][0])}</Badge> : <Badge>{tr('Not handed in')}</Badge>}
        <ChevronDown className={cn('size-4 text-slate-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="space-y-3 border-t border-slate-100 bg-slate-50 px-3 py-3">
          {x ? (
            <>
              <p className="text-xs text-slate-500">
                {x.via === 'paper' ? tr('Handed in on paper, noted {when}', { when: whenLabel(x.submittedAt, tz) }) : tr('Sent in {when}', { when: whenLabel(x.submittedAt, tz) })}
                {x.checkedBy && ` · ${tr('Checked by {name}', { name: x.checkedBy })}`}
              </p>
              {x.text && <p className="break-words whitespace-pre-wrap text-slate-800">{x.text}</p>}
              {x.files.map((f) => (
                <Button key={f.id} variant="secondary" className="max-w-full" onClick={() => void api.download(`${path}/files/${f.id}`, f.name).catch(toast.error)}>
                  <Download className="size-4 shrink-0" /> <span className="truncate">{f.name}</span>
                </Button>
              ))}
            </>
          ) : (
            <p className="text-xs text-slate-500">{tr('Nothing came in yet. Note it here if it was handed in on paper.')}</p>
          )}
          {may && (
            <div className="flex flex-wrap items-end gap-2">
              {h.maxMarks !== null && (
                <label className="text-xs text-slate-600">
                  {tr('Marks out of {max}', { max: h.maxMarks })}
                  <Input type="number" inputMode="decimal" min={0} max={h.maxMarks} step="any" className="mt-1 w-28" value={marks} onChange={(e) => setMarks(e.target.value)} />
                </label>
              )}
              <label className="min-w-0 flex-1 basis-52 text-xs text-slate-600">
                {tr('Feedback for the family')}
                <Input className="mt-1" maxLength={2000} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
              </label>
              <Button loading={save.isPending && save.variables === 'checked'} onClick={() => save.mutate('checked')}>
                <Check className="size-4" /> {tr('Checked')}
              </Button>
              {x ? (
                <Button variant="secondary" loading={save.isPending && save.variables === 'redo'} onClick={() => save.mutate('redo')}>
                  <RotateCcw className="size-4" /> {tr('Do again')}
                </Button>
              ) : (
                <Button variant="secondary" loading={save.isPending && save.variables === 'submitted'} onClick={() => save.mutate('submitted')}>
                  {tr('Handed in')}
                </Button>
              )}
              {x?.via === 'paper' && (
                <Button variant="ghost" loading={undo.isPending} onClick={() => undo.mutate()}>
                  {tr('Take the note back')}
                </Button>
              )}
            </div>
          )}
          {save.error != null && <Alert>{fieldError(save.error, 'marks') ?? errorMessage(save.error)}</Alert>}
        </div>
      )}
    </li>
  );
}
