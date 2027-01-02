import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Field, Input, Select } from '../../components/ui';
import { useScope } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { api, type Role, type StageColor } from '../../lib/api';

export const seatsLeft = (b: { seats: number; taken: number }): string => (b.seats - b.taken === 1 ? tr('1 seat left') : tr('{count} seats left', { count: b.seats - b.taken }));

export const SOURCES = { whatsapp: 'WhatsApp', facebook_ad: 'Facebook or Instagram ad', google_ad: 'Google ad', website: 'Website', walk_in: 'Walk-in', call: 'Phone call', referral: 'Referral', instagram_ad: 'Instagram ad', justdial: 'Justdial', manual: 'Added by hand', import: 'Bulk upload', other: 'Other' } as const;
export type Source = keyof typeof SOURCES;
/** "Room 12", but "Hall 1" and "Room 1" as they were written. */
export const roomLabel = (room: string | undefined): string => (!room ? '' : /\p{L}{2}/u.test(room) ? room : tr('Room {room}', { room }));
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const INTERESTS = { hot: 'Hot', warm: 'Warm', cold: 'Cold', not_interested: 'Not interested' } as const;
export type Interest = keyof typeof INTERESTS;
export const INTEREST_TONE = { hot: 'red', warm: 'amber', cold: 'blue', not_interested: 'gray' } as const;

export interface ApplicationDoc {
  id: string;
  name: string;
  status: 'pending' | 'received' | 'verified' | 'rejected';
  note: string;
  fileId: string | null;
}
export interface Application {
  number: number;
  status: 'draft' | 'review' | 'approved' | 'rejected';
  note: string;
  decidedBy: string | null;
  decidedAt: string | null;
  documents: ApplicationDoc[];
}
export interface Enquiry {
  branchId?: string | null;
  interest?: Interest | null;
  parentName?: string;
  parentPhone?: string;
  qualification?: string;
  school?: string;
  location?: string;
  expectedOn?: string | null;
  application?: Application | null;
  archived?: boolean;
  id: string;
  name: string;
  studentName: string;
  contact: { id: string; name: string; phone: string; email?: string } | null;
  course: { id: string; name: string; fee: number } | null;
  source: Source;
  owner: { id: string; name: string } | null;
  stage: string;
  status: 'open' | 'admitted' | 'lost';
  note: string;
  lostReason: string;
  referredBy: { id: string; name: string } | null;
  studentId: string | null;
  nextAction: { id: string; dueAt: string; note: string } | null;
  demo: { id: string; startAt: string; status: string; service: string } | null;
  stageAt: string;
  createdAt: string;
}
export interface Stage {
  key: string;
  name: string;
  color: StageColor;
}
export interface Course {
  id: string;
  name: string;
  /** Null for teachers. */
  fee: number | null;
  duration: string;
  description: string;
  department?: string;
  active: boolean;
}
export interface Slot {
  day: number;
  start: string;
  end: string;
  subjectId?: string | null;
  /** Empty: the teacher and the room of the batch. */
  teacherId?: string | null;
  room?: string;
}
export interface Batch {
  id: string;
  name: string;
  course: { id: string; name: string };
  teacher: { id: string; name: string } | null;
  room: string;
  seats: number;
  taken: number;
  slots: Slot[];
  startDate: string;
  endDate: string | null;
  status: 'active' | 'closed';
  branchId?: string | null;
  section?: string;
  stream?: string;
}
export interface Plan {
  fee: number;
  discount: number;
  discountReason: string;
  installments: { amount: number; dueDate: string }[];
}
export type SendResult = { sent: true } | { sent: false; reason: string };
export type StudentMessage = SendResult & { studentId: string; name: string };
interface Person {
  id: string;
  name: string;
  role: Role;
}

