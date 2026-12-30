import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Plus, Send, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { askFirst, confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { dayLabel, todayIn } from '../fees/shared';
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
}
interface TestDetail {
  test: Test;
  students: { id: string; name: string; number: number; marks: number | null; entered: boolean; sent: boolean }[];
}

export function TestsPage() {
  const { marks } = useEducation();
  const [batchId, setBatchId] = useState('');
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ tests: Test[] }>(`/tests${batchId ? `?batchId=${batchId}` : ''}`);
  return (
    <>
      <PageHeader
        title="Tests"
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setAdding(true)}>
              <Plus className="size-4" /> New test
            </Button>
          )
        }
      />
      <Select className="mb-4 w-full sm:w-72" aria-label="Batch" value={batchId} onChange={(e) => setBatchId(e.target.value)}>
        <option value="">All batches</option>
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what="the tests" onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {q.data.tests.length ? (
            <ul className="divide-y divide-slate-100">
              {q.data.tests.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => setOpenId(t.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">{t.name}</span>
                      <span className="block text-xs text-slate-500">
                        {t.batch.name} · {dayLabel(t.day)}
                      </span>
                    </span>
                    <span className="text-xs text-slate-600">{t.entered ? (t.average === null ? 'Nobody took it' : `Average ${t.average} of ${t.maxMarks}`) : 'Marks not entered'}</span>
                    {t.scored > 0 && (
                      <span className="text-xs text-slate-500">
                        Sent to {t.sent} of {t.scored}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<ClipboardList className="size-5" />} title="No tests yet">
              {batches.length ? 'Add a test, enter the marks and send them to the parents.' : 'Tests belong to a batch. There is no batch yet.'}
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
  const [f, setF] = useState({ batchId: initial, name: '', day: todayIn(tz), maxMarks: '100' });
  const save = useMutation({ mutationFn: () => api.post<TestDetail>(`${base}/tests`, { ...f, maxMarks: Number(f.maxMarks) }), onSuccess: (r) => (refresh(), onSaved(r.test.id)) });
  return (
    <Modal title="New test" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Batch" htmlFor="te-batch">
          <Select id="te-batch" required value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value })}>
            <option value="">Choose a batch</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" htmlFor="te-name" error={fieldError(save.error, 'name')}>
          <Input id="te-name" required maxLength={120} placeholder="Unit test 1" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Date" htmlFor="te-day">
            <Input id="te-day" type="date" required value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label="Highest marks" htmlFor="te-max" error={fieldError(save.error, 'maxMarks')}>
            <Input id="te-max" type="number" required min={1} max={10000} value={f.maxMarks} onChange={(e) => setF({ ...f, maxMarks: e.target.value })} />
          </Field>
        </div>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Enter marks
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
  const save = useMutation({ meta: { done: 'Marks saved' }, mutationFn: store, onSuccess: refresh });
  const send = useMutation({
    mutationFn: async () => {
      const saved = Object.keys(typed).length || !q.data!.test.entered ? await store() : q.data!;
      const count = saved.students.filter((s) => s.marks !== null && !s.sent).length;
      if (!count || !(await askFirst(`Send marks to ${count} parents on WhatsApp? Each parent gets only their child's marks.`, 'Send'))) return null;
      return api.post<{ messages: StudentMessage[] }>(`${base}/tests/${id}/send`);
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: () => api.delete(`${base}/tests/${id}`), onSuccess: () => (refresh(), onClose()) });
  const error = save.error ?? send.error ?? remove.error;
  const t = q.data?.test;
  const unsent = q.data?.students.filter((s) => value(s) !== '' && (!s.sent || typed[s.id] !== undefined)).length ?? 0;
  return (
    <Modal title={t ? `${t.name}, ${t.batch.name}` : 'Test'} onClose={onClose} wide>
      {!q.data || !t ? (
        q.error ? (
          <LoadError error={q.error} what="this test" onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <p className="text-sm text-slate-600">
            {dayLabel(t.day)}, out of {t.maxMarks}. Leave the box empty for a student who did not take the test.
          </p>
          {send.data && <SendReport messages={send.data.messages} what="Marks" />}
          {error != null && <Alert>{errorMessage(error)}</Alert>}
          {q.data.students.length ? (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {q.data.students.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <label htmlFor={`mk-${s.id}`} className="min-w-0 flex-1 truncate text-slate-800">
                    {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
                    {s.sent && typed[s.id] === undefined && <span className="ml-2 text-xs text-emerald-700">Sent</span>}
                  </label>
                  <Input id={`mk-${s.id}`} type="number" inputMode="decimal" min={0} max={t.maxMarks} step="any" disabled={!may} className="w-24 text-right" value={value(s)} onChange={(e) => (send.reset(), setTyped({ ...typed, [s.id]: e.target.value }))} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">There are no students in this batch yet.</p>
          )}
          {may && (
            <Actions>
              <Button type="button" variant="ghost" className="mr-auto" aria-label="Delete test" onClick={() => confirmThen(`Delete ${t.name} and its marks? This cannot be undone.`, () => remove.mutate())}>
                <Trash2 className="size-4" />
              </Button>
              <Button type="button" variant="secondary" disabled={!unsent} loading={send.isPending} onClick={() => send.mutate()}>
                <Send className="size-4" /> Send to parents
              </Button>
              <Button type="submit" loading={save.isPending} disabled={!q.data.students.length}>
                Save marks
              </Button>
            </Actions>
          )}
        </form>
      )}
    </Modal>
  );
}
