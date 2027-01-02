import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Calculator, FileText, Send } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, Select, Spinner, Tabs, cn, errorMessage, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { METHOD_LABEL, dayLabel, feeMoney, fromMinor, moneyStep, toMinor, todayIn, useFeeAccess, type FeeMethod } from '../fees/shared';
import { Actions, sendNote, useEdu, useEducation, whenLabel, type SendResult } from './shared';

interface Figures {
  startedOn: string;
  endsOn: string | null;
  leftOn: string;
  totalDays: number;
  usedDays: number;
  fee: number;
  lateFee: number;
  paid: number;
  used: number;
  keep: number;
  refund: number;
  owed: number;
}
/** The account of a student who left a course midway. */
export interface Settlement extends Omit<Figures, 'endsOn'> {
  id: string;
  studentId: string;
  enrolmentId: string;
  studentName: string;
  course: string;
  status: 'asked' | 'due' | 'paid' | 'settled' | 'cancelled';
  endsOn: string;
  amount: number;
  reason: string;
  dueBy: string;
  late: boolean;
  paidOn: string | null;
  method: FeeMethod | null;
  reference: string;
  toldAt: string | null;
  history: { at: string; text: string; by: string | null }[];
}
interface Listed {
  open: number;
  mayDecide: boolean;
  needsApproval: boolean;
  settlements: Settlement[];
}
export const useSettlements = (query: string, enabled = true) => useEdu<Listed>(`/settlements?${query}`, enabled);

const STATUS = { asked: ['Waiting for approval', 'amber'], due: ['To give back', 'blue'], paid: ['Given back', 'green'], settled: ['Nothing to give back', 'gray'], cancelled: ['Turned down', 'red'] } as const;
const StatusOf = ({ s }: { s: Settlement }) => (s.late ? <Badge tone="red">{tr('Late')}</Badge> : <Badge tone={STATUS[s.status][1]}>{tr(STATUS[s.status][0])}</Badge>);

