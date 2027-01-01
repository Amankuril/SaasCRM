import { useMutation, useQuery } from '@tanstack/react-query';
import { ListPlus, Plus, ReceiptText } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { Actions, useBatches, useCourses, useEdu, useEducation } from '../education/shared';
import { feeMoney, fromMinor, moneyStep, toMinor, todayIn, useFeeAccess } from './shared';

const EVERY = { once: 'Once', monthly: 'Every month', quarterly: 'Every 3 months', annual: 'Every year' } as const;
type Frequency = keyof typeof EVERY;
interface Head {
  id: string;
  name: string;
  amount: number;
  frequency: Frequency;
  active: boolean;
}

/** What the institute charges for, and bills for a whole batch or course at once. */
export function FeeTypes() {
  const { base, currency, refresh } = useEducation();
  const { manage } = useFeeAccess();
  const toast = useToast();
  const [dialog, setDialog] = useState<{ head: Head | null; name?: string; frequency?: Frequency } | 'bill' | null>(null);
  const q = useEdu<{ heads: Head[]; suggested: { name: string; frequency: Frequency }[] }>('/fee-heads');
  const add = useMutation({ meta: { done: tr('Added') }, mutationFn: (s: { name: string; frequency: Frequency }) => api.post(`${base}/fee-heads`, s), onSuccess: refresh, onError: toast.error });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the fee types')} onRetry={() => void q.refetch()} />;
  const { heads, suggested } = q.data;
  return (
    <div className="space-y-4">
      {manage && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setDialog({ head: null })}>
            <Plus className="size-4" /> {tr('New fee type')}
          </Button>
          <Button disabled={!heads.some((h) => h.active)} onClick={() => setDialog('bill')}>
            <ListPlus className="size-4" /> {tr('Bill a batch or course')}
          </Button>
        </div>
      )}
      <Card className="overflow-hidden">
        {heads.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {heads.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block font-medium text-ink">{h.name}</span>
                  <span className="block text-xs text-slate-500">{tr(EVERY[h.frequency])}</span>
                </span>
                {!h.active && <Badge>{tr('Not used')}</Badge>}
                <span className="text-ink tabular-nums">{h.amount ? feeMoney(h.amount, currency) : tr('No usual amount')}</span>
                {manage && (
                  <Button variant="secondary" onClick={() => setDialog({ head: h })}>
                    {tr('Edit')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<ReceiptText className="size-5" />} title={tr('No fee types yet')}>
            {tr('Add what you charge for, like tuition, exam or transport. Then you can bill a whole batch at once.')}
          </EmptyState>
        )}
      </Card>
      {manage && suggested.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          {tr('Often used:')}
          {suggested.map((s) => (
            <button key={s.name} type="button" disabled={add.isPending} onClick={() => add.mutate(s)} className="inline-flex min-h-8 items-center gap-1 rounded-full border border-slate-200 bg-surface px-3 text-slate-700 hover:border-slate-400">
              <Plus className="size-3.5" /> {tr(s.name)}
            </button>
          ))}
        </div>
      )}
      {dialog === 'bill' ? <BulkBill heads={heads.filter((h) => h.active)} onClose={() => setDialog(null)} /> : dialog && <HeadDialog head={dialog.head} onClose={() => setDialog(null)} />}
    </div>
  );
}

