import { useMutation } from '@tanstack/react-query';
import { Check, Download, FileUp, Plus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { dayLabel } from '../fees/shared';
import { BranchField, INTERESTS, useEdu, useEducation, whenLabel, type ApplicationDoc, type Enquiry, type Interest } from './shared';

export interface LeadDetails {
  email: string;
  branchId: string;
  interest: Interest | '';
  parentName: string;
  parentPhone: string;
  qualification: string;
  school: string;
  location: string;
  expectedOn: string;
}
export const detailsOf = (e?: Enquiry | null, branchId = ''): LeadDetails => ({
  email: e?.contact?.email ?? '',
  branchId: e?.branchId ?? branchId,
  interest: e?.interest ?? '',
  parentName: e?.parentName ?? '',
  parentPhone: e?.parentPhone ?? '',
  qualification: e?.qualification ?? '',
  school: e?.school ?? '',
  location: e?.location ?? '',
  expectedOn: e?.expectedOn ?? '',
});
/** Empty choices are sent as "none", texts as they are. */
export const toDetails = (d: Partial<LeadDetails>): object => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, ['branchId', 'interest', 'expectedOn'].includes(k) ? v || null : v]));

export function LeadDetailFields({ value: d, onChange, error, disabled }: { value: LeadDetails; onChange: (c: Partial<LeadDetails>) => void; error?: unknown; disabled?: boolean }) {
  const text = (k: 'email' | 'parentName' | 'parentPhone' | 'qualification' | 'school' | 'location' | 'expectedOn', label: string, type = 'text', max = 120) => (
    <Field label={tr(label)} htmlFor={`ld-${k}`} error={fieldError(error, k)}>
      <Input id={`ld-${k}`} type={type} maxLength={type === 'date' ? undefined : max} value={d[k]} onChange={(e) => onChange({ [k]: e.target.value })} />
    </Field>
  );
  return (
    <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2">
      <Field label={tr('Interest')} htmlFor="ld-interest">
        <Select id="ld-interest" value={d.interest} onChange={(e) => onChange({ interest: e.target.value as Interest | '' })}>
          <option value="">{tr('Not known yet')}</option>
          {Object.entries(INTERESTS).map(([k, label]) => (
            <option key={k} value={k}>
              {tr(label)}
            </option>
          ))}
        </Select>
      </Field>
      {text('expectedOn', 'Expected admission date', 'date')}
      {text('parentName', "Parent's name")}
      {text('parentPhone', "Parent's number", 'tel', 30)}
      {text('email', 'Email', 'email', 254)}
      {text('location', 'Area or city', 'text', 160)}
      {text('school', 'School or college', 'text', 160)}
      {text('qualification', 'Last qualification')}
      <BranchField value={d.branchId} onChange={(branchId) => onChange({ branchId })} error={fieldError(error, 'branchId')} />
    </fieldset>
  );
}

/** The same fields on a saved lead: changed together, with one button. */
export function LeadDetailsForm({ enquiry: e, disabled, onSaved }: { enquiry: Enquiry; disabled: boolean; onSaved: (r: { enquiry: Enquiry }) => void }) {
  const { base } = useEducation();
  const [draft, setDraft] = useState<Partial<LeadDetails>>({});
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.patch<{ enquiry: Enquiry }>(`${base}/enquiries/${e.id}`, toDetails(draft)), onSuccess: (r) => (onSaved(r), setDraft({})) });
  return (
    <form className="space-y-4" onSubmit={(ev) => (ev.preventDefault(), save.mutate())}>
      <LeadDetailFields value={{ ...detailsOf(e), ...draft }} onChange={(c) => setDraft({ ...draft, ...c })} error={save.error} disabled={disabled} />
      {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
      {Object.keys(draft).length > 0 && (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setDraft({})}>
            {tr('Undo changes')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      )}
    </form>
  );
}

