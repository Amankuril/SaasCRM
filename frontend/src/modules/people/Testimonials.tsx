import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { Alert, Badge, Button, Card, Field, Input, LoadError, Spinner, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatDate } from '../../lib/options';
import { areaClass } from '../../pages/settings/shared';
import { dayLabel, todayIn } from '../fees/shared';

interface Permission {
  given: boolean;
  name: boolean;
  photo: boolean;
}
interface Testimonial {
  id: string;
  text: string;
  saidOn: string;
  recordedBy: string | null;
  permission: Permission & { at: string; by: string | null };
  withdrawn: boolean;
}
const NONE: Permission = { given: false, name: false, photo: false };

/** What a student or patient said, and what they allow it to be used for. For people who manage them. */
export function Testimonials({ kind, id }: { kind: 'students' | 'patients'; id: string }) {
  const { workspace, subscription } = useWorkspace();
  const client = useQueryClient();
  const [dialog, setDialog] = useState<'new' | Testimonial | null>(null);
  const path = `/workspaces/${workspace.id}/panel/testimonials/${kind}/${id}`;
  const queryKey = ['people', workspace.id, 'testimonials', id];
  const q = useQuery({ queryKey, queryFn: () => api.get<{ testimonials: Testimonial[] }>(path) });
  const refresh = () => client.invalidateQueries({ queryKey });
  const withdraw = useMutation({ meta: { done: tr('Permission withdrawn') }, mutationFn: (t: Testimonial) => api.put(`${path}/${t.id}/permission`, NONE), onSuccess: refresh });
  const editable = subscription.access && workspace.status !== 'suspended';
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-medium text-ink">{tr('Testimonials')}</h2>
        {editable && (
          <Button variant="ghost" onClick={() => setDialog('new')}>
            <Plus className="size-4" /> {tr('Add')}
          </Button>
        )}
      </div>
      <p className="mb-3 text-xs text-slate-500">{kind === 'patients' ? tr("Never use a patient's name or photo without their permission. Without permission, do not publish their words either.") : tr('Publish only what they allowed. For a student under 18, a parent has to agree.')}</p>
      {withdraw.error && <Alert>{errorMessage(withdraw.error)}</Alert>}
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the testimonials')} onRetry={() => void q.refetch()} />
      ) : !q.data.testimonials.length ? (
        <p className="text-sm text-slate-500">{tr('None yet.')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {q.data.testimonials.map((t) => (
            <li key={t.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
              <p className="break-words whitespace-pre-wrap text-slate-800">{t.text}</p>
              <p className="text-xs text-slate-500">{[dayLabel(t.saidOn), t.recordedBy && tr('recorded by {by}', { by: t.recordedBy })].filter(Boolean).join(', ')}</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {t.permission.given ? (
                  <>
                    <Badge tone="green">{tr('Words allowed')}</Badge>
                    <Badge tone={t.permission.name ? 'green' : 'gray'}>{t.permission.name ? tr('Name allowed') : tr('No name')}</Badge>
                    <Badge tone={t.permission.photo ? 'green' : 'gray'}>{t.permission.photo ? tr('Photo allowed') : tr('No photo')}</Badge>
                  </>
                ) : (
                  <Badge tone="red">{t.withdrawn ? tr('Permission withdrawn') : tr('No permission')}</Badge>
                )}
                <span className="text-xs text-slate-500">{[formatDate(t.permission.at), t.permission.by].filter(Boolean).join(', ')}</span>
              </div>
              {editable && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setDialog(t)}>{tr('Change permission')}</Button>
                  {t.permission.given && (
                    <Button variant="ghost" loading={withdraw.isPending && withdraw.variables.id === t.id} onClick={() => confirmThen(tr('Withdraw this permission? Take the testimonial down wherever you published it.'), () => withdraw.mutate(t), 'Withdraw')}>
                      {tr('Withdraw')}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {dialog && <TestimonialDialog path={path} item={dialog === 'new' ? null : dialog} today={todayIn(workspace.timezone)} onClose={() => setDialog(null)} onDone={() => (setDialog(null), void refresh())} />}
    </Card>
  );
}

function TestimonialDialog({ path, item, today, onClose, onDone }: { path: string; item: Testimonial | null; today: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ text: '', saidOn: today });
  const [p, setP] = useState<Permission>(item ? { given: item.permission.given, name: item.permission.name, photo: item.permission.photo } : NONE);
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: () => (item ? api.put(`${path}/${item.id}/permission`, p) : api.post(path, { ...f, permission: p })), onSuccess: onDone });
  const err = (k: string) => fieldError(save.error, k);
  const box = (key: keyof Permission, label: string, disabled = false) => (
    <label className="flex items-center gap-2 text-sm text-ink">
      <input type="checkbox" className="size-4 accent-brand-600" disabled={disabled} checked={p[key]} onChange={(e) => setP(key === 'given' && !e.target.checked ? NONE : { ...p, [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <Modal title={item ? tr('Change permission') : tr('Add a testimonial')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {item ? (
          <p className="text-sm break-words whitespace-pre-wrap text-slate-700">{item.text}</p>
        ) : (
          <>
            <Field label={tr('What they said')} htmlFor="tm-text" error={err('text')}>
              <textarea id="tm-text" className={areaClass} rows={4} required maxLength={2000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
            </Field>
            <Field label={tr('Date')} htmlFor="tm-day" error={err('saidOn')}>
              <Input id="tm-day" type="date" required max={today} value={f.saidOn} onChange={(e) => setF({ ...f, saidOn: e.target.value })} />
            </Field>
          </>
        )}
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-slate-700">{tr('They allowed us to publish')}</legend>
          {box('given', tr('Their words'))}
          {box('name', tr('Their name'), !p.given)}
          {box('photo', tr('Their photo'), !p.given)}
        </fieldset>
        {save.error && !err('text') && !err('saidOn') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{tr('Cancel')}</Button>
          <Button type="submit" loading={save.isPending}>{tr('Save')}</Button>
        </div>
      </form>
    </Modal>
  );
}
