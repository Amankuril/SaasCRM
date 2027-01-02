import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useWorkspace } from '../layouts/workspaceContext';
import { api } from '../lib/api';
import { t } from '../lib/i18n';
import { formatDate } from '../lib/options';
import { Modal } from './crm';
import { useToast } from './feedback';
import { Alert, Badge, Button, Field, Input, Select, errorMessage, fieldError } from './ui';

export type SubjectKind = 'contact' | 'student' | 'patient';
const MANAGES = { contact: 'contacts:manage', student: 'students:manage', patient: 'patients:manage' } as const;

/** Everything about one person as a file, and a request to delete them. Shown to people who may do either. */
export function PersonalData({ kind, id, name }: { kind: SubjectKind; id: string; name: string }) {
  const { workspace, can, supportAccess } = useWorkspace();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const save = useMutation({ mutationFn: () => api.download(`/workspaces/${workspace.id}/privacy/export/${kind}/${id}`, `${kind}.html`), onError: toast.error });
  const mayExport = can('contacts:export');
  const mayAsk = can(MANAGES[kind]) && can('contacts:manage');
  if (supportAccess || (!mayExport && !mayAsk)) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {mayExport && (
        <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate()}>
          <Download className="size-4" /> {t('Export all data')}
        </Button>
      )}
      {mayAsk && (
        <Button variant="ghost" onClick={() => setAsking(true)}>
          <Trash2 className="size-4" /> {t('Ask to delete')}
        </Button>
      )}
      {asking && <AskDelete kind={kind} id={id} name={name} onClose={() => setAsking(false)} />}
    </div>
  );
}