/** How the amount comes about, line by line. */
function Sum({ f }: { f: Figures & { amount?: number } }) {
  const { currency } = useEducation();
  const m = (n: number) => feeMoney(n, currency);
  const row = (label: string, value: string, strong = false) => (
    <div className={cn('flex justify-between gap-4 py-1.5', strong && 'border-t border-slate-200 pt-2.5 text-base font-semibold text-ink')}>
      <dt className={strong ? '' : 'text-slate-600'}>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
  return (
    <dl className="text-sm">
      {row(tr('Fee of the course'), m(f.fee))}
      {row(tr('Used: {used} of {total} days', { used: f.usedDays, total: f.totalDays }), m(f.used))}
      {f.keep > 0 && row(tr('Charge not returned'), m(f.keep))}
      {f.lateFee > 0 && row(tr('Late fee'), m(f.lateFee))}
      {row(tr('Paid by the family'), m(f.paid))}
      {f.amount !== undefined && f.amount !== f.refund && row(tr('By the calculation'), m(f.refund))}
      {f.owed > 0 && !f.amount ? row(tr('Still to be paid'), m(f.owed), true) : row(tr('To give back'), m(f.amount ?? f.refund), true)}
    </dl>
  );
}

/** The refund calculator. Nothing changes until it is saved. */
export function SettlementDialog({ enrolment, onClose, onDone }: { enrolment: { id: string; course: { name: string }; endsOn: string | null; endedOn?: string | null; endReason?: string }; onClose: () => void; onDone?: () => void }) {
  const { base, currency, tz, refresh, key, workspace } = useEducation();
  const toast = useToast();
  const today = todayIn(tz);
  const [f, setF] = useState({ leftOn: enrolment.endedOn ?? today, endsOn: enrolment.endsOn ?? '', keep: fromMinor(workspace.institute?.admission?.refundKeep ?? 0, currency), reason: enrolment.endReason ?? '', note: '', amount: null as string | null });
  const body = { enrolmentId: enrolment.id, leftOn: f.leftOn, ...(f.endsOn ? { endsOn: f.endsOn } : {}), keep: toMinor(f.keep || '0', currency) };
  const q = useQuery({ queryKey: key('settlement-figures', body), queryFn: () => api.post<{ figures: Figures; refundDays: number; needsApproval: boolean; existing: Settlement | null }>(`${base}/settlements/figures`, body), enabled: !!f.leftOn, placeholderData: keepPreviousData, retry: false });
  const d = q.data;
  const other = f.amount !== null && d && toMinor(f.amount || '0', currency) !== d.figures.refund;
  const save = useMutation({
    mutationFn: () => api.post<{ settlement: Settlement }>(`${base}/settlements`, { ...body, reason: f.reason, note: f.note, ...(f.amount !== null ? { amount: toMinor(f.amount || '0', currency) } : {}) }),
    onSuccess: ({ settlement: s }) => {
      refresh();
      toast.success(s.status === 'asked' ? tr('Sent to the owner for approval.') : s.status === 'due' ? tr('Saved. Give back {amount} by {date}.', { amount: feeMoney(s.amount, currency), date: dayLabel(s.dueBy) }) : tr('Saved. There is nothing to give back.'));
      onDone?.();
      onClose();
    },
  });
  const err = (x: string) => fieldError(save.error, x) ?? fieldError(q.error, x);
  const known = ['leftOn', 'endsOn', 'keep', 'amount', 'note', 'reason'].some((x) => err(x));
  return (
    <Modal title={tr('Refund for {name}', { name: enrolment.course.name })} onClose={onClose} wide>
      {d?.existing ? (
        <div className="space-y-4">
          <Alert tone="info">{tr('The account of this course was already made.')}</Alert>
          <Sum f={d.existing} />
          <Actions>
            <Button onClick={onClose}>{tr('Close')}</Button>
          </Actions>
        </div>
      ) : (
        <form className="grid gap-6 md:grid-cols-2" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <div className="space-y-4">
            <Field label={tr('Last day in class')} htmlFor="st-left" error={err('leftOn')}>
              <Input id="st-left" type="date" required max={today} value={f.leftOn} onChange={(e) => setF({ ...f, leftOn: e.target.value })} />
            </Field>
            <Field label={tr('Last day of the course')} htmlFor="st-ends" error={err('endsOn')} hint={tr('The fee is divided over the days of the course.')}>
              <Input id="st-ends" type="date" required value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} />
            </Field>
            <Field label={tr('Charge not returned')} htmlFor="st-keep" error={err('keep')} hint={tr('For example registration or books already given.')}>
              <Input id="st-keep" type="number" min={0} step={moneyStep(currency)} value={f.keep} onChange={(e) => setF({ ...f, keep: e.target.value })} />
            </Field>
            <Field label={tr('Why does the student leave?')} htmlFor="st-reason" error={err('reason')}>
              <Input id="st-reason" required maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
            </Field>
          </div>
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              {q.isPending ? <Spinner /> : !d ? <Alert>{errorMessage(q.error)}</Alert> : !d.figures.endsOn ? <p className="text-sm text-slate-600">{tr('Enter the last day of the course to see the amount.')}</p> : <Sum f={d.figures} />}
            </div>
            {d?.figures.endsOn && d.figures.paid > 0 && (
              <>
                <Field label={tr('Amount agreed with the family')} htmlFor="st-amount" error={err('amount')}>
                  <Input id="st-amount" type="number" min={0} max={fromMinor(d.figures.paid, currency)} step={moneyStep(currency)} value={f.amount ?? fromMinor(d.figures.refund, currency)} onChange={(e) => setF({ ...f, amount: e.target.value })} />
                </Field>
                {other && (
                  <Field label={tr('Why another amount?')} htmlFor="st-note" error={err('note')}>
                    <Input id="st-note" required maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
                  </Field>
                )}
              </>
            )}
            <p className="text-xs text-slate-500">
              {tr('Saving marks the student as left, frees the seat and closes the bills that are no longer owed.')} {d && tr('The money is due back within {n} days.', { n: d.refundDays })}
            </p>
            {d?.needsApproval && <Alert tone="info">{tr('The owner or an admin has to approve this first.')}</Alert>}
            {save.error != null && !known && <Alert>{errorMessage(save.error)}</Alert>}
          </div>
          <div className="md:col-span-2">
            <Actions>
              <Button type="button" variant="secondary" onClick={onClose}>
                {tr('Cancel')}
              </Button>
              <Button type="submit" loading={save.isPending} disabled={!d?.figures.endsOn || q.isFetching}>
                {d?.needsApproval ? tr('Ask for approval') : tr('Save')}
              </Button>
            </Actions>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Fees, Refunds: what has to go back to whom, and until when. */
export function RefundList({ studentId }: { studentId?: string }) {
  const { currency } = useEducation();
  const [status, setStatus] = useState<'open' | 'done'>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useSettlements(studentId ? `status=all&studentId=${studentId}` : `status=${status}`);
  const rows = q.data?.settlements ?? [];
  const open = rows.find((s) => s.id === openId);
  if (studentId && !rows.length) return null;
  return (
    <>
      {!studentId && (
        <div className="mb-4">
          <Tabs label={tr('Refunds')} value={status} onChange={setStatus} tabs={[{ value: 'open', label: tr('Open'), count: q.data?.open || undefined }, { value: 'done', label: tr('Finished') }]} />
        </div>
      )}
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the refunds')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className={cn('overflow-hidden', studentId && 'mb-4')}>
          {rows.length ? (
            <ul className="divide-y divide-slate-100 text-sm">
              {rows.map((s) => (
                <li key={s.id}>
                  <button type="button" className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50" onClick={() => setOpenId(s.id)}>
                    <span className="min-w-0 flex-1 basis-52">
                      <span className="block font-medium text-ink">{s.studentName}</span>
                      <span className="block text-xs text-slate-500">{[s.course, tr('left on {date}', { date: dayLabel(s.leftOn) }), s.status === 'due' && tr('give back by {date}', { date: dayLabel(s.dueBy) }), s.paidOn && tr('given back on {date}', { date: dayLabel(s.paidOn) })].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="font-medium text-ink tabular-nums">{feeMoney(s.amount, currency)}</span>
                    <StatusOf s={s} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={<Calculator className="size-5" />} title={status === 'open' ? tr('No refund is waiting') : tr('Nothing here')}>
              {status === 'open' && tr('When a student leaves midway, open the student, choose "Left" and then "Work out the refund".')}
            </EmptyState>
          )}
        </Card>
      )}
      {open && <RefundDialog key={open.id + open.status} s={open} mayDecide={!!q.data?.mayDecide} onClose={() => setOpenId(null)} />}
    </>
  );
}

function RefundDialog({ s, mayDecide, onClose }: { s: Settlement; mayDecide: boolean; onClose: () => void }) {
  const { base, home, currency, tz, refresh } = useEducation();
  const { manage } = useFeeAccess();
  const toast = useToast();
  const today = todayIn(tz);
  const [change, setChange] = useState<{ amount: string; note: string } | null>(null);
  const [pay, setPay] = useState({ method: 'upi' as FeeMethod, reference: '', day: today });
  const act = useMutation({
    mutationFn: ({ path, body, patch }: { path: string; body: object; patch?: boolean }) => (patch ? api.patch : api.post)<{ settlement: Settlement; message?: SendResult }>(`${base}/settlements/${s.id}${path}`, body),
    onSuccess: (r) => {
      refresh();
      setChange(null);
      if (r.message) (r.message.sent ? toast.success : toast.info)(sendNote(r.message, tr('The account')).trim());
      else toast.success(tr('Saved'));
    },
  });
  const pdf = useMutation({ mutationFn: () => api.download(`${base}/settlements/${s.id}/account.pdf`, `fee-account-${s.studentName.replace(/[^\w-]+/g, '-')}.pdf`), onError: toast.error });
  return (
    <Modal title={s.studentName} onClose={onClose} wide>
      <div className="grid gap-6 text-sm md:grid-cols-2">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusOf s={s} />
            <Link className="text-brand-700 hover:underline" to={`${home}/education/students/${s.studentId}`}>
              {s.course}
            </Link>
          </div>
          <p className="text-slate-600">{tr('{from} to {to}, last day {left}. Reason: {reason}', { from: dayLabel(s.startedOn), to: dayLabel(s.endsOn), left: dayLabel(s.leftOn), reason: s.reason })}</p>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <Sum f={s} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={pdf.isPending} onClick={() => pdf.mutate()}>
              <FileText className="size-4" /> {tr('PDF')}
            </Button>
            {manage && !['asked', 'cancelled'].includes(s.status) && (
              <Button variant="secondary" loading={act.isPending && act.variables?.path === '/tell'} onClick={() => act.mutate({ path: '/tell', body: {} })}>
                <Send className="size-4" /> {tr('Send to the parent')}
              </Button>
            )}
          </div>
          {s.toldAt && <p className="text-xs text-slate-500">{tr('Sent to the parent on {date}', { date: whenLabel(s.toldAt, tz) })}</p>}
        </div>
        <div className="space-y-4">
          {s.status === 'asked' && mayDecide && (
            <div className="flex flex-wrap gap-2">
              <Button loading={act.isPending} onClick={() => act.mutate({ path: '/decide', body: { approve: true } })}>
                {tr('Approve')}
              </Button>
              <Button variant="danger" disabled={act.isPending} onClick={() => act.mutate({ path: '/decide', body: { approve: false } })}>
                {tr('Turn down')}
              </Button>
            </div>
          )}
          {s.status === 'due' && manage && !change && (
            <form className="space-y-4 rounded-2xl border border-slate-200 p-4" onSubmit={(e) => (e.preventDefault(), act.mutate({ path: '/pay', body: pay }))}>
              <p className="text-slate-600">{tr('Give the money back yourself by UPI, bank or cash. Then record it here.')}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tr('Method')} htmlFor="rf-method">
                  <Select id="rf-method" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value as FeeMethod })}>
                    {Object.entries(METHOD_LABEL).map(([k, label]) => (
                      <option key={k} value={k}>
                        {tr(label)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={tr('Day')} htmlFor="rf-day" error={fieldError(act.error, 'day')}>
                  <Input id="rf-day" type="date" required max={today} value={pay.day} onChange={(e) => setPay({ ...pay, day: e.target.value })} />
                </Field>
              </div>
              <Field label={tr('Reference')} htmlFor="rf-ref">
                <Input id="rf-ref" maxLength={100} placeholder="UTR" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} />
              </Field>
              <Button type="submit" loading={act.isPending && act.variables?.path === '/pay'}>
                {tr('{amount} was given back', { amount: feeMoney(s.amount, currency) })}
              </Button>
            </form>
          )}
          {mayDecide && manage && ['asked', 'due', 'settled'].includes(s.status) && s.paid > 0 && !change && (
            <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setChange({ amount: fromMinor(s.amount, currency), note: '' })}>
              {tr('The family does not agree? Change the amount')}
            </button>
          )}
          {change && (
            <form className="space-y-4 rounded-2xl border border-slate-200 p-4" onSubmit={(e) => (e.preventDefault(), act.mutate({ path: '', patch: true, body: { amount: toMinor(change.amount, currency), note: change.note } }))}>
              <Field label={tr('New amount')} htmlFor="rc-amount" error={fieldError(act.error, 'amount')}>
                <Input id="rc-amount" type="number" required min={0} max={fromMinor(s.paid, currency)} step={moneyStep(currency)} value={change.amount} onChange={(e) => setChange({ ...change, amount: e.target.value })} />
              </Field>
              <Field label={tr('What was agreed, and with whom')} htmlFor="rc-note" error={fieldError(act.error, 'note')}>
                <Input id="rc-note" required maxLength={200} value={change.note} onChange={(e) => setChange({ ...change, note: e.target.value })} />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" loading={act.isPending}>
                  {tr('Save')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => setChange(null)}>
                  {tr('Cancel')}
                </Button>
              </div>
            </form>
          )}
          {act.error != null && !['amount', 'note', 'day'].some((x) => fieldError(act.error, x)) && <Alert>{errorMessage(act.error)}</Alert>}
          <div>
            <h3 className="mb-2 font-medium text-ink">{tr('History')}</h3>
            <ul className="space-y-2">
              {s.history.map((h, i) => (
                <li key={i}>
                  <p className="text-slate-800">{h.text}</p>
                  <p className="text-xs text-slate-500">{[h.by, whenLabel(h.at, tz)].filter(Boolean).join(' · ')}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </Modal>
  );
}