/** Paths, what this person may do, and a refresh after a change. The server checks the same rules. */
export function useEducation() {
  const { workspace, membership, subscription, can } = useWorkspace();
  const client = useQueryClient();
  const scope = useScope();
  const writes = subscription.access && workspace.status !== 'suspended';
  return {
    workspace,
    /** The institute layout is on. */
    modern: !!workspace.institute?.newUi,
    school: workspace.institute?.mode === 'school',
    /** The branch chosen in the header ('' = all), and the ones this person may choose. */
    branchId: scope.branchId,
    branches: scope.branches,
    importer: writes && can('students:import'),
    exporter: can('students:export'),
    archiver: writes && can('students:archive'),
    approver: writes && can('admissions:approve'),
    base: `/workspaces/${workspace.id}/education`,
    home: `/w/${workspace.id}`,
    currency: workspace.currency,
    tz: workspace.timezone,
    key: (...parts: unknown[]) => ['education', workspace.id, ...parts],
    teacher: membership.role === 'teacher',
    /** Works on admissions and students. */
    staff: can('students:manage'),
    manage: writes && can('students:manage'),
    batches: writes && can('batches:manage'),
    marks: writes && can('attendance:mark'),
    fees: subscription.features.fees,
    discount: can('fees:manage'),
    refresh: () => {
      for (const k of ['education', 'fees', 'audience', 'contacts', 'follow-ups', 'appointments']) void client.invalidateQueries({ queryKey: [k, workspace.id] });
    },
  };
}

export function useEdu<T>(path: string, enabled = true) {
  const { base, key } = useEducation();
  return useQuery({ queryKey: key(path), queryFn: () => api.get<T>(`${base}${path}`), enabled });
}
export const useCourses = (enabled = true) => useEdu<{ courses: Course[] }>('/courses', enabled);
export const useBatches = (status: 'active' | 'closed' = 'active', enabled = true) => useEdu<{ batches: Batch[] }>(`/batches?status=${status}`, enabled);
export const useStaff = (enabled = true) => useEdu<{ teachers: Person[]; counsellors: Person[] }>('/batches/staff', enabled);

export const timeLabel = (t: string): string => {
  const [h = 0, m = 0] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};
/** "Mon, Wed, Fri 10 AM–11 AM", one part per time. */
export function slotsLabel(slots: Slot[]): string {
  const times = new Map<string, number[]>();
  for (const s of [...slots].sort((a, b) => ((a.day + 6) % 7) - ((b.day + 6) % 7))) {
    const k = `${timeLabel(s.start)}–${timeLabel(s.end)}`;
    times.set(k, [...(times.get(k) ?? []), s.day]);
  }
  return [...times].map(([t, days]) => `${days.map((d) => tr(DAYS[d]!)).join(', ')} ${t}`).join('; ');
}
export const whenLabel = (iso: string, timeZone: string): string => new Date(iso).toLocaleString('en-IN', { timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const STATUS = { active: ['Active', 'green'], completed: ['Completed', 'blue'], left: ['Left', 'gray'], suspended: ['Suspended', 'amber'], transferred: ['Transferred', 'gray'], dropout: ['Dropped out', 'red'] } as const;
export const STATUS_LABEL = Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [k, v[0]])) as Record<keyof typeof STATUS, string>;
export const demoStatus = (s: string): string => tr(({ booked: 'Booked', scheduled: 'Booked', confirmed: 'Confirmed', completed: 'Completed', done: 'Done', cancelled: 'Cancelled', no_show: 'Did not come' } as Record<string, string>)[s] ?? s.replace('_', ' '));
export type StudentStatus = keyof typeof STATUS;
export const StudentBadge = ({ status }: { status: StudentStatus }) => <Badge tone={STATUS[status][1]}>{tr(STATUS[status][0])}</Badge>;

export function AttendancePct({ value }: { value: number | null }) {
  return value === null ? <span className="text-xs text-slate-500">{tr('Not marked yet')}</span> : <Badge tone={value < 75 ? 'red' : value < 85 ? 'amber' : 'green'}>{tr('{value}% attended', { value })}</Badge>;
}

