import { useMutation } from '@tanstack/react-query';
import { BookOpen, Download, FileText, Library, ListChecks, NotebookPen, Shapes, Trash2, Upload, Video } from 'lucide-react';
import { useRef, useState, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { confirmThen } from '../../../components/confirm';
import { useToast } from '../../../components/feedback';
import { SectionNav, type SectionItem } from '../../../components/SectionNav';
import { Badge, Button, Field, Select, cn } from '../../../components/ui';
import { useWorkspace } from '../../../layouts/workspaceContext';
import { api, type Permission } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { useBatches, useEdu, useEducation, type Batch } from '../shared';

export interface Subject {
  id: string;
  name: string;
  code: string;
  courseIds: string[];
  active: boolean;
}
export interface Named {
  id: string;
  name: string;
}
export interface PrivateFile {
  id: string;
  name: string;
  size: number;
  mimeType?: string;
}
/** What came of a round of messages. */
export interface Told {
  sent: number;
  failed: number;
  reason: string | null;
}
export const useSubjects = () => useEdu<{ subjects: Subject[] }>('/subjects');

export function toldText(told: Told | null | undefined): string {
  if (!told) return '';
  if (!told.sent && !told.failed) return tr('Everybody was told already, so nothing was sent.');
  return [tr('WhatsApp: {sent} sent, {failed} not sent.', { sent: told.sent, failed: told.failed }), told.reason].filter(Boolean).join(' ');
}

/** The pages of one area, as pills under the page title. Pages this person may not open are left out. */
export function AreaNav({ label, items }: { label: string; items: (Omit<SectionItem, 'to'> & { to: string; needs?: Permission })[] }) {
  const { home } = useEducation();
  const { can } = useWorkspace();
  const seen = items.filter((i) => !i.needs || can(i.needs));
  if (seen.length < 2) return null;
  return <SectionNav label={label} className="mb-4 px-0 sm:px-0" items={seen.map(({ needs: _, ...i }) => ({ ...i, to: `${home}/${i.to}` }))} />;
}
export const AcademicsNav = () => (
  <AreaNav
    label={tr('Academics')}
    items={[
      { to: 'education/batches', label: tr('Courses & batches'), icon: BookOpen },
      { to: 'education/materials', label: tr('Study material'), icon: Library, needs: 'attendance:mark' },
      { to: 'education/homework', label: tr('Homework'), icon: NotebookPen, needs: 'attendance:mark' },
      { to: 'education/classes', label: tr('Live classes'), icon: Video, needs: 'attendance:mark' },
      { to: 'education/syllabus', label: tr('Syllabus'), icon: ListChecks, needs: 'attendance:mark' },
      { to: 'education/subjects', label: tr('Subjects'), icon: Shapes },
    ]}
  />
);

export const areaClass = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-900 hover:border-slate-400 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none';
export const TextArea = ({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea rows={4} className={cn(areaClass, className)} {...props} />;

/** Batch and subject filter of a list. */
export function ListFilter({ batchId, subjectId, onBatch, onSubject, children }: { batchId: string; subjectId: string; onBatch: (id: string) => void; onSubject: (id: string) => void; children?: ReactNode }) {
  const batches = useBatches().data?.batches ?? [];
  const subjects = useSubjects().data?.subjects ?? [];
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      <Select className="w-full sm:w-60" aria-label={tr('Batch')} value={batchId} onChange={(e) => onBatch(e.target.value)}>
        <option value="">{tr('All batches')}</option>
        {batches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name} ({b.course.name})
          </option>
        ))}
      </Select>
      <Select className="w-full sm:w-52" aria-label={tr('Subject')} value={subjectId} onChange={(e) => onSubject(e.target.value)}>
        <option value="">{tr('All subjects')}</option>
        {subjects.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      {children}
    </div>
  );
}

