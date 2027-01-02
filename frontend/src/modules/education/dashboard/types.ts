import type { Role, StageColor } from '../../../lib/api';

export interface Change {
  now: number | null;
  before: number | null;
}
export type PeriodKey = 'enquiries' | 'admissions' | 'conversion' | 'collected' | 'refunds' | 'net' | 'attendance' | 'marked' | 'absent' | 'calls' | 'messages';
export interface ChartRow {
  key: string;
  enquiries: number | null;
  admissions: number | null;
  collected: number | null;
  refunds: number | null;
}
/** What the server sends; a part this person may not see is null or missing. */
export interface DashboardData {
  range: { from: string; to: string; days: number; today: string; previous: { from: string; to: string } };
  currency: string;
  status: Record<'students' | 'active' | 'teachers' | 'staff' | 'pendingFees' | 'overdueFees' | 'overdueCount' | 'dueSoon' | 'pendingAdmissions', number | null>;
  period: Partial<Record<PeriodKey, Change>>;
  chart: { unit: 'day' | 'month'; rows: ChartRow[] };
  monthly: ChartRow[];
  admissions: {
    sources: { source: string; enquiries: number; admitted: number }[];
    pipeline: { key: string; name: string; color: StageColor; count: number }[];
    counsellors: { id: string; name: string; enquiries: number; admitted: number; conversion: number; open: number; overdue: number }[] | null;
  } | null;
  plan: {
    day: string;
    classes: { batchId: string; name: string; course: string; teacher: string | null; room: string; start: string; end: string; students: number; marked: boolean | number; absent: number | null }[];
    demos: { id: string; name: string; service: string; startAt: string; status: string }[];
    tests: { id: string; /** A paper of an exam. */ examId: string | null; name: string; day: string; batch: string }[];
  };
  feed: { kind: 'enquiry' | 'admission' | 'payment' | 'refund' | 'attendance' | 'member' | 'message'; at: string; text: string; to: string | null }[];
  actions: { key: string; count: number; amount?: number; to: string }[];
  whatsapp: { unread: number; sent: number; delivered: number | null; failed: number; flows: number; balance: number | null } | null;
  layout: { order: string[]; hidden: string[] };
}

export const CARDS = ['students', 'active', 'new_admissions', 'pending_admissions', 'teachers', 'staff', 'attendance', 'absent', 'collection', 'pending_fees', 'enquiries', 'conversion'] as const;
export const PANELS = ['actions', 'plan', 'feed', 'monthly', 'daily', 'pipeline', 'sources', 'counsellors', 'fees', 'collection_chart', 'whatsapp'] as const;
export type CardKey = (typeof CARDS)[number];
export type PanelKey = (typeof PANELS)[number];

/** What comes first for each role; everything else the role may see follows in the standard order. */
const FIRST: Partial<Record<Role, string[]>> = {
  owner: ['students', 'active', 'new_admissions', 'pending_admissions', 'teachers', 'staff', 'attendance', 'absent', 'collection', 'pending_fees', 'enquiries', 'conversion', 'monthly', 'pipeline', 'fees', 'plan', 'feed', 'actions'],
  principal: ['attendance', 'absent', 'active', 'teachers', 'staff', 'plan', 'actions'],
  admission_manager: ['enquiries', 'new_admissions', 'conversion', 'pending_admissions', 'actions', 'pipeline', 'sources', 'counsellors', 'daily'],
  counsellor: ['enquiries', 'pending_admissions', 'new_admissions', 'conversion', 'actions', 'plan', 'pipeline'],
  front_desk: ['enquiries', 'pending_admissions', 'new_admissions', 'actions', 'plan', 'feed'],
  teacher: ['attendance', 'absent', 'active', 'plan', 'actions'],
  accountant: ['collection', 'pending_fees', 'new_admissions', 'students', 'fees', 'actions', 'collection_chart', 'feed'],
};
FIRST.admin = FIRST.manager = FIRST.owner;

/** The saved order first; a card that is newer than the saved order takes its usual place at the end. */
export function arrange<K extends string>(all: readonly K[], saved: string[], role: Role): K[] {
  const order = [...saved, ...(FIRST[role] ?? []), ...all];
  return [...new Set(order)].filter((k): k is K => (all as readonly string[]).includes(k));
}