function HeadDialog({ head: h, onClose }: { head: Head | null; onClose: () => void }) {
  const { base, currency, refresh } = useEducation();
  const [f, setF] = useState({ name: h?.name ?? '', amount: h?.amount ? fromMinor(h.amount, currency) : '', frequency: h?.frequency ?? ('once' as Frequency), active: h?.active ?? true });
  const save = useMutation({
    meta: { done: tr('Saved') },
    mutationFn: () => {
      const body = { ...f, amount: toMinor(f.amount || '0', currency) };
      return h ? api.patch(`${base}/fee-heads/${h.id}`, body) : api.post(`${base}/fee-heads`, body);
    },
    onSuccess: () => (refresh(), onClose()),
  });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title={h ? tr('Edit fee type') : tr('New fee type')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('Name')} htmlFor="fh-name" error={err('name')}>
          <Input id="fh-name" required autoFocus maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Usual amount ({currency})', { currency })} htmlFor="fh-amount" error={err('amount')}>
            <Input id="fh-amount" type="number" inputMode="decimal" min={0} step={moneyStep(currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label={tr('Charged')} htmlFor="fh-every">
            <Select id="fh-every" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value as Frequency })}>
              {Object.entries(EVERY).map(([k, v]) => (
                <option key={k} value={k}>
                  {tr(v)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {h && (
          <div className="flex items-center justify-between text-sm text-slate-700">
            {tr('In use')} <Toggle label={tr('In use')} checked={f.active} onChange={(active) => setF({ ...f, active })} />
          </div>
        )}
        {save.error != null && !err('name') && !err('amount') && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {tr('Save')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}

function BulkBill({ heads, onClose }: { heads: Head[]; onClose: () => void }) {
  const { base, key, currency, tz, refresh } = useEducation();
  const batches = useBatches().data?.batches ?? [];
  const courses = useCourses().data?.courses.filter((c) => c.active) ?? [];
  // One key per form: pressing twice bills nobody twice.
  const [once] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
  const first = heads[0]!;
  const [f, setF] = useState({ headId: first.id, title: '', amount: first.amount ? fromMinor(first.amount, currency) : '', dueDate: todayIn(tz), times: '1', who: '' });
  const head = heads.find((h) => h.id === f.headId)!;
  const [kind, id] = f.who.split(':');
  const group = f.who ? { [kind === 'batch' ? 'batchId' : 'courseId']: id } : null;
  const preview = useQuery({ queryKey: key('fee-preview', f.who), queryFn: () => api.post<{ count: number }>(`${base}/fee-bills/preview`, group!), enabled: !!group });
  const count = preview.data?.count;
  const times = head.frequency === 'once' ? 1 : Number(f.times) || 1;
  const amount = toMinor(f.amount || '0', currency);
  const save = useMutation({
    mutationFn: () => api.post<{ students: number; created: number; already: number }>(`${base}/fee-bills`, { headId: f.headId, title: f.title, amount, dueDate: f.dueDate, times, ...group, key: once }),
    onSuccess: refresh,
  });
  const err = (k: string) => fieldError(save.error, k);
  if (save.data)
    return (
      <Modal title={tr('Bill a batch or course')} onClose={onClose}>
        <Alert tone="success">{[tr('{created} bills made for {students} students.', save.data), save.data.already > 0 && tr('{n} were there already.', { n: save.data.already })].filter(Boolean).join(' ')}</Alert>
        <div className="mt-4 flex justify-end">
          <Button onClick={onClose}>{tr('Close')}</Button>
        </div>
      </Modal>
    );
  return (
    <Modal title={tr('Bill a batch or course')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label={tr('For')} htmlFor="bb-who" error={err('batchId')} hint={count === undefined ? undefined : tr('{n} active students', { n: count })}>
          <Select id="bb-who" required value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })}>
            <option value="">{tr('Choose a batch or course')}</option>
            <optgroup label={tr('Batches')}>
              {batches.map((b) => (
                <option key={b.id} value={`batch:${b.id}`}>
                  {b.name} ({b.course.name})
                </option>
              ))}
            </optgroup>
            <optgroup label={tr('Courses')}>
              {courses.map((c) => (
                <option key={c.id} value={`course:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>
        <Field label={tr('Fee type')} htmlFor="bb-head" error={err('headId')}>
          <Select
            id="bb-head"
            value={f.headId}
            onChange={(e) => {
              const h = heads.find((x) => x.id === e.target.value)!;
              setF({ ...f, headId: h.id, times: '1', amount: h.amount ? fromMinor(h.amount, currency) : f.amount });
            }}
          >
            {heads.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Amount per student ({currency})', { currency })} htmlFor="bb-amount" error={err('amount')}>
            <Input id="bb-amount" type="number" inputMode="decimal" required min={moneyStep(currency)} step={moneyStep(currency)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          <Field label={times > 1 ? tr('First due date') : tr('Due date')} htmlFor="bb-due" error={err('dueDate')}>
            <Input id="bb-due" type="date" required value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
          </Field>
          {head.frequency !== 'once' && (
            <Field label={tr('How many bills')} htmlFor="bb-times" error={err('times')} hint={tr(EVERY[head.frequency])}>
              <Input id="bb-times" type="number" required min={1} max={12} value={f.times} onChange={(e) => setF({ ...f, times: e.target.value })} />
            </Field>
          )}
          <Field label={tr('Title (optional)')} htmlFor="bb-title">
            <Input id="bb-title" maxLength={150} placeholder={head.name} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </Field>
        </div>
        {!!count && amount > 0 && (
          <p className="flex justify-between text-sm font-medium text-ink">
            <span>{tr('{n} bills, in total', { n: count * times })}</span>
            <span className="tabular-nums">{feeMoney(count * times * amount, currency)}</span>
          </p>
        )}
        {preview.error != null && <Alert>{errorMessage(preview.error)}</Alert>}
        {save.error != null && !['batchId', 'headId', 'amount', 'dueDate', 'times'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <Actions>
          <Button type="button" variant="secondary" onClick={onClose}>
            {tr('Cancel')}
          </Button>
          <Button type="submit" disabled={!count} loading={save.isPending}>
            {tr('Make the bills')}
          </Button>
        </Actions>
      </form>
    </Modal>
  );
}
