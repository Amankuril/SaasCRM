import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileBadge, FileText, IdCard, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Tabs, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { dayLabel } from '../fees/shared';
import { Pager, SearchBox, useBatches, useEdu, useEducation } from './shared';
import { FormDialog } from './services/shared';

interface Template {
  key: string;
  name: string;
  title: string;
  body: string;
  active: boolean;
  builtIn: boolean;
  changed: boolean;
}
interface Templates {
  templates: Template[];
  fields: { key: string; label: string; typed: boolean }[];
}
interface Certificate {
  id: string;
  number: number;
  name: string;
  day: string;
  by: string;
  fileId: string | null;
  cancelledAt: string | null;
  cancelReason: string;
  student: { id: string; name: string; number: number | null };
}
interface Who {
  id: string;
  name: string;
  number: number | null;
}
const area = 'w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm';

/** Certificates with their register, ID cards of a whole batch, and the admission form. */
export function CertificatesPage() {
  const { base, batches: editor } = useEducation();
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'given' | 'cards' | 'wording'>('given');
  const [giving, setGiving] = useState(false);
  // Set when somebody comes from a student's page.
  const linked = (useLocation().state as { student?: Who } | null)?.student ?? null;
  const form = useMutation({ mutationFn: () => api.download(`${base}/certificates/admission-form.pdf`, 'admission-form.pdf'), onError: toast.error });
  return (
    <>
      <PageHeader
        title={tr('Certificates & ID cards')}
        actions={
          <>
            <Button variant="secondary" loading={form.isPending} onClick={() => form.mutate()}>
              <FileText className="size-4" /> {tr('Blank admission form')}
            </Button>
            <Button onClick={() => setGiving(true)}>
              <Plus className="size-4" /> {tr('Give a certificate')}
            </Button>
          </>
        }
      />
      <div className="mb-4">
        <Tabs label={tr('Certificates & ID cards')} value={tab} onChange={setTab} tabs={[{ value: 'given', label: tr('Register') }, { value: 'cards', label: tr('ID cards') }, ...(editor ? [{ value: 'wording' as const, label: tr('Wording') }] : [])]} />
      </div>
      {tab === 'given' ? <Register editor={editor} /> : tab === 'cards' ? <Cards /> : <Wording />}
      {(giving || linked) && <GiveDialog first={linked} onClose={() => (setGiving(false), linked && void navigate('.', { replace: true, state: null }))} />}
    </>
  );
}

function Register({ editor }: { editor: boolean }) {
  const { base } = useEducation();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [cancel, setCancel] = useState<Certificate | null>(null);
  const list = useEdu<{ certificates: Certificate[]; pages: number }>(`/certificates?${new URLSearchParams({ q, page: String(page) })}`);
  return (
    <>
      <div className="mb-4">
        <SearchBox placeholder={tr('Name or admission number')} onSearch={(t) => (setQ(t), setPage(1))} />
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the register')} onRetry={() => void list.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {list.data.certificates.length ? (
            <ul className="divide-y divide-slate-100">
              {list.data.certificates.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
                  <span className="w-12 text-slate-500 tabular-nums">{c.number}</span>
                  <span className="min-w-0 flex-1 basis-52">
                    <span className="block truncate font-medium text-ink">{c.student.name}</span>
                    <span className="block truncate text-xs text-slate-500">{[c.name, dayLabel(c.day), c.by, c.cancelReason].filter(Boolean).join(' · ')}</span>
                  </span>
                  {c.cancelledAt ? (
                    <Badge tone="red">{tr('Cancelled')}</Badge>
                  ) : (
                    <>
                      {c.fileId && (
                        <Button variant="secondary" onClick={() => void api.download(`${base.replace(/\/education$/, '')}/private-files/${c.fileId}`, `certificate-${c.number}.pdf`).catch(toast.error)}>
                          <Download className="size-4" /> PDF
                        </Button>
                      )}
                      {editor && (
                        <Button variant="ghost" onClick={() => setCancel(c)}>
                          {tr('Cancel it')}
                        </Button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<FileBadge className="size-5" />} title={q ? tr('No certificate matches') : tr('No certificates yet')}>
              {!q && tr('Every certificate gets a number and stays in this register.')}
            </EmptyState>
          )}
        </Card>
      )}
      <Pager page={page} pages={list.data?.pages ?? 1} onPage={setPage} />
      {cancel && <CancelDialog c={cancel} onClose={() => setCancel(null)} />}
    </>
  );
}

