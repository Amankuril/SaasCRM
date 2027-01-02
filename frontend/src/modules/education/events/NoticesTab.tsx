import { useMutation } from '@tanstack/react-query';
import { Megaphone, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../../components/confirm';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Button, Card, EmptyState, Field, Input, LoadError, Spinner, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { BatchChoice, LiveBadge, TellBox, TextArea, type Named } from '../academic/parts';
import { Actions, BranchField, useEdu, useEducation, whenLabel } from '../shared';
import { toldLine, type EventTold } from './CalendarTab';

interface Notice {
  id: string;
  title: string;
  text: string;
  batches: Named[];
  branchId: string | null;
  publishedAt: string | null;
  by: string;
  told: EventTold | null;
  createdAt: string;
}

/** Notices to families: in the portal, and on WhatsApp if wanted. */
export function NoticesTab() {
  const { tz, batches: manage } = useEducation();
  const [open, setOpen] = useState<Notice | 'new' | null>(null);
  const q = useEdu<{ notices: Notice[] }>('/notices');
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the notices')} onRetry={() => void q.refetch()} />;
  return (
    <>
      {manage && (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setOpen('new')}>
            <Plus className="size-4" /> {tr('New notice')}
          </Button>
        </div>
      )}
      {q.data.notices.length ? (
        <ul className="space-y-3">
          {q.data.notices.map((n) => (
            <li key={n.id}>
              <Card className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <h2 className="min-w-0 text-sm font-semibold break-words text-ink">{n.title}</h2>
                  <LiveBadge at={n.publishedAt} />
                </div>
                <p className="mt-1 text-sm break-words whitespace-pre-wrap text-slate-700">{n.text}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-500">{[n.batches.length ? n.batches.map((b) => b.name).join(', ') : tr('All families'), whenLabel(n.publishedAt ?? n.createdAt, tz), n.by, n.told && toldLine(n.told)].filter(Boolean).join(' · ')}</p>
                  {manage && (
                    <Button variant="secondary" onClick={() => setOpen(n)}>
                      {n.publishedAt ? tr('Open') : tr('Edit or publish')}
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <Card>
          <EmptyState icon={<Megaphone className="size-5" />} title={tr('No notices yet')}>
            {tr('A notice reaches all families or only some batches.')}
          </EmptyState>
        </Card>
      )}
      {open && <NoticeDialog notice={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </>
  );
}

function NoticeDialog({ notice: first, onClose }: { notice: Notice | null; onClose: () => void }) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  const [saved, setSaved] = useState<Notice | null>(first);
  const [tell, setTell] = useState(false);
  const [f, setF] = useState({ title: first?.title ?? '', text: first?.text ?? '', batchIds: first?.batches.map((b) => b.id) ?? [], branchId: first?.branchId ?? '' });
  const count = useEdu<{ families: number }>(`/notices/${saved?.id}`, !!saved).data?.families;
  const store = async () => {
    const body = { ...f, branchId: f.branchId || null };
    const { notice } = await (saved ? api.patch<{ notice: Notice }>(`${base}/notices/${saved.id}`, body) : api.post<{ notice: Notice }>(`${base}/notices`, body));
    setSaved(notice);
    refresh();
    return notice;
  };
  const sent = !!saved?.told;
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: store, onSuccess: () => (saved ? onClose() : undefined) });
  const publish = useMutation({
    mutationFn: async () => {
      const n = sent ? saved! : await store();
      return api.post(`${base}/notices/${n.id}/publish`, { tell });
    },
    onSuccess: () => {
      toast.success([tr('Published.'), tell && tr('The messages are being sent. The result appears here in a moment.')].filter(Boolean).join(' '));
      refresh();
      if (tell) window.setTimeout(refresh, 4000);
      onClose();
    },
  });
  const remove = useMutation({ meta: { done: tr('Deleted') }, mutationFn: () => api.delete(`${base}/notices/${saved!.id}`), onSuccess: () => (refresh(), onClose()), onError: toast.error });
  const error = save.error ?? publish.error;
  const err = (k: string) => fieldError(error, k);
  return (
    <Modal title={saved ? tr('Notice') : tr('New notice')} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), publish.mutate())}>
        <fieldset disabled={sent} className="space-y-4">
          <Field label={tr('Title')} htmlFor="no-title" error={err('title')}>
            <Input id="no-title" required autoFocus={!sent} maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </Field>
          <Field label={tr('Text')} htmlFor="no-text" error={err('text')}>
            <TextArea id="no-text" required maxLength={2000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
          </Field>
          <BatchChoice label={tr('Only these batches')} value={f.batchIds} onChange={(batchIds) => setF({ ...f, batchIds })} error={err('batchIds')} />
          <p className="text-xs text-slate-500">{tr('Choose none for the whole institute.')}</p>
          <BranchField value={f.branchId} onChange={(branchId) => setF({ ...f, branchId })} error={err('branchId')} />
        </fieldset>
        {sent ? <p className="text-sm text-slate-600">{tr('This notice went out on WhatsApp, so it cannot be changed.')}</p> : null}
        <TellBox checked={tell} onChange={setTell} label={count === undefined ? tr('Also tell the families on WhatsApp') : tr('Also send it to {n} families on WhatsApp. Who got it already gets nothing.', { n: count })} />
        {error != null && !['title', 'text', 'batchIds', 'branchId'].some(err) && <Alert>{errorMessage(error)}</Alert>}
        <Actions>
          {saved && (
            <Button type="button" variant="ghost" className="mr-auto" aria-label={tr('Delete notice')} onClick={() => confirmThen(tr('Delete {name}? It also disappears from the portal.', { name: saved.title }), () => remove.mutate())}>
              <Trash2 className="size-4" />
            </Button>
          )}
          {!sent && (
            <Button type="button" variant="secondary" disabled={!f.title.trim() || !f.text.trim()} loading={save.isPending} onClick={() => save.mutate()}>
              {saved?.publishedAt ? tr('Save') : tr('Save as draft')}
            </Button>
          )}
          {(!saved?.publishedAt || tell) && (
            <Button type="submit" loading={publish.isPending}>
              {saved?.publishedAt ? tr('Send') : tr('Publish')}
            </Button>
          )}
        </Actions>
      </form>
    </Modal>
  );
}
