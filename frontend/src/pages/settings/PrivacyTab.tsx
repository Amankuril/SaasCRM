import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { StatusBadge, useToast } from '../../components/feedback';
import type { SubjectKind } from '../../components/privacy';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t } from '../../lib/i18n';
import { formatDate } from '../../lib/options';
import { Section } from './shared';

interface Settings {
  recordingDays: number | null;
  medicalYears: number;
}
interface Request {
  id: string;
  kind: SubjectKind;
  subjectId: string;
  label: string;
  reason: string;
  status: 'pending' | 'running' | 'done' | 'rejected' | 'cancelled';
  requestedBy: string;
  mine: boolean;
  mayApprove: boolean;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string;
  deleted: string[];
  kept: string[];
}
const STATUS = { pending: 'Waiting', running: 'Deleting', done: 'Deleted', rejected: 'Refused', cancelled: 'Taken back' } as const;
const PAGE = { contact: 'contacts', student: 'education/students', patient: 'practice/patients' } as const;
const KIND = { contact: 'Contact', student: 'Student', patient: 'Patient' } as const;

export function PrivacyTab() {
  const { can } = useWorkspace();
  return (
    <div className="space-y-6">
      <Requests />
      {can('workspace:update') && <Keeping />}
    </div>
  );
}

function Requests() {
  const { workspace, can } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/privacy/requests`;
  const key = ['privacy-requests', workspace.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ requests: Request[] }>(base) });
  const [open, setOpen] = useState<Request | null>(null);
  const refresh = () => void client.invalidateQueries({ queryKey: key });
  const cancel = useMutation({ meta: { done: t('Saved') }, mutationFn: (id: string) => api.post(`${base}/${id}/cancel`), onSettled: refresh, onError: toast.error });
  return (
    <Section title={t('Delete requests')} description={t('When a customer asks to be deleted, use “Ask to delete” on their page. An owner or admin decides here.')}>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what="the requests" onRetry={() => void q.refetch()} />
      ) : !q.data.requests.length ? (
        <p className="text-sm text-slate-500">{t('No requests yet.')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {q.data.requests.map((r) => (
            <li key={r.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                {r.status === 'done' ? (
                  <span className="font-medium text-ink">{r.label}</span>
                ) : (
                  <Link to={`/w/${workspace.id}/${PAGE[r.kind]}/${r.subjectId}`} className="font-medium text-ink underline">
                    {r.label}
                  </Link>
                )}
                <span className="text-slate-500">{t(KIND[r.kind])}</span>
                <StatusBadge status={r.status === 'done' ? 'completed' : r.status} label={t(STATUS[r.status])} />
              </div>
              <p className="mt-1 text-slate-600">{[t('Asked by {name}', { name: r.requestedBy }), formatDate(r.createdAt), r.reason].filter(Boolean).join(' · ')}</p>
              {r.decidedBy && <p className="text-slate-500">{[t(STATUS[r.status]), r.decidedBy, r.decidedAt && formatDate(r.decidedAt), r.decisionNote].filter(Boolean).join(' · ')}</p>}
              {r.kept.length > 0 && <p className="text-xs text-slate-500">{t('Kept')}: {r.kept.join('. ')}.</p>}
              {(r.status === 'pending' || r.status === 'running') && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {can('contacts:delete') && (
                    <Button variant="secondary" onClick={() => setOpen(r)}>
                      {t('Check and decide')}
                    </Button>
                  )}
                  {r.mine && r.status === 'pending' && (
                    <Button variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(r.id)}>
                      {t('Take back')}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && <Decide request={open} base={base} onClose={() => (setOpen(null), refresh())} />}
    </Section>
  );
}

function Decide({ request: r, base, onClose }: { request: Request; base: string; onClose: () => void }) {
  const client = useQueryClient();
  const plan = useQuery({ queryKey: ['privacy-plan', r.id], queryFn: () => api.get<{ blockers: string[]; deletes: string[]; keeps: string[] }>(`${base}/${r.id}/preview`), staleTime: 0 });
  const [reason, setReason] = useState('');
  // Other pages still hold this person.
  const approve = useMutation({ meta: { done: t('Deleted') }, mutationFn: () => api.post(`${base}/${r.id}/approve`), onSuccess: () => (onClose(), void client.invalidateQueries()) });
  const reject = useMutation({ meta: { done: t('Saved') }, mutationFn: () => api.post(`${base}/${r.id}/reject`, { reason }), onSuccess: onClose });
  const error = approve.error ?? reject.error;
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <div>
        <p className="font-medium text-ink">{title}</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-slate-600">
          {items.map((i) => (
            <li key={i}>{i}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <Modal title={t('Delete {name}', { name: r.label })} onClose={onClose}>
      {plan.isPending ? (
        <Spinner />
      ) : plan.error ? (
        <LoadError error={plan.error} what="this request" onRetry={() => void plan.refetch()} />
      ) : (
        <div className="space-y-4 text-sm">
          {plan.data.blockers.length > 0 && <Alert tone="info">{list(t('Cannot be deleted yet'), plan.data.blockers)}</Alert>}
          {list(t('Will be deleted for good'), plan.data.deletes)}
          {list(t('Will be kept'), plan.data.keeps)}
          {!r.mayApprove && <Alert tone="info">{t('Someone else must approve your own request.')}</Alert>}
          {error != null && <Alert>{errorMessage(error)}</Alert>}
          <Button variant="danger" className="w-full" loading={approve.isPending} disabled={!r.mayApprove || plan.data.blockers.length > 0 || reject.isPending} onClick={() => approve.mutate()}>
            {t('Delete for good')}
          </Button>
          <form className="space-y-3 border-t border-slate-100 pt-4" onSubmit={(e) => (e.preventDefault(), reject.mutate())}>
            <Field label={t('Or refuse, and say why')} htmlFor="rq-reason">
              <Input id="rq-reason" required maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <Button type="submit" variant="secondary" loading={reject.isPending} disabled={!reason.trim() || approve.isPending}>
              {t('Refuse')}
            </Button>
          </form>
        </div>
      )}
    </Modal>
  );
}

function Keeping() {
  const { workspace, can } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const url = `/workspaces/${workspace.id}/privacy/settings`;
  const key = ['privacy-settings', workspace.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ settings: Settings }>(url) });
  const save = useMutation({ meta: { done: t('Saved') }, mutationFn: (patch: Partial<Settings>) => api.put<{ settings: Settings }>(url, patch), onSuccess: (d) => client.setQueryData(key, d), onError: toast.error });
  if (!q.data) return q.error ? <LoadError error={q.error} what="these settings" onRetry={() => void q.refetch()} /> : null;
  const s = q.data.settings;
  const keepRecordings = (recordingDays: number | null) => {
    if (!recordingDays) return save.mutate({ recordingDays });
    confirmThen(t('Remove links to call recordings older than {n} days, now and from now on? This cannot be undone.', { n: recordingDays }), () => save.mutate({ recordingDays }), 'Remove');
  };
  return (
    <Section title={t('How long things are kept')}>
      <div className="max-w-md space-y-5">
        {can('calling:view') && (
          <Field label={t('Call recordings')} htmlFor="pv-rec" hint={t('Removes the links in this app. The sound itself is stored by your calling company: set the same time in your account there.')}>
            <Select id="pv-rec" disabled={save.isPending} value={s.recordingDays ?? ''} onChange={(e) => keepRecordings(Number(e.target.value) || null)}>
              <option value="">{t('Keep until I delete them')}</option>
              {[30, 90, 180, 365].map((n) => (
                <option key={n} value={n}>
                  {t('{n} days', { n })}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {workspace.panel === 'clinic' && (
          <Field label={t('Treatment records')} htmlFor="pv-med" hint={t('A patient cannot be deleted for this long after the last visit. Ask a lawyer which time applies to you.')}>
            <Select id="pv-med" disabled={save.isPending} value={s.medicalYears} onChange={(e) => save.mutate({ medicalYears: Number(e.target.value) })}>
              <option value={0}>{t('No waiting time')}</option>
              {[1, 2, 3, 5, 7, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {t('{n} years', { n })}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Section>
  );
}
