import { useMutation } from '@tanstack/react-query';
import { BookText, ExternalLink, Eye, FileText, Library, Link2, Paperclip, Plus, Trash2, Video, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { Actions, useBatches, useEdu, useEducation, whenLabel } from '../shared';
import { AcademicsNav, BatchChoice, FileList, ListFilter, LiveBadge, SubjectField, TellBox, TextArea, toldText, type Named, type PrivateFile, type Told } from './parts';

type Kind = 'notes' | 'pdf' | 'video' | 'ebook' | 'link' | 'other';
interface Material {
  id: string;
  title: string;
  kind: Kind;
  chapter: string;
  text: string;
  url: string;
  subject: Named | null;
  batches: Named[];
  publishedAt: string | null;
  by: string;
  createdAt: string;
  files: PrivateFile[];
  openedBy: number;
}
const KINDS: Record<Kind, [string, LucideIcon]> = { notes: ['Notes', FileText], pdf: ['PDF', Paperclip], video: ['Video', Video], ebook: ['E-book', BookText], link: ['Link', Link2], other: ['Other', FileText] };

/** Notes, files, videos and links for a batch. Families see them in the portal once published. */
export function MaterialsPage() {
  const { marks } = useEducation();
  const [batchId, setBatchId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const batches = useBatches().data?.batches ?? [];
  const q = useEdu<{ materials: Material[] }>(`/materials?${new URLSearchParams({ ...(batchId ? { batchId } : {}), ...(subjectId ? { subjectId } : {}) })}`);
  const groups = new Map<string, Material[]>();
  for (const m of q.data?.materials ?? []) {
    const k = [m.subject?.name ?? tr('No subject'), m.chapter].filter(Boolean).join(' · ');
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  return (
    <>
      <PageHeader
        title={tr('Study material')}
        description={tr('Notes, files, videos and links for your batches, sorted by subject and chapter.')}
        actions={
          marks && (
            <Button disabled={!batches.length} onClick={() => setOpen('new')}>
              <Plus className="size-4" /> {tr('Add material')}
            </Button>
          )
        }
      />
      <AcademicsNav />
      <ListFilter batchId={batchId} subjectId={subjectId} onBatch={setBatchId} onSubject={setSubjectId} />
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the study material')} onRetry={() => void q.refetch()} />
      ) : groups.size ? (
        <div className="space-y-4">
          {[...groups].map(([name, list]) => (
            <section key={name} aria-label={name}>
              <h2 className="mb-2 text-sm font-semibold text-ink">{name}</h2>
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {list.map((m) => {
                  const [label, Icon] = KINDS[m.kind];
                  return (
                    <li key={m.id}>
                      <button type="button" onClick={() => setOpen(m.id)} className="flex h-full w-full flex-col rounded-2xl border border-slate-200 bg-surface p-4 text-left shadow-card hover:border-slate-300">
                        <span className="flex w-full items-start gap-3">
                          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-600">
                            <Icon className="size-4" aria-hidden />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="line-clamp-2 text-sm font-semibold text-ink">{m.title}</span>
                            <span className="block text-xs text-slate-500">{tr(label)}</span>
                          </span>
                          <LiveBadge at={m.publishedAt} />
                        </span>
                        <span className="mt-3 line-clamp-2 text-xs text-slate-600">{m.batches.map((b) => b.name).join(', ')}</span>
                        <span className="mt-auto flex items-center gap-3 pt-2 text-xs text-slate-500">
                          {m.files.length > 0 && <span>{m.files.length === 1 ? tr('1 file') : tr('{n} files', { n: m.files.length })}</span>}
                          <span className="inline-flex items-center gap-1">
                            <Eye className="size-3.5" aria-hidden /> {tr('Opened by {n}', { n: m.openedBy })}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState icon={<Library className="size-5" />} title={tr('No study material yet')}>
            {batches.length ? tr('Add notes, a PDF or a video link, choose the batches and publish it.') : tr('Study material belongs to a batch. There is no batch yet.')}
          </EmptyState>
        </Card>
      )}
      {open === 'new' && <MaterialForm material={null} initial={batchId} onClose={() => setOpen(null)} onSaved={(m) => setOpen(m.id)} />}
      {open && open !== 'new' && <MaterialView key={open} id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function MaterialForm({ material: m, initial = '', onClose, onSaved }: { material: Material | null; initial?: string; onClose: () => void; onSaved: (m: Material) => void }) {
  const { base, refresh } = useEducation();
  const [f, setF] = useState({ title: m?.title ?? '', kind: m?.kind ?? ('notes' as Kind), subjectId: m?.subject?.id ?? '', chapter: m?.chapter ?? '', text: m?.text ?? '', url: m?.url ?? '', batchIds: m?.batches.map((b) => b.id) ?? (initial ? [initial] : []) });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, subjectId: f.subjectId || null };
      return m ? api.patch<{ material: Material }>(`${base}/materials/${m.id}`, body) : api.post<{ material: Material }>(`${base}/materials`, body);
    },
    onSuccess: (r) => (refresh(), onSaved(r.material)),
  });
  return (
    <Modal title={m ? tr('Edit material') : tr('Add material')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-[2fr_1fr]">
          <Field label={tr('Title')} htmlFor="ma-title" error={fieldError(save.error, 'title')}>
            <Input id="ma-title" required autoFocus maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </Field>
          <Field label={tr('Kind')} htmlFor="ma-kind">
            <Select id="ma-kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Kind })}>
              {(Object.keys(KINDS) as Kind[]).map((k) => (
                <option key={k} value={k}>
                  {tr(KINDS[k][0])}
                </option>
              ))}
            </Select>
          </Field>
          <SubjectField id="ma-subject" value={f.subjectId} onChange={(subjectId) => setF({ ...f, subjectId })} error={fieldError(save.error, 'subjectId')} batchIds={f.batchIds} />
          <Field label={tr('Chapter')} htmlFor="ma-chapter">
            <Input id="ma-chapter" maxLength={120} value={f.chapter} onChange={(e) => setF({ ...f, chapter: e.target.value })} />
          </Field>
        </div>
        <BatchChoice value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={fieldError(save.error, 'batchIds')} />
        <Field label={tr('Link')} htmlFor="ma-url" error={fieldError(save.error, 'url')} hint={tr('A video, a document or a page on the internet.')}>
          <Input id="ma-url" type="url" placeholder="https://" maxLength={1000} value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
        </Field>
        <Field label={tr('Text')} htmlFor="ma-text">
          <TextArea id="ma-text" rows={5} maxLength={10000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
        </Field>
        {!m && <p className="text-xs text-slate-500">{tr('You add files in the next step. Families see nothing before you publish.')}</p>}
        {save.error != null && !['title', 'url', 'batchIds', 'subjectId'].some((k) => fieldError(save.error, k)) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {m ? tr('Save') : tr('Next: files')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function MaterialView({ id, onClose }: { id: string; onClose: () => void }) {
  const { base, tz, marks, refresh } = useEducation();
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [tell, setTell] = useState(false);
  const path = `${base}/materials/${id}`;
  const q = useEdu<{ material: Material; opens: { student: Named; times: number; firstAt: string; lastAt: string }[] }>(`/materials/${id}`);
  const publish = useMutation({ mutationFn: () => api.post<{ told: Told | null }>(`${path}/publish`, { tell }), onSuccess: (r) => (toast.success([tr('Published.'), toldText(r.told)].filter(Boolean).join(' ')), refresh()), onError: toast.error });
  const hide = useMutation({ meta: { done: tr('Hidden from families') }, mutationFn: () => api.post(`${path}/unpublish`), onSuccess: refresh, onError: toast.error });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(path), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  const m = q.data?.material;
  if (edit && m) return <MaterialForm material={m} onClose={() => setEdit(false)} onSaved={() => setEdit(false)} />;
  return (
    <Modal title={m?.title ?? tr('Study material')} onClose={onClose} wide>
      {!q.data || !m ? (
        q.error ? (
          <LoadError error={q.error} what={tr('this material')} onRetry={() => void q.refetch()} />
        ) : (
          <Spinner />
        )
      ) : (
        <div className="space-y-5">
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <LiveBadge at={m.publishedAt} /> {[tr(KINDS[m.kind][0]), m.subject?.name, m.chapter, m.batches.map((b) => b.name).join(', ')].filter(Boolean).join(' · ')}
          </p>
          {m.text && <p className="text-sm break-words whitespace-pre-wrap text-slate-800">{m.text}</p>}
          {m.url && (
            <a href={m.url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline">
              <ExternalLink className="size-4 shrink-0" aria-hidden /> <span className="truncate">{m.url}</span>
            </a>
          )}
          <FileList files={m.files} path={`${path}/files`} edit={marks} onChange={refresh} />
          {m.publishedAt && (
            <section aria-label={tr('Who opened it')}>
              <h3 className="mb-1.5 text-sm font-medium text-slate-700">{tr('Who opened it')}</h3>
              {q.data.opens.length ? (
                <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 text-sm">
                  {q.data.opens.map((o) => (
                    <li key={o.student.id} className="flex justify-between gap-3 px-3 py-2">
                      <span className="truncate text-slate-800">{o.student.name}</span>
                      <span className="shrink-0 text-xs text-slate-500">{o.times === 1 ? whenLabel(o.lastAt, tz) : tr('{n} times, last {when}', { n: o.times, when: whenLabel(o.lastAt, tz) })}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-slate-500">{tr('Nobody yet. Opening it in the portal is counted here.')}</p>
              )}
            </section>
          )}
          {marks && (
            <>
              <TellBox checked={tell} onChange={setTell} label={m.publishedAt ? tr('Tell the families on WhatsApp now. Who was told already gets nothing.') : tr('Also tell the families on WhatsApp')} />
              <Actions>
                <Button variant="ghost" className={cn('mr-auto')} aria-label={tr('Delete material')} onClick={() => confirmThen(tr('Delete {name}? This cannot be undone.', { name: m.title }), () => remove.mutate())}>
                  <Trash2 className="size-4" />
                </Button>
                <Button variant="secondary" onClick={() => setEdit(true)}>
                  {tr('Edit')}
                </Button>
                {m.publishedAt && (
                  <Button variant="secondary" loading={hide.isPending} onClick={() => hide.mutate()}>
                    {tr('Hide from families')}
                  </Button>
                )}
                {(!m.publishedAt || tell) && (
                  <Button loading={publish.isPending} onClick={() => publish.mutate()}>
                    {m.publishedAt ? tr('Send') : tr('Publish')}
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
