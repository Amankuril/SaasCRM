import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PhoneCall, PhoneOff, X } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, Select, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { ApiError, api } from '../../lib/api';
import { formatPhone } from '../../lib/phone';
import { callingBase, duration, rmBase, useCallingSettings } from './shared';

type Target = { contactId?: string; number?: string };
interface LiveCall {
  id: string;
  contactId: string | null;
  name: string;
  phone: string | null;
  state: string;
  error: string | null;
  duration: number;
  hasRecording: boolean;
  outcome: string | null;
  outcomeNote: string | null;
}

export const CALL_STATE: Record<string, string> = {
  ringing: 'Ringing your phone',
  in_progress: 'Connecting the customer',
  completed: 'Call ended',
  busy: 'The customer was busy',
  no_answer: 'The customer did not answer',
  failed: 'The call failed',
  agent_no_answer: 'You did not pick up',
};
const LIVE = ['ringing', 'in_progress'];

const Ctx = createContext<{ follow: (callId: string) => void; askPhone: (then: Target) => void } | null>(null);

/** Holds the panel that follows a call, so it stays open while moving between Calling pages. */
export function CallPanelProvider({ children }: { children: ReactNode }) {
  const [callId, setCallId] = useState<string | null>(null);
  const [asking, setAsking] = useState<Target | null>(null);
  const value = useMemo(() => ({ follow: setCallId, askPhone: setAsking }), []);
  return (
    <Ctx.Provider value={value}>
      {children}
      {callId && <CallPanel key={callId} id={callId} onClose={() => setCallId(null)} />}
      {asking && <MyPhone target={asking} onClose={() => setAsking(null)} />}
    </Ctx.Provider>
  );
}

/** Click to call: your phone rings first, then the customer is connected. */
export function useClickToCall() {
  const { workspace } = useWorkspace();
  const panel = useContext(Ctx);
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (p: Target) => api.post<{ message?: string; callId?: string }>(`${rmBase(workspace.id)}/call`, p),
    onSuccess: (r) => {
      if (r.callId && panel) panel.follow(r.callId);
      else toast.success(r.message ?? 'Ringing your phone.');
      void qc.invalidateQueries({ queryKey: ['rm-calls', workspace.id] });
    },
    onError: (err, target) => {
      if (err instanceof ApiError && err.code === 'CALLER_PHONE_MISSING' && panel) panel.askPhone(target);
      else toast.error(err);
    },
  });
}

function MyPhone({ target, onClose }: { target: Target; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const call = useClickToCall();
  const [phone, setPhone] = useState('');
  const save = useMutation({
    mutationFn: () => api.put(`${callingBase(workspace.id)}/me`, { phone }),
    onSuccess: () => {
      onClose();
      call.mutate(target);
    },
  });
  return (
    <Modal title="Your phone number" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <p className="text-sm text-slate-600">We ring this phone first. When you pick up, the customer is connected.</p>
        <Field label="Mobile" htmlFor="my-phone" error={fieldError(save.error, 'phone')}>
          <Input id="my-phone" inputMode="tel" autoFocus required value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        {save.error && !fieldError(save.error, 'phone') && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save and call</Button>
        </div>
      </form>
    </Modal>
  );
}

function CallPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['calling-call', workspace.id, id],
    queryFn: () => api.get<{ call: LiveCall }>(`${callingBase(workspace.id)}/calls/${id}`),
    refetchInterval: (query) => (LIVE.includes(query.state.data?.call.state ?? 'ringing') ? 2500 : false),
  });
  const c = q.data?.call;
  const live = LIVE.includes(c?.state ?? 'ringing');
  const qc = useQueryClient();
  // The call is over: counts and logs behind the panel are out of date.
  useEffect(() => {
    if (!live) for (const key of ['rm-calls', 'rm-leads', 'rm-lead', 'rm-reports']) void qc.invalidateQueries({ queryKey: [key, workspace.id] });
  }, [live, qc, workspace.id]);
  return (
    <section aria-label="Current call" className="fixed inset-x-3 bottom-3 z-[60] max-h-[80dvh] overflow-y-auto rounded-2xl border border-slate-200 bg-surface p-4 shadow-xl sm:left-auto sm:w-96">
      <div className="flex items-start gap-3">
        <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-full', live ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-600')}>{live ? <PhoneCall className="size-5" /> : <PhoneOff className="size-5" />}</span>
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="truncate font-medium text-ink">{c?.name ?? 'Calling…'}</p>
          <p className="text-sm text-slate-500">
            {CALL_STATE[c?.state ?? 'ringing'] ?? c?.state}
            {c?.state === 'completed' && c.duration > 0 && ` · ${duration(c.duration)}`}
          </p>
          {c?.phone && c.phone !== c.name && <p className="text-xs text-slate-500 tabular-nums">{formatPhone(c.phone)}</p>}
        </div>
        <button onClick={onClose} className="rounded-md p-1 text-slate-500 hover:bg-slate-100" aria-label="Close call panel"><X className="size-4" /></button>
      </div>
      {q.error && <div className="mt-3"><Alert>{errorMessage(q.error)}</Alert></div>}
      {c?.error && <div className="mt-3"><Alert>{c.error}</Alert></div>}
      {c && c.state !== 'agent_no_answer' && c.state !== 'failed' && (
        <div className="mt-4 border-t border-slate-100 pt-4">
          <OutcomeForm call={c} onDone={onClose} />
        </div>
      )}
    </section>
  );
}

/** What happened on the call, a note and the next follow-up, saved in one go. */
export function OutcomeForm({ call, onDone }: { call: { id: string; contactId: string | null; outcome: string | null; outcomeNote: string | null }; onDone: () => void }) {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const outcomes = useCallingSettings().data?.outcomes ?? [];
  const [outcome, setOutcome] = useState(call.outcome ?? '');
  const [note, setNote] = useState(call.outcomeNote ?? '');
  const [due, setDue] = useState('');
  const save = useMutation({
    mutationFn: () => api.put<{ next?: string | null }>(`${callingBase(workspace.id)}/calls/${call.id}/outcome`, { outcome, note, followUpAt: due ? new Date(due).toISOString() : null }),
    onSuccess: (r) => {
      for (const key of ['rm-calls', 'rm-leads', 'rm-lead', 'rm-followups', 'rm-reports']) void qc.invalidateQueries({ queryKey: [key, workspace.id] });
      toast.success(['Outcome saved.', r.next].filter(Boolean).join(' '));
      onDone();
    },
  });
  if (!can('contacts:manage')) return <p className="text-sm text-slate-500">Your role can view calls but not change them.</p>;
  return (
    <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <Field label="How did it go?" htmlFor="call-outcome">
        <Select id="call-outcome" required value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="">Choose an outcome</option>
          {outcomes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </Select>
      </Field>
      <Field label="Note" htmlFor="call-note"><Input id="call-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} /></Field>
      {call.contactId && outcome !== 'do_not_call' && (
        <Field label="Follow up on (optional)" htmlFor="call-due"><Input id="call-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
      )}
      {save.error && <Alert>{errorMessage(save.error)}</Alert>}
      <Button type="submit" className="w-full" loading={save.isPending} disabled={!outcome}>Save outcome</Button>
    </form>
  );
}
