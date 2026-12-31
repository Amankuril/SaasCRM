import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';

export type CallKind = 'new_lead' | 'appointment' | 'fee_due' | 're_engage';
export const KIND_LABEL: Record<CallKind, string> = { new_lead: 'New lead', appointment: 'Appointment reminder', fee_due: 'Fee due', re_engage: 'Old enquiry' };
export const KINDS = Object.keys(KIND_LABEL) as CallKind[];
export type CallStatus = 'queued' | 'placing' | 'calling' | 'done' | 'failed' | 'skipped' | 'stopped';

export interface Hours {
  start: string;
  end: string;
  days: number[];
}
export interface Triggers {
  newLead: { enabled: boolean; delayMinutes: number; formConsent: boolean };
  appointment: { enabled: boolean; hoursBefore: number };
  feeDue: { enabled: boolean; daysAfter: number };
}
export interface CallRules {
  language: 'hinglish' | 'hindi' | 'english';
  recorded: boolean;
  notes: Record<CallKind, string>;
  minuteRate: number;
  usdRate: number;
  retries: number;
  retryMinutes: number;
  followUpTask: boolean;
  whatsappSummary: boolean;
  triggers: Triggers;
}
/** Amounts are in the currency's smallest unit (paise). */
export interface AiCallSettings {
  included: boolean;
  planName: string;
  enabled: boolean;
  /** What is still missing before calls can be turned on. */
  problem: string | null;
  pausedReason: string | null;
  lastError: string | null;
  openNow: boolean;
  currency: string;
  timezone: string;
  spent: number;
  held: number;
  callsToday: number;
  monthlyCap: number;
  dailyLimit: number;
  hours: Hours;
  /** Owners and admins only, from here on. */
  account?: { connected: boolean; last4: string | null; agentId: string; agentName: string | null; scriptAt: string | null; testedAt: string | null; serviceNumber: string; promoNumber: string; maxSeconds: number | null };
  checklist?: { key: string; text: string; done: { by: string; at: string } | null }[];
  rules?: CallRules;
  script?: { opening: string; prompt: string; tasks: { kind: CallKind; label: string; text: string }[] };
  tools?: { hasKey: boolean; booking: boolean };
  publicUrlReady?: boolean;
  bulkSize?: number;
}

export interface AiCallRow {
  id: string;
  contactId: string;
  name: string;
  phone: string;
  kind: CallKind;
  kindLabel: string;
  status: CallStatus;
  outcome: string | null;
  reason: string | null;
  tries: number;
  seconds: number;
  cost: number;
  nextAt: string | null;
  at: string;
  hasRecording: boolean;
  taskId: string | null;
  whatsapp: string | null;
}
export interface AiCallDetail extends AiCallRow {
  attempts: { at: string; result: string | null; seconds: number; cost: number }[];
  note: string;
  transcript?: string;
  summary?: string;
  recording?: string | null;
}
export interface RunRow {
  id: string;
  name: string;
  kind: CallKind;
  status: 'running' | 'stopped' | 'finished';
  by: string | null;
  startedAt: string | null;
  total: number;
  waiting: number;
  done: number;
  notCalled: number;
  cost: number;
}
export interface RunPreview {
  total: number;
  callable: number;
  skipped: { reason: string; count: number }[];
  estimate: { likely: number; most: number };
  left: number;
  days: number;
  problem: string | null;
}

type Tone = 'gray' | 'green' | 'amber' | 'red' | 'blue';
const OUTCOME: Record<string, [string, Tone]> = {
  booked: ['Booked', 'green'],
  interested: ['Interested', 'green'],
  callback: ['Wants a call back', 'blue'],
  wants_person: ['Wants a person', 'amber'],
  emergency: ['Possible emergency', 'red'],
  not_interested: ['Not interested', 'gray'],
  do_not_call: ['Do not call again', 'gray'],
  talked: ['Talked', 'blue'],
  voicemail: ['Voicemail', 'gray'],
  no_answer: ['No answer', 'gray'],
};
const STATUS: Record<CallStatus, [string, Tone]> = { queued: ['Waiting', 'amber'], placing: ['Starting', 'blue'], calling: ['In progress', 'blue'], done: ['Finished', 'green'], failed: ['Failed', 'red'], skipped: ['Not called', 'gray'], stopped: ['Stopped', 'gray'] };
export const badgeOf = (c: Pick<AiCallRow, 'status' | 'outcome'>): [string, Tone] => (c.status === 'done' && c.outcome && OUTCOME[c.outcome]) || STATUS[c.status];

export const callLength = (s: number): string => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `${s} s`);

export function useAiCalls() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['ai-calls', workspace.id, 'settings'], queryFn: () => api.get<AiCallSettings>(`/workspaces/${workspace.id}/ai-calls/settings`) });
}
/** Puts new settings on the screen without another request. */
export function useSetAiCalls() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  return (s: AiCallSettings) => {
    queryClient.setQueryData(['ai-calls', workspace.id, 'settings'], s);
  };
}
