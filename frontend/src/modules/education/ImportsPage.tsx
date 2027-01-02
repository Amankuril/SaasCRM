import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, FileSpreadsheet, Pencil, RotateCcw, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useSearchParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Actions, BranchField, Pager, useBatches, useCourses, useEdu, useEducation, useStaff, whenLabel } from './shared';

type Kind = 'leads' | 'students' | 'parents' | 'staff' | 'fees' | 'attendance' | 'marks' | 'timetable';
interface ImportField {
  key: string;
  label: string;
  required: boolean;
  type: string;
}
interface KindInfo {
  kind: Kind;
  label: string;
  fields: ImportField[];
}
interface Job {
  id: string;
  kind: Kind;
  fileName: string;
  readBy: 'table' | 'ai';
  status: 'mapping' | 'ready' | 'running' | 'undoing' | 'done' | 'undone' | 'failed';
  columns: string[];
  mapping: Record<string, string>;
  options: { duplicates: 'skip' | 'merge'; branchId: string | null; courseId: string | null; batchId: string | null; assign: string[] };
  total: number;
  counts: { ok: number; errors: number; duplicates: number };
  report: { created: number; updated: number; skipped: number; failed: number };
  error: string | null;
  by: string;
  createdAt: string;
  finishedAt: string | null;
  undone: { at: string; by: string; removed: number; kept: number } | null;
  canUndo: boolean;
}
interface RowItem {
  n: number;
  state: 'ok' | 'error' | 'duplicate' | 'empty' | 'new';
  cells: Record<string, string>;
  fixed: Record<string, string>;
  problems: Record<string, string>;
  duplicateOf: string | null;
  outcome: 'created' | 'updated' | 'skipped' | 'failed' | null;
  message: string | null;
  undo: 'removed' | 'kept' | null;
}
const ABOUT: Record<Kind, string> = {
  leads: 'People who asked about a course',
  students: 'Students with their parents, course and batch',
  parents: 'More details of parents of your students',
  staff: 'Teachers and staff: each one gets an invitation by email',
  fees: 'Bills of students, and what was already paid',
  attendance: 'Attendance of past days',
  marks: 'Test marks',
  timetable: 'Weekly classes of a batch, with subject, teacher and room',
};
const ACCEPT = '.xlsx,.csv,.docx,.pdf,.jpg,.jpeg,.png';
const MAX_MB = 10;
const JOB_STATUS: Record<Job['status'], [string, 'gray' | 'amber' | 'blue' | 'green' | 'red']> = { mapping: ['Not finished', 'amber'], ready: ['Not finished', 'amber'], running: ['Saving', 'blue'], undoing: ['Taking back', 'blue'], done: ['Done', 'green'], undone: ['Taken back', 'gray'], failed: ['Stopped', 'red'] };

