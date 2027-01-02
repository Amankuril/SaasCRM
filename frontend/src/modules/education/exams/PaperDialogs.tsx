import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Modal } from '../../../components/crm';
import { Alert, Button, Field, Input, LoadError, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel, todayIn } from '../../fees/shared';
import { BatchChoice, SubjectField } from '../academic/parts';
import { Actions, timeLabel, useEdu, useEducation } from '../shared';
import type { Exam, Paper } from './shared';

/** A paper: one subject on one day, for one or more batches of the exam. */
export function PaperForm({ exam, paper: p, onClose, onSaved }: { exam: Exam; paper: Paper | null; onClose: () => void; onSaved: (e: Exam) => void }) {
  const { base, tz } = useEducation();
  const last = exam.papers.at(-1);
  const [f, setF] = useState({
    subjectId: p?.subject.id ?? '',
    batchIds: p ? [p.batch.id] : exam.batches.map((b) => b.id),
    day: p?.day ?? last?.day ?? todayIn(tz),
    start: p?.start ?? last?.start ?? '10:00',
    end: p?.end ?? last?.end ?? '13:00',
    room: p?.room ?? last?.room ?? '',
    maxMarks: String(p?.maxMarks ?? last?.maxMarks ?? 100),
    passMarks: p ? (p.passMarks === null ? '' : String(p.passMarks)) : '',
  });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const { batchIds, subjectId, ...rest } = f;
      const body = { ...rest, maxMarks: Number(f.maxMarks), passMarks: f.passMarks === '' ? null : Number(f.passMarks) };
      return p ? api.patch<{ exam: Exam }>(`${base}/exams/${exam.id}/papers/${p.id}`, body) : api.post<{ exam: Exam }>(`${base}/exams/${exam.id}/papers`, { ...body, batchIds, subjectId });
    },
    onSuccess: (r) => (onSaved(r.exam), onClose()),
  });
  const err = (k: string) => fieldError(save.error, k);
  const input = (k: 'day' | 'start' | 'end' | 'room' | 'maxMarks' | 'passMarks', label: string, type: string, hint?: string, required = true) => (
    <Field label={label} htmlFor={`pa-${k}`} error={err(k)} hint={hint}>
      <Input id={`pa-${k}`} type={type} required={required} min={type === 'number' ? (k === 'passMarks' ? 0 : 1) : undefined} max={type === 'number' ? 10000 : undefined} step={type === 'number' ? 'any' : undefined} maxLength={type === 'text' ? 60 : undefined} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </Field>
  );
  return (
    <Modal title={p ? `${p.subject.name}, ${p.batch.name}` : tr('Add paper')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {!p && (
          <>
            <SubjectField id="pa-subject" required value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={err('subjectId')} batchIds={f.batchIds} />
            {exam.batches.length > 1 && <BatchChoice among={exam.batches} value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />}
          </>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {input('day', tr('Date'), 'date')}
          {input('start', tr('From'), 'time')}
          {input('end', tr('To'), 'time')}
          {input('room', tr('Room'), 'text', undefined, false)}
          {input('maxMarks', tr('Highest marks'), 'number')}
          {input('passMarks', tr('Marks to pass'), 'number', tr('Empty: the pass percentage of the institute.'), false)}
        </div>
        {save.error != null && !['subjectId', 'batchIds', 'day', 'start', 'end', 'room', 'maxMarks', 'passMarks'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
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

interface Sheet {
  test: { id: string; name: string; day: string; maxMarks: number; locked: boolean; batch: { id: string; name: string } };
  students: { id: string; name: string; number: number; marks: number | null; absent: boolean; entered: boolean }[];
}

/** Who was absent, and the marks of the others. A box left empty stays open: the student is listed as missing until it is filled. */
export function PaperMarks({ exam, paper, onClose }: { exam: Exam; paper: Paper; onClose: () => void }) {
  const { base, key, tz, marks: may, refresh } = useEducation();
  const client = useQueryClient();
  const q = useEdu<Sheet>(`/tests/${paper.id}`);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [away, setAway] = useState<Record<string, boolean>>({});
  const was = (s: Sheet['students'][number]) => s.absent || (s.entered && s.marks === null);
  const absent = (s: Sheet['students'][number]) => away[s.id] ?? was(s);
  const value = (s: Sheet['students'][number]) => typed[s.id] ?? (s.marks === null ? '' : String(s.marks));
  const locked = !may || !!q.data?.test.locked || exam.status === 'published';
  const future = paper.day > todayIn(tz);
  const save = useMutation({
    meta: { done: tr('Marks saved') },
    mutationFn: async () => {
      const list = q.data!.students;
      const results = list.flatMap<{ studentId: string; marks: number | null }>((s) => (absent(s) ? [{ studentId: s.id, marks: null }] : value(s).trim() === '' ? [] : [{ studentId: s.id, marks: Number(value(s)) }]));
      let next = await api.put<Sheet>(`${base}/tests/${paper.id}/marks`, { results });
      if (!future && list.some((s) => absent(s) !== s.absent)) {
        await api.put(`${base}/exams/${exam.id}/papers/${paper.id}/attendance`, { absent: list.filter(absent).map((s) => s.id) });
        next = await api.get<Sheet>(`${base}/tests/${paper.id}`);
      }
      client.setQueryData(key(`/tests/${paper.id}`), next);
      setTyped({});
      setAway({});
    },
    onSuccess: refresh,
  });
  const students = q.data?.students ?? [];
  const open = students.filter((s) => !absent(s) && value(s).trim() === '').length;
  return (
    <Modal title={`${paper.subject.name}, ${paper.batch.name}`} onClose={onClose} wide>
      {!q.data ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this paper')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <p className="text-sm text-slate-600">
            {[dayLabel(paper.day), paper.start && `${timeLabel(paper.start)}–${timeLabel(paper.end!)}`, tr('Out of {max} marks', { max: paper.maxMarks })].filter(Boolean).join(' · ')}. {exam.status === 'published' ? tr('The result is published, so the marks are fixed.') : tr('Tap Absent for who did not write. Empty boxes stay open.')}
          </p>
          {students.length ? (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {students.map((s, i) => (
                <li key={s.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <label htmlFor={`pm-${i}`} className="min-w-0 flex-1 truncate text-slate-800">
                    {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
                  </label>
                  <button type="button" aria-pressed={absent(s)} disabled={locked || future} onClick={() => (save.reset(), setAway({ ...away, [s.id]: !absent(s) }))} className={cn('min-h-9 rounded-full border px-3 text-xs font-medium disabled:opacity-60', absent(s) ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 text-slate-500')}>
                    {tr('Absent')}
                  </button>
                  <Input
                    id={`pm-${i}`}
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={paper.maxMarks}
                    step="any"
                    disabled={locked || absent(s)}
                    className="w-24 text-right"
                    value={absent(s) ? '' : value(s)}
                    onChange={(e) => (save.reset(), setTyped({ ...typed, [s.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      for (let n = i + 1; n < students.length; n++) {
                        const next = document.getElementById(`pm-${n}`) as HTMLInputElement | null;
                        if (next && !next.disabled) return next.focus();
                      }
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-500">{tr('There are no students in this batch yet.')}</p>
          )}
          {save.error != null && <Alert>{fieldError(save.error, 'results') ?? fieldError(save.error, 'absent') ?? errorMessage(save.error)}</Alert>}
          {!locked && students.length > 0 && (
            <Actions>
              <span className="mr-auto self-center text-sm text-slate-500">{open ? tr('{n} still open', { n: open }) : tr('Everyone is entered')}</span>
              <Button type="submit" loading={save.isPending}>
                {tr('Save marks')}
              </Button>
            </Actions>
          )}
        </form>
      )}
    </Modal>
  );
}
