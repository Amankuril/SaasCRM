import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, Workflow } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { rmBase, useRmSettings, when } from './shared';

type Trigger = 'missed_call' | 'incoming_answered' | 'outgoing_ended' | 'no_answer' | 'status_changed' | 'new_lead' | 'followup_due' | 'appointment_booked' | 'appointment_completed' | 'appointment_no_show' | 'recall';
interface Rule {
  id: string;
  name: string;
  trigger: Trigger;
  conditions: { line: 'any' | 'clinic' | 'ads'; hours: 'any' | 'inside' | 'outside'; minDurationSeconds: number; firstCallOnly: boolean; statuses: string[]; sources: string[]; attempts: number; days: number };
  actions: { templateId: string | null; params: string[]; followupMinutes: number | null; followupNote: string; setStatus: string | null };
  cooldownMinutes: number;
  active: boolean;
  runs30d?: Record<string, number>;
}

export const TRIGGERS: { value: Trigger; label: string; hint: string }[] = [
  { value: 'missed_call', label: 'Missed call', hint: 'A patient called and nobody picked up.' },
  { value: 'incoming_answered', label: 'Incoming call answered', hint: 'Send details after a call (map, booking link).' },
  { value: 'outgoing_ended', label: 'Outgoing call ended', hint: 'After your team calls a lead.' },
  { value: 'no_answer', label: 'Lead did not answer', hint: 'After N unanswered call attempts.' },
  { value: 'status_changed', label: 'Lead status changed', hint: 'For example to Interested.' },
  { value: 'new_lead', label: 'New lead', hint: 'From ads, forms, WhatsApp or RMDialer.' },
  { value: 'followup_due', label: 'Follow-up due', hint: 'When a follow-up time arrives.' },
  { value: 'appointment_booked', label: 'Appointment booked', hint: 'Confirmation with date, time and doctor.' },
  { value: 'appointment_completed', label: 'Visit completed', hint: 'Thank you + Google review link.' },
  { value: 'appointment_no_show', label: 'No-show', hint: 'Offer a new time.' },
  { value: 'recall', label: 'Recall after N days', hint: 'Bring patients back for a check-up.' },
];

const VARS = ['{{name}}', '{{clinic}}', '{{doctor}}', '{{date}}', '{{time}}', '{{service}}', '{{booking_link}}', '{{map_link}}', '{{review_link}}', '{{phone}}'];

const empty: Omit<Rule, 'id'> = {
  name: '',
  trigger: 'missed_call',
  conditions: { line: 'any', hours: 'any', minDurationSeconds: 0, firstCallOnly: false, statuses: [], sources: [], attempts: 3, days: 180 },
  actions: { templateId: null, params: [], followupMinutes: null, followupNote: '', setStatus: null },
  cooldownMinutes: 720,
  active: true,
};

