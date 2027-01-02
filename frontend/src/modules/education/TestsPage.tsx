import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Plus, Send, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { askFirst, confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { api } from '../../lib/api';
import { dayLabel, todayIn } from '../fees/shared';
import { SubjectField } from './academic/parts';
import { ExamsNav } from './exams/shared';
import { Actions, SendReport, useBatches, useEdu, useEducation, type StudentMessage } from './shared';

interface Test {
  id: string;
  name: string;
  day: string;
  maxMarks: number;
  batch: { id: string; name: string };
  entered: number;
  scored: number;
  average: number | null;
  sent: number;
  /** An online or OMR test: its marks come from there. */
  quizId: string | null;
}
interface TestDetail {
  test: Test;
  students: { id: string; name: string; number: number; marks: number | null; entered: boolean; sent: boolean }[];
}

export function TestsPage() {
  const { marks, home } = useEducation();
  const navigate = useNavigate();
  const [batchId, setBatchId] = useState('');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ tests: Test[] }>(`/tests?own=1${batchId ? `&batchId=${batchId}` : ''}`);
  return (
    <>
      <PageHeader
        title={tr('Class tests')}
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setAdding(true)}>
              <Plus className="size-4" />{' '}{tr('New test')}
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
          {q.data.tests.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.tests.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => (t.quizId ? void navigate(`${home}/education/quizzes/${t.quizId}`) : setOpenId(t.id))} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">{t.name}</span>
                      <span className="block text-xs text-slate-500">
                        {t.batch.name} · {dayLabel(t.day)}
                      </span>
                    </span>
                    <span className="text-xs text-slate-600">{t.entered ? (t.average === null ? tr('Nobody took it') : tr('Average {average} of {maxMarks}', { average: t.average, maxMarks: t.maxMarks })) : tr('Marks not entered')}</span>
                    {t.scored > 0 && (
                      <span className="text-xs text-slate-500">
                        {tr('Sent to {sent} of {scored}', { sent: t.sent, scored: t.scored })}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<ClipboardList className="size-5" />} title={tr('No tests yet')}>
              {batches.length ? tr('Add a test, enter the marks and send them to the parents.') : tr('Tests belong to a batch. There is no batch yet.')}
            </EmptyState>
          )}
        </Card>
      )}
      {adding && <NewTest batches={batches} initial={batchId} onClose={() => setAdding(false)} onSaved={(id) => (setAdding(false), setOpenId(id))} />}
      {openId && <MarksDialog id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

function NewTest({ batches, initial, onClose, onSaved }: { batches: { id: string; name: string }[]; initial: string; onClose: () => void; onSaved: (id: string) => void }) {
  const { base, tz, refresh } = useEducation();
  const [f, setF] = useState({ batchId: initial, name: '', day: todayIn(tz), maxMarks: '100', subjectId: '' });
  const save = useMutation({ mutationFn: () => api.post<TestDetail>(`${base}/tests`, { ...f, subjectId: f.subjectId || null, maxMarks: Number(f.maxMarks) }), onSuccess: (r) => (refresh(), onSaved(r.test.id)) });
  return (
    <Modal title={tr('New test')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Batch')} htmlFor="te-batch">
          <Select id="te-batch" required value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
            <option value="">{tr('Choose a batch')}</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={tr('Name')} htmlFor="te-name" error={fieldError(save.error, 'name')}>
          <Input id="te-name" required maxLength={120} placeholder={tr('Unit test 1')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <SubjectField id="te-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} batchIds={f.batchId ? [f.batchId] : []} />
        <div className="grid grid-cols-2 gap-4">
          <Field label={tr('Date')} htmlFor="te-day">
            <Input id="te-day" type="date" required value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label={tr('Highest marks')} htmlFor="te-max" error={fieldError(save.error, 'maxMarks')}>
            <Input id="te-max" type="number" required min={1} max={10000} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: e.target.value })} />
          </Field>
        </div>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Enter marks')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function MarksDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, key, marks: may, refresh } = useEducation();
  const client = useQueryClient();
  const q = useEdu<TestDetail>(`/tests/${id}`);
  // Only what was typed here; '' = did not take the test.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const value = (s: TestDetail['students'][number]) => typed[s.id] ?? (s.marks === null ? '' : String(s.marks));
  const store = async () => {
    const saved = await api.put<TestDetail>(`${base}/tests/${id}/marks`, { results: q.data!.students.map((s) => ({ studentId: s.id, marks: value(s).trim() === '' ? null : Number(value(s)) })) });
    client.setQueryData(key(`/tests/${id}`), saved);
    setTyped({});
    return saved;
  };
  const save = useMutation({ meta: { done: tr('Marks saved') }, mutationFn: store, onSuccess: refresh });
  const send = useMutation({
    mutationFn: async () => {
      const saved = Object.keys(typed).length || !q.data!.test.entered ? await store() : q.data!;
      const count = saved.students.filter((s) => s.marks !== null && !s.sent).length;
      if (!count || !(await askFirst(tr("Send marks to {count} parents on WhatsApp? Each parent gets only their child's marks.", { count }), tr('Send')))) return null;
      return api.post<{ messages: StudentMessage[] }>(`${base}/tests/${id}/send`);
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/tests/${id}`), onSuccess: () => (refresh(), onClose()) });
  const error = save.error ?? send.error ?? remove.error;
  const t = q.data?.test;
  const unsent = q.data?.students.filter((s) => value(s) !== '' && (!s.sent || typed[s.id] !== undefined)).length ?? 0;
  return (
    <Modal title={t ? `${t.name}, ${t.batch.name}` : tr('Test')} onClose={onClose} wide>
      {!q.data || !t ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this test')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <p className="text-sm text-slate-600">
            {tr('{date}, out of {maxMarks}. Leave the box empty for a student who did not take the test.', { date: dayLabel(t.day), maxMarks: t.maxMarks })}
          </p>
          {send.data && <SendReport messages={send.data.messages} what={tr('Marks')} />}
          {error != null && <Alert>{errorMessage(error)}</Alert>}
          {q.data.students.length ? (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {q.data.students.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <label htmlFor={`mk-${s.id}`} className="min-w-0 flex-1 truncate text-slate-800">
                    {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
                    {s.sent && typed[s.id] === undefined && <span className="ml-2 text-xs text-emerald-700">{tr('Sent')}</span>}
                  </label>
                  <Input id={`mk-${s.id}`} type="number" inputMode="decimal" min={0} max={t.maxMarks} step="any" disabled={!may} className="w-24 text-right" value={value(s)} onChange={(e) => (send.reset(), setTyped({ ...typed, [s.id]: e.target.value }))} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">{tr('There are no students in this batch yet.')}</p>
          )}
          {may && (
            <Actions>
              <Button type="button" variant="ghost" className="mr-auto" aria-label={tr('Delete test')} onClick={() => confirmThen(tr('Delete {name} and its marks? This cannot be undone.', { name: t.name }), () => remove.mutate())}>
                <Trash2 className="size-4" />
              </Button>
              <Button type="button" variant="secondary" disabled={!unsent} loading={send.isPending} onClick={() => send.mutate()}>
                <Send className="size-4" />{' '}{tr('Send to parents')}
              </Button>
              <Button type="submit" loading={save.isPending} disabled={!q.data.students.length}>
                {tr('Save marks')}
              </Button>
            </Actions>
          )}
        </form>
      )}
    </Modal>
  );
}
