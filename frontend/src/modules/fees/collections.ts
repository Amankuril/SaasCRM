import { t as tr } from '../../lib/i18n';
import { dayLabel } from './shared';

export type StepKey = 'before' | 'due' | 'after' | 'call' | 'owner' | 'early' | 'late';
export interface ReminderRun {
  id: string;
  invoiceId: string;
  subjectName: string;
  title: string;
  step: StepKey;
  kind: 'message' | 'task' | 'alert';
  status: 'running' | 'retry' | 'done' | 'skipped' | 'failed';
  reason: string;
  at: string;
}
export interface Mandate {
  id: string;
  status: 'link_sent' | 'pending' | 'approved' | 'paused' | 'cancelling' | 'cancelled' | 'expired' | 'failed';
  maxAmount: number;
  expireAt: string;
  linkUrl: string | null;
  error: string | null;
}
export interface Charge {
  id: string;
  invoiceId: string;
  amount: number;
  currency: string;
  status: 'planned' | 'notified' | 'debiting' | 'paid' | 'failed' | 'cancelled';
  debitAfter: string | null;
  reason: string;
  fallback: 'none' | 'due' | 'running' | 'sent' | 'not_sent';
  fallbackReason: string;
  at: string;
}
export interface BillCollection {
  remindersOn: boolean;
  autopayOn: boolean;
  limits: { maxAmount: number; pinFree: number };
  runs: ReminderRun[];
  mandate: Mandate | null;
  charges: Charge[];
}
export interface RecoveryBill {
  id: string;
  number: number;
  subjectName: string;
  title: string;
  balance: number;
  currency: string;
  dueDate: string;
  payOn: string;
}
export interface Recovery {
  currency: string;
  dueToday: RecoveryBill[];
  held: (RecoveryBill & { paused: boolean; until: string | null; promise: string | null; broken: boolean; note: string })[];
  reminders: { sent: number; notSent: number; calls: number; alerts: number; runs: ReminderRun[] };
  autopay: { approved: number; underWay: number; failed: (Charge & { bill: RecoveryBill })[] };
}
export interface Hold {
  paused: boolean;
  until: string | null;
  promise: string | null;
  note: string;
  by: string | null;
}

/** What became of one step, in words that never claim more than what happened. */
export function runText(r: Pick<ReminderRun, 'kind' | 'status'>): { text: string; tone: 'green' | 'amber' | 'red' | 'gray' } {
  if (r.status === 'done') return { text: r.kind === 'message' ? tr('Message sent') : r.kind === 'task' ? tr('Call task made') : tr('Owner told by email'), tone: 'green' };
  if (r.status === 'running') return { text: tr('Working on it'), tone: 'gray' };
  if (r.status === 'retry') return { text: tr('Will be tried again'), tone: 'amber' };
  return { text: r.kind === 'message' ? tr('Not sent') : tr('Not done'), tone: r.status === 'failed' ? 'red' : 'amber' };
}
export const fallbackText = (c: Pick<Charge, 'fallback' | 'fallbackReason'>): string =>
  c.fallback === 'sent' ? tr('A payment link was sent instead.') : c.fallback === 'not_sent' ? tr('The payment link was not sent: {reason}', { reason: c.fallbackReason }) : c.fallback === 'none' ? '' : tr('A payment link goes out next.');
export const holdText = (h: Pick<Hold, 'paused' | 'until' | 'promise'>): string =>
  [h.paused && (h.until ? tr('Reminders paused until {date}', { date: dayLabel(h.until) }) : tr('Reminders paused')), h.promise && tr('Promised to pay on {date}', { date: dayLabel(h.promise) })].filter(Boolean).join('. ');