function AskDelete({ kind, id, name, onClose }: { kind: SubjectKind; id: string; name: string; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useMutation({
    meta: { done: t('Request sent to the owner and admins') },
    mutationFn: () => api.post(`/workspaces/${workspace.id}/privacy/requests`, { kind, subjectId: id, reason }),
    onSuccess: () => (void client.invalidateQueries({ queryKey: ['privacy-requests', workspace.id] }), onClose()),
  });
  return (
    <Modal title={t('Ask to delete {name}', { name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">{t('Nothing is deleted now. An owner or admin sees what goes and what must be kept, such as payments, and then decides.')}</p>
        <Field label={t('Reason')} htmlFor="pr-reason">
          <Input id="pr-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {save.error != null && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('Send request')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---- A parent's consent for a student under 18

interface ConsentView {
  minor: boolean;
  birthDateKnown: boolean;
  consents: { id: string; given: boolean; at: string; guardianName: string; relation: string; method: Method; note: string; by: string | null }[];
}
/** portal: answered by the parent after signing in, never by the team. */
export const CONSENT_METHOD = { signed_form: 'Signed form', in_person: 'In person', phone: 'On the phone', whatsapp: 'On WhatsApp', email: 'By email', portal: 'In the parent portal' } as const;
const METHOD = CONSENT_METHOD;
type Method = keyof typeof METHOD;

export function ParentConsentCard({ studentId, guardian, relation }: { studentId: string; guardian: string; relation: string }) {
  const { workspace } = useWorkspace();
  const client = useQueryClient();
  const url = `/workspaces/${workspace.id}/privacy/students/${studentId}/consent`;
  const key = ['parent-consent', workspace.id, studentId];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<ConsentView>(url) });
  const [open, setOpen] = useState(false);
  const saved = () => {
    void client.invalidateQueries({ queryKey: key });
    void client.invalidateQueries({ queryKey: ['consent-gaps', workspace.id] });
    setOpen(false);
  };
  if (!q.data) return q.error ? <Alert>{errorMessage(q.error)}</Alert> : null;
  const { minor, birthDateKnown, consents } = q.data;
  // Grown up, and nothing was ever recorded: nothing to show.
  if (!minor && birthDateKnown && !consents.length) return null;
  const last = consents[0];
  const missing = minor && !last?.given;
  return (
    <div className="space-y-3">
      {missing && (
        <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          {last ? t('The parent said no or took the consent back. Do not use this student’s data beyond what you must keep.') : t('This student is under 18 and no parent’s consent is recorded. Ask the parent and record it here.')}
        </div>
      )}
      {!birthDateKnown && <p className="text-sm text-slate-500">{t('The date of birth is missing, so it is not known if a parent’s consent is needed.')}</p>}
      {consents.length > 0 && (
        <ul className="divide-y divide-slate-100 text-sm">
          {consents.map((c) => (
            <li key={c.id} className="py-2">
              <Badge tone={c.given ? 'green' : 'red'}>{c.given ? t('Consent given') : t('Consent refused')}</Badge>
              <p className="mt-1 text-slate-800">
                {[c.guardianName, c.relation].filter(Boolean).join(', ')} · {t(METHOD[c.method])} · {formatDate(c.at)}
              </p>
              <p className="text-xs text-slate-500">{[c.note, c.by && t('recorded by {name}', { name: c.by })].filter(Boolean).join(' · ')}</p>
            </li>
          ))}
        </ul>
      )}
      <Button variant={missing ? 'primary' : 'secondary'} onClick={() => setOpen(true)}>
        {t('Record consent')}
      </Button>
      {open && <ConsentForm url={url} guardian={guardian} relation={relation} onClose={() => setOpen(false)} onSaved={saved} />}
    </div>
  );
}

function ConsentForm({ url, guardian, relation, onClose, onSaved }: { url: string; guardian: string; relation: string; onClose: () => void; onSaved: () => void }) {
  const today = new Date().toLocaleDateString('en-CA');
  const [f, setF] = useState({ given: 'yes', guardianName: guardian, relation, method: 'signed_form' as Method, day: today, note: '' });
  const save = useMutation({
    meta: { done: t('Saved') },
    mutationFn: () => api.post(url, { given: f.given === 'yes', guardianName: f.guardianName, relation: f.relation, method: f.method, note: f.note, ...(f.day === today ? {} : { at: new Date(`${f.day}T12:00:00`).toISOString() }) }),
    onSuccess: onSaved,
  });
  const named = fieldError(save.error, 'guardianName');
  return (
    <Modal title={t("Parent's consent")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">{t('Tell the parent what you keep about the student and why, and that they can take the consent back at any time.')}</p>
        <Field label={t('Answer')} htmlFor="pc-given">
          <Select id="pc-given" value={f.given} onChange={(e) => setF({ ...f, given: e.target.value })}>
            <option value="yes">{t('The parent agrees')}</option>
            <option value="no">{t('The parent refuses, or takes it back')}</option>
          </Select>
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t("Parent's name")} htmlFor="pc-name" error={named}>
            <Input id="pc-name" required maxLength={120} value={f.guardianName} onChange={(e) => setF({ ...f, guardianName: e.target.value })} />
          </Field>
          <Field label={t('Relation')} htmlFor="pc-rel">
            <Input id="pc-rel" maxLength={40} value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} />
          </Field>
          <Field label={t('How')} htmlFor="pc-how">
            <Select id="pc-how" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as Method })}>
              {(Object.keys(METHOD) as Method[]).filter((m) => m !== 'portal').map((m) => (
                <option key={m} value={m}>
                  {t(METHOD[m])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('Day')} htmlFor="pc-day">
            <Input id="pc-day" type="date" required max={today} value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
        </div>
        <Field label={t('Note')} htmlFor="pc-note" hint={t('For example where the signed form is kept.')}>
          <Input id="pc-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        {save.error != null && !named && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface Gaps {
  minors: number;
  noBirthDate: number;
  missing: { id: string; name: string; number: number; guardianName: string; refused: boolean }[];
}
/** On the student list: who still needs a parent's yes. */
export function ConsentNotice() {
  const { workspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['consent-gaps', workspace.id], queryFn: () => api.get<Gaps>(`/workspaces/${workspace.id}/privacy/consents`) });
  const ask = useMutation({ mutationFn: (studentIds: string[]) => api.post<{ sent: number; failed: { name: string; reason: string }[] }>(`/workspaces/${workspace.id}/privacy/consents/ask`, { studentIds }) });
  if (!q.data?.missing.length) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
      <ShieldAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{t('{n} students under 18 have no parent’s consent.', { n: q.data.missing.length })}</span>
      <button type="button" className="font-semibold underline" onClick={() => setOpen(true)}>
        {t('See who')}
      </button>
      {open && (
        <Modal title={t("Parent's consent is missing")} onClose={() => (ask.reset(), setOpen(false))}>
          <div className="mb-3 space-y-2 text-sm">
            <p className="text-slate-600">{t('Parents can answer themselves in the parent portal. They get a WhatsApp message with the link.')}</p>
            {ask.data ? (
              <Alert tone={ask.data.failed.length ? 'info' : 'success'}>
                {t('Sent to {n}.', { n: ask.data.sent })} {ask.data.failed.slice(0, 5).map((x) => `${x.name}: ${x.reason}`).join(' ')}
              </Alert>
            ) : (
              <Button loading={ask.isPending} onClick={() => ask.mutate(q.data.missing.filter((s) => !s.refused).slice(0, 200).map((s) => s.id))} disabled={q.data.missing.every((s) => s.refused)}>
                {t('Ask {n} parents on WhatsApp', { n: q.data.missing.filter((s) => !s.refused).slice(0, 200).length })}
              </Button>
            )}
            {ask.error != null && <Alert>{errorMessage(ask.error)}</Alert>}
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {q.data.missing.map((s) => (
              <li key={s.id}>
                <Link to={`/w/${workspace.id}/education/students/${s.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:bg-slate-50">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">{s.name}</span>
                    <span className="block truncate text-xs text-slate-500">{[`#${s.number}`, s.guardianName].filter(Boolean).join(' · ')}</span>
                  </span>
                  {s.refused && <Badge tone="red">{t('Consent refused')}</Badge>}
                </Link>
              </li>
            ))}
          </ul>
          {q.data.noBirthDate > 0 && <p className="mt-3 text-xs text-slate-500">{t('{n} more students have no date of birth, so they may be missing here.', { n: q.data.noBirthDate })}</p>}
        </Modal>
      )}
    </div>
  );
}
