import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Headphones } from 'lucide-react';
import { useState } from 'react';
import { Card, EmptyState, Input, LoadError, PageHeader, Select, Spinner } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { LeadDrawer } from './LeadDrawer';
import { RecordingPlayer } from './RecordingPlayer';
import { RANGES, duration, rmBase, useRmSettings, when } from './shared';

interface Rec { id: string; contactId: string | null; name: string; phone: string; duration: number; recordedAt: string; employee: string | null; fileName: string | null }

export function RecordingsPage() {
  const { workspace } = useWorkspace();
  const [range, setRange] = useState('30d');
  const [employee, setEmployee] = useState('');
  const [minDuration, setMin] = useState('');
  const [q, setQ] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const employees = useRmSettings().data?.employees ?? [];
  const params = new URLSearchParams({ range, ...(employee ? { employee } : {}), ...(minDuration ? { minDuration } : {}), ...(q ? { q } : {}) });
  const list = useQuery({ queryKey: ['rm-recs', workspace.id, params.toString()], queryFn: () => api.get<{ items: Rec[]; total: number }>(`${rmBase(workspace.id)}/recordings?${params}`), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader title="Recordings" description="Listen to calls for training and quality checks. Every play is written to the audit log." />
      <div className="mb-3 flex flex-wrap gap-2">
        <Input className="w-full sm:w-48" placeholder="Number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search by number" />
        <Select className="w-36" value={range} onChange={(e) => setRange(e.target.value)} aria-label="Date">
          {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </Select>
        <Select className="w-40" value={employee} onChange={(e) => setEmployee(e.target.value)} aria-label="Employee">
          <option value="">All employees</option>
          {employees.map((e) => <option key={e.rmUserId} value={e.rmUserId}>{e.name}</option>)}
        </Select>
        <Select className="w-40" value={minDuration} onChange={(e) => setMin(e.target.value)} aria-label="Duration">
          <option value="">Any length</option>
          <option value="60">Over 1 minute</option>
          <option value="180">Over 3 minutes</option>
        </Select>
      </div>
      {list.isLoading ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data?.items.length ? (
        <Card><EmptyState icon={<Headphones className="size-5" />} title="No recordings">Recordings appear once call recording is on in the RMDialer app and the "Call recording uploaded" webhook is set.</EmptyState></Card>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {list.data.items.map((r) => (
              <li key={r.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <button className="rounded-full bg-brand-50 p-2 text-brand-700 hover:bg-brand-100" onClick={() => setPlaying(playing === r.id ? null : r.id)} aria-label="Play">
                    <Headphones className="size-4" />
                  </button>
                  <button className="min-w-0 flex-1 text-left" onClick={() => r.contactId && setOpen(r.contactId)}>
                    <span className="block truncate font-medium text-ink">{r.name}</span>
                    <span className="text-xs text-slate-500">{formatPhone(r.phone)} · {r.employee ?? 'Unknown'}</span>
                  </button>
                  <span className="tabular-nums text-slate-600">{duration(r.duration)}</span>
                  <span className="w-32 text-right text-xs text-slate-500">{when(r.recordedAt)}</span>
                </div>
                {playing === r.id && <RecordingPlayer id={r.id} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {open && <LeadDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
