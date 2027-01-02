import { useMutation } from '@tanstack/react-query';
import { Wallet } from 'lucide-react';
import { useState } from 'react';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Kpi } from '../../pages/calling/shared';
import { Actions } from '../education/shared';
import { METHOD_LABEL, dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn, type FeeMethod } from '../fees/shared';
import { monthLabel, monthOf } from './marks';
import { useStaffAccess, useStaffQuery } from './shared';

interface Salary {
  id: string;
  staffId: string;
  name: string;
  month: string;
  base: number;
  extra: number;
  deduction: number;
  /** Taken off for unpaid leave, and for absences if `cutAbsent`. */
  cutLeave: boolean;
  cutAbsent: boolean;
  cutDays: number;
  cut: number;
  unpaidDays: number;
  absentDays: number;
  net: number;
  note: string;
  status: 'due' | 'paid';
  paidOn: string | null;
  method: FeeMethod | null;
  by: string | null;
}

/** Salaries of a month: a record of what was due and paid. The money itself is paid outside this app. */
export function SalaryList() {
  const { base, tz, refresh } = useStaffAccess();
  const toast = useToast();
  const [month, setMonth] = useState(monthOf(todayIn(tz)));
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'pay'; row: Salary } | null>(null);
  const q = useStaffQuery<{ currency: string; salaries: Salary[]; totals: { net: number; paid: number }; missing: number; withoutSalary: string[] }>(`/salaries?month=${month}`);
  const prepare = useMutation({ mutationFn: () => api.post<{ added: number }>(`${base}/salaries/prepare`, { month }), onSuccess: (r) => (refresh(), toast.success(tr('Salaries added: {n}', { n: r.added }))), onError: toast.error });
  const reopen = useMutation({ meta: { done: tr('Salary reopened') }, mutationFn: (id: string) => api.post(`${base}/salaries/${id}/pay`, { paid: false }), onSuccess: refresh, onError: toast.error });
  const d = q.data;
  const m = (n: number) => feeMoney(n, d?.currency ?? 'INR');
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Input type="month" className="w-auto" aria-label={tr('Month')} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        {!!d?.missing && (
          <Button loading={prepare.isPending} onClick={() => prepare.mutate()}>
            {tr('Prepare salaries ({n})', { n: d.missing })}
          </Button>
        )}
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the salaries')} onRetry={() => void q.refetch()} />
      ) : (
        <div className="space-y-4">
          {d!.salaries.length > 0 && (
            <div className="grid grid-cols-3 gap-3">
              <Kpi label={tr('Salaries')} value={m(d!.totals.net)} />
              <Kpi label={tr('Paid')} value={m(d!.totals.paid)} />
              <Kpi label={tr('Left to pay')} value={m(d!.totals.net - d!.totals.paid)} />
            </div>
          )}
          {d!.withoutSalary.length > 0 && <Alert tone="info">{tr('No salary on the profile of: {names}. Open the person to add it.', { names: d!.withoutSalary.join(', ') })}</Alert>}
          <Card className="overflow-hidden">
            {d!.salaries.length ? (
              <ul className="divide-y divide-slate-100 text-sm">
                {d!.salaries.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <span className="min-w-0 flex-1 basis-52">
                      <span className="block truncate font-medium text-ink">{s.name}</span>
                      <span className="block text-xs text-slate-500">
                        {[tr('Basic {x}', { x: m(s.base) }), s.extra > 0 && tr('extra {x}', { x: m(s.extra) }), s.cut > 0 && tr('{n} days without pay −{x}', { n: s.cutDays, x: m(s.cut) }), s.deduction > 0 && tr('deducted {x}', { x: m(s.deduction) }), s.status === 'due' && !s.cutAbsent && s.absentDays > 0 && tr('absent {n} days without leave, not deducted', { n: s.absentDays }), s.note, s.status === 'paid' && s.paidOn && tr('paid on {date}', { date: dayLabel(s.paidOn) }), s.status === 'paid' && s.method && tr(METHOD_LABEL[s.method])].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="font-semibold text-ink tabular-nums">{m(s.net)}</span>
                    <Badge tone={s.status === 'paid' ? 'green' : 'amber'}>{s.status === 'paid' ? tr('Paid') : tr('Due')}</Badge>
                    {s.status === 'due' ? (
                      <span className="flex gap-2">
                        <Button variant="secondary" onClick={() => setDialog({ kind: 'edit', row: s })}>
                          {tr('Change')}
                        </Button>
                        <Button onClick={() => setDialog({ kind: 'pay', row: s })}>{tr('Mark as paid')}</Button>
                      </span>
                    ) : (
                      <Button variant="ghost" onClick={() => confirmThen(tr('Reopen the salary of {name}? It is due again.', { name: s.name }), () => reopen.mutate(s.id), tr('Reopen'))}>
                        {tr('Reopen')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon={<Wallet className="size-5" />} title={tr('No salaries for {month} yet', { month: monthLabel(month) })}>
                {d!.missing ? tr('Press Prepare to make one record for everybody with a salary.') : tr('Add a salary on a person’s profile first.')}
              </EmptyState>
            )}
          </Card>
          <p className="text-xs text-slate-500">{tr('This is your record. The app does not transfer money.')}</p>
        </div>
      )}
      {dialog && d && <SalaryDialog key={dialog.row.id} {...dialog} currency={d.currency} onClose={() => setDialog(null)} />}
    </>
  );
}

function SalaryDialog({ kind, row: s, currency, onClose }: { kind: 'edit' | 'pay'; row: Salary; currency: string; onClose: () => void }) {
  const { base, tz, refresh } = useStaffAccess();
  const [f, setF] = useState({ base: fromMinor(s.base, currency), extra: fromMinor(s.extra, currency), deduction: fromMinor(s.deduction, currency), cutLeave: s.cutLeave, cutAbsent: s.cutAbsent, note: s.note, on: todayIn(tz), method: 'bank' as FeeMethod });
  const n = (k: 'base' | 'extra' | 'deduction') => toMinor(f[k], currency);
  const monthDays = new Date(Date.UTC(Number(s.month.slice(0, 4)), Number(s.month.slice(5)), 0)).getUTCDate();
  const cut = Math.min(n('base'), Math.round((n('base') * ((f.cutLeave ? s.unpaidDays : 0) + (f.cutAbsent ? s.absentDays : 0))) / monthDays));
  const save = useMutation({
    meta: { done: kind === 'pay' ? tr('Salary marked as paid') : tr('Saved') },
    mutationFn: () => (kind === 'pay' ? api.post(`${base}/salaries/${s.id}/pay`, { paid: true, on: f.on, method: f.method }) : api.patch(`${base}/salaries/${s.id}`, { base: n('base'), extra: n('extra'), deduction: n('deduction'), cutLeave: f.cutLeave, cutAbsent: f.cutAbsent, note: f.note })),
    onSuccess: () => (refresh(), onClose()),
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={kind === 'pay' ? tr('Salary of {name}: paid', { name: s.name }) : tr('Salary of {name}', { name: s.name })} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        {kind === 'pay' ? (
          <>
            <p className="text-sm text-slate-700">{tr('{amount} for {month}', { amount: feeMoney(s.net, currency), month: monthLabel(s.month) })}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={tr('Paid on')} htmlFor="sa-on" error={err('on')}>
                <Input id="sa-on" type="date" required max={todayIn(tz)} value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} />
              </Field>
              <Field label={tr('Method')} htmlFor="sa-method">
                <Select id="sa-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as FeeMethod })}>
                  {Object.entries(METHOD_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {tr(v)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </>
        ) : (
          <>
            {([['base', tr('Basic salary')], ['extra', tr('Extra (bonus, overtime)')], ['deduction', tr('Deduction')]] as const).map(([k, label]) => (
              <Field key={k} label={`${label} (${currency})`} htmlFor={`sa-${k}`} error={err(k)}>
                <Input id={`sa-${k}`} type="number" inputMode="decimal" required min={0} step={moneyStep(currency)} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
              </Field>
            ))}
            <div className="space-y-2 rounded-xl bg-slate-50 px-3.5 py-3 text-sm text-slate-700">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={f.cutLeave} onChange={(e) => setF({ ...f, cutLeave: e.target.checked })} /> {tr('Deduct approved unpaid leave ({n} days)', { n: s.unpaidDays })}
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={f.cutAbsent} onChange={(e) => setF({ ...f, cutAbsent: e.target.checked })} /> {tr('Deduct absence without leave ({n} days)', { n: s.absentDays })}
              </label>
              <p className="text-xs text-slate-500">{tr('One day is the basic salary divided by the {n} days of this month.', { n: monthDays })}</p>
              {cut > 0 && (
                <p className="flex justify-between">
                  <span>{tr('Days without pay')}</span>
                  <span className="tabular-nums">−{feeMoney(cut, currency)}</span>
                </p>
              )}
            </div>
            <Field label={tr('Note (optional)')} htmlFor="sa-note">
              <Input id="sa-note" maxLength={300} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
            </Field>
            <p className="flex justify-between text-sm font-medium text-ink">
              <span>{tr('To pay')}</span>
              <span className="tabular-nums">{feeMoney(Math.max(0, n('base') + n('extra') - n('deduction') - cut), currency)}</span>
            </p>
          </>
        )}
        {save.error != null && !['base', 'extra', 'deduction', 'on'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {kind === 'pay' ? tr('Mark as paid') : tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
