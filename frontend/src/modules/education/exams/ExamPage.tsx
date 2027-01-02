import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, FileDown, Pencil, Plus, Send, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Bars, ChartCard } from '../../../components/charts';
import { askFirst, confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../../components/ui';
import { ApiError, api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { dayLabel } from '../../fees/shared';
import { TellBox, toldText, type Told } from '../academic/parts';
import { Actions, timeLabel, useEdu, useEducation, whenLabel, roomLabel } from '../shared';
import { ExamForm } from './ExamsPage';
import { PaperForm, PaperMarks } from './PaperDialogs';
import { EXAM_TYPES, ExamBadge, type Exam, type Paper } from './shared';

interface ResultRow {
  studentId: string;
  name: string;
  number: number;
  rollNo: string;
  batch: string;
  papers: { testId: string; subject: string; max: number; marks: number | null; state: 'marks' | 'absent' | 'missing'; passed: boolean }[];
  total: number;
  max: number;
  percent: number | null;
  grade: string;
  passed: boolean;
  complete: boolean;
  rank: number | null;
  held: string | null;
}
interface Results {
  status: Exam['status'];
  rows: ResultRow[];
  summary: { students: number; complete: number; passed: number; average: number | null; subjects: { name: string; written: number; average: number | null; highest: number | null; passed: number }[] };
}

export function ExamPage() {
  const { examId = '' } = useParams();
  const { base, home, tz, key, batches: manage, refresh } = useEducation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const q = useEdu<{ exam: Exam }>(`/exams/${examId}`);
  const [tab, setTab] = useState<'papers' | 'results'>('papers');
  const [dialog, setDialog] = useState<'edit' | 'paper' | 'schedule' | 'publish' | null>(null);
  const url = `${base}/exams/${examId}`;
  const saved = (exam: Exam) => (client.setQueryData(key(`/exams/${examId}`), { exam }), refresh());
  const act = useMutation({ mutationFn: (what: 'unschedule' | 'unpublish') => api.post<{ exam: Exam }>(`${url}/${what}`), onSuccess: (r) => saved(r.exam), onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(url), onSuccess: () => (refresh(), navigate(`${home}/education/exams`)), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this exam')} onRetry={() => void q.refetch()} />;
  const e = q.data.exam;
  const live = e.status === 'published';
  return (
    <>
      <PageHeader
        title={e.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <ExamBadge status={e.status} /> {[tr(EXAM_TYPES[e.type]), e.batches.map((b) => b.name).join(', ')].join(' · ')}
            {live && e.publishedAt && ` · ${tr('published {when} by {name}', { when: whenLabel(e.publishedAt, tz), name: e.publishedBy ?? '' })}`}
          </span>
        }
        actions={
          manage && (
            <>
              {!live && (
                <Button variant="secondary" onClick={() => setDialog('edit')}>
                  <Pencil className="size-4" /> {tr('Edit')}
                </Button>
              )}
              {!live && e.papers.length > 0 && (
                <Button variant="secondary" onClick={() => setDialog('schedule')}>
                  <CalendarClock className="size-4" /> {e.status === 'draft' ? tr('Give out the timetable') : tr('Send the timetable')}
                </Button>
              )}
              {live ? (
                <>
                  <Button variant="secondary" loading={act.isPending} onClick={() => confirmThen(tr('Take the result back? Families no longer see it, and marks can be changed again.'), () => act.mutate('unpublish'), 'Take back')}>
                    <Undo2 className="size-4" /> {tr('Take back')}
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog('publish')}>
                    <Send className="size-4" /> {tr('Send the result')}
                  </Button>
                </>
              ) : (
                e.papers.some((p) => p.entered) && <Button onClick={() => setDialog('publish')}>{tr('Publish the result')}</Button>
              )}
            </>
          )
        }
      />
      <div className="mb-4">
        <Tabs label={e.name} value={tab} onChange={setTab} tabs={[{ value: 'papers', label: tr('Papers and marks'), count: e.papers.length }, { value: 'results', label: tr('Results') }]} />
      </div>
      {tab === 'papers' ? <Papers exam={e} url={url} onAdd={() => setDialog('paper')} onSaved={saved} /> : <ResultsView exam={e} url={url} />}
      {manage && !live && (
        <div className="mt-4 flex flex-wrap gap-2">
          {e.status === 'scheduled' && (
            <Button variant="ghost" loading={act.isPending} onClick={() => act.mutate('unschedule')}>
              {tr('Hide the timetable from families')}
            </Button>
          )}
          <Button variant="ghost" onClick={() => confirmThen(tr('Delete {name} and its papers? This cannot be undone.', { name: e.name }), () => remove.mutate())}>
            <Trash2 className="size-4" /> {tr('Delete exam')}
          </Button>
        </div>
      )}
      {dialog === 'edit' && <ExamForm exam={e} onClose={() => setDialog(null)} onSaved={(x) => (saved(x), setDialog(null))} />}
      {dialog === 'paper' && <PaperForm exam={e} paper={null} onClose={() => setDialog(null)} onSaved={saved} />}
      {(dialog === 'schedule' || dialog === 'publish') && <SendDialog what={dialog} exam={e} url={url} onClose={() => setDialog(null)} onSaved={saved} />}
    </>
  );
}

function Papers({ exam: e, url, onAdd, onSaved }: { exam: Exam; url: string; onAdd: () => void; onSaved: (e: Exam) => void }) {
  const { batches: manage } = useEducation();
  const toast = useToast();
  const [edit, setEdit] = useState<Paper | null>(null);
  const [marks, setMarks] = useState<Paper | null>(null);
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (p: Paper) => api.delete<{ exam: Exam }>(`${url}/papers/${p.id}`), onSuccess: (r) => onSaved(r.exam), onError: toast.error });
  const cards = useMutation({ mutationFn: () => api.download(`${url}/admit-cards.pdf`, 'admit-cards.pdf'), onError: toast.error });
  const fixed = e.status === 'published';
  const days = [...new Set(e.papers.map((p) => p.day))];
  return (
    <div className="space-y-4">
      {e.instructions && <p className="text-sm whitespace-pre-wrap text-slate-600">{e.instructions}</p>}
      <div className="flex flex-wrap gap-2">
        {manage && !fixed && (
          <Button variant="secondary" onClick={onAdd}>
            <Plus className="size-4" /> {tr('Add paper')}
          </Button>
        )}
        {e.papers.length > 0 && (
          <Button variant="secondary" loading={cards.isPending} onClick={() => cards.mutate()}>
            <FileDown className="size-4" /> {tr('Admit cards')}
          </Button>
        )}
      </div>
      {!e.papers.length && (
        <Card>
          <EmptyState title={tr('No papers yet')}>{manage ? tr('Add one paper for every subject, with its date, time and room.') : tr('The office has not added the papers yet.')}</EmptyState>
        </Card>
      )}
      {days.map((day) => (
        <section key={day} aria-label={dayLabel(day)}>
          <h2 className="mb-2 text-sm font-semibold text-ink">{new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}</h2>
          <Card className="overflow-hidden">
            <ul className="divide-y divide-slate-100">
              {e.papers
                .filter((p) => p.day === day)
                .map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="truncate text-sm font-medium text-ink">
                        {p.subject.name} <span className="font-normal text-slate-500">· {p.batch.name}</span>
                      </p>
                      <p className="truncate text-xs text-slate-500">{[p.start && `${timeLabel(p.start)}–${timeLabel(p.end!)}`, roomLabel(p.room), tr('Out of {max} marks', { max: p.maxMarks }), p.passMarks !== null && tr('pass {n}', { n: p.passMarks })].filter(Boolean).join(' · ')}</p>
                    </div>
                    <span className="text-xs text-slate-600">
                      {p.entered ? (p.entered >= p.students ? tr('Everyone is entered') : tr('{n} of {all} entered', { n: p.entered, all: p.students })) : tr('Marks not entered')}
                      {p.absent > 0 && ` · ${tr('{n} absent', { n: p.absent })}`}
                    </span>
                    <span className="flex items-center gap-1">
                      <Button variant="secondary" onClick={() => setMarks(p)}>
                        {fixed ? tr('See marks') : tr('Enter marks')}
                      </Button>
                      {manage && !fixed && (
                        <>
                          <Button variant="ghost" className="px-2" aria-label={tr('Edit {name}', { name: p.subject.name })} onClick={() => setEdit(p)}>
                            <Pencil className="size-4" />
                          </Button>
                          <Button variant="ghost" className="px-2" aria-label={tr('Delete {name}', { name: p.subject.name })} onClick={() => confirmThen(tr('Delete {name}?', { name: `${p.subject.name}, ${p.batch.name}` }), () => remove.mutate(p))}>
                            <Trash2 className="size-4" />
                          </Button>
                        </>
                      )}
                    </span>
                  </li>
                ))}
            </ul>
          </Card>
        </section>
      ))}
      {edit && <PaperForm exam={e} paper={edit} onClose={() => setEdit(null)} onSaved={onSaved} />}
      {marks && <PaperMarks exam={e} paper={marks} onClose={() => setMarks(null)} />}
    </div>
  );
}

