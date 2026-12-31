import { useMutation, useQuery } from '@tanstack/react-query';
import { Package, Pencil, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Spinner, Toggle, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatDate } from '../../lib/options';
import { feeMoney, fromMinor, moneyStep, toMinor, useFeeAccess } from '../fees/shared';
import { SellPackageDialog, WithPatient } from './dialogs';
import { firstError, newKey, useClinic, type PackagePlan, type PatientRef, type SoldPackage } from './shared';

/** Marks one session as used. The key changes only after an answer, so a retry never counts twice. */
export function SessionButton({ sold, visitId }: { sold: SoldPackage; visitId?: string }) {
  const { base, manage, write, refresh } = useClinic();
  const toast = useToast();
  const key = useRef(newKey());
  const use = useMutation({
    mutationFn: () => api.post<{ package: SoldPackage }>(`${base}/packages/${sold.id}/use`, { key: key.current, visitId: visitId ?? null }),
    onSuccess: (r) => {
      key.current = newKey();
      toast.success(tr('Session marked. {left} left.', { left: r.package.left }));
      refresh();
    },
    onError: (e) => toast.error(firstError(e)),
  });
  if ((!manage && !write) || sold.status !== 'active' || sold.left <= 0) return null;
  return (
    <Button variant="secondary" loading={use.isPending} onClick={() => use.mutate()}>
      {tr('Use a session')}
    </Button>
  );
}

type Sold = SoldPackage & { patient: PatientRef };

