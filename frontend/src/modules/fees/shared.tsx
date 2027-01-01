import { Badge } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { useWorkspace } from '../../layouts/workspaceContext';

export type FeeStatus = 'open' | 'partial' | 'paid' | 'cancelled' | 'refunded';
export type FeeMethod = 'cash' | 'upi' | 'card' | 'bank' | 'online' | 'cheque';
export const METHOD_LABEL: Record<FeeMethod, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer', online: 'Online', cheque: 'Cheque' };

/** Amounts are in the currency's smallest unit (paise). */
export interface FeeInvoice {
  id: string;
  number: number;
  subjectType: 'student' | 'patient';
  subjectId: string;
  subjectName: string;
  contactId: string | null;
  title: string;
  items: { name: string; quantity: number; price: number }[];
  subtotal: number;
  discount: number;
  lateFee: number;
  total: number;
  paid: number;
  refunded: number;
  balance: number;
  currency: string;
  status: FeeStatus;
  overdue: boolean;
  /** YYYY-MM-DD */
  dueDate: string;
  sourceId: string | null;
  linkUrl: string | null;
  remindedAt: string | null;
  /** Reminders paused for this bill, or the day the payer promised. */
  hold: { paused: boolean; until: string | null; promise: string | null; note: string; by: string | null } | null;
  history: { at: string; text: string; by: string | null }[];
  createdAt: string;
}
export interface FeePayment {
  id: string;
  invoiceId: string;
  type: 'payment' | 'refund';
  /** Undoes a payment entered by mistake; the amount is due again. */
  mistake: boolean;
  amount: number;
  method: FeeMethod;
  reference: string;
  note: string;
  receipt: number;
  day: string;
  by: string | null;
  createdAt: string;
}
/** A discount, refund or cancellation that needs somebody else's yes. */
export interface FeeApproval {
  id: string;
  kind: 'discount' | 'refund' | 'cancel';
  invoiceId: string;
  subjectName: string;
  title: string;
  number: number | null;
  amount: number;
  was: number;
  /** The amount, written out. */
  text: string;
  mistake: boolean;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  by: string;
  at: string;
  decidedBy: string | null;
  decidedAt: string | null;
  note: string;
}
export interface InvoiceDetail {
  approvals: FeeApproval[];
  /** This person has to ask before a discount, refund or cancellation. */
  needsApproval: boolean;
  invoice: FeeInvoice;
  payments: FeePayment[];
}

function digits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}
/** 49950 → ₹499.50 */
export function feeMoney(minor: number, currency: string): string {
  const d = digits(currency);
  const whole = minor % 10 ** d === 0;
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', { style: 'currency', currency, minimumFractionDigits: whole ? 0 : d, maximumFractionDigits: d }).format(minor / 10 ** d);
}
/** What someone typed ("499.5") → 49950. */
export const toMinor = (typed: string, currency: string): number => Math.round(Number((Number(typed) * 10 ** digits(currency)).toFixed(3)));
/** 49950 → "499.5", for an input. */
export const fromMinor = (minor: number, currency: string): string => String(minor / 10 ** digits(currency));
export const moneyStep = (currency: string): string => String(1 / 10 ** digits(currency));

/** 2026-12-30 → 30 Dec 2026 */
export const dayLabel = (day: string): string => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
/** Today in the workspace's timezone, YYYY-MM-DD. */
export const todayIn = (timezone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function FeeBadge({ invoice: i }: { invoice: Pick<FeeInvoice, 'status' | 'overdue'> }) {
  if (i.status === 'paid') return <Badge tone="green">{tr('Paid')}</Badge>;
  if (i.status === 'cancelled') return <Badge>{tr('Cancelled')}</Badge>;
  if (i.status === 'refunded') return <Badge>{tr('Refunded')}</Badge>;
  if (i.overdue) return <Badge tone="red">{tr('Overdue')}</Badge>;
  return i.status === 'partial' ? <Badge tone="amber">{tr('Part paid')}</Badge> : <Badge tone="blue">{tr('Due')}</Badge>;
}

/** What this person may do with bills on the current plan. The server checks the same. */
export function useFeeAccess() {
  const { can, subscription: s, workspace } = useWorkspace();
  const included = s.features.fees;
  const writes = included && s.access && workspace.status !== 'suspended';
  return { view: can('fees:view'), included, link: writes && can('fees:link'), manage: writes && can('fees:manage') };
}