export function AutomationsPage() {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['rm-rules', workspace.id], queryFn: () => api.get<{ items: Rule[] }>(`${rmBase(workspace.id)}/rules`) });
  const runs = useQuery({ queryKey: ['rm-runs', workspace.id], queryFn: () => api.get<{ items: { id: string; rule: string; name: string; result: string; detail: string | null; at: string }[] }>(`${rmBase(workspace.id)}/runs`) });
  const [editing, setEditing] = useState<Partial<Rule> | null>(null);
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['rm-rules', workspace.id] });
  const toggle = useMutation({ meta: { done: 'Saved' }, mutationFn: (r: Rule) => api.put(`${rmBase(workspace.id)}/rules/${r.id}`, { ...r, active: !r.active }), onSuccess: invalidate });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: (id: string) => api.delete(`${rmBase(workspace.id)}/rules/${id}`), onSuccess: invalidate });
  const manage = can('calling:manage');
  return (
    <>
      <PageHeader
        title="Call automations"
        description="WhatsApp messages, follow-ups and status changes that run on their own after calls and visits."
        actions={manage && <Button onClick={() => setEditing({ ...empty })}><Plus className="size-4" /> New automation</Button>}
      />
      {(toggle.error || remove.error) && <div className="mb-3"><Alert>{errorMessage(toggle.error ?? remove.error)}</Alert></div>}
      {rules.isLoading ? (
        <Spinner />
      ) : rules.error ? (
        <LoadError error={rules.error} onRetry={() => void rules.refetch()} />
      ) : !rules.data?.items.length ? (
        <Card>
          <EmptyState icon={<Workflow className="size-5" />} title="No automations yet">
            <p>Start with "Missed call → WhatsApp with the booking link". It is the one clinics get the most out of.</p>
            {manage && <Button onClick={() => setEditing({ ...empty, name: 'Missed call → WhatsApp', actions: { ...empty.actions, params: ['{{name}}', '{{clinic}}', '{{booking_link}}'], followupMinutes: 15, followupNote: 'Call back the missed call' } })}>Create it</Button>}
          </EmptyState>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {rules.data.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                {manage && <Toggle checked={r.active} onChange={() => toggle.mutate(r)} label={`Turn ${r.name} ${r.active ? 'off' : 'on'}`} />}
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink">{r.name}</p>
                  <p className="text-xs text-slate-500">
                    When: {TRIGGERS.find((t) => t.value === r.trigger)?.label}
                    {r.conditions.line !== 'any' && ` · ${r.conditions.line} line`}
                    {r.conditions.hours !== 'any' && ` · ${r.conditions.hours} hours`}
                    {' · '}
                    {[r.actions.templateId && 'WhatsApp', r.actions.followupMinutes != null && 'follow-up', r.actions.setStatus && `status → ${r.actions.setStatus}`].filter(Boolean).join(', ') || 'no action'}
                  </p>
                </div>
                <span className="text-xs text-slate-500">
                  30 days: {r.runs30d?.sent ?? 0} sent{r.runs30d?.done ? ` · ${r.runs30d.done} done` : ''}{r.runs30d?.skipped ? ` · ${r.runs30d.skipped} skipped` : ''}{r.runs30d?.failed ? ` · ${r.runs30d.failed} failed` : ''}
                </span>
                {manage && (
                  <>
                    <Button variant="ghost" onClick={() => setEditing(r)} aria-label="Edit"><Pencil className="size-4" /></Button>
                    <Button variant="ghost" onClick={() => confirm(`Delete "${r.name}"?`) && remove.mutate(r.id)} aria-label="Delete"><Trash2 className="size-4" /></Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <h2 className="mt-8 mb-3 text-lg font-medium text-ink">Recent runs</h2>
      <Card>
        <ul className="divide-y divide-slate-100 text-sm">
          {(runs.data?.items ?? []).slice(0, 50).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
              <Badge tone={r.result === 'sent' || r.result === 'done' ? 'green' : r.result === 'failed' ? 'red' : 'gray'}>{r.result}</Badge>
              <span className="min-w-0 flex-1 truncate">{r.rule} · {r.name}</span>
              <span className="text-xs text-slate-500">{r.detail}</span>
              <span className="w-32 text-right text-xs text-slate-500">{when(r.at)}</span>
            </li>
          ))}
          {!runs.data?.items.length && <li className="px-4 py-6 text-center text-slate-400">Nothing has run yet.</li>}
        </ul>
      </Card>
      {editing && <RuleEditor rule={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), invalidate())} />}
    </>
  );
}

