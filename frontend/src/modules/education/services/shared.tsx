import { useMutation, useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Modal } from '../../../components/crm';
import { useToast } from '../../../components/feedback';
import { Alert, Badge, Button, Field, Input, Select, Spinner, cn, errorMessage, fieldError } from '../../../components/ui';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { feeMoney, todayIn } from '../../fees/shared';
import { Actions, SearchBox, useEdu, useEducation } from '../shared';

export interface Person {
  id: string;
  name: string;
  number: number | null;
  batch: string;
  active: boolean;
}
export const personText = (p: Person) => [p.number !== null && `#${p.number}`, p.batch].filter(Boolean).join(' · ');

/** A change of these pages: a word when it worked, the reason when it did not, and fresh lists. */
export function useChange<V = void, R = unknown>(run: (v: V, url: string) => Promise<R>, done?: (r: R) => void, { quiet = false, text }: { quiet?: boolean; text?: string } = {}) {
  const { base, refresh } = useEducation();
  const toast = useToast();
  return useMutation({
    meta: quiet ? {} : { done: text ?? tr('Saved') },
    mutationFn: (v: V) => run(v, `${base}/services`),
    onSuccess: (r) => (refresh(), done?.(r)),
    onError: (e) => void (fieldError(e, '') === undefined && !hasFields(e) && toast.error(e)),
  });
}
const hasFields = (e: unknown) => !!(e as { details?: Record<string, unknown> }).details;

/** Finds a student by name or number, also for people who cannot open the student pages. */
export function StudentPicker({ value, onPick, error }: { value: Person | null; onPick: (p: Person | null) => void; error?: string }) {
  const [q, setQ] = useState('');
  const found = useEdu<{ students: Person[] }>(`/services/students?${new URLSearchParams({ q })}`, !!q && !value);
  return (
    <div>
      <p className="mb-1 text-sm font-medium text-slate-700">{tr('Student')}</p>
      {value ? (
        <div className="flex items-center gap-3 rounded-xl border border-slate-300 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-ink">{value.name}</span>
            <span className="block truncate text-xs text-slate-500">{personText(value)}</span>
          </span>
          <Button type="button" variant="ghost" className="px-2" aria-label={tr('Choose another student')} onClick={() => onPick(null)}>
            <X className="size-4" />
          </Button>
        </div>
      ) : (
        <>
          <SearchBox placeholder={tr('Name or admission number')} onSearch={setQ} />
          {q && found.data && (
            <ul className="mt-2 max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
              {found.data.students.map((p) => (
                <li key={p.id}>
                  <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => onPick(p)}>
                    <span className="block font-medium text-ink">{p.name}</span>
                    <span className="block text-xs text-slate-500">{personText(p)}</span>
                  </button>
                </li>
              ))}
              {!found.data.students.length && <li className="px-3 py-3 text-sm text-slate-500">{tr('No active student matches.')}</li>}
            </ul>
          )}
        </>
      )}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** Name of a student in a list, with a warning when they left but still hold a place. */
export function PersonCell({ p, children }: { p: Person; children?: ReactNode }) {
  return (
    <span className="min-w-0 flex-1 basis-44">
      <span className="flex items-center gap-2">
        <span className="truncate text-sm font-medium text-ink">{p.name}</span>
        {!p.active && <Badge tone="amber">{tr('Not active any more')}</Badge>}
      </span>
      <span className="block truncate text-xs text-slate-500">{[personText(p), children].filter(Boolean).join(' · ')}</span>
    </span>
  );
}

/** Form in a dialog with Cancel and Save, and the error that belongs to no field. */
export function FormDialog({ title, onClose, save, fields, label, disabled, wide, onSubmit, children }: { title: string; onClose: () => void; save: { error: unknown; isPending: boolean }; fields: string[]; label?: string; disabled?: boolean; wide?: boolean; onSubmit: () => void; children: ReactNode }) {
  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), onSubmit())}>
        {children}
        {save.error != null && !fields.some((f) => fieldError(save.error, f)) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending} disabled={disabled}>
            {label ?? tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

interface Bills {
  count: number;
  amount: number;
  already: number;
  free: number;
}
/** The bills of one month. Says first how many and how much; nobody is ever billed twice for a month. */
export function BillDialog({ service, routes, onClose }: { service: 'transport' | 'hostel'; routes?: { id: string; name: string }[]; onClose: () => void }) {
  const { base, currency, tz, key } = useEducation();
  const toast = useToast();
  const today = todayIn(tz);
  const [f, setF] = useState({ month: today.slice(0, 7), dueDate: today, routeId: '' });
  const body = { ...f, routeId: f.routeId || undefined };
  const count = useQuery({ queryKey: key('bills', service, f.month, f.routeId), queryFn: () => api.post<Bills>(`${base}/services/${service}/bills`, { ...body, preview: true }), enabled: /^\d{4}-\d\d$/.test(f.month) && !!f.dueDate, staleTime: 0, retry: false });
  const make = useChange(
    (_: void, url) => api.post<Bills>(`${url}/${service}/bills`, body),
    (r) => (toast.success(tr('Bills made: {n}', { n: r.count })), onClose()),
    { quiet: true },
  );
  const c = count.data;
  return (
    <FormDialog title={service === 'transport' ? tr('Transport bills') : tr('Hostel bills')} onClose={onClose} save={make} fields={['month', 'dueDate']} label={c?.count ? tr('Make bills ({n})', { n: c.count }) : tr('Make bills')} disabled={!c?.count || count.isFetching} onSubmit={() => make.mutate()}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={tr('Month')} htmlFor="bl-month" error={fieldError(make.error ?? count.error, 'month')}>
          <Input id="bl-month" type="month" required value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} />
        </Field>
        <Field label={tr('To pay until')} htmlFor="bl-due" error={fieldError(make.error, 'dueDate')}>
          <Input id="bl-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
        </Field>
      </div>
      {routes && (
        <Field label={tr('Route')} htmlFor="bl-route">
          <Select id="bl-route" value={f.routeId} onChange={(e) => setF({ ...f, routeId: e.target.value })}>
            <option value="">{tr('All routes')}</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {c ? (
        <div className={cn('rounded-xl border border-slate-200 px-4 py-3 text-sm', count.isFetching && 'opacity-60')} role="status">
          <p className="font-medium text-ink">{c.count ? tr('Bills: {n}, {amount} in all', { n: c.count, amount: feeMoney(c.amount, currency) }) : tr('No bill to make for this month.')}</p>
          {c.already > 0 && <p className="text-slate-500">{tr('{n} students already have their bill for this month.', { n: c.already })}</p>}
          {c.free > 0 && <p className="text-slate-500">{tr('{n} students pay nothing, because no fee is set.', { n: c.free })}</p>}
        </div>
      ) : count.error && !fieldError(count.error, 'month') ? (
        <Alert>{errorMessage(count.error)}</Alert>
      ) : (
        !count.error && <Spinner />
      )}
    </FormDialog>
  );
}