export function PackagesPage() {
  const { base, key, home, currency, manage, writes, refresh } = useClinic();
  const { can } = useWorkspace();
  const fees = useFeeAccess();
  const [all, setAll] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<PackagePlan | 'new' | null>(null);
  const [selling, setSelling] = useState(false);
  const params = new URLSearchParams({ page: String(page), open: String(!all) }).toString();
  const q = useQuery({ queryKey: key('packages', params), queryFn: () => api.get<{ plans: PackagePlan[]; sold: Sold[]; pages: number }>(`${base}/packages?${params}`) });
  const fix = useMutation({ meta: { done: tr('Saved') }, mutationFn: ({ path, body }: { path: string; body?: object }) => api.post(`${base}/packages/${path}`, body), onSuccess: refresh });
  const priceList = writes && can('batches:manage');
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('packages')} onRetry={() => void q.refetch()} />;
  return (
    <>
      <PageHeader
        title={tr('Packages')}
        actions={
          manage &&
          fees.link && (
            <Button onClick={() => setSelling(true)}>
              <Plus className="size-4" />{' '}{tr('Sell a package')}
            </Button>
          )
        }
      />
      {!fees.included && (
        <div className="mb-4">
          <Alert tone="info">{tr('Selling packages needs a plan with billing. Sessions already sold can still be used.')}</Alert>
        </div>
      )}
      {fix.error && (
        <div className="mb-4">
          <Alert>{firstError(fix.error)}</Alert>
        </div>
      )}
      <Card className="mb-5 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-base font-medium text-ink">{tr('Price list')}</h2>
          {priceList && (
            <Button variant="secondary" onClick={() => setEditing('new')}>
              <Plus className="size-4" />{' '}{tr('Add')}
            </Button>
          )}
        </div>
        {q.data.plans.length ? (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {q.data.plans.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-2 rounded-xl border border-slate-200 p-4">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                  <span className="block text-sm text-slate-600">
                    {tr('{sessions} sessions, {amount}', { sessions: p.sessions, amount: feeMoney(p.price, currency) })}
                  </span>
                  {!p.active && <Badge>{tr('Not on sale')}</Badge>}
                </span>
                {priceList && (
                  <Button variant="ghost" className="px-2" aria-label={tr('Edit {name}', { name: p.name })} onClick={() => setEditing(p)}>
                    <Pencil className="size-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-500">{priceList ? tr('Add packages such as "Laser, 6 sessions" to sell them with one bill.') : tr('No packages yet. A manager can add them.')}</p>
        )}
      </Card>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <h2 className="text-base font-medium text-ink">{tr('Sold to patients')}</h2>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={all} onChange={(e) => (setAll(e.target.checked), setPage(1))} />{' '}{tr('Also finished and cancelled')}
          </label>
        </div>
        {q.data.sold.length ? (
          <ul className="divide-y divide-slate-100">
            {q.data.sold.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <div className="min-w-0 flex-1 basis-48">
                  <Link to={`${home}/practice/patients/${s.patient.id}`} className="text-sm font-medium text-ink hover:underline">
                    {s.patient.name}
                  </Link>
                  <p className="text-xs text-slate-500">
                    {tr('{name}, sold {date}', { name: s.name, date: formatDate(s.createdAt) })}
                  </p>
                </div>
                <div className="w-36">
                  <p className="text-xs text-slate-600 tabular-nums">{s.status === 'cancelled' ? tr('Cancelled') : tr('{left} of {total} left', { left: s.left, total: s.total })}</p>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-brand-600" style={{ width: `${(s.used / s.total) * 100}%` }} />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <SessionButton sold={s} />
                  {manage && s.uses.length > 0 && s.status === 'active' && (
                    <Button variant="ghost" onClick={() => confirmThen(tr('Take back the last session of {name}?', { name: s.patient.name }), () => fix.mutate({ path: `${s.id}/undo`, body: { useId: s.uses.at(-1)!.id } }), 'Take back')}>
                      {tr('Undo last')}
                    </Button>
                  )}
                  {priceList && s.status === 'active' && (
                    <Button variant="ghost" onClick={() => confirmThen(tr('Cancel this package of {name}? Its bill stays: cancel or refund it under Billing.', { name: s.patient.name }), () => fix.mutate({ path: `${s.id}/cancel` }))}>
                      {tr('Cancel')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Package className="size-5" />} title={all ? tr('No packages sold yet') : tr('No open packages')} />
        )}
      </Card>
      {q.data.pages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm text-slate-600">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tr('Back')}
          </Button>
          {tr('Page {page} of {pages}', { page, pages: q.data.pages })}
          <Button variant="secondary" disabled={page >= q.data.pages} onClick={() => setPage(page + 1)}>
            {tr('Next')}
          </Button>
        </div>
      )}
      {editing && <PlanDialog plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {selling && (
        <WithPatient title={tr('Who is buying?')} onClose={() => setSelling(false)}>
          {(p) => <SellPackageDialog patient={p} onClose={() => setSelling(false)} />}
        </WithPatient>
      )}
    </>
  );
}

function PlanDialog({ plan, onClose }: { plan: PackagePlan | null; onClose: () => void }) {
  const { base, currency, refresh } = useClinic();
  const [f, setF] = useState({ name: plan?.name ?? '', sessions: String(plan?.sessions ?? ''), price: plan ? fromMinor(plan.price, currency) : '', active: plan?.active ?? true });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { name: f.name, sessions: Number(f.sessions), price: toMinor(f.price, currency), active: f.active };
      return plan ? api.patch(`${base}/packages/plans/${plan.id}`, body) : api.post(`${base}/packages/plans`, body);
    },
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Modal title={plan ? tr('Edit package') : tr('New package')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {save.error && <Alert>{firstError(save.error)}</Alert>}
        <Field label={tr('Name')} htmlFor="pl-name" error={fieldError(save.error, 'name')}>
          <Input id="pl-name" required autoFocus maxLength={120} placeholder={tr('Laser hair removal')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label={tr('Sessions')} htmlFor="pl-sessions">
            <Input id="pl-sessions" type="number" min={1} max={200} required value={f.sessions} onChange={(e) => setF({ ...f, sessions: e.target.value })} />
          </Field>
          <Field label={tr('Price')} htmlFor="pl-price">
            <Input id="pl-price" type="number" min={moneyStep(currency)} step={moneyStep(currency)} required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
          </Field>
        </div>
        {plan && (
          <div className="flex items-center justify-between text-sm text-slate-700">
            {tr('On sale')}{' '}<Toggle label={tr('On sale')} checked={f.active} onChange={(active) => setF({ ...f, active })} />
          </div>
        )}
        {plan && <p className="text-xs text-slate-500">{tr('Packages already sold keep their sessions and price.')}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
