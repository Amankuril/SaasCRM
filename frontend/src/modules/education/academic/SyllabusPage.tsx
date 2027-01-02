import { useMutation } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, ChevronLeft, CircleDashed, ListChecks, Loader, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel } from '../../fees/shared';
import { Actions, useEdu, useEducation } from '../shared';
import { AcademicsNav, SubjectField, TextArea } from './parts';

type State = 'open' | 'doing' | 'done';
interface Chapter {
  id: string;
  name: string;
  state: State;
  dueOn: string | null;
  doneOn: string | null;
  by: string;
}
interface Syllabus {
  today: string;
  batch: { id: string; name: string; courseId: string };
  subjects: { id: string | null; name: string; done: number; chapters: Chapter[] }[];
}
export function Bar({ done, total, className }: { done: number; total: number; className?: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={tr('Syllabus done')}>
        <div className="h-full rounded-full bg-brand-600 transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-10 text-right text-sm font-semibold text-ink tabular-nums">{pct}%</span>
    </div>
  );
}

/** How far each batch is with what has to be taught. */
export function SyllabusPage() {
  const [params, setParams] = useSearchParams();
  const batchId = params.get('batch');
  return (
    <>
      <PageHeader title={tr('Syllabus')} description={tr('Every chapter of a course, and how far each batch is. Parents see it in the portal.')} />
      <AcademicsNav />
      {batchId ? <BatchSyllabus key={batchId} id={batchId} onBack={() => setParams({}, { replace: true })} /> : <Overview onOpen={(id) => setParams({ batch: id })} />}
    </>
  );
}

