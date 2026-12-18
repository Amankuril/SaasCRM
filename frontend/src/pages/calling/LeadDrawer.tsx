import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Headphones, MessageSquare, Phone, PhoneCall, Send, StickyNote, Workflow } from 'lucide-react';
import { useState } from 'react';
import { Alert, Button, Input, Select, Spinner, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { Drawer, StatusPill, duration, rmBase, useRmSettings, when, type Lead } from './shared';
import { RecordingPlayer } from './RecordingPlayer';

interface Detail {
  lead: Lead;
  fields: Record<string, unknown> & { custom?: Record<string, unknown> };
  stats: { calls: number; talkSeconds: number; lastCallAt: string | null };
  upcomingAppointment: { id: string; service: string; startAt: string; status: string } | null;
  paidClients: { package: string | null; finalAmount: number | null; paidAmount: number | null; status: string | null; expiryDate: string | null }[];
  timeline: { kind: string; at: string; title: string; detail?: string | null; meta?: { callId?: string; recordingId?: string | null; hasRecording?: boolean } }[];
}

const ICON: Record<string, typeof Phone> = { call: Phone, remark: StickyNote, status: Workflow, followup: CalendarPlus, whatsapp: MessageSquare, appointment: CalendarPlus, transfer: Send, automation: Workflow };

/** Click to call: RMDialer rings the staff phone; nothing to dial by hand. */
export function useClickToCall() {
  const { workspace } = useWorkspace();
  return useMutation({ mutationFn: (p: { contactId?: string; number?: string }) => api.post<{ message?: string; devices?: number }>(`${rmBase(workspace.id)}/call`, p) });
}

export function LeadDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const settings = useRmSettings();
  const statuses = settings.data?.integration.statuses ?? [];
  const detail = useQuery({ queryKey: ['rm-lead', workspace.id, id], queryFn: () => api.get<Detail>(`${rmBase(workspace.id)}/leads/${id}`) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['rm-lead', workspace.id, id] });
    void qc.invalidateQueries({ queryKey: ['rm-leads', workspace.id] });
  };
  const call = useClickToCall();
  const setStatus = useMutation({ mutationFn: (status: string) => api.patch(`${rmBase(workspace.id)}/leads/${id}`, { status }), onSuccess: refresh });
  const [remark, setRemark] = useState('');
  const addRemark = useMutation({ mutationFn: () => api.post(`${rmBase(workspace.id)}/leads/${id}/remarks`, { text: remark }), onSuccess: () => (setRemark(''), refresh()) });
  const [due, setDue] = useState('');
  const addFollowup = useMutation({ mutationFn: () => api.post(`${rmBase(workspace.id)}/leads/${id}/followups`, { dueAt: new Date(due).toISOString(), note: remark }), onSuccess: () => (setDue(''), refresh()) });
  const [playing, setPlaying] = useState<string | null>(null);
  const edit = can('contacts:manage');

  const d = detail.data;
  return (
    <Drawer
      title={d?.lead.name ?? 'Lead'}
      onClose={onClose}
      actions={
        d && can('messages:send') ? (
          <Button variant="secondary" loading={call.isPending} onClick={() => call.mutate({ contactId: id })}>
            <PhoneCall className="size-4" /> Call
          </Button>
        ) : null
      }
    >
      {detail.isLoading && <Spinner />}
      {detail.error && <div className="p-5"><Alert>{errorMessage(detail.error)}</Alert></div>}
      {d && (
        <div className="space-y-5 p-5">
          {call.isSuccess && <Alert tone="success">{call.data?.message ?? 'Ringing your phone in RMDialer.'}</Alert>}
          {call.error && <Alert>{errorMessage(call.error)}</Alert>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="text-slate-700 tabular-nums">{formatPhone(d.lead.phone)}</span>
            {d.lead.source && <span className="text-slate-500">{[d.lead.source, d.lead.subSource].filter(Boolean).join(' · ')}</span>}
            {d.lead.assignedTo && <span className="text-slate-500">Assigned to {d.lead.assignedTo}</span>}
            <span className="text-slate-500">Score {d.lead.leadScore}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {edit ? (
              <Select className="w-56" aria-label="Lead status" value={d.lead.status ?? ''} onChange={(e) => setStatus.mutate(e.target.value)} disabled={setStatus.isPending}>
                {!d.lead.status && <option value="">No status</option>}
                {statuses.map((s) => (
                  <option key={s.name}>{s.name}</option>
                ))}
                {d.lead.status && !statuses.some((s) => s.name === d.lead.status) && <option>{d.lead.status}</option>}
              </Select>
            ) : (
              <StatusPill status={d.lead.status} statuses={statuses} />
            )}
          </div>
          {setStatus.error && <Alert>{errorMessage(setStatus.error)}</Alert>}

          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-500">Calls</dt><dd className="font-medium tabular-nums">{d.stats.calls}</dd></div>
            <div className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-500">Talk time</dt><dd className="font-medium tabular-nums">{duration(d.stats.talkSeconds)}</dd></div>
            <div className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-500">Next follow-up</dt><dd className="font-medium">{when(d.lead.nextFollowupAt)}</dd></div>
          </dl>
          {d.upcomingAppointment && (
            <Alert tone="info">
              Appointment: {d.upcomingAppointment.service} on {when(d.upcomingAppointment.startAt)} ({d.upcomingAppointment.status})
            </Alert>
          )}
          {d.paidClients.length > 0 && (
            <div className="rounded-lg border border-slate-200 p-3 text-sm">
              {d.paidClients.map((p, i) => (
                <p key={i}>
                  {p.package ?? 'Package'} · paid ₹{p.paidAmount ?? 0} of ₹{p.finalAmount ?? 0}
                  {p.expiryDate && ` · expires ${when(p.expiryDate)}`}
                </p>
              ))}
            </div>
          )}

          {edit && (
            <div className="space-y-2 rounded-lg border border-slate-200 p-3">
              <textarea className="block w-full rounded-lg border border-slate-300 p-2 text-sm" rows={2} placeholder="Write a remark (also sent to RMDialer)" value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={2000} />
              <div className="flex flex-wrap items-center gap-2">
                <Button disabled={!remark.trim()} loading={addRemark.isPending} onClick={() => addRemark.mutate()}>
                  Add remark
                </Button>
                <Input type="datetime-local" className="w-56" aria-label="Follow-up time" value={due} onChange={(e) => setDue(e.target.value)} />
                <Button variant="secondary" disabled={!due} loading={addFollowup.isPending} onClick={() => addFollowup.mutate()}>
                  Schedule follow-up
                </Button>
              </div>
              {(addRemark.error || addFollowup.error) && <Alert>{errorMessage(addRemark.error ?? addFollowup.error)}</Alert>}
            </div>
          )}

          {Object.keys(d.fields).some((k) => k !== 'custom' && d.fields[k]) && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {Object.entries(d.fields)
                .filter(([k, v]) => k !== 'custom' && v != null && v !== '')
                .map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-xs text-slate-500">{k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}</dt>
                    <dd className="break-words text-slate-800">{String(v)}</dd>
                  </div>
                ))}
              {Object.entries(d.fields.custom ?? {}).map(([k, v]) => (
                <div key={k}>
                  <dt className="text-xs text-slate-500">{k.replace(/_/g, ' ')}</dt>
                  <dd className="break-words text-slate-800">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd>
                </div>
              ))}
            </dl>
          )}

          <div>
            <h3 className="mb-2 text-sm font-medium text-ink">Timeline</h3>
            {d.timeline.length === 0 && <p className="text-sm text-slate-400">Nothing yet.</p>}
            <ol className="space-y-3">
              {d.timeline.map((t, i) => {
                const Icon = ICON[t.kind] ?? Workflow;
                const recId = t.meta?.recordingId ?? (t.meta?.hasRecording ? t.meta.callId : null);
                return (
                  <li key={i} className="flex gap-3 text-sm">
                    <Icon className="mt-0.5 size-4 shrink-0 text-slate-400" strokeWidth={1.5} />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-slate-800 first-letter:uppercase">{t.title}</p>
                      <p className="text-xs text-slate-500">
                        {when(t.at)}
                        {t.detail && ` · ${t.detail}`}
                      </p>
                      {recId && (
                        <button className="mt-1 inline-flex items-center gap-1 text-xs text-brand-700 hover:underline" onClick={() => setPlaying(playing === recId ? null : recId)}>
                          <Headphones className="size-3.5" /> {playing === recId ? 'Hide recording' : 'Play recording'}
                        </button>
                      )}
                      {playing === recId && recId && <RecordingPlayer id={recId} />}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}
    </Drawer>
  );
}