/** Upload, match the columns, look at every row, save, and take it back if it was wrong. */
export function ImportsPage() {
  const { base, home, tz } = useEducation();
  const [params, setParams] = useSearchParams();
  const id = params.get('id');
  const list = useEdu<{ kinds: KindInfo[]; imports: Job[]; maxRows: number }>('/imports');
  const open = (jobId: string | null) => setParams(jobId ? { id: jobId } : {});
  return (
    <>
      <PageHeader title={tr('Bulk upload')} actions={id && <Button variant="secondary" onClick={() => open(null)}>{tr('All uploads')}</Button>} />
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the uploads')} onRetry={() => void list.refetch()} />
      ) : id ? (
        <OneImport key={id} id={id} kinds={list.data.kinds} home={home} onClose={() => open(null)} />
      ) : (
        <div className="space-y-6">
          <NewUpload base={base} kinds={list.data.kinds} maxRows={list.data.maxRows} first={params.get('kind')} onReady={open} />
          <section>
            <h2 className="mb-3 text-base font-semibold text-ink">{tr('Earlier uploads')}</h2>
            <Card className="overflow-hidden">
              {list.data.imports.length ? (
                <ul className="divide-y divide-slate-100">
                  {list.data.imports.map((j) => (
                    <li key={j.id}>
                      <button type="button" onClick={() => open(j.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                        <FileSpreadsheet className="size-5 shrink-0 text-slate-500" aria-hidden />
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="block truncate text-sm font-medium text-ink">{j.fileName}</span>
                          <span className="block text-xs text-slate-500">
                            {tr(list.data.kinds.find((k) => k.kind === j.kind)?.label ?? j.kind)} · {j.by} · {whenLabel(j.createdAt, tz)}
                          </span>
                        </span>
                        {j.status === 'done' && <span className="text-xs text-slate-600">{tr('{a} added, {b} updated, {c} not saved', { a: j.report.created, b: j.report.updated, c: j.report.failed + j.report.skipped + j.counts.errors })}</span>}
                        {j.undone ? <Badge>{tr('Taken back')}</Badge> : <Badge tone={JOB_STATUS[j.status][1]}>{tr(JOB_STATUS[j.status][0])}</Badge>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title={tr('No uploads yet')}>{tr('Every upload stays here with its report, so you can check it or take it back.')}</EmptyState>
              )}
            </Card>
          </section>
        </div>
      )}
    </>
  );
}

function NewUpload({ base, kinds, maxRows, first, onReady }: { base: string; kinds: KindInfo[]; maxRows: number; first: string | null; onReady: (id: string) => void }) {
  const toast = useToast();
  const client = useQueryClient();
  const { key } = useEducation();
  const [kind, setKind] = useState<Kind>(kinds.find((k) => k.kind === first)?.kind ?? kinds[0]?.kind ?? 'leads');
  const [progress, setProgress] = useState(0);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const send = useMutation({
    mutationFn: (file: File) => (setProgress(0), api.uploadWithProgress<{ import: Job; sample: Record<string, string>[] }>(`${base}/imports?kind=${kind}`, file, setProgress)),
    onSuccess: (r) => {
      client.setQueryData(key(`/imports/${r.import.id}`), r);
      void client.invalidateQueries({ queryKey: key('/imports') });
      onReady(r.import.id);
    },
  });
  const pick = (file: File | undefined) => {
    if (!file || send.isPending) return;
    if (file.size > MAX_MB * 1024 * 1024) return toast.error(tr('Files can be up to 10 MB.'));
    send.mutate(file);
  };
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink">{tr('1. What is in the file?')}</h2>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4" role="radiogroup" aria-label={tr('What is in the file?')}>
        {kinds.map((k) => (
          <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} onClick={() => setKind(k.kind)} className={cn('rounded-xl border p-3 text-left transition-colors', kind === k.kind ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-slate-200 hover:border-brand-500')}>
            <span className="flex items-center justify-between text-sm font-semibold text-ink">
              {tr(k.label)} {kind === k.kind && <Check className="size-4 text-brand-700" aria-hidden />}
            </span>
            <span className="mt-0.5 block text-xs text-slate-600">{tr(ABOUT[k.kind])}</span>
          </button>
        ))}
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{tr('2. Choose the file')}</h2>
        <Button variant="ghost" onClick={() => void api.download(`${base}/imports/template/${kind}`, `${kind}-sample.xlsx`).catch(toast.error)}>
          <Download className="size-4" /> {tr('Download a sample file')}
        </Button>
      </div>
      <div
        className={cn('mt-3 flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-4 py-10 text-center', over ? 'border-brand-600 bg-brand-50' : 'border-slate-300')}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e: DragEvent) => (e.preventDefault(), setOver(false), pick(e.dataTransfer.files[0]))}
      >
        {send.isPending ? (
          <>
            <p className="text-sm font-medium text-ink">{progress < 1 ? tr('Uploading {n}%', { n: Math.round(progress * 100) }) : tr('Reading the file…')}</p>
            <div className="h-2 w-64 max-w-full overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <div className={cn('h-full rounded-full bg-brand-600 transition-[width]', progress >= 1 && 'animate-pulse')} style={{ width: `${Math.max(4, progress * 100)}%` }} />
            </div>
          </>
        ) : (
          <>
            <Upload className="size-8 text-slate-500" aria-hidden />
            <p className="text-sm text-slate-700">{tr('Drop the file here, or')}</p>
            <Button onClick={() => input.current?.click()}>{tr('Choose file')}</Button>
            <p className="text-xs text-slate-500">{tr('Excel, CSV or Word, up to {rows} rows and {mb} MB. PDF and photos need an AI key.', { rows: maxRows.toLocaleString('en-IN'), mb: MAX_MB })}</p>
          </>
        )}
        <input ref={input} type="file" hidden accept={ACCEPT} aria-label={tr('File')} onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} />
      </div>
      {send.error != null && (
        <div className="mt-3">
          <Alert>{errorMessage(send.error)}</Alert>
        </div>
      )}
    </Card>
  );
}

const STEPS = ['Match columns', 'Check rows', 'Save'];
function Steps({ at }: { at: number }) {
  return (
    <ol className="mb-5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
      {STEPS.map((s, i) => (
        <li key={s} aria-current={i === at ? 'step' : undefined} className={cn('flex items-center gap-2', i === at ? 'font-semibold text-ink' : 'text-slate-500')}>
          <span className={cn('grid size-6 place-items-center rounded-full text-xs font-semibold', i < at ? 'bg-emerald-100 text-emerald-800' : i === at ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-600')}>{i < at ? <Check className="size-3.5" aria-hidden /> : i + 1}</span>
          {tr(s)}
        </li>
      ))}
    </ol>
  );
}

function OneImport({ id, kinds, home, onClose }: { id: string; kinds: KindInfo[]; home: string; onClose: () => void }) {
  const { base, key, refresh } = useEducation();
  const client = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: key(`/imports/${id}`),
    queryFn: () => api.get<{ import: Job; sample: Record<string, string>[] }>(`${base}/imports/${id}`),
    refetchInterval: (x) => (['running', 'undoing'].includes(x.state.data?.import.status ?? '') ? 1500 : false),
  });
  const [rematch, setRematch] = useState(false);
  const status = q.data?.import.status;
  // Everything else on the page is stale once the rows are saved or taken back.
  useEffect(() => {
    if (status === 'done' || status === 'undone') refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  const drop = useMutation({ meta: { done: tr('Upload thrown away') }, mutationFn: () => api.delete(`${base}/imports/${id}`), onSuccess: () => (void client.invalidateQueries({ queryKey: key('/imports') }), onClose()), onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('this upload')} onRetry={() => void q.refetch()} />;
  const job = q.data.import;
  const kind = kinds.find((k) => k.kind === job.kind);
  if (!kind) return <Alert>{tr('Your role does not include this page.')}</Alert>;
  const saved = (next: Job) => (client.setQueryData(key(`/imports/${id}`), (old: { sample: Record<string, string>[] } | undefined) => ({ sample: old?.sample ?? [], import: next })), void client.invalidateQueries({ queryKey: key('import-rows', id) }));
  const matching = job.status === 'mapping' || (job.status === 'ready' && rematch);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-slate-600">
          <span className="font-medium text-ink">{job.fileName}</span> · {tr(kind.label)} · {tr('{n} rows', { n: job.total.toLocaleString('en-IN') })}
        </p>
        {['mapping', 'ready'].includes(job.status) && (
          <Button variant="ghost" loading={drop.isPending} onClick={() => confirmThen(tr('Throw this upload away? Nothing of it has been saved yet.'), () => drop.mutate(), 'Throw away')}>
            <Trash2 className="size-4" /> {tr('Throw away')}
          </Button>
        )}
      </div>
      <Steps at={matching ? 0 : job.status === 'ready' ? 1 : job.status === 'done' || job.status === 'undone' ? 3 : 2} />
      {job.readBy === 'ai' && matching && (
        <div className="mb-4">
          <Alert tone="info">{tr('The AI read this list from a document or photo. Compare it with the original before you save.')}</Alert>
        </div>
      )}
      {matching ? <MatchColumns job={job} kind={kind} sample={q.data.sample} onDone={(j) => (saved(j), setRematch(false))} /> : job.status === 'ready' ? <CheckRows job={job} kind={kind} onSaved={saved} onBack={() => setRematch(true)} /> : <Report job={job} kind={kind} home={home} onSaved={saved} />}
    </>
  );
}

function MatchColumns({ job, kind, sample, onDone }: { job: Job; kind: KindInfo; sample: Record<string, string>[]; onDone: (j: Job) => void }) {
  const { base, branchId: chosen } = useEducation();
  const [mapping, setMapping] = useState(job.mapping);
  const [o, setO] = useState({ duplicates: job.options.duplicates, branchId: job.options.branchId ?? chosen, courseId: job.options.courseId ?? '', batchId: job.options.batchId ?? '', assign: job.options.assign });
  const courses = useCourses().data?.courses.filter((c) => c.active) ?? [];
  const batches = useBatches().data?.batches.filter((b) => !o.courseId || b.course.id === o.courseId) ?? [];
  const people = useStaff(job.kind === 'leads').data?.counsellors ?? [];
  const has = (f: string) => kind.fields.some((x) => x.key === f);
  const check = useMutation({ mutationFn: () => api.post<{ import: Job }>(`${base}/imports/${job.id}/check`, { mapping: Object.fromEntries(Object.entries(mapping).filter(([, v]) => v)), ...o, branchId: o.branchId || null, courseId: o.courseId || null, batchId: o.batchId || null }), onSuccess: (r) => onDone(r.import) });
  const used = Object.values(mapping);
  return (
    <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), check.mutate())}>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">{tr('We need')}</th>
              <th className="px-4 py-2.5 font-medium">{tr('Column in your file')}</th>
              <th className="px-4 py-2.5 font-medium">{tr('First values')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {kind.fields.map((f) => (
              <tr key={f.key}>
                <td className="px-4 py-2 font-medium text-ink">
                  {tr(f.label)}
                  {f.required && <span className="text-red-600"> *</span>}
                </td>
                <td className="px-4 py-2">
                  <Select aria-label={tr('Column for {name}', { name: tr(f.label) })} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}>
                    <option value="">{tr('Not in the file')}</option>
                    {job.columns.map((c) => (
                      <option key={c} value={c} disabled={used.includes(c) && mapping[f.key] !== c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="max-w-64 truncate px-4 py-2 text-slate-500">
                  {mapping[f.key]
                    ? sample
                        .map((s) => s[mapping[f.key]!])
                        .filter(Boolean)
                        .slice(0, 3)
                        .join(' · ')
                    : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card className="grid gap-4 p-5 sm:grid-cols-2 xl:grid-cols-4">
        <Field label={tr('Rows that already exist')} htmlFor="im-dup">
          <Select id="im-dup" value={o.duplicates} onChange={(e) => setO({ ...o, duplicates: e.target.value as 'skip' | 'merge' })}>
            <option value="skip">{tr('Leave them out')}</option>
            <option value="merge">{tr('Fill in what is missing')}</option>
          </Select>
        </Field>
        {(has('course') || has('batch')) && (
          <Field label={tr('Course for all rows')} htmlFor="im-course">
            <Select id="im-course" value={o.courseId} onChange={(e) => setO({ ...o, courseId: e.target.value, batchId: '' })}>
              <option value="">{tr('As in the file')}</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {(has('batch') || job.kind === 'attendance' || job.kind === 'marks' || job.kind === 'timetable') && (
          <Field label={tr('Batch for all rows')} htmlFor="im-batch">
            <Select id="im-batch" value={o.batchId} onChange={(e) => setO({ ...o, batchId: e.target.value })}>
              <option value="">{tr('As in the file')}</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {['leads', 'students', 'staff'].includes(job.kind) && <BranchField value={o.branchId} onChange={(branchId) => setO({ ...o, branchId })} />}
        {job.kind === 'leads' && people.length > 0 && (
          <fieldset className="sm:col-span-2 xl:col-span-4">
            <legend className="text-sm font-medium text-slate-700">{tr('Share the leads between')}</legend>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
              {people.map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={o.assign.includes(p.id)} onChange={(e) => setO({ ...o, assign: e.target.checked ? [...o.assign, p.id] : o.assign.filter((x) => x !== p.id) })} /> {p.name}
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-slate-500">{tr('They take turns. Nobody chosen: the leads have no owner yet.')}</p>
          </fieldset>
        )}
      </Card>
      {check.error != null && <Alert>{errorMessage(check.error)}</Alert>}
      <Actions>
        <Button type="submit" loading={check.isPending}>
          {tr('Check the rows')}
        </Button>
      </Actions>
    </form>
  );
}

type Show = 'all' | 'ok' | 'errors' | 'duplicates' | 'failed' | 'kept';
function useRows(id: string, show: Show, page: number) {
  const { base, key } = useEducation();
  return useQuery({ queryKey: key('import-rows', id, show, page), queryFn: () => api.get<{ rows: RowItem[]; total: number; pages: number }>(`${base}/imports/${id}/rows?show=${show}&page=${page}`), placeholderData: keepPreviousData });
}

function CheckRows({ job, kind, onSaved, onBack }: { job: Job; kind: KindInfo; onSaved: (j: Job) => void; onBack: () => void }) {
  const { base } = useEducation();
  const [show, setShow] = useState<Show>(job.counts.errors ? 'errors' : 'all');
  const [page, setPage] = useState(1);
  const [fixing, setFixing] = useState<RowItem | null>(null);
  const rows = useRows(job.id, show, page);
  const start = useMutation({ mutationFn: () => api.post<{ import: Job }>(`${base}/imports/${job.id}/start`), onSuccess: (r) => onSaved(r.import) });
  const count = job.counts.ok + (job.options.duplicates === 'merge' ? job.counts.duplicates : 0);
  const fields = kind.fields.filter((f) => job.mapping[f.key] || rows.data?.rows.some((r) => r.fixed[f.key] || r.problems[f.key]));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Tabs
          label={tr('Rows')}
          value={show}
          onChange={(v) => (setShow(v), setPage(1))}
          tabs={[
            { value: 'all' as Show, label: tr('All') },
            { value: 'ok' as Show, label: tr('Good'), count: job.counts.ok },
            { value: 'errors' as Show, label: tr('With problems'), count: job.counts.errors },
            { value: 'duplicates' as Show, label: tr('Already there'), count: job.counts.duplicates },
          ]}
        />
      </div>
      {rows.isPending ? (
        <Spinner />
      ) : rows.error ? (
        <LoadError error={rows.error} what={tr('the rows')} onRetry={() => void rows.refetch()} />
      ) : (
        <Card className={cn('overflow-x-auto', rows.isPlaceholderData && 'opacity-60')}>
          {rows.data.rows.length ? (
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs whitespace-nowrap text-slate-500">
                <tr>
                  <th className="px-3 py-2.5 font-medium">{tr('Row')}</th>
                  {fields.map((f) => (
                    <th key={f.key} className="px-3 py-2.5 font-medium">
                      {tr(f.label)}
                    </th>
                  ))}
                  <th className="px-3 py-2.5 font-medium">{tr('Result')}</th>
                  <th className="px-3 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.data.rows.map((r) => (
                  <tr key={r.n} className={cn(r.state === 'error' && 'bg-red-50/60', r.state === 'duplicate' && 'bg-amber-50/60')}>
                    <td className="px-3 py-2 text-slate-500 tabular-nums">{r.n}</td>
                    {fields.map((f) => (
                      <td key={f.key} className={cn('max-w-56 px-3 py-2 align-top', r.problems[f.key] ? 'font-medium text-red-700' : 'text-slate-800')}>
                        <span className="block truncate">{r.fixed[f.key] ?? r.cells[job.mapping[f.key] ?? ''] ?? ''}</span>
                        {r.problems[f.key] && <span className="block text-xs font-normal">{r.problems[f.key]}</span>}
                      </td>
                    ))}
                    <td className="px-3 py-2 align-top text-xs">{r.state === 'ok' ? <Badge tone="green">{tr('Good')}</Badge> : r.state === 'duplicate' ? <span className="text-amber-800">{r.duplicateOf}</span> : <Badge tone="red">{tr('Not saved')}</Badge>}</td>
                    <td className="px-3 py-1 text-right">
                      <Button variant="ghost" aria-label={tr('Correct row {n}', { n: r.n })} onClick={() => setFixing(r)}>
                        <Pencil className="size-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyState title={tr('No rows here')} />
          )}
        </Card>
      )}
      <Pager page={page} pages={rows.data?.pages ?? 1} onPage={setPage} />
      {start.error != null && (
        <div className="mt-4">
          <Alert>{errorMessage(start.error)}</Alert>
        </div>
      )}
      <div className="sticky bottom-0 mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-canvas py-3">
        <p className="text-sm text-slate-600">{job.counts.errors ? tr('{n} rows with problems are left out unless you correct them.', { n: job.counts.errors }) : tr('You can take this upload back afterwards.')}</p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onBack}>
            {tr('Back to columns')}
          </Button>
          <Button disabled={!count} loading={start.isPending} onClick={() => confirmThen(job.kind === 'staff' ? tr('Send {n} invitations by email?', { n: count }) : tr('Save {n} rows?', { n: count }), () => start.mutate(), job.kind === 'staff' ? 'Send' : 'Save')}>
            {job.kind === 'staff' ? tr('Send {n} invitations', { n: count }) : tr('Save {n} rows', { n: count.toLocaleString('en-IN') })}
          </Button>
        </div>
      </div>
      {fixing && <FixRow job={job} kind={kind} row={fixing} onClose={() => setFixing(null)} onSaved={onSaved} />}
    </>
  );
}

function FixRow({ job, kind, row, onClose, onSaved }: { job: Job; kind: KindInfo; row: RowItem; onClose: () => void; onSaved: (j: Job) => void }) {
  const { base } = useEducation();
  const start = Object.fromEntries(kind.fields.map((f) => [f.key, row.fixed[f.key] ?? row.cells[job.mapping[f.key] ?? ''] ?? '']));
  const [v, setV] = useState<Record<string, string>>(start);
  const save = useMutation({
    meta: { done: tr('Row checked again') },
    mutationFn: () => api.patch<{ import: Job }>(`${base}/imports/${job.id}/rows/${row.n}`, { values: Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== start[k])) }),
    onSuccess: (r) => (onSaved(r.import), onClose()),
  });
  return (
    <Modal title={tr('Row {n}', { n: row.n })} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2">
          {kind.fields.map((f) => (
            <Field key={f.key} label={`${tr(f.label)}${f.required ? ' *' : ''}`} htmlFor={`fx-${f.key}`} error={row.problems[f.key]}>
              <Input id={`fx-${f.key}`} value={v[f.key] ?? ''} invalid={!!row.problems[f.key]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
            </Field>
          ))}
        </div>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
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

const PAGE_OF: Record<Kind, string> = { leads: 'education/admissions', students: 'education/students?status=new', parents: 'education/parents', staff: 'team', fees: 'fees', attendance: 'education/attendance', marks: 'education/tests', timetable: 'education/batches' };

function Report({ job, kind, home, onSaved }: { job: Job; kind: KindInfo; home: string; onSaved: (j: Job) => void }) {
  const { base, tz } = useEducation();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const undo = useMutation({ mutationFn: () => api.post<{ import: Job }>(`${base}/imports/${job.id}/undo`), onSuccess: (r) => onSaved(r.import), onError: toast.error });
  const again = useMutation({ mutationFn: () => api.post<{ import: Job }>(`${base}/imports/${job.id}/start`), onSuccess: (r) => onSaved(r.import), onError: toast.error });
  const busy = job.status === 'running' || job.status === 'undoing';
  const show: Show = job.undone ? 'kept' : 'failed';
  const some = job.undone ? job.undone.kept : job.report.failed;
  const rows = useRows(job.id, show, page);
  const done = job.report.created + job.report.updated + job.report.skipped + job.report.failed;
  if (busy)
    return (
      <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <p className="text-sm font-medium text-ink" role="status">
          {job.status === 'undoing' ? tr('Taking the rows back…') : tr('Saving the rows…')}
        </p>
        {job.status === 'running' && (
          <>
            <div className="h-2 w-64 max-w-full overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-brand-600 transition-[width]" style={{ width: `${Math.max(4, Math.min(100, (done / Math.max(1, job.counts.ok + job.counts.duplicates)) * 100))}%` }} />
            </div>
            <p className="text-xs text-slate-500">{tr('You can leave this page. The report will be here when you come back.')}</p>
          </>
        )}
      </Card>
    );
  const tallies: [string, number][] = [
    [job.kind === 'staff' ? tr('Invited') : tr('Added'), job.report.created],
    [tr('Updated'), job.report.updated],
    [tr('Left out: already there'), Math.max(job.report.skipped, job.options.duplicates === 'skip' ? job.counts.duplicates : 0)],
    [tr('Left out: problems'), job.counts.errors],
    [tr('Could not be saved'), job.report.failed],
  ];
  return (
    <div className="space-y-4">
      {job.status === 'failed' && (
        <Alert>
          {tr('The upload stopped: {reason}', { reason: job.error ?? tr('unknown reason') })} {tr('Rows that were already saved stay saved. Continue to save the rest.')}
        </Alert>
      )}
      {job.undone && <Alert tone="info">{tr('Taken back by {by} on {at}: {removed} rows removed, {kept} kept because they are already in use.', { by: job.undone.by, at: whenLabel(job.undone.at, tz), removed: job.undone.removed, kept: job.undone.kept })}</Alert>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tallies.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-surface p-4 shadow-card">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="text-2xl font-semibold text-ink tabular-nums">{value.toLocaleString('en-IN')}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {job.status === 'failed' && (
          <Button loading={again.isPending} onClick={() => again.mutate()}>
            {tr('Continue')}
          </Button>
        )}
        {job.report.created + job.report.updated > 0 && !job.undone && (
          <LinkButton variant="primary" to={`${home}/${PAGE_OF[job.kind]}`}>
            {tr('Open {page}', { page: tr(kind.label) })}
          </LinkButton>
        )}
        <Button variant="secondary" onClick={() => void api.download(`${base}/imports/${job.id}/report`, `${job.kind}-report.xlsx`).catch(toast.error)}>
          <Download className="size-4" /> {tr('Download the report')}
        </Button>
        {job.canUndo && !job.undone && (
          <Button variant="secondary" loading={undo.isPending} onClick={() => confirmThen(tr('Take this upload back? Everything it added is removed, except what is already in use.'), () => undo.mutate(), 'Take back')}>
            <RotateCcw className="size-4" /> {tr('Take back')}
          </Button>
        )}
      </div>
      {some > 0 && (
        <Card className="overflow-hidden">
          <h2 className="px-4 pt-4 text-sm font-semibold text-ink">{job.undone ? tr('Kept rows') : tr('Rows that could not be saved')}</h2>
          <ul className="divide-y divide-slate-100">
            {rows.data?.rows.map((r) => (
              <li key={r.n} className="flex gap-4 px-4 py-2.5 text-sm">
                <span className="w-14 shrink-0 text-slate-500">{tr('Row {n}', { n: r.n })}</span>
                <span className="min-w-0 flex-1 truncate text-slate-800">{Object.values(r.cells).filter(Boolean).slice(0, 3).join(' · ')}</span>
                <span className="text-slate-600">{r.message}</span>
              </li>
            ))}
          </ul>
          <Pager page={page} pages={rows.data?.pages ?? 1} onPage={setPage} />
        </Card>
      )}
    </div>
  );
}