function ResultsView({ exam, url }: { exam: Exam; url: string }) {
  const { home, batches: manage } = useEducation();
  const toast = useToast();
  const [batchId, setBatchId] = useState(exam.batches[0]?.id ?? '');
  const [hold, setHold] = useState<ResultRow | null>(null);
  const pick = batchId ? `?batchId=${batchId}` : '';
  const q = useEdu<Results>(`/exams/${exam.id}/results${pick}`);
  const file = useMutation({ mutationFn: ([path, name]: [string, string]) => api.download(`${url}/${path}`, name), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the results')} onRetry={() => void q.refetch()} />;
  const { rows, summary } = q.data;
  const subjects = summary.subjects.map((s) => s.name);
  const and = pick ? '&' : '?';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {exam.batches.length > 1 && (
          <Select className="w-full sm:w-60" aria-label={tr('Batch')} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">{tr('All batches')}</option>
            {exam.batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        )}
        {rows.some((r) => r.percent !== null) && (
          <>
            <Button variant="secondary" loading={file.isPending && file.variables[0].startsWith('report')} onClick={() => file.mutate([`report-cards.pdf${pick}`, 'report-cards.pdf'])}>
              <FileDown className="size-4" /> {tr('Report cards')}
            </Button>
            <Button variant="secondary" onClick={() => file.mutate([`result-table${pick}${and}format=pdf`, 'result.pdf'])}>
              {tr('Table as PDF')}
            </Button>
            <Button variant="secondary" onClick={() => file.mutate([`result-table${pick}${and}format=xlsx`, 'result.xlsx'])}>
              {tr('Table as Excel')}
            </Button>
          </>
        )}
      </div>
      {!rows.some((r) => r.percent !== null) ? (
        <Card>
          <EmptyState title={tr('No marks yet')}>{tr('Totals, grades and ranks appear here as soon as marks are entered.')}</EmptyState>
        </Card>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              [tr('Students'), summary.students],
              [tr('All marks in'), summary.complete],
              [tr('Passed'), summary.passed],
              [tr('Average'), summary.average === null ? '—' : `${summary.average}%`],
            ].map(([label, value]) => (
              <Card key={label} className="p-4">
                <dt className="text-xs text-slate-500">{label}</dt>
                <dd className="text-xl font-semibold text-ink tabular-nums">{value}</dd>
              </Card>
            ))}
          </dl>
          {summary.complete < summary.students && <Alert tone="info">{tr('Marks are missing for {n} students. They have no rank yet.', { n: summary.students - summary.complete })}</Alert>}
          <Card className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                  <th className="px-3 py-2 font-medium">{tr('Rank')}</th>
                  <th className="sticky left-0 min-w-36 bg-surface px-3 py-2 font-medium">{tr('Student')}</th>
                  {subjects.map((s) => (
                    <th key={s} className="px-3 py-2 text-right font-medium">
                      {s}
                    </th>
                  ))}
                  <th className="px-3 py-2 text-right font-medium">{tr('Total')}</th>
                  <th className="px-3 py-2 text-right font-medium">%</th>
                  <th className="px-3 py-2 font-medium">{tr('Grade')}</th>
                  <th className="px-3 py-2 font-medium">{tr('Result')}</th>
                  {manage && <th className="px-3 py-2" aria-label={tr('Hold')} />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={`${r.studentId}${r.batch}`}>
                    <td className="px-3 py-2 font-medium text-ink tabular-nums">{r.rank ?? '—'}</td>
                    <td className="sticky left-0 max-w-44 bg-surface px-3 py-2">
                      <Link to={`${home}/education/students/${r.studentId}`} className="block truncate font-medium text-ink hover:underline">
                        {r.name}
                      </Link>
                      <span className="block truncate text-xs text-slate-500">{[`#${r.number}`, !batchId && r.batch].filter(Boolean).join(' · ')}</span>
                    </td>
                    {subjects.map((s) => {
                      const p = r.papers.find((x) => x.subject === s);
                      return (
                        <td key={s} className={cn('px-3 py-2 text-right tabular-nums', p?.state === 'marks' && !p.passed && 'font-medium text-red-700')}>
                          {!p ? '' : p.state === 'marks' ? `${p.marks}/${p.max}` : p.state === 'absent' ? tr('Absent') : '—'}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-right tabular-nums">{r.max ? `${r.total}/${r.max}` : '—'}</td>
                    <td className="px-3 py-2 text-right font-medium text-ink tabular-nums">{r.percent ?? '—'}</td>
                    <td className="px-3 py-2">{r.grade || '—'}</td>
                    <td className="px-3 py-2">{r.held ? <Badge tone="amber">{tr('On hold')}</Badge> : !r.complete ? <Badge>{tr('Open')}</Badge> : r.passed ? <Badge tone="green">{tr('Pass')}</Badge> : <Badge tone="red">{tr('Fail')}</Badge>}</td>
                    {manage && (
                      <td className="px-3 py-2 text-right">
                        <Button variant="ghost" onClick={() => setHold(r)}>
                          {r.held ? tr('Release') : tr('Hold')}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <ChartCard title={tr('Average by subject')} unit={tr('percent of the highest marks')} empty={!summary.subjects.some((s) => s.average !== null) && tr('No marks yet')}>
            <Bars rows={summary.subjects.filter((s) => s.average !== null).map((s) => ({ key: s.name, label: s.name, value: s.average!, note: tr('{n} of {all} passed', { n: s.passed, all: s.written }) }))} format={(n) => `${n}%`} />
          </ChartCard>
        </>
      )}
      {hold && <HoldDialog row={hold} exam={exam} url={url} onClose={() => setHold(null)} />}
    </div>
  );
}

function HoldDialog({ row, exam, url, onClose }: { row: ResultRow; exam: Exam; url: string; onClose: () => void }) {
  const { refresh } = useEducation();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [tell, setTell] = useState(false);
  const hold = !row.held;
  const save = useMutation({ mutationFn: () => api.put<{ told: Told | null }>(`${url}/hold/${row.studentId}`, { hold, reason, tell }), onSuccess: (r) => (toast.success([hold ? tr('The result is on hold.') : tr('The result is released.'), toldText(r.told)].filter(Boolean).join(' ')), refresh(), onClose()) });
  return (
    <Modal title={hold ? tr('Hold the result of {name}', { name: row.name }) : tr('Release the result of {name}', { name: row.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {hold ? (
          <>
            <p className="text-sm text-slate-600">{tr('The family sees only that the result is on hold, and no marks. The reason stays with your team.')}</p>
            <Field label={tr('Reason')} htmlFor="ho-reason">
              <Input id="ho-reason" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-600">{tr('On hold because: {reason}', { reason: row.held ?? '' })}</p>
            {exam.status === 'published' && <TellBox checked={tell} onChange={setTell} label={tr('Tell the family the result on WhatsApp now')} />}
          </>
        )}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {hold ? tr('Hold') : tr('Release')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

/** Timetable or result: first who sees it, then whether a message goes out. */
function SendDialog({ what, exam: e, url, onClose, onSaved }: { what: 'schedule' | 'publish'; exam: Exam; url: string; onClose: () => void; onSaved: (e: Exam) => void }) {
  const toast = useToast();
  const again = what === 'schedule' ? e.status === 'scheduled' : e.status === 'published';
  const [tell, setTell] = useState(again);
  const save = useMutation({
    mutationFn: async () => {
      const go = (extra: object) => api.post<{ exam: Exam; told: Told | null }>(`${url}/${what}`, { tell, ...extra });
      try {
        return await go({});
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'MARKS_MISSING') throw err;
        return (await askFirst(tr('Publish anyway? {message} They see their result without a rank.', { message: err.message }), tr('Publish anyway'))) ? go({ allowMissing: true }) : null;
      }
    },
    onSuccess: (r) => {
      if (!r) return;
      toast.success([again ? '' : what === 'schedule' ? tr('The timetable is out.') : tr('The result is published.'), toldText(r.told)].filter(Boolean).join(' ') || tr('Saved'));
      onSaved(r.exam);
      onClose();
    },
  });
  return (
    <Modal title={what === 'schedule' ? tr('Exam timetable') : tr('Exam result')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">
          {what === 'schedule'
            ? tr('Families see the dates, rooms and admit cards in the portal. A class timetable message is sent once per family.')
            : tr('Families see marks, grade and rank, and can download the report card. The marks are fixed until you take the result back. Results on hold are not shown.')}
        </p>
        <TellBox checked={tell} onChange={setTell} label={what === 'schedule' ? tr('Send the timetable to the families on WhatsApp') : tr('Send each family their result on WhatsApp')} />
        {again && !tell && <p className="text-xs text-slate-500">{tr('It is out already. Tick the box to send it.')}</p>}
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={again && !tell}>
            {again ? tr('Send') : what === 'schedule' ? tr('Give out') : tr('Publish')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
