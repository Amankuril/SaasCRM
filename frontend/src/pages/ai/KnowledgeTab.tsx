import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, FileText, Globe, MessageSquareText, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Spinner, cn, errorMessage, fieldError, segment } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { ApiError, api, type KnowledgeSource } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { textarea } from './shared';

const KINDS = [['faq', 'Q & A'], ['text', 'Text'], ['file', 'File'], ['url', 'Web page']] as const;
const ICON = { faq: MessageSquareText, text: BookOpen, file: FileText, url: Globe };
const STATUS = { processing: ['Processing', 'amber'], ready: ['Ready', 'green'], failed: ['Failed', 'red'] } as const;
const EMPTY = { question: '', answer: '', title: '', content: '', url: '' };
/** Some systems report no type, or a spreadsheet type, for a CSV file. */
const typeOf = (f: File): string => (/\.pdf$/i.test(f.name) ? 'application/pdf' : /\.csv$/i.test(f.name) ? 'text/csv' : /\.xlsx$/i.test(f.name) ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : /\.docx$/i.test(f.name) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain');

/** `stacked`: the list below the form, for a narrow column. */
export function KnowledgeTab({ stacked = false }: { stacked?: boolean }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const editable = can('ai:manage') && workspace.status !== 'suspended';
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('faq');
  const [form, setForm] = useState(EMPTY);
  const [file, setFile] = useState<File | null>(null);
  const base = `/workspaces/${workspace.id}/ai/knowledge`;
  const list = useQuery({
    queryKey: ['ai-knowledge', workspace.id],
    queryFn: () => api.get<{ sources: KnowledgeSource[] }>(base),
    refetchInterval: (q) => (q.state.data?.sources.some((s) => s.status === 'processing') ? 4000 : false),
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['ai-knowledge', workspace.id] });
  const add = useMutation({
    mutationFn: async () => {
      if (kind === 'file') return void (await api.upload(`${base}/files?${new URLSearchParams({ name: file!.name })}`, new File([file!], file!.name, { type: typeOf(file!) })));
      await api.post(base, kind === 'faq' ? { type: 'faq', question: form.question, answer: form.answer } : kind === 'text' ? { type: 'text', title: form.title, content: form.content } : { type: 'url', url: form.url });
    },
    onSuccess: () => {
      setForm(EMPTY);
      setFile(null);
      refresh();
    },
  });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: (id: string) => api.delete(`${base}/${id}`), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const reload = useMutation({ mutationFn: (id: string) => api.post(`${base}/${id}/refresh`), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const err = add.error;
  const set = (patch: Partial<typeof EMPTY>) => setForm({ ...form, ...patch });

  return (
    <div className={cn('grid grid-cols-1 items-start gap-6', !stacked && 'lg:grid-cols-5')}>
      {editable && (
        <Card className={cn('space-y-4 p-5', !stacked && 'lg:col-span-2')}>
          <h2 className="text-sm font-semibold text-ink">Add knowledge</h2>
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
            {KINDS.map(([k, l]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); add.reset(); }} className={cn('min-h-8 flex-1 px-2 text-sm', segment(kind === k))}>{l}</button>)}
          </div>
          {err != null && !(err instanceof ApiError && err.code === 'VALIDATION_ERROR') && <Alert>{errorMessage(err)}</Alert>}
          {kind === 'faq' && (
            <>
              <Field label="Question" htmlFor="kq" error={fieldError(err, 'question')}><Input id="kq" value={form.question} onChange={(e) => set({ question: e.target.value })} placeholder="What are your timings?" /></Field>
              <Field label="Answer" htmlFor="ka" error={fieldError(err, 'answer')}><textarea id="ka" rows={3} className={textarea} value={form.answer} onChange={(e) => set({ answer: e.target.value })} /></Field>
            </>
          )}
          {kind === 'text' && (
            <>
              <Field label="Title" htmlFor="kt" error={fieldError(err, 'title')}><Input id="kt" value={form.title} onChange={(e) => set({ title: e.target.value })} placeholder="Policies, services, course details" /></Field>
              <Field label="Content" htmlFor="kc" error={fieldError(err, 'content')}><textarea id="kc" rows={8} className={textarea} value={form.content} onChange={(e) => set({ content: e.target.value })} /></Field>
            </>
          )}
          {kind === 'file' && (
            <Field label="Brochure, fee list or price list" htmlFor="kf" hint="PDF, Word, Excel, CSV or text file, up to 8 MB. Do not upload files with customer or patient details.">
              <input key={file ? 'f' : 'none'} id="kf" type="file" accept=".pdf,.docx,.xlsx,.csv,.txt" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium" onChange={(e) => e.target.files?.[0] && setFile(e.target.files[0])} />
              {file && <p className="text-xs text-slate-600">{file.name}</p>}
            </Field>
          )}
          {kind === 'url' && (
            <Field label="Page address" htmlFor="ku" error={fieldError(err, 'url')} hint="Public https pages only. The text is read once; use refresh to read it again."><Input id="ku" type="url" value={form.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://yourbusiness.com/faq" /></Field>
          )}
          <Button loading={add.isPending} disabled={kind === 'file' && !file} onClick={() => add.mutate()}>Add to knowledge</Button>
          <p className="text-xs text-slate-500">New knowledge is used at once, also by the assistant customers talk to.</p>
        </Card>
      )}
      <Card className={stacked ? 'max-h-[36rem] overflow-y-auto' : editable ? 'lg:col-span-3' : 'lg:col-span-5'}>
        {list.isPending ? (
          <Spinner />
        ) : list.error ? (
          <LoadError error={list.error} what="this list" onRetry={() => void list.refetch()} />
        ) : !list.data.sources.length ? (
          <EmptyState icon={<BookOpen className="size-5" />} title="No knowledge yet">Add questions and answers, a brochure, a price list or your website.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.sources.map((s) => {
              const Icon = ICON[s.type];
              const [label, tone] = STATUS[s.status];
              return (
                <li key={s.id} className="flex gap-3 px-4 py-3 text-sm">
                  <Icon className="mt-0.5 size-4 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><p className="min-w-0 truncate font-medium text-slate-800">{s.title}</p><Badge tone={tone}>{label}</Badge></div>
                    {s.status === 'failed' ? <p className="mt-0.5 text-xs text-red-600">{s.error}</p> : <p className="mt-0.5 line-clamp-2 text-xs break-words text-slate-500">{s.preview}</p>}
                    {s.lastIngestedAt && <p className="mt-0.5 text-xs text-slate-400">Read {formatDate(s.lastIngestedAt, true)}</p>}
                  </div>
                  {editable && (
                    <div className="flex shrink-0 items-start gap-1">
                      {(s.type === 'url' || (s.type === 'file' && s.status === 'failed')) && (
                        <button type="button" onClick={() => reload.mutate(s.id)} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={s.type === 'url' ? 'Refresh page' : 'Read the file again'}><RefreshCw className={cn('size-4', reload.isPending && reload.variables === s.id && 'animate-spin')} /></button>
                      )}
                      <button type="button" onClick={() => confirmThen(`Delete "${s.title}"?`, () => remove.mutate(s.id))} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Delete"><Trash2 className="size-4" /></button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