function CancelDialog({ c, onClose }: { c: Certificate; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const [reason, setReason] = useState('');
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => api.post(`${base}/certificates/${c.id}/cancel`, { reason }), onSuccess: () => (refresh(), onClose()) });
  return (
    <FormDialog title={tr('Cancel certificate {n}', { n: c.number })} onClose={onClose} save={save} fields={['reason']} label={tr('Cancel the certificate')} onSubmit={() => save.mutate()}>
      <p className="text-sm text-slate-600">{tr('It stays in the register as cancelled, and the family no longer sees it. This cannot be undone.')}</p>
      <Field label={tr('Why?')} htmlFor="cc-why" error={fieldError(save.error, 'reason')}>
        <Input id="cc-why" required autoFocus minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function GiveDialog({ first, onClose }: { first: Who | null; onClose: () => void }) {
  const { base, refresh, key } = useEducation();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [who, setWho] = useState<Who | null>(first);
  const templates = useEdu<Templates>('/certificates/templates').data?.templates.filter((t) => t.active) ?? [];
  const [chosen, setTemplate] = useState('');
  const template = chosen || templates[0]?.key || '';
  const [values, setValues] = useState({ reason: '', conduct: '' });
  /** Null until the person changes the text by hand. */
  const [own, setOwn] = useState<string | null>(null);
  const [share, setShare] = useState(false);
  // One certificate for one opened dialog, however often the button is pressed.
  const [once] = useState(() => crypto.randomUUID());
  const found = useEdu<{ students: Who[] }>(`/students?${new URLSearchParams({ q, status: 'all' })}`, !!q && !who);
  const draft = useQuery({
    queryKey: key('certificate-preview', who?.id, template, values),
    queryFn: () => api.post<{ title: string; asks: ('reason' | 'conduct')[]; text: string; missing: string[] }>(`${base}/certificates/preview`, { studentId: who!.id, template, values }),
    enabled: !!who && !!template,
    placeholderData: (d) => d,
  });
  const text = own ?? draft.data?.text ?? '';
  const save = useMutation({
    mutationFn: () => api.post<{ certificate: Certificate }>(`${base}/certificates`, { studentId: who!.id, template, text, share, key: once }),
    onSuccess: ({ certificate: c }) => {
      refresh();
      toast.success(tr('Certificate {n} is in the register.', { n: c.number }));
      void api.download(`${base.replace(/\/education$/, '')}/private-files/${c.fileId}`, `certificate-${c.number}.pdf`).catch(toast.error);
      onClose();
    },
  });
  const pick = (w: Who | null) => (setWho(w), setOwn(null));
  return (
    <FormDialog wide title={tr('Give a certificate')} onClose={onClose} save={save} fields={['text']} label={tr('Give and download')} disabled={!who || !text || text.includes('____') || draft.isFetching} onSubmit={() => save.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-medium text-slate-700">{tr('Student')}</p>
          {who ? (
            <div className="flex items-center gap-3 rounded-xl border border-slate-300 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium text-ink">{who.name}</span>
              <Button type="button" variant="ghost" onClick={() => pick(null)}>
                {tr('Change')}
              </Button>
            </div>
          ) : (
            <>
              <SearchBox placeholder={tr('Name or admission number')} onSearch={setQ} />
              {q && found.data && (
                <ul className="mt-2 max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                  {found.data.students.slice(0, 20).map((s) => (
                    <li key={s.id}>
                      <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => pick(s)}>
                        {s.name} <span className="text-xs text-slate-500">#{s.number}</span>
                      </button>
                    </li>
                  ))}
                  {!found.data.students.length && <li className="px-3 py-3 text-sm text-slate-500">{tr('No student matches')}</li>}
                </ul>
              )}
            </>
          )}
        </div>
        <Field label={tr('Certificate')} htmlFor="gc-kind">
          <Select id="gc-kind" value={template} onChange={(e) => (setTemplate(e.target.value), setOwn(null))}>
            {templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.builtIn && !t.changed ? tr(t.name) : t.name}
              </option>
            ))}
          </Select>
        </Field>
        {draft.data?.asks.map((k) => (
          <Field key={k} label={k === 'reason' ? tr('Reason') : tr('Conduct')} htmlFor={`gc-${k}`}>
            <Input id={`gc-${k}`} maxLength={k === 'reason' ? 200 : 100} placeholder={k === 'reason' ? 'bank account' : 'good'} value={values[k]} onChange={(e) => (setValues({ ...values, [k]: e.target.value }), setOwn(null))} />
          </Field>
        ))}
      </div>
      {draft.error != null && <Alert>{errorMessage(draft.error)}</Alert>}
      {draft.data && who && (
        <>
          {own === null && draft.data.missing.length > 0 && <Alert tone="info">{tr('Not on record: {list}. Fill in the empty places in the text.', { list: draft.data.missing.map((m) => tr(m)).join(', ') })}</Alert>}
          <Field label={draft.data.title} htmlFor="gc-text" error={fieldError(save.error, 'text')} hint={tr('You can correct the text before you give it.')}>
            <textarea id="gc-text" rows={8} required maxLength={4000} className={area} value={text} onChange={(e) => setOwn(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> {tr('Also show it in the parent and student portal')}
          </label>
        </>
      )}
    </FormDialog>
  );
}

