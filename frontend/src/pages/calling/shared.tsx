import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';

export type HealthState = 'setup' | 'connected' | 'webhook_paused' | 'token_error' | 'plan_expired' | 'paused';
export interface Health {
  state: HealthState;
  detail: string | null;
}
export interface RmStatus {
  name: string;
  color: string;
}
export interface IntegrationView {
  configured: boolean;
  status: string;
  hasApiToken: boolean;
  hasClickToCallKey: boolean;
  hasCustomWebhookUrl: boolean;
  lastError: string | null;
  lastEventAt: string | null;
  lastFullSyncAt: string | null;
  lastDeltaSyncAt: string | null;
  syncRunning: boolean;
  syncState: { resource: string; count?: number; lastRunAt?: string | null; lastResult?: string | null }[];
  statuses: RmStatus[];
  lineLabels: { sim0: string; sim1: string; adsSim: '0' | '1' | 'none' };
  workingHours: { start: string; end: string; days: number[] };
  links: { map: string; review: string; doctor: string };
  pushNewLeads: boolean;
  pushStatusChanges: boolean;
  speedToLeadMinutes: number;
  dailySummary: { enabled: boolean; phone: string; templateId: string | null; hour: number };
  webhookUrls: { event: string; label: string; url: string }[];
  bookingLink: string;
}
export interface SettingsPayload {
  integration: IntegrationView;
  health: Health;
  branches: { id: string; name: string }[];
  employees: { id: string; rmUserId: string; name: string; mobile: string | null; branchId: string | null; userId: string | null }[];
  members: { id: string; name: string; email: string }[];
  templates: { id: string; name: string; language: string }[];
}

export type Consent = 'unknown' | 'granted' | 'refused';

export interface Lead {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  status: string | null;
  source: string | null;
  subSource: string | null;
  assignedTo: string | null;
  assignedToId: string | null;
  callCount: number;
  talkSeconds: number;
  lastCallAt: string | null;
  nextFollowupAt: string | null;
  latestRemark: string | null;
  called: boolean;
  dealValue: number | null;
  products: string[];
  origin: string | null;
  leadScore: number;
  dnd: boolean;
  callConsent: Consent;
  recordingConsent: Consent;
  lastOutcome: string | null;
  /** Also a WhatsApp contact; false means it lives only in Calling. */
  inAudience: boolean;
  createdAt: string;
}

export interface CallRow {
  id: string;
  contactId: string | null;
  name: string;
  phone: string | null;
  type: string;
  at: string;
  duration: number;
  connected: boolean;
  line: string | null;
  ads: boolean | null;
  employee: string | null;
  hasRecording: boolean;
  status: string | null;
  state: string | null;
  outcome: string | null;
  outcomeNote: string | null;
}

export const rmBase = (workspaceId: string) => `/workspaces/${workspaceId}/rmdialer`;

export const callingBase = (workspaceId: string) => `/workspaces/${workspaceId}/calling`;

export interface CallingSettings {
  provider: { key: string; label: string; connected: boolean; testedAt: string | null; lastError: string | null; fields: { key: string; label: string; hint: string; secret: boolean; required: boolean; options?: { value: string; label: string }[]; saved: boolean; value: string | null }[] };
  /** RMDialer rings the phones because the calling company has no keys here. */
  rmdialerCalls: boolean;
  voice: { record: boolean; announcementText: string; announcementAudioUrl: string; requireConsent: boolean; hours: { enabled: boolean; start: string; end: string } };
  myPhone: string | null;
  outcomes: { key: string; label: string }[];
  inAudience: number;
  publicUrlReady: boolean;
}

/** The calling company, rules and outcomes. */
export function useCallingSettings() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['calling-settings', workspace.id], queryFn: () => api.get<CallingSettings>(`${callingBase(workspace.id)}/settings`), staleTime: 30_000 });
}

/** Settings (statuses, employees, templates, health) used across the section. */
export function useRmSettings() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['rm-settings', workspace.id], queryFn: () => api.get<SettingsPayload>(`${rmBase(workspace.id)}/settings`), staleTime: 30_000 });
}

const COLOR: Record<string, string> = {
  gray: 'bg-slate-100 text-slate-700',
  blue: 'bg-blue-50 text-blue-700',
  indigo: 'bg-indigo-50 text-indigo-700',
  amber: 'bg-amber-50 text-amber-800',
  orange: 'bg-orange-50 text-orange-700',
  teal: 'bg-teal-50 text-teal-700',
  violet: 'bg-violet-50 text-violet-700',
  pink: 'bg-pink-50 text-pink-700',
  yellow: 'bg-yellow-50 text-yellow-800',
  green: 'bg-brand-50 text-brand-700',
  red: 'bg-red-50 text-red-700',
};
export const STATUS_COLORS = Object.keys(COLOR);

export function StatusPill({ status, statuses }: { status: string | null; statuses?: RmStatus[] }) {
  const color = statuses?.find((s) => s.name.toLowerCase() === (status ?? '').toLowerCase())?.color ?? 'gray';
  return <span className={cn('inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap', COLOR[color] ?? COLOR.gray)}>{status || 'No status'}</span>;
}

export function duration(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}

export function when(value: string | null | undefined): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(value));
}

export const CALL_TYPE_LABEL: Record<string, string> = { incoming: 'Incoming', outgoing: 'Outgoing', missed: 'Missed', rejected: 'Rejected', blocked: 'Blocked', unknown: 'Other' };
export const CALL_TYPE_TONE: Record<string, string> = { incoming: 'text-blue-700', outgoing: 'text-brand-700', missed: 'text-red-600', rejected: 'text-red-600', blocked: 'text-slate-500', unknown: 'text-slate-500' };

export const RANGES = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
] as const;

/** Right-hand panel (full screen on phones). */
export function Drawer({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="flex h-full w-full max-w-xl flex-col bg-surface shadow-xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-5 py-4">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-ink">{title}</h2>
          {actions}
          <button onClick={onClose} className="rounded-md p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}

export function Kpi({ label, value, prev, hint }: { label: string; value: ReactNode; prev?: number | null; hint?: string }) {
  const current = typeof value === 'number' ? value : null;
  const delta = current != null && prev != null ? current - prev : null;
  return (
    <div className="rounded-2xl border border-slate-200 bg-surface shadow-card px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-medium text-ink tabular-nums">{value}</p>
      {delta != null ? (
        <p className={cn('mt-0.5 text-xs tabular-nums', delta > 0 ? 'text-brand-700' : delta < 0 ? 'text-red-600' : 'text-slate-400')}>
          {delta > 0 ? '+' : ''}
          {delta} vs yesterday
        </p>
      ) : (
        hint && <p className="mt-0.5 text-xs text-slate-400">{hint}</p>
      )}
    </div>
  );
}

/** Simple horizontal bars, no chart library. */
export function Bars({ rows, format = (n: number) => String(n) }: { rows: { label: string; value: number; sub?: string }[]; format?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-400">No data yet.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-slate-600" title={r.label}>
            {r.label}
          </span>
          <span className="h-2 rounded-full bg-slate-100">
            <span className="block h-2 rounded-full bg-brand-600" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right text-slate-700 tabular-nums">
            {format(r.value)}
            {r.sub && <span className="ml-1 text-xs text-slate-400">{r.sub}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
