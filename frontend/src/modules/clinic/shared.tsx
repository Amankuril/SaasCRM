import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { Badge, Button, Input, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';

export interface PatientRef {
  id: string;
  name: string;
  number: number;
}
export interface Patient extends PatientRef {
  relation: string;
  gender: '' | 'female' | 'male' | 'other';
  birthDate: string | null;
  phone: string;
  contactId: string;
  address: string;
  consent: { given: boolean; at: string; by: string | null; note: string } | null;
  archived: boolean;
  createdAt: string;
  lastVisit?: string | null;
  /** Only sent to the owner and to the patient's own doctor. */
  allergies?: string;
  clinicalNotes?: string;
}
export interface Setup {
  doctors: { id: string; name: string; specialty: string }[];
  services: { id: string; name: string; durationMinutes: number; doctorIds: string[]; price?: number | null }[];
}
export interface SoldPackage {
  id: string;
  patientId: string;
  name: string;
  total: number;
  used: number;
  left: number;
  status: 'active' | 'cancelled';
  uses: { id: string; at: string; by: string | null; visitId: string | null }[];
  createdAt: string;
}
export interface PackagePlan {
  id: string;
  name: string;
  sessions: number;
  price: number;
  active: boolean;
}
export type SendResult = { sent: true } | { sent: false; reason: string };

/** Paths, what this person may do, and a refresh after a change. The server checks the same rules. */
export function useClinic() {
  const { workspace, membership, subscription, can } = useWorkspace();
  const client = useQueryClient();
  const writes = subscription.access && workspace.status !== 'suspended';
  return {
    workspace,
    base: `/workspaces/${workspace.id}/practice`,
    home: `/w/${workspace.id}`,
    tz: workspace.timezone,
    currency: workspace.currency,
    key: (...parts: unknown[]) => ['clinic-panel', workspace.id, ...parts],
    doctor: membership.role === 'doctor',
    front: can('patients:manage'),
    clinical: can('clinical:view'),
    writes,
    manage: writes && can('patients:manage'),
    write: writes && can('clinical:edit'),
    refresh: () => {
      for (const k of ['clinic-panel', 'fees', 'appointments', 'booking-slots', 'audience', 'contacts']) void client.invalidateQueries({ queryKey: [k, workspace.id] });
    },
  };
}

export function useSetup() {
  const { base, key } = useClinic();
  return useQuery({ queryKey: key('setup'), queryFn: () => api.get<Setup>(`${base}/setup`), staleTime: 60_000 });
}

export function ageOf(birthDate: string | null): string {
  if (!birthDate) return '';
  const [y = 0, m = 0, d = 0] = birthDate.split('-').map(Number);
  const now = new Date();
  const months = (now.getFullYear() - y) * 12 + now.getMonth() + 1 - m - (now.getDate() < d ? 1 : 0);
  return months < 0 ? '' : months < 24 ? tr('{count} months', { count: months }) : tr('{count} years', { count: Math.floor(months / 12) });
}
const GENDER = { '': '', female: 'Female', male: 'Male', other: 'Other' } as const;
export const aboutPatient = (p: Patient) => [ageOf(p.birthDate), p.gender && tr(GENDER[p.gender]), p.relation].filter(Boolean).join(' · ');

const STATUS: Record<string, { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  requested: { label: 'Wants this time', tone: 'amber' },
  booked: { label: 'Booked', tone: 'blue' },
  scheduled: { label: 'Booked', tone: 'blue' },
  confirmed: { label: 'Confirmed', tone: 'blue' },
  arrived: { label: 'Arrived, no token', tone: 'amber' },
  waiting: { label: 'Waiting', tone: 'amber' },
  with_doctor: { label: 'With doctor', tone: 'green' },
  done: { label: 'Done', tone: 'gray' },
  no_show: { label: 'Did not come', tone: 'red' },
  left: { label: 'Left', tone: 'red' },
};
export function VisitBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: 'gray' as const };
  return <Badge tone={s.tone}>{tr(s.label)}</Badge>;
}

/** The first message of any field, for forms whose problem has no field of its own. */
export function firstError(err: unknown): string {
  const details = err instanceof ApiError ? Object.values(err.details ?? {})[0]?.[0] : undefined;
  return details ?? errorMessage(err);
}

export const textarea = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none disabled:bg-slate-100';
/** One key per form, so a double click counts once. */
export const newKey = () => crypto.randomUUID();

export function DoctorNotLinked() {
  return <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{tr('Your login is not linked to a doctor yet, so there are no patients to show. Ask the owner to link it under Booking setup → Staff.')}</p>;
}

/** Finds a patient by name, phone or number. */
export function PatientPicker({ onPick, onNew, autoFocus }: { onPick: (p: Patient) => void; onNew?: () => void; autoFocus?: boolean }) {
  const { base, key } = useClinic();
  const [q, setQ] = useState('');
  const found = useQuery({ queryKey: key('patients', 'pick', q), queryFn: () => api.get<{ patients: Patient[] }>(`${base}/patients?${new URLSearchParams({ q })}`) });
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
        <Input className="w-full pl-9" autoFocus={autoFocus} aria-label={tr('Find a patient')} placeholder={tr('Name, phone or patient number')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {found.isPending ? (
        <Spinner />
      ) : found.error ? (
        <p className="text-sm text-red-600">{errorMessage(found.error)}</p>
      ) : (
        <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
          {found.data.patients.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-slate-50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                  <span className="block truncate text-xs text-slate-500">{[tr('No. {number}', { number: p.number }), formatPhone(p.phone), aboutPatient(p)].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
            </li>
          ))}
          {!found.data.patients.length && <li className="px-3 py-6 text-center text-sm text-slate-500">{q ? tr('No patient matches.') : tr('No patients yet.')}</li>}
        </ul>
      )}
      {onNew && (
        <Button type="button" variant="secondary" onClick={onNew}>
          {tr('Add a new patient')}
        </Button>
      )}
    </div>
  );
}
