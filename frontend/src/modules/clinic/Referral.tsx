import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { Alert, Button, Card, LoadError, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { PatientPicker, firstError, useClinic, type PatientRef } from './shared';

/** Chooses the patient who sent this patient or lead. */
export function ReferrerDialog({ target, name, current, onClose }: { /** "patients/<id>" or "leads/<contact id>" */ target: string; name: string; current: PatientRef | null; onClose: () => void }) {
  const { workspace, refresh } = useClinic();
  const save = useMutation({ meta: { done: tr('Saved') }, mutationFn: (referredBy: string | null) => api.put(`/workspaces/${workspace.id}/panel/referrals/${target}`, { referredBy }), onSuccess: () => (refresh(), onClose()) });
  return (
    <Modal title={tr('Who referred {name}?', { name })} onClose={onClose}>
      <div className="space-y-4">
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        {current && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-2.5 text-sm">
            <span>{tr('Now: {name}', { name: current.name })}</span>
            <Button variant="secondary" loading={save.isPending && save.variables === null} onClick={() => save.mutate(null)}>{tr('Remove')}</Button>
          </div>
        )}
        <PatientPicker autoFocus onPick={(p) => save.mutate(p.id)} />
      </div>
    </Modal>
  );
}

/** On a patient's page: who sent them, and whom they sent. */
export function ReferralCard({ patient }: { patient: PatientRef }) {
  const { workspace, home, key, manage } = useClinic();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: key('referral', patient.id), queryFn: () => api.get<{ referredBy: PatientRef | null; referred: PatientRef[]; leads: number }>(`/workspaces/${workspace.id}/panel/referrals/patients/${patient.id}`) });
  const link = (p: PatientRef) => (
    <Link className="font-medium text-ink hover:underline" to={`${home}/practice/patients/${p.id}`}>
      {p.name}
    </Link>
  );
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-medium text-ink">{tr('Referrals')}</h2>
        {manage && q.data && (
          <Button variant="ghost" onClick={() => setOpen(true)}>
            {q.data.referredBy ? tr('Change') : tr('Add')}
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the referrals')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-2 text-sm">
          <p className="text-slate-500">
            {tr('Referred by')}: {q.data.referredBy ? link(q.data.referredBy) : tr('not recorded')}
          </p>
          {q.data.referred.length > 0 && (
            <>
              <p className="text-slate-500">{tr('Sent us')}:</p>
              <ul className="space-y-1">{q.data.referred.map((p) => <li key={p.id}>{link(p)}</li>)}</ul>
            </>
          )}
          {q.data.leads > 0 && <p className="text-xs text-slate-500">{tr('Leads who are not patients yet: {count}', { count: q.data.leads })}</p>}
        </div>
      )}
      {open && <ReferrerDialog target={`patients/${patient.id}`} name={patient.name} current={q.data?.referredBy ?? null} onClose={() => setOpen(false)} />}
    </Card>
  );
}