const APP_STATUS = { draft: ['Being filled in', 'gray'], review: ['Waiting for approval', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'] } as const;
const DOC_STATUS = { pending: ['Missing', 'gray'], received: ['Received', 'blue'], verified: ['Checked', 'green'], rejected: ['Not accepted', 'red'] } as const;
const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

export function usePickFile() {
  const toast = useToast();
  return (file: File | undefined, then: (f: File) => void) => {
    if (!file) return;
    if (!FILE_TYPES.includes(file.type)) return toast.error(tr('Upload a PDF, JPG or PNG file.'));
    if (file.size > 10 * 1024 * 1024) return toast.error(tr('Files can be up to 10 MB.'));
    then(file);
  };
}

/** The admission form: documents, checking, approval. */
export function ApplicationTab({ enquiry: e, disabled, onSaved }: { enquiry: Enquiry; disabled: boolean; onSaved: (r: { enquiry: Enquiry }) => void }) {
  const { base, approver, tz } = useEducation();
  const [name, setName] = useState('');
  const [why, setWhy] = useState<string | null>(null);
  const url = `${base}/enquiries/${e.id}/application`;
  const act = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: ({ path, body }: { path: string; body?: object }) => api.post<{ enquiry: Enquiry }>(`${url}${path}`, body),
    onSuccess: (r) => (onSaved(r), setName(''), setWhy(null)),
  });
  const a = e.application;
  if (!a)
    return (
      <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center">
        <p className="text-sm text-slate-600">{tr('An application collects the documents. The admission is confirmed after they are checked and approved.')}</p>
        {act.error != null && <Alert>{errorMessage(act.error)}</Alert>}
        {!disabled && (
          <Button className="mt-4" loading={act.isPending} onClick={() => act.mutate({ path: '' })}>
            {tr('Start the application')}
          </Button>
        )}
      </div>
    );
  const unchecked = a.documents.filter((d) => d.status !== 'verified').length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">{tr('Application no. {n}', { n: a.number })}</h3>
        <Badge tone={APP_STATUS[a.status][1]}>{tr(APP_STATUS[a.status][0])}</Badge>
        {a.decidedBy && a.decidedAt && <span className="text-xs text-slate-500">{tr('{by}, {at}', { by: a.decidedBy, at: whenLabel(a.decidedAt, tz) })}</span>}
      </div>
      {a.note && <Alert tone={a.status === 'rejected' ? 'error' : 'info'}>{a.note}</Alert>}
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {a.documents.map((d) => (
          <DocumentRow key={d.id} doc={d} enquiryId={e.id} disabled={disabled || a.status === 'approved'} onSaved={onSaved} />
        ))}
        {!a.documents.length && <li className="px-4 py-3 text-sm text-slate-500">{tr('No documents on the list.')}</li>}
      </ul>
      {!disabled && a.status !== 'approved' && (
        <form className="flex flex-wrap gap-2" onSubmit={(ev) => (ev.preventDefault(), act.mutate({ path: '/documents', body: { name } }))}>
          <Input className="w-full sm:w-64" required maxLength={100} aria-label={tr('Another document')} placeholder={tr('Another document')} value={name} onChange={(ev) => setName(ev.target.value)} />
          <Button type="submit" variant="secondary" loading={act.isPending && act.variables.path === '/documents'}>
            <Plus className="size-4" /> {tr('Add to the list')}
          </Button>
        </form>
      )}
      {act.error != null && <Alert>{errorMessage(act.error)}</Alert>}
      {!disabled && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-4">
          {(a.status === 'draft' || a.status === 'rejected') && (
            <Button loading={act.isPending && act.variables.path === '/review'} onClick={() => act.mutate({ path: '/review' })}>
              {tr('Send for approval')}
            </Button>
          )}
          {a.status === 'review' && !approver && <p className="text-sm text-slate-600">{tr('An admission manager, manager or admin approves it.')}</p>}
          {a.status === 'review' && approver && why === null && (
            <>
              {unchecked > 0 && <p className="mr-auto text-sm text-slate-600">{tr('{n} documents are not checked yet.', { n: unchecked })}</p>}
              <Button variant="secondary" onClick={() => setWhy('')}>
                {tr('Reject')}
              </Button>
              <Button disabled={unchecked > 0} loading={act.isPending} onClick={() => act.mutate({ path: '/decision', body: { approve: true } })}>
                {tr('Approve')}
              </Button>
            </>
          )}
          {why !== null && (
            <form className="flex w-full flex-wrap gap-2" onSubmit={(ev) => (ev.preventDefault(), act.mutate({ path: '/decision', body: { approve: false, note: why } }))}>
              <Input className="min-w-48 flex-1" required autoFocus maxLength={500} aria-label={tr('Why is it rejected?')} placeholder={tr('Why is it rejected?')} value={why} onChange={(ev) => setWhy(ev.target.value)} />
              <Button type="button" variant="ghost" onClick={() => setWhy(null)}>
                {tr('Cancel')}
              </Button>
              <Button type="submit" loading={act.isPending}>
                {tr('Reject')}
              </Button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

function DocumentRow({ doc: d, enquiryId, disabled, onSaved }: { doc: ApplicationDoc; enquiryId: string; disabled: boolean; onSaved: (r: { enquiry: Enquiry }) => void }) {
  const { base } = useEducation();
  const toast = useToast();
  const pick = usePickFile();
  const input = useRef<HTMLInputElement>(null);
  const [why, setWhy] = useState<string | null>(null);
  const set = useMutation({ mutationFn: (body: { status: ApplicationDoc['status']; note?: string }) => api.patch<{ enquiry: Enquiry }>(`${base}/enquiries/${enquiryId}/application/documents/${d.id}`, body), onSuccess: (r) => (onSaved(r), setWhy(null)), onError: toast.error });
  const send = useMutation({ meta: { done: tr('Uploaded') }, mutationFn: (f: File) => api.upload<{ enquiry: Enquiry }>(`${base}/enquiries/${enquiryId}/files?documentId=${d.id}`, f), onSuccess: onSaved, onError: toast.error });
  return (
    <li className="px-3.5 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 basis-40">
          <span className="block truncate font-medium text-ink">{d.name}</span>
          {d.note && <span className="block text-xs text-red-700">{d.note}</span>}
        </span>
        <Badge tone={DOC_STATUS[d.status][1]}>{tr(DOC_STATUS[d.status][0])}</Badge>
        {d.fileId && (
          <Button variant="ghost" aria-label={tr('Download {x}', { x: d.name })} onClick={() => void api.download(`${base.replace(/\/education$/, '')}/private-files/${d.fileId}`, d.name).catch(toast.error)}>
            <Download className="size-4" />
          </Button>
        )}
        {!disabled && (
          <>
            <Button variant="ghost" loading={send.isPending} aria-label={tr('Upload {x}', { x: d.name })} onClick={() => input.current?.click()}>
              <FileUp className="size-4" />
            </Button>
            <input ref={input} type="file" hidden accept={FILE_TYPES.join(',')} onChange={(e) => (pick(e.target.files?.[0], (f) => send.mutate(f)), (e.target.value = ''))} />
            {d.status === 'pending' && (
              <Button variant="secondary" loading={set.isPending} onClick={() => set.mutate({ status: 'received' })}>
                {tr('Received')}
              </Button>
            )}
            {(d.status === 'received' || d.status === 'rejected') && (
              <Button variant="secondary" loading={set.isPending} onClick={() => set.mutate({ status: 'verified' })}>
                <Check className="size-4" /> {tr('Checked')}
              </Button>
            )}
            {(d.status === 'received' || d.status === 'verified') && why === null && (
              <Button variant="ghost" aria-label={tr('Do not accept {x}', { x: d.name })} onClick={() => setWhy('')}>
                <X className="size-4" />
              </Button>
            )}
          </>
        )}
      </div>
      {why !== null && (
        <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => (e.preventDefault(), set.mutate({ status: 'rejected', note: why }))}>
          <Input className="min-w-40 flex-1" required autoFocus maxLength={300} aria-label={tr('What is wrong with it?')} placeholder={tr('What is wrong with it?')} value={why} onChange={(e) => setWhy(e.target.value)} />
          <Button type="button" variant="ghost" onClick={() => setWhy(null)}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={set.isPending}>
            {tr('Save')}
          </Button>
        </form>
      )}
    </li>
  );
}

interface History {
  chatId: string | null;
  timeline: { at: string; kind: string; text: string; by: string | null }[];
  files: { id: string; label: string; name: string; size: number; createdAt: string }[];
  others: { id: string; name: string; status: Enquiry['status']; createdAt: string }[];
}
const KIND: Record<string, string> = { event: 'Update', message_in: 'Message received', message_out: 'Message sent', call: 'Call', visit: 'Appointment', follow_up: 'Follow-up' };

/** Changes, chats, calls, demos and files of one lead, and other enquiries of the same number. */
export function HistoryTab({ enquiry: e, disabled, onSaved }: { enquiry: Enquiry; disabled: boolean; onSaved: (r: { enquiry: Enquiry }) => void }) {
  const { base, tz } = useEducation();
  const toast = useToast();
  const pick = usePickFile();
  const input = useRef<HTMLInputElement>(null);
  const q = useEdu<History>(`/enquiries/${e.id}/timeline`);
  const send = useMutation({ meta: { done: tr('Uploaded') }, mutationFn: (f: File) => api.upload<{ enquiry: Enquiry }>(`${base}/enquiries/${e.id}/files`, f), onSuccess: onSaved, onError: toast.error });
  const merge = useMutation({ meta: { done: tr('Merged') }, mutationFn: (otherId: string) => api.post<{ enquiry: Enquiry }>(`${base}/enquiries/${e.id}/merge`, { otherId }), onSuccess: onSaved, onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the history')} onRetry={() => void q.refetch()} />;
  const { timeline, files, others } = q.data;
  return (
    <div className="space-y-5">
      {others.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <h3 className="font-semibold">{tr('Other enquiries of this number')}</h3>
          <ul className="mt-2 space-y-2">
            {others.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {o.name || tr('No name')}, {dayLabel(o.createdAt.slice(0, 10))}
                </span>
                {!disabled && e.status === 'open' && o.status === 'open' && (
                  <Button variant="secondary" loading={merge.isPending} onClick={() => confirmThen(tr('Merge the two enquiries? This one stays and takes over what is missing; the other goes to the archive.'), () => merge.mutate(o.id), 'Merge')}>
                    {tr('Merge into this one')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-ink">{tr('Documents')}</h3>
          {!disabled && e.status === 'open' && (
            <>
              <Button variant="secondary" loading={send.isPending} onClick={() => input.current?.click()}>
                <FileUp className="size-4" /> {tr('Upload')}
              </Button>
              <input ref={input} type="file" hidden accept={FILE_TYPES.join(',')} onChange={(ev) => (pick(ev.target.files?.[0], (f) => send.mutate(f)), (ev.target.value = ''))} />
            </>
          )}
        </div>
        {files.length ? (
          <ul className="divide-y divide-slate-100">
            {files.map((f) => (
              <li key={f.id} className="flex items-center gap-2 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate text-slate-800">{f.label || f.name}</span>
                <Button variant="ghost" aria-label={tr('Download {x}', { x: f.label || f.name })} onClick={() => void api.download(`${base.replace(/\/education$/, '')}/private-files/${f.id}`, f.name).catch(toast.error)}>
                  <Download className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{tr('No documents yet.')}</p>
        )}
      </section>
      <section>
        <h3 className="mb-3 text-sm font-semibold text-ink">{tr('Timeline')}</h3>
        <ol className="space-y-3 border-l border-slate-200 pl-4">
          {timeline.map((x, i) => (
            <li key={i} className="text-sm">
              <p className="text-xs text-slate-500">
                {tr(KIND[x.kind] ?? 'Update')} · {whenLabel(x.at, tz)}
                {x.by && ` · ${x.by}`}
              </p>
              <p className={cn('break-words whitespace-pre-wrap text-slate-800')}>{x.text}</p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