function Overview({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useEdu<{ batches: { id: string; name: string; course: string; total: number; done: number; late: number }[] }>('/syllabus');
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the syllabus')} onRetry={() => void q.refetch()} />;
  if (!q.data.batches.length)
    return (
      <Card>
        <EmptyState icon={<ListChecks className="size-5" />} title={tr('No batches yet')}>
          {tr('The syllabus is followed batch by batch. Add a batch first.')}
        </EmptyState>
      </Card>
    );
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {q.data.batches.map((b) => (
        <li key={b.id}>
          <button type="button" onClick={() => onOpen(b.id)} className="w-full space-y-3 rounded-2xl border border-slate-200 bg-surface p-4 text-left shadow-card transition-colors hover:border-slate-300">
            <span className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block truncate font-semibold text-ink">{b.name}</span>
                <span className="block truncate text-xs text-slate-500">{b.course}</span>
              </span>
              {b.late > 0 && <Badge tone="red">{tr('{n} behind', { n: b.late })}</Badge>}
            </span>
            {b.total ? (
              <>
                <Bar done={b.done} total={b.total} />
                <span className="block text-xs text-slate-600">{tr('{done} of {total} chapters done', { done: b.done, total: b.total })}</span>
              </>
            ) : (
              <span className="block text-sm text-slate-500">{tr('No chapters yet')}</span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

const STATES: { value: State; label: string; icon: typeof Check; on: string }[] = [
  { value: 'open', label: 'Not started', icon: CircleDashed, on: 'bg-slate-600 text-white' },
  { value: 'doing', label: 'Going on', icon: Loader, on: 'bg-amber-600 text-white' },
  { value: 'done', label: 'Done', icon: Check, on: 'bg-green-700 text-white' },
];
function BatchSyllabus({ id, onBack }: { id: string; onBack: () => void }) {
  const { base, marks, batches: manage, refresh } = useEducation();
  const toast = useToast();
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState<Chapter | null>(null);
  const q = useEdu<Syllabus>(`/syllabus/batches/${id}`);
  const mark = useMutation({ mutationFn: ({ c, ...body }: { c: string; state?: State; dueOn?: string | null }) => api.put(`${base}/syllabus/batches/${id}/chapters/${c}`, body), onSuccess: refresh, onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the syllabus')} onRetry={() => void q.refetch()} />;
  const { batch, subjects, today } = q.data;
  const all = subjects.flatMap((s) => s.chapters);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={onBack} aria-label={tr('All batches')}>
          <ChevronLeft className="size-4" />
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">{batch.name}</h2>
        {manage && (
          <Button onClick={() => setAdd(true)}>
            <Plus className="size-4" /> {tr('Add chapters')}
          </Button>
        )}
      </div>
      {all.length ? (
        <Card className="p-4">
          <Bar done={all.filter((c) => c.state === 'done').length} total={all.length} />
        </Card>
      ) : (
        <Card>
          <EmptyState icon={<ListChecks className="size-5" />} title={tr('No chapters yet')}>
            {manage ? tr('Paste the list of chapters of a subject, one in each line. All batches of this course use the same list.') : tr('The office adds the chapters.')}
          </EmptyState>
        </Card>
      )}
      {subjects.map((s) => (
        <Card key={s.id ?? ''} className="overflow-hidden">
          <div className="border-b border-slate-100 p-4">
            <h3 className="mb-2 font-semibold text-ink">{s.name || tr('No subject')}</h3>
            <Bar done={s.done} total={s.chapters.length} />
          </div>
          <ul className="divide-y divide-slate-100">
            {s.chapters.map((c) => {
              const late = c.state !== 'done' && !!c.dueOn && c.dueOn < today;
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <span className="min-w-0 flex-1 basis-52">
                    <span className="block text-sm font-medium text-ink">{c.name}</span>
                    <span className={cn('block text-xs', late ? 'font-medium text-red-700' : 'text-slate-500')}>
                      {c.state === 'done' ? [c.doneOn && tr('Done on {date}', { date: dayLabel(c.doneOn) }), c.by].filter(Boolean).join(' · ') : c.dueOn ? (late ? tr('Should have been done by {date}', { date: dayLabel(c.dueOn) }) : tr('By {date}', { date: dayLabel(c.dueOn) })) : ''}
                    </span>
                  </span>
                  {marks && (
                    <span className="flex rounded-xl bg-slate-100 p-1" role="group" aria-label={c.name}>
                      {STATES.map((x) => (
                        <button key={x.value} type="button" disabled={mark.isPending} aria-pressed={c.state === x.value} onClick={() => mark.mutate({ c: c.id, state: x.value })} className={cn('inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium', c.state === x.value ? x.on : 'text-slate-600 hover:text-ink')}>
                          <x.icon className="size-3.5" aria-hidden /> {tr(x.label)}
                        </button>
                      ))}
                    </span>
                  )}
                  {marks && (
                    <Button variant="ghost" aria-label={tr('Edit {name}', { name: c.name })} onClick={() => setEdit(c)}>
                      <Pencil className="size-4" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
      {add && <AddChapters courseId={batch.courseId} batchId={batch.id} onClose={() => setAdd(false)} />}
      {edit && <EditChapter batchId={id} chapter={all.find((c) => c.id === edit.id) ?? edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function AddChapters({ courseId, batchId, onClose }: { courseId: string; batchId: string; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const [subjectId, setSubjectId] = useState('');
  const [text, setText] = useState('');
  const names = text.split('\n').map((l) => l.replace(/^\s*(?:\d+\s*[.):-]|[-•*])\s*/, '').trim()).filter(Boolean);
  const save = useMutation({
    mutationFn: () => api.post<{ added: number; skipped: number }>(`${base}/syllabus/chapters`, { courseId, subjectId: subjectId || null, names }),
    onSuccess: (r) => (toast.success([tr('{n} chapters added.', { n: r.added }), r.skipped ? tr('{n} were there already.', { n: r.skipped }) : ''].filter(Boolean).join(' ')), refresh(), onClose()),
  });
  return (
    <Modal title={tr('Add chapters')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <SubjectField id="sy-subject" value={subjectId} onChange={setSubjectId} batchIds={[batchId]} error={fieldError(save.error, 'subjectId')} />
        <Field label={tr('Chapters, one in each line')} htmlFor="sy-names" error={fieldError(save.error, 'names')} hint={names.length ? tr('{n} chapters', { n: names.length }) : tr('Copy them from the syllabus or a list.')}>
          <TextArea id="sy-names" rows={10} required autoFocus value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {save.error != null && !fieldError(save.error, 'names') && !fieldError(save.error, 'subjectId') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!names.length}>
            {tr('Add')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function EditChapter({ batchId, chapter: c, onClose }: { batchId: string; chapter: Chapter; onClose: () => void }) {
  const { base, batches: manage, refresh } = useEducation();
  const toast = useToast();
  const [f, setF] = useState({ name: c.name, dueOn: c.dueOn ?? '' });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: async () => {
      if (manage && f.name.trim() !== c.name) await api.patch(`${base}/syllabus/chapters/${c.id}`, { name: f.name });
      if (f.dueOn !== (c.dueOn ?? '')) await api.put(`${base}/syllabus/batches/${batchId}/chapters/${c.id}`, { dueOn: f.dueOn || null });
    },
    onSuccess: () => (refresh(), onClose()),
  });
  const move = useMutation({ mutationFn: (to: 'up' | 'down') => api.patch(`${base}/syllabus/chapters/${c.id}`, { move: to }), onSuccess: refresh, onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/syllabus/chapters/${c.id}`), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  return (
    <Modal title={c.name} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {manage && (
          <Field label={tr('Name')} htmlFor="ch-name" error={fieldError(save.error, 'name')}>
            <Input id="ch-name" required maxLength={160} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
        )}
        <Field label={tr('This batch should finish it by')} htmlFor="ch-due" error={fieldError(save.error, 'dueOn')}>
          <Input id="ch-due" type="date" value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} />
        </Field>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          {manage && (
            <span className="mr-auto flex gap-1">
              <Button type="button" variant="ghost" aria-label={tr('Move up')} loading={move.isPending} onClick={() => move.mutate('up')}>
                <ArrowUp className="size-4" />
              </Button>
              <Button type="button" variant="ghost" aria-label={tr('Move down')} loading={move.isPending} onClick={() => move.mutate('down')}>
                <ArrowDown className="size-4" />
              </Button>
              <Button type="button" variant="ghost" aria-label={tr('Delete chapter')} onClick={() => confirmThen(tr('Delete {name}? It goes away for all batches of this course.', { name: c.name }), () => remove.mutate())}>
                <Trash2 className="size-4" />
              </Button>
            </span>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
