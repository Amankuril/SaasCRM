import { useMutation } from '@tanstack/react-query';
import { Plus, Trophy } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Modal } from '../../../components/crm';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, errorMessage, fieldError } from '../../../components/ui';
import { api, type Institute } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel } from '../../fees/shared';
import { BatchChoice, TextArea } from '../academic/parts';
import { Actions, useBatches, useEdu, useEducation } from '../shared';
import { EXAM_TYPES, ExamBadge, ExamsNav, type Exam, type ExamRow, type ExamType } from './shared';

export function ExamsPage() {
  const { home, batches: manage } = useEducation();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ exams: ExamRow[] }>('/exams');
  return (
    <>
      <PageHeader
        title={tr('Exams & Results')}
        actions={
          manage && (
            <Button disabled={!batches.length} onClick={() => setAdding(true)}>
              <Plus className="size-4" /> {tr('New exam')}
            </Button>
          )
        }
      />
      <ExamsNav />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the exams')} onRetry={() => void q.refetch()} />
      ) : q.data.exams.length ? (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.exams.map((e) => (
            <li key={e.id}>
              <Link to={`${home}/education/exams/${e.id}`} className="flex h-full flex-col rounded-2xl border border-slate-200 bg-surface p-4 shadow-card hover:border-slate-300">
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-ink">{e.name}</span>
                    <span className="block text-xs text-slate-500">{tr(EXAM_TYPES[e.type])}</span>
                  </span>
                  <ExamBadge status={e.status} />
                </span>
                <span className="mt-3 line-clamp-2 text-xs text-slate-600">{e.batches.map((b) => b.name).join(', ')}</span>
                <span className="mt-auto pt-2 text-xs text-slate-500">
                  {e.from ? (e.from === e.to ? dayLabel(e.from) : `${dayLabel(e.from)} – ${dayLabel(e.to!)}`) : tr('No papers yet')}
                  {e.papers > 0 && ` · ${tr('marks in {n} of {all} papers', { n: e.marked, all: e.papers })}`}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Card>
          <EmptyState icon={<Trophy className="size-5" />} title={tr('No exams yet')}>
            {manage ? tr('An exam has papers with a date and a room. Enter the marks, and the totals, grades, ranks and report cards are worked out for you.') : tr('Exams of your batches appear here.')}
          </EmptyState>
        </Card>
      )}
      {adding && <ExamForm exam={null} onClose={() => setAdding(false)} onSaved={(e) => void navigate(`${home}/education/exams/${e.id}`)} />}
    </>
  );
}

export function ExamForm({ exam: e, onClose, onSaved }: { exam: Exam | null; onClose: () => void; onSaved: (e: Exam) => void }) {
  const { base, refresh } = useEducation();
  const terms = useEdu<{ institute: Institute }>('/institute').data?.institute.terms ?? [];
  const [f, setF] = useState({ name: e?.name ?? '', type: e?.type ?? ('unit_test' as ExamType), batchIds: e?.batches.map((b) => b.id) ?? [], termId: e?.termId ?? '', instructions: e?.instructions ?? '' });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, termId: f.termId || null };
      return e ? api.patch<{ exam: Exam }>(`${base}/exams/${e.id}`, body) : api.post<{ exam: Exam }>(`${base}/exams`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r.exam)),
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={e ? tr('Edit exam') : tr('New exam')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={tr('Name')} htmlFor="ex-name" error={err('name')}>
            <Input id="ex-name" required autoFocus maxLength={80} placeholder={tr('Half-yearly 2026')} value={f.name} onChange={(ev) => setF({ ...f, name: ev.target.value })} />
          </Field>
          <Field label={tr('Kind')} htmlFor="ex-type">
            <Select id="ex-type" value={f.type} onChange={(ev) => setF({ ...f, type: ev.target.value as ExamType })}>
              {Object.entries(EXAM_TYPES).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </Select>
          </Field>
          {terms.length > 0 && (
            <Field label={tr('Term')} htmlFor="ex-term" error={err('termId')}>
              <Select id="ex-term" value={f.termId} onChange={(ev) => setF({ ...f, termId: ev.target.value })}>
                <option value="">{tr('No term')}</option>
                {terms.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <BatchChoice value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />
        <Field label={tr('Instructions for students')} htmlFor="ex-text" hint={tr('Printed on the admit card.')}>
          <TextArea id="ex-text" maxLength={2000} value={f.instructions} onChange={(ev) => setF({ ...f, instructions: ev.target.value })} />
        </Field>
        {save.error != null && !['name', 'batchIds', 'termId'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {e ? tr('Save') : tr('Next: papers')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