function RuleEditor({ rule, onClose, onSaved }: { rule: Partial<Rule>; onClose: () => void; onSaved: () => void }) {
  const { workspace } = useWorkspace();
  const s = useRmSettings().data;
  const [r, setR] = useState<Omit<Rule, 'id'> & { id?: string }>({ ...empty, ...rule, conditions: { ...empty.conditions, ...rule.conditions }, actions: { ...empty.actions, ...rule.actions } } as Rule);
  const save = useMutation({ meta: { done: 'Saved' }, mutationFn: () => (r.id ? api.put(`${rmBase(workspace.id)}/rules/${r.id}`, strip(r)) : api.post(`${rmBase(workspace.id)}/rules`, strip(r))), onSuccess: onSaved });
  const c = r.conditions;
  const a = r.actions;
  const setC = (p: Partial<Rule['conditions']>) => setR({ ...r, conditions: { ...c, ...p } });
  const setA = (p: Partial<Rule['actions']>) => setR({ ...r, actions: { ...a, ...p } });
  const callTrigger = ['missed_call', 'incoming_answered', 'outgoing_ended', 'no_answer'].includes(r.trigger);
  return (
    <Modal title={r.id ? 'Edit automation' : 'New automation'} onClose={onClose} wide>
      <form className="space-y-5" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" htmlFor="r-name" error={fieldError(save.error, 'name')}><Input id="r-name" value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} required /></Field>
        <Field label="When" htmlFor="r-trigger" hint={TRIGGERS.find((t) => t.value === r.trigger)?.hint}>
          <Select id="r-trigger" value={r.trigger} onChange={(e) => setR({ ...r, trigger: e.target.value as Trigger })}>
            {TRIGGERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
        </Field>
        <fieldset className="grid gap-4 rounded-lg border border-slate-200 p-4 sm:grid-cols-2">
          <legend className="px-1 text-sm font-medium">Only if</legend>
          {callTrigger && (
            <Field label="Line" htmlFor="r-line">
              <Select id="r-line" value={c.line} onChange={(e) => setC({ line: e.target.value as Rule['conditions']['line'] })}>
                <option value="any">Any line</option>
                <option value="clinic">{s?.integration.lineLabels.sim0 ?? 'Clinic number'} only</option>
                <option value="ads">{s?.integration.lineLabels.sim1 ?? 'Ads number'} only</option>
              </Select>
            </Field>
          )}
          <Field label="Time" htmlFor="r-hours">
            <Select id="r-hours" value={c.hours} onChange={(e) => setC({ hours: e.target.value as Rule['conditions']['hours'] })}>
              <option value="any">Any time</option>
              <option value="inside">Inside working hours</option>
              <option value="outside">Outside working hours</option>
            </Select>
          </Field>
          {(r.trigger === 'incoming_answered' || r.trigger === 'outgoing_ended') && (
            <Field label="Call longer than (seconds)" htmlFor="r-min"><Input id="r-min" type="number" min={0} value={c.minDurationSeconds} onChange={(e) => setC({ minDurationSeconds: Number(e.target.value) })} /></Field>
          )}
          {r.trigger === 'no_answer' && <Field label="After this many unanswered calls" htmlFor="r-att"><Input id="r-att" type="number" min={1} max={20} value={c.attempts} onChange={(e) => setC({ attempts: Number(e.target.value) })} /></Field>}
          {r.trigger === 'recall' && <Field label="Days after the last visit" htmlFor="r-days"><Input id="r-days" type="number" min={1} value={c.days} onChange={(e) => setC({ days: Number(e.target.value) })} /></Field>}
          {r.trigger === 'incoming_answered' && (
            <label className="flex items-center gap-2 text-sm sm:col-span-2"><Toggle checked={c.firstCallOnly} onChange={(v) => setC({ firstCallOnly: v })} label="First call only" /> Only the first call from this number</label>
          )}
          <Field label="Lead status is (optional)" htmlFor="r-st" hint={r.trigger === 'status_changed' ? 'The new status.' : 'Leave empty for any status.'}>
            <Select id="r-st" value={c.statuses[0] ?? ''} onChange={(e) => setC({ statuses: e.target.value ? [e.target.value] : [] })}>
              <option value="">Any status</option>
              {s?.integration.statuses.map((x) => <option key={x.name}>{x.name}</option>)}
            </Select>
          </Field>
        </fieldset>
        <fieldset className="space-y-4 rounded-lg border border-slate-200 p-4">
          <legend className="px-1 text-sm font-medium">Then</legend>
          <Field label="Send WhatsApp template" htmlFor="r-tpl" hint="Only approved templates. Outside 24 hours of the patient's last message, WhatsApp allows templates only.">
            <Select id="r-tpl" value={a.templateId ?? ''} onChange={(e) => setA({ templateId: e.target.value || null })}>
              <option value="">Don't send a message</option>
              {s?.templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
            </Select>
          </Field>
          {a.templateId && (
            <div className="space-y-2">
              <p className="text-sm text-slate-600">Template values ({'{{1}}'}, {'{{2}}'}…). You can use: <span className="text-xs text-slate-500">{VARS.join(' ')}</span></p>
              {[0, 1, 2, 3, 4].map((i) => (
                <Input key={i} aria-label={`Value ${i + 1}`} placeholder={`{{${i + 1}}}`} value={a.params[i] ?? ''} onChange={(e) => {
                  const params = [...a.params];
                  params[i] = e.target.value;
                  while (params.length && !params[params.length - 1]) params.pop();
                  setA({ params });
                }} />
              ))}
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Create follow-up after (minutes)" htmlFor="r-fu" hint="Empty = no follow-up.">
              <Input id="r-fu" type="number" min={0} value={a.followupMinutes ?? ''} onChange={(e) => setA({ followupMinutes: e.target.value === '' ? null : Number(e.target.value) })} />
            </Field>
            <Field label="Follow-up note" htmlFor="r-fn"><Input id="r-fn" value={a.followupNote} onChange={(e) => setA({ followupNote: e.target.value })} /></Field>
            <Field label="Set lead status" htmlFor="r-ss">
              <Select id="r-ss" value={a.setStatus ?? ''} onChange={(e) => setA({ setStatus: e.target.value || null })}>
                <option value="">Don't change</option>
                {s?.integration.statuses.map((x) => <option key={x.name}>{x.name}</option>)}
              </Select>
            </Field>
            <Field label="Wait before running again for the same number (minutes)" htmlFor="r-cd" hint="Stops repeat messages when someone calls many times.">
              <Input id="r-cd" type="number" min={0} value={r.cooldownMinutes} onChange={(e) => setR({ ...r, cooldownMinutes: Number(e.target.value) })} />
            </Field>
          </div>
        </fieldset>
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function strip(r: Omit<Rule, 'id'> & { id?: string }) {
  const { id: _id, runs30d: _runs, ...rest } = r as Rule;
  void _id;
  void _runs;
  return { name: rest.name, trigger: rest.trigger, conditions: rest.conditions, actions: rest.actions, cooldownMinutes: rest.cooldownMinutes, active: rest.active };
}
