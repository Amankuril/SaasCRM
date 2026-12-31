import { t as tr } from '../../lib/i18n';
import { Alert, Field, Input, Select, Toggle } from '../../components/ui';
import { feeMoney, fromMinor, moneyStep, toMinor, todayIn } from '../fees/shared';
import { useEducation, type Plan } from './shared';

export interface PlanDraft {
  on: boolean;
  fee: string;
  discount: string;
  reason: string;
  parts: { amount: string; dueDate: string }[];
}

/** Same day of a later month; the 31st becomes the last day of a shorter one. */
function monthsLater(day: string, months: number): string {
  const [y = 2000, m = 1, d = 1] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
/** Equal parts in whole rupees; the first one takes the rest. */
function split(net: number, count: number, firstDue: string, currency: string): PlanDraft['parts'] {
  const unit = toMinor('1', currency);
  const each = Math.floor(net / count / unit) * unit;
  return Array.from({ length: count }, (_, i) => ({ amount: fromMinor(i ? each : net - each * (count - 1), currency), dueDate: monthsLater(firstDue, i) }));
}
const net = (d: PlanDraft, currency: string) => Math.max(0, toMinor(d.fee || '0', currency) - toMinor(d.discount || '0', currency));

export const newPlan = (fee: number | null | undefined, currency: string, timezone: string, on: boolean): PlanDraft => {
  const amount = fee ?? 0;
  return { on: on && amount > 0, fee: fromMinor(amount, currency), discount: '', reason: '', parts: split(amount, 1, todayIn(timezone), currency) };
};
export function toPlan(d: PlanDraft, currency: string): Plan | null {
  if (!d.on) return null;
  const free = net(d, currency) === 0;
  return { fee: toMinor(d.fee || '0', currency), discount: toMinor(d.discount || '0', currency), discountReason: d.reason, installments: free ? [] : d.parts.map((p) => ({ amount: toMinor(p.amount || '0', currency), dueDate: p.dueDate })) };
}
/** What is left to divide. 0 = the plan can be saved. */
export const planGap = (d: PlanDraft, currency: string): number => (d.on ? net(d, currency) - (net(d, currency) ? d.parts.reduce((n, p) => n + toMinor(p.amount || '0', currency), 0) : 0) : 0);

export function PlanFields({ value: d, onChange, error }: { value: PlanDraft; onChange: (d: PlanDraft) => void; error?: string }) {
  const { currency, fees, discount } = useEducation();
  if (!fees) return <Alert tone="info">{tr('Fee plans are part of the Growth plan and above. The student can be admitted without one.')}</Alert>;
  const total = net(d, currency);
  const gap = planGap(d, currency);
  const set = (change: Partial<PlanDraft>, count = d.parts.length) => {
    const next = { ...d, ...change };
    onChange({ ...next, parts: split(net(next, currency), count, d.parts[0]!.dueDate, currency) });
  };
  const part = (i: number, change: Partial<PlanDraft['parts'][number]>) => onChange({ ...d, parts: d.parts.map((p, j) => (j === i ? { ...p, ...change } : p)) });
  return (
    <fieldset aria-label={tr('Fee plan')} className="space-y-4 rounded-xl border border-slate-200 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-800">{tr('Fee plan')}</p>
        <Toggle label={tr('Fee plan')} checked={d.on} onChange={(on) => onChange({ ...d, on })} />
      </div>
      {d.on && (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={tr('Course fee')} htmlFor="pl-fee">
              <Input id="pl-fee" type="number" min="0" step={moneyStep(currency)} value={d.fee} disabled={!discount} onChange={(e) => set({ fee: e.target.value })} />
            </Field>
            <Field label={tr('Discount')} htmlFor="pl-discount" hint={discount ? undefined : tr('Only people who manage fees can give one.')}>
              <Input id="pl-discount" type="number" min="0" step={moneyStep(currency)} value={d.discount} disabled={!discount} onChange={(e) => set({ discount: e.target.value })} />
            </Field>
            <Field label={tr('Installments')} htmlFor="pl-count">
              <Select id="pl-count" value={d.parts.length} disabled={!total} onChange={(e) => set({}, Number(e.target.value))}>
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i ? i + 1 : tr('Pay in full')}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {!!Number(d.discount) && (
            <Field label={tr('Reason for the discount')} htmlFor="pl-reason">
              <Input id="pl-reason" maxLength={200} value={d.reason} onChange={(e) => onChange({ ...d, reason: e.target.value })} />
            </Field>
          )}
          {total > 0 && (
            <ul className="space-y-2">
              {d.parts.map((p, i) => (
                <li key={i} className="flex items-center gap-2 text-sm">
                  <span className="w-6 shrink-0 text-slate-500 tabular-nums">{i + 1}.</span>
                  <Input type="number" min="0" step={moneyStep(currency)} aria-label={tr('Amount of installment {x}', { x: i + 1 })} value={p.amount} onChange={(e) => part(i, { amount: e.target.value })} />
                  <Input type="date" required aria-label={tr('Due date of installment {x}', { x: i + 1 })} value={p.dueDate} onChange={(e) => part(i, { dueDate: e.target.value })} />
                </li>
              ))}
            </ul>
          )}
          <p className={gap ? 'text-sm font-medium text-red-600' : 'text-sm text-slate-600'}>
            {tr('To pay: {amount}', { amount: feeMoney(total, currency) })}
            {gap > 0 && tr('. {amount} is not in any installment yet.', { amount: feeMoney(gap, currency) })}
            {gap < 0 && tr('. The installments are {amount} too high.', { amount: feeMoney(-gap, currency) })}
          </p>
          {error && <p className="text-xs text-red-600">{error}</p>}
        </>
      )}
    </fieldset>
  );
}