/** What happened to WhatsApp messages: how many went out, and who did not get one and why. */
export function SendReport({ messages, what }: { messages: StudentMessage[]; what: string }) {
  if (!messages.length) return null;
  const failed = messages.flatMap((m) => (m.sent ? [] : [m]));
  const reasons = [...new Set(failed.map((m) => m.reason))];
  return (
    <div className={`rounded-xl border px-3.5 py-2.5 text-sm ${failed.length ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`} role="status">
      <p className="font-medium">
        {tr('{what} sent to WhatsApp for {x} of {x2}.', { what, x: messages.length - failed.length, x2: messages.length })}
      </p>
      {reasons.map((r) => (
        <p key={r} className="mt-1">
          {tr('Not sent to {x}: {r}', { x: failed
            .filter((m) => m.reason === r)
            .map((m) => m.name)
            .join(', '), r })}
        </p>
      ))}
    </div>
  );
}
export const sendNote = (m: SendResult | null | undefined, what: string): string => (!m ? '' : m.sent ? ` ${tr('{what} was sent on WhatsApp.', { what })}` : ` ${tr('{what} was not sent: {reason}', { what, reason: m.reason })}`);

export const Actions = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-4">{children}</div>;

/** Only where an institute has more than one branch. */
export function BranchField({ value, onChange, error }: { value: string; onChange: (id: string) => void; error?: string }) {
  const { branches } = useEducation();
  if (branches.length < 2) return null;
  // No branch means the main one, so the main branch is never offered twice.
  const main = branches.find((b) => b.isMain);
  return (
    <Field label={tr('Branch')} htmlFor="ed-branch" error={error}>
      <Select id="ed-branch" value={value || (main?.id ?? '')} onChange={(e) => onChange(e.target.value)}>
        {!main && <option value="">{tr('Main branch')}</option>}
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Pages of a list. */
export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="mt-4 flex items-center justify-center gap-3 text-sm text-slate-600">
      <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        {tr('Previous')}
      </Button>
      {tr('Page {page} of {pages}', { page, pages })}
      <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        {tr('Next')}
      </Button>
    </div>
  );
}

/** A search box that asks the server only after a short pause. */
export function SearchBox({ onSearch, placeholder }: { onSearch: (q: string) => void; placeholder: string }) {
  const [timer, setTimer] = useState(0);
  return (
    <Input
      type="search"
      className="w-full sm:w-64"
      aria-label={placeholder}
      placeholder={placeholder}
      onChange={(e) => {
        const q = e.target.value.trim();
        window.clearTimeout(timer);
        setTimer(window.setTimeout(() => onSearch(q), 250));
      }}
    />
  );
}

/** Course and batch of an admission; full batches cannot be chosen. */
export function CourseBatchFields({ courseId, batchId, onChange, errors }: { courseId: string; batchId: string; onChange: (v: { courseId: string; batchId: string }) => void; errors?: { course?: string; batch?: string } }) {
  const courses = useCourses().data?.courses.filter((c) => c.active || c.id === courseId) ?? [];
  const batches = useBatches().data?.batches.filter((b) => b.course.id === courseId) ?? [];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={tr('Course')} htmlFor="ed-course" error={errors?.course}>
        <Select id="ed-course" required value={courseId} onChange={(e) => onChange({ courseId: e.target.value, batchId: '' })}>
          <option value="">{tr('Choose a course')}</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={tr('Batch')} htmlFor="ed-batch" error={errors?.batch} hint={courseId && !batches.length ? tr('This course has no running batch yet.') : undefined}>
        <Select id="ed-batch" value={batchId} disabled={!courseId} onChange={(e) => onChange({ courseId, batchId: e.target.value })}>
          <option value="">{tr('Decide later')}</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id} disabled={b.taken >= b.seats && b.id !== batchId}>
              {b.name} ({b.taken >= b.seats ? tr('full') : `${seatsLeft(b)}`})
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}