export function SubjectField({ id, value, onChange, error, required, batchIds = [] }: { id: string; value: string; onChange: (id: string) => void; error?: string; required?: boolean; /** Subjects of these batches' courses come first. */ batchIds?: string[] }) {
  const { batches: manage } = useEducation();
  const all = useSubjects().data?.subjects.filter((s) => s.active || s.id === value) ?? [];
  const batches = useBatches().data?.batches.filter((b) => batchIds.includes(b.id)) ?? [];
  const fits = (s: Subject) => !s.courseIds.length || batches.some((b) => s.courseIds.includes(b.course.id));
  const list = batches.length ? [...all.filter(fits), ...all.filter((s) => !fits(s))] : all;
  return (
    <Field label={tr('Subject')} htmlFor={id} error={error} hint={!all.length ? (manage ? tr('Add subjects under Academics > Subjects.') : tr('No subjects yet.')) : undefined}>
      <Select id={id} required={required} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{required ? tr('Choose a subject') : tr('No subject')}</option>
        {list.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Which batches something is for. */
export function BatchChoice({ value, onChange, error, among, label = tr('For') }: { value: string[]; onChange: (ids: string[]) => void; error?: string; /** Only these. */ among?: Named[]; label?: string }) {
  const all = useBatches(undefined, !among).data?.batches ?? [];
  const list: (Named & { course?: Batch['course'] })[] = among ?? all;
  return (
    <fieldset>
      <legend className="mb-1.5 flex w-full items-center justify-between text-sm font-medium text-slate-700">
        {label}
        {list.length > 1 && (
          <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => onChange(value.length === list.length ? [] : list.map((b) => b.id))}>
            {value.length === list.length ? tr('Choose none') : tr('Choose all')}
          </button>
        )}
      </legend>
      <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto rounded-xl border border-slate-200 p-2">
        {list.map((b) => {
          const on = value.includes(b.id);
          return (
            <button key={b.id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== b.id) : [...value, b.id])} className={cn('min-h-9 rounded-full border px-3 text-sm', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 text-slate-700 hover:border-slate-400')}>
              {b.name}
            </button>
          );
        })}
        {!list.length && <span className="px-1 py-1.5 text-sm text-slate-500">{tr('No running batches.')}</span>}
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </fieldset>
  );
}

const TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
export const FILE_ACCEPT = TYPES.join(',');
/** The files that can be sent, and what is wrong with the others. */
export function checkFiles(list: FileList | File[]): { ok: File[]; problem: string } {
  const all = [...list];
  const bad = all.filter((f) => !TYPES.includes(f.type));
  const big = all.filter((f) => TYPES.includes(f.type) && f.size > 10 * 1024 * 1024);
  return { ok: all.filter((f) => !bad.includes(f) && !big.includes(f)), problem: [bad.length && tr('Only PDF, JPG and PNG files: {names}', { names: bad.map((f) => f.name).join(', ') }), big.length && tr('Files can be up to 10 MB: {names}', { names: big.map((f) => f.name).join(', ') })].filter(Boolean).join(' ') };
}
export const sizeLabel = (bytes: number) => (bytes < 1024 * 1024 ? tr('{x} KB', { x: Math.max(1, Math.round(bytes / 1024)) }) : tr('{x} MB', { x: (bytes / 1024 / 1024).toFixed(1) }));

/** Files of a material or homework: several can be added at once. `path` is where they live. */
export function FileList({ files, path, edit, onChange }: { files: PrivateFile[]; path: string; edit: boolean; onChange: () => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [done, setDone] = useState<[number, number] | null>(null);
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: (id: string) => api.delete(`${path}/${id}`), onSuccess: onChange, onError: toast.error });
  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    const { ok, problem } = checkFiles(list);
    if (problem) toast.error(problem);
    for (const [i, f] of ok.entries()) {
      setDone([i, ok.length]);
      try {
        await api.upload(path, f);
      } catch (err) {
        toast.error(err);
        break;
      }
    }
    setDone(null);
    onChange();
  };
  return (
    <div className="space-y-2">
      {files.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <FileText className="size-4 shrink-0 text-slate-500" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-slate-800">{f.name}</span>
              <span className="text-xs text-slate-500">{sizeLabel(f.size)}</span>
              <Button type="button" variant="ghost" className="px-2" aria-label={tr('Download {x}', { x: f.name })} onClick={() => void api.download(`${path}/${f.id}`, f.name).catch(toast.error)}>
                <Download className="size-4" />
              </Button>
              {edit && (
                <Button type="button" variant="ghost" className="px-2" aria-label={tr('Delete {x}', { x: f.name })} onClick={() => confirmThen(tr('Delete {x}? This cannot be undone.', { x: f.name }), () => remove.mutate(f.id))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && files.length < 10 && (
        <>
          <Button type="button" variant="secondary" loading={!!done} onClick={() => input.current?.click()}>
            <Upload className="size-4" /> {done ? tr('Uploading {n} of {all}', { n: done[0] + 1, all: done[1] }) : tr('Add files')}
          </Button>
          <input ref={input} type="file" hidden multiple accept={FILE_ACCEPT} onChange={(e) => (void add(e.target.files), (e.target.value = ''))} />
          <p className="text-xs text-slate-500">{tr('PDF, JPG or PNG, up to 10 MB each and 10 files.')}</p>
        </>
      )}
    </div>
  );
}

export const LiveBadge = ({ at }: { at: string | null }) => (at ? <Badge tone="green">{tr('Published')}</Badge> : <Badge tone="amber">{tr('Draft')}</Badge>);

/** Publishing, with the choice to send a message. Nothing goes out unless the box is ticked. */
export function TellBox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} /> <span>{label}</span>
    </label>
  );
}