function Cards() {
  const { base } = useEducation();
  const toast = useToast();
  const batches = useBatches();
  const make = useMutation({ mutationFn: (id: string) => api.download(`${base}/certificates/id-cards.pdf?batchId=${id}`, 'id-cards.pdf'), onError: toast.error });
  if (batches.isPending) return <Spinner />;
  if (batches.error) return <LoadError error={batches.error} what={tr('the batches')} onRetry={() => void batches.refetch()} />;
  return (
    <>
      <p className="mb-3 text-sm text-slate-600">{tr('One PDF with the cards of all active students of a batch, ready to print and cut. A student without a photo gets an empty frame.')}</p>
      <Card className="overflow-hidden">
        {batches.data.batches.length ? (
          <ul className="divide-y divide-slate-100">
            {batches.data.batches.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <span className="min-w-0 flex-1 basis-44">
                  <span className="block truncate font-medium text-ink">{b.name}</span>
                  <span className="block truncate text-xs text-slate-500">{[b.course.name, tr('{n} students', { n: b.taken })].join(' · ')}</span>
                </span>
                <Button variant="secondary" disabled={!b.taken} loading={make.isPending && make.variables === b.id} onClick={() => make.mutate(b.id)}>
                  <IdCard className="size-4" /> {tr('ID cards')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<IdCard className="size-5" />} title={tr('No batches yet')} />
        )}
      </Card>
    </>
  );
}

function Wording() {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const q = useEdu<Templates>('/certificates/templates');
  const [open, setOpen] = useState<Template | 'new' | null>(null);
  const remove = useMutation({ meta: { done: tr('Saved') }, mutationFn: (key: string) => api.delete(`${base}/certificates/templates/${key}`), onSuccess: refresh, onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the certificates')} onRetry={() => void q.refetch()} />;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">{tr('Certificates you already gave keep their text.')}</p>
        <Button variant="secondary" onClick={() => setOpen('new')}>
          <Plus className="size-4" /> {tr('Add your own')}
        </Button>
      </div>
      <Card className="overflow-hidden">
        <ul className="divide-y divide-slate-100">
          {q.data.templates.map((t) => (
            <li key={t.key} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-52">
                <span className="flex items-center gap-2 font-medium text-ink">
                  {t.builtIn && !t.changed ? tr(t.name) : t.name} {!t.active && <Badge>{tr('Not used')}</Badge>}
                </span>
                <span className="line-clamp-2 text-xs text-slate-500">{t.body}</span>
              </span>
              <Button variant="secondary" onClick={() => setOpen(t)}>
                <Pencil className="size-4" /> {tr('Edit')}
              </Button>
              {t.changed && (
                <Button variant="ghost" disabled={remove.isPending} onClick={() => confirmThen(t.builtIn ? tr('Reset {name} to the first wording?', { name: t.name }) : tr('Delete {name}?', { name: t.name }), () => remove.mutate(t.key))}>
                  {t.builtIn ? tr('First wording') : tr('Delete')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      {open && <TemplateDialog template={open === 'new' ? null : open} fields={q.data.fields} onClose={() => setOpen(null)} />}
    </>
  );
}

function TemplateDialog({ template: t, fields, onClose }: { template: Template | null; fields: Templates['fields']; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const [f, setF] = useState({ name: t?.name ?? '', title: t?.title ?? '', body: t?.body ?? '', active: t?.active ?? true });
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => (t ? api.put(`${base}/certificates/templates/${t.key}`, f) : api.post(`${base}/certificates/templates`, f)), onSuccess: () => (refresh(), onClose()) });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <FormDialog wide title={t ? t.name : tr('Add your own')} onClose={onClose} save={save} fields={['name', 'title', 'body']} onSubmit={() => save.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Name')} htmlFor="ct-name" error={err('name')}>
          <Input id="ct-name" required autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={tr('Heading on the paper')} htmlFor="ct-title" error={err('title')}>
          <Input id="ct-title" required maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </Field>
      </div>
      <Field label={tr('Text')} htmlFor="ct-body" error={err('body')}>
        <textarea id="ct-body" rows={8} required maxLength={3000} className={area} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
      </Field>
      <div>
        <p className="mb-2 text-xs text-slate-500">{tr('Add a detail of the student to the end of the text:')}</p>
        <div className="flex flex-wrap gap-1.5">
          {fields.map((x) => (
            <button key={x.key} type="button" className="rounded-full border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:border-slate-400" onClick={() => setF({ ...f, body: `${f.body}{{${x.key}}}` })}>
              {tr(x.label)}
            </button>
          ))}
        </div>
      </div>
      {t && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> {tr('We use this certificate')}
        </label>
      )}
    </FormDialog>
  );
}
