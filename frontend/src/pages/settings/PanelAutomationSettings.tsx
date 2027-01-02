import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Field, Input, LoadError, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import type { StepKey } from '../../modules/fees/collections';
import { t as tr } from '../../lib/i18n';
import { feeMoney } from '../../modules/fees/shared';
import { when } from '../calling/shared';
import { Section } from './shared';

interface Quiet {
  start: string;
  end: string;
}
interface Step {
  key: StepKey;
  kind: string;
  enabled: boolean;
  days: number;
}
interface CollectionSettings {
  reminders: { enabled: boolean; steps: Step[]; extra: Step[] };
  approvals: { enabled: boolean };
  receiptFile: { enabled: boolean };
  quiet: Quiet;
  autopay: { enabled: boolean; razorpay: boolean; maxAmount: number; pinFree: number };
  onlinePayment: boolean;
}
interface Automations {
  leads: { assign: { enabled: boolean; memberIds: string[] }; welcome: { enabled: boolean }; callTask: { enabled: boolean; minutes: number }; followUp: { enabled: boolean; hours: number; max: number; /** Empty: by hours. Otherwise the days after the first message. */ days: number[]; thenCall: boolean } };
  calls: { enabled: boolean };
  /** Only for institutes. */
  students: { present: { enabled: boolean }; absence: { enabled: boolean; days: number }; low: { enabled: boolean; below: number }; report: { enabled: boolean }; birthday: { enabled: boolean }; homework: { enabled: boolean }; exam: { enabled: boolean }; event: { enabled: boolean }; library: { enabled: boolean } } | null;
  offer: { enabled: boolean; stage: string };
  review: { enabled: boolean; days: number };
  noShow: { enabled: boolean };
  stages: { key: string; name: string }[];
  bookingOn: boolean;
  reviewLink: boolean;
  summary: { enabled: boolean; hour: number; phone: string };
  quiet: Quiet;
  members: { id: string; name: string; role: string }[];
  elsewhere: { appointmentReminders: boolean; missedCall: boolean; newLeadMessage: boolean; noShowMessage: boolean; callingSummary: boolean };
}
interface LogLine {
  id: string;
  kind: 'assign' | 'welcome' | 'call_task' | 'follow_up' | 'no_show' | 'summary' | 'offer' | 'review' | 'call_result' | 'absence' | 'low_attendance' | 'monthly_report' | 'birthday' | 'homework' | 'exam' | 'event' | 'library';
  status: 'waiting' | 'running' | 'done' | 'skipped' | 'failed';
  detail: string;
  contact: { id: string; name: string } | null;
  at: string;
}

const STEP_TEXT: Record<StepKey, [label: string, what: string]> = {
  early: ['Early reminder', 'WhatsApp message with the payment link'],
  late: ['Second late reminder', 'WhatsApp message with the payment link'],
  before: ['Before the due date', 'WhatsApp message with the payment link'],
  due: ['On the due date', 'WhatsApp message with the payment link'],
  after: ['After the due date', 'WhatsApp message with the payment link'],
  call: ['Call task', 'A follow-up for your team to call'],
  owner: ['Owner alert', 'An email to the owner with the late bills'],
};
const KIND_TEXT: Record<LogLine['kind'], string> = { assign: 'Assignment', welcome: 'Welcome message', call_task: 'Call task', follow_up: 'Follow-up message', no_show: 'Missed appointment message', summary: 'Daily summary', offer: 'Booking offer', review: 'Google review request', call_result: 'After a call', absence: 'Absent many days', low_attendance: 'Low attendance', monthly_report: 'Monthly report', birthday: 'Birthday wish', homework: 'Homework reminder', exam: 'Exam reminder', event: 'Event reminder', library: 'Library reminder' };

/** Everything that runs by itself in the Education and Clinic panels. All of it is off at first. */
export function PanelAutomationSettings() {
  const { workspace, subscription } = useWorkspace();
  const fees = useQuery({ queryKey: ['collection-settings', workspace.id], queryFn: () => api.get<CollectionSettings>(`/workspaces/${workspace.id}/fees/collections/settings`) });
  const auto = useQuery({ queryKey: ['panel-automations', workspace.id], queryFn: () => api.get<Automations>(`/workspaces/${workspace.id}/panel/automations`) });
  const editable = workspace.status !== 'suspended' && subscription.access;
  const failed = fees.error ? fees : auto.error ? auto : null;
  if (failed) return <LoadError error={failed.error} what={tr('the automations')} onRetry={() => void failed.refetch()} />;
  if (!fees.data || !auto.data) return <Spinner />;
  return (
    <>
      <CollectionForm initial={fees.data} editable={editable && subscription.features.fees} />
      <AutomationForm initial={auto.data} editable={editable} />
      <Log />
    </>
  );
}

function Row({ label, text, checked, onChange, disabled, children }: { label: string; text: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled: boolean; children?: ReactNode }) {
  return (
    <div className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">{label}</p>
          <p className="mt-0.5 text-sm text-slate-500">{text}</p>
        </div>
        <Toggle label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </div>
      {children}
    </div>
  );
}

function QuietFields({ id, value, onChange, disabled }: { id: string; value: Quiet; onChange: (q: Quiet) => void; disabled: boolean }) {
  return (
    <div className="grid max-w-md grid-cols-1 gap-4 sm:grid-cols-2">
      <Field label={tr('Nothing goes out from')} htmlFor={`${id}-start`}><Input id={`${id}-start`} type="time" required disabled={disabled} value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} /></Field>
      <Field label={tr('Until')} htmlFor={`${id}-end`}><Input id={`${id}-end`} type="time" required disabled={disabled} value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} /></Field>
    </div>
  );
}

const plain = ({ key, enabled, days }: Step) => ({ key, enabled, days });

function CollectionForm({ initial, editable }: { initial: CollectionSettings; editable: boolean }) {
  const { workspace, subscription } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState(initial);
  const education = workspace.panel === 'education';
  const save = useMutation({
    mutationFn: () => api.patch<CollectionSettings>(`/workspaces/${workspace.id}/fees/collections/settings`, { reminders: { enabled: f.reminders.enabled, steps: f.reminders.steps.map(plain), extra: f.reminders.extra.map(plain) }, quiet: f.quiet, autopay: { enabled: f.autopay.enabled }, approvals: f.approvals, receiptFile: f.receiptFile }),
    onSuccess: (d) => {
      qc.setQueryData(['collection-settings', workspace.id], d);
      void qc.invalidateQueries({ queryKey: ['fees', workspace.id] });
      setF(d);
      toast.success(tr('Saved.'));
    },
  });
  const setStep = (key: StepKey, patch: { enabled?: boolean; days?: number }) => {
    const change = (list: Step[]) => list.map((s) => (s.key === key ? { ...s, ...patch } : s));
    setF({ ...f, reminders: { ...f.reminders, steps: change(f.reminders.steps), extra: change(f.reminders.extra) } });
  };
  const early = (key: StepKey) => key === 'before' || key === 'early';
  // In the order they go out.
  const steps = [...f.reminders.extra.filter((s) => s.key === 'early'), ...f.reminders.steps.slice(0, 3), ...f.reminders.extra.filter((s) => s.key === 'late'), ...f.reminders.steps.slice(3)];
  const m = (n: number) => feeMoney(n, 'INR');
  const stepError = fieldError(save.error, 'steps') ?? fieldError(save.error, 'reminders');
  return (
    <form onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <Section title={workspace.panel === 'education' ? tr('Collecting fees') : tr('Collecting payments')} description={tr('Off until you switch it on. Paid, cancelled and paused bills get no reminder.')}>
        <div className="divide-y divide-slate-100">
          <Row label={education ? tr('Automatic fee reminders') : tr('Automatic bill reminders')} text={tr('Starts with bills whose turn comes from today. Old bills are not messaged at once.')} checked={f.reminders.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, reminders: { ...f.reminders, enabled } })}>
            {f.reminders.enabled && (
              <>
                <ul className="space-y-3 rounded-xl border border-slate-200 p-3">
                  {steps.map((s) => {
                    const [label, text] = STEP_TEXT[s.key].map((x) => tr(x)) as [string, string];
                    return (
                      <li key={s.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="block text-sm text-ink">{label}</span>
                          <span className="block text-xs text-slate-500">{text}</span>
                        </span>
                        {s.key !== 'due' && (
                          <label className="flex items-center gap-2 text-sm text-slate-500">
                            <Input type="number" className="w-18" aria-label={tr('{label}: days', { label })} required min={1} max={early(s.key) ? 30 : 90} disabled={!editable || !s.enabled} value={Math.abs(s.days) || ''} onChange={(e) => setStep(s.key, { days: Number(e.target.value) * (early(s.key) ? -1 : 1) })} />
                            {early(s.key) ? tr('days before') : tr('days after')}
                          </label>
                        )}
                        <Toggle label={label} checked={s.enabled} disabled={!editable} onChange={(enabled) => setStep(s.key, { enabled })} />
                      </li>
                    );
                  })}
                </ul>
                {stepError && <Alert>{stepError}</Alert>}
                {!f.onlinePayment && <Alert tone="info">{tr('Online payment is not set up, so the messages go out without a payment link.')}{' '}<Link className="font-medium underline" to={`/w/${workspace.id}/catalog?tab=settings`}>{tr('Set it up in Catalog')}</Link></Alert>}
                <QuietFields id="cq" value={f.quiet} disabled={!editable} onChange={(quiet) => setF({ ...f, quiet })} />
              </>
            )}
          </Row>
          <Row label={tr('Approval for discounts and refunds')} text={tr('Everybody except the owner and admins has to ask before a discount, a refund or cancelling a bill. Requests are under Approvals on the fees page.')} checked={f.approvals.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, approvals: { enabled } })} />
          <Row label={tr('Receipt as PDF on WhatsApp')} text={tr('The receipt message also carries the PDF while the chat is open (24 hours after their last message).')} checked={f.receiptFile.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, receiptFile: { enabled } })} />
          <Row
            label={tr('UPI AutoPay')}
            text={tr('A payer can allow you to collect their bills by UPI on the due date, through your own Razorpay account. You ask for it on a bill.')}
            checked={f.autopay.enabled}
            disabled={!editable || (!f.autopay.razorpay && !f.autopay.enabled)}
            onChange={(enabled) => setF({ ...f, autopay: { ...f.autopay, enabled } })}
          >
            {!f.autopay.razorpay && <Alert tone="info">{tr('Add your Razorpay keys first.')}{' '}<Link className="font-medium underline" to={`/w/${workspace.id}/catalog?tab=settings`}>{tr('Open Catalog settings')}</Link></Alert>}
            {f.autopay.enabled && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
                <li>{tr('The payer approves in their UPI app with a payment of {x}. It is not counted on any bill.', { x: m(100) })}</li>
                <li>{tr('Only bills you have made are collected, never more than what is left to pay, and at most {x} at a time.', { x: m(f.autopay.maxAmount) })}</li>
                <li>{tr('The bank tells the payer at least 24 hours before. Above {x} they also enter their UPI PIN.', { x: m(f.autopay.pinFree) })}</li>
                <li>{tr('You or the payer can cancel at any time. If a debit fails, the payer gets a payment link.')}</li>
                <li>{tr('Ask Razorpay to enable UPI recurring payments on your account. In its webhook, switch on: order.paid, invoice.paid, payment.captured, payment.failed and all token events.')}</li>
              </ul>
            )}
          </Row>
        </div>
        {save.error && !stepError && <div className="mt-4"><Alert>{errorMessage(save.error)}</Alert></div>}
        {!subscription.features.fees && <div className="mt-4"><Alert tone="info">{education ? tr('Your plan does not include fees.') : tr('Your plan does not include billing.')}</Alert></div>}
        {editable && <Button type="submit" className="mt-4" loading={save.isPending}>{tr('Save')}</Button>}
      </Section>
    </form>
  );
}

function AutomationForm({ initial, editable }: { initial: Automations; editable: boolean }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState(initial);
  const { leads, elsewhere } = f;
  const save = useMutation({
    mutationFn: () => api.patch<Automations>(`/workspaces/${workspace.id}/panel/automations`, { leads: f.leads, offer: f.offer, review: f.review, noShow: f.noShow, summary: f.summary, quiet: f.quiet, calls: f.calls, ...(f.students ? { students: f.students } : {}) }),
    onSuccess: (d) => (qc.setQueryData(['panel-automations', workspace.id], d), setF(d), toast.success(tr('Saved.'))),
  });
  const education = workspace.panel === 'education';
  const setLeads = (patch: Partial<Automations['leads']>) => setF({ ...f, leads: { ...leads, ...patch } });
  const err = (k: string) => fieldError(save.error, k);
  const link = (path: string, text: string) => <Link className="font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/${path}`}>{text}</Link>;
  return (
    <form className="space-y-6" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <Section title={tr('New leads')} description={tr('For people who contact you for the first time. Contacts you add or import yourself are left alone.')}>
        <div className="divide-y divide-slate-100">
          <Row label={tr('Share leads between team members')} text={tr('Each new lead goes to the next person in turn.')} checked={leads.assign.enabled} disabled={!editable} onChange={(enabled) => setLeads({ assign: { ...leads.assign, enabled } })}>
            {leads.assign.enabled && (
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm font-medium text-slate-700">{tr('Who takes leads')}</legend>
                {f.members.map((x) => (
                  <label key={x.id} className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" className="size-4 accent-brand-600" disabled={!editable} checked={leads.assign.memberIds.includes(x.id)} onChange={(e) => setLeads({ assign: { ...leads.assign, memberIds: e.target.checked ? [...leads.assign.memberIds, x.id] : leads.assign.memberIds.filter((y) => y !== x.id) } })} />
                    {x.name}
                  </label>
                ))}
                {err('memberIds') && <p className="text-sm text-red-600">{err('memberIds')}</p>}
              </fieldset>
            )}
          </Row>
          <Row label={tr('Welcome message')} text={tr('Sent on WhatsApp right away, day or night. Skipped when a chatbot, sequence, the AI agent or a teammate already wrote.')} checked={leads.welcome.enabled} disabled={!editable} onChange={(enabled) => setLeads({ welcome: { enabled } })}>
            {leads.welcome.enabled && elsewhere.newLeadMessage && <Alert tone="info">{tr('A Calling automation already writes to new leads, so this message is skipped.')}{' '}{link('calling/automations', tr('See automations'))}</Alert>}
          </Row>
          <Row label={tr('Call task')} text={tr('A follow-up to call the new lead. At night it is due when quiet hours end.')} checked={leads.callTask.enabled} disabled={!editable} onChange={(enabled) => setLeads({ callTask: { ...leads.callTask, enabled } })}>
            {leads.callTask.enabled && (
              <Field label={tr('Due after (minutes)')} htmlFor="pa-minutes"><Input id="pa-minutes" type="number" className="max-w-32" required min={1} max={240} disabled={!editable} value={leads.callTask.minutes || ''} onChange={(e) => setLeads({ callTask: { ...leads.callTask, minutes: Number(e.target.value) } })} /></Field>
            )}
          </Row>
          <Row label={tr('Follow-up when there is no reply')} text={tr('Stops as soon as they reply, book or move on.')} checked={leads.followUp.enabled} disabled={!editable} onChange={(enabled) => setLeads({ followUp: { ...leads.followUp, enabled } })}>
            {leads.followUp.enabled && (
              <div className="space-y-3">
                <Field label={tr('When')} htmlFor="pa-when" error={err('followUpDays')}>
                  <Select id="pa-when" className="max-w-md" disabled={!editable} value={leads.followUp.days.length ? 'days' : 'hours'} onChange={(e) => setLeads({ followUp: { ...leads.followUp, days: e.target.value === 'days' ? [1, 3, 7] : [] } })}>
                    <option value="hours">{tr('After some hours, again and again')}</option>
                    <option value="days">{tr('On chosen days')}</option>
                  </Select>
                </Field>
                {leads.followUp.days.length > 0 && (
                  <div className="flex flex-wrap items-end gap-3">
                    {leads.followUp.days.map((d, n) => (
                      <Field key={n} label={tr('Message {n}: day', { n: n + 1 })} htmlFor={`pa-day-${n}`}>
                        <Input id={`pa-day-${n}`} type="number" className="w-24" required min={1} max={14} disabled={!editable} value={d || ''} onChange={(e) => setLeads({ followUp: { ...leads.followUp, days: leads.followUp.days.map((x, i) => (i === n ? Number(e.target.value) : x)) } })} />
                      </Field>
                    ))}
                    {leads.followUp.days.length > 1 && <Button type="button" variant="ghost" disabled={!editable} onClick={() => setLeads({ followUp: { ...leads.followUp, days: leads.followUp.days.slice(0, -1) } })}>{tr('Remove last')}</Button>}
                    {leads.followUp.days.length < 3 && <Button type="button" variant="secondary" disabled={!editable} onClick={() => setLeads({ followUp: { ...leads.followUp, days: [...leads.followUp.days, Math.min(14, leads.followUp.days.at(-1)! + 2)] } })}>{tr('Add a message')}</Button>}
                  </div>
                )}
                <label className="flex items-start gap-2 text-sm text-slate-700">
                  <input type="checkbox" className="mt-1" disabled={!editable} checked={leads.followUp.thenCall} onChange={(e) => setLeads({ followUp: { ...leads.followUp, thenCall: e.target.checked } })} /> {tr('Still no answer after the last message: make a call task')}
                </label>
                {!leads.followUp.days.length && <div className="grid max-w-md grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={tr('Hours without a reply')} htmlFor="pa-hours"><Input id="pa-hours" type="number" required min={24} max={168} disabled={!editable} value={leads.followUp.hours || ''} onChange={(e) => setLeads({ followUp: { ...leads.followUp, hours: Number(e.target.value) } })} /></Field>
                  <Field label={tr('At most')} htmlFor="pa-max">
                    <Select id="pa-max" disabled={!editable} value={leads.followUp.max} onChange={(e) => setLeads({ followUp: { ...leads.followUp, max: Number(e.target.value) } })}>
                      <option value={1}>{tr('1 message')}</option>
                      <option value={2}>{tr('2 messages')}</option>
                      <option value={3}>{tr('3 messages')}</option>
                    </Select>
                  </Field>
                </div>}
                <p className="text-sm text-slate-500">{tr('WhatsApp only allows an approved template after 24 hours. Choose one for this message further down.')}</p>
              </div>
            )}
          </Row>
          <Row label={tr('After a call')} text={tr('No answer: one WhatsApp message and a task to call again, up to 3 calls. Call back: a task for tomorrow. Wrong number: nothing is sent to it any more.')} checked={f.calls.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, calls: { enabled } })} />
          <Row label={education ? tr('Offer a demo class') : tr('Offer an appointment')} text={tr('One WhatsApp message with your booking link when a lead reaches the step below. Skipped when they already have an appointment.')} checked={f.offer.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, offer: { ...f.offer, enabled } })}>
            {f.offer.enabled && (
              <div className="space-y-3">
                <div className="max-w-xs">
                  <Field label={tr('Send at this step')} htmlFor="pa-offer" error={err('offerStage')}>
                    <Select id="pa-offer" disabled={!editable} value={f.offer.stage} onChange={(e) => setF({ ...f, offer: { ...f.offer, stage: e.target.value } })}>
                      {!f.stages.some((x) => x.key === f.offer.stage) && <option value={f.offer.stage}>{tr('Choose a step')}</option>}
                      {f.stages.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
                    </Select>
                  </Field>
                </div>
                {!initial.bookingOn && <Alert tone="info">{tr('Online booking is off, so nothing is sent.')}{' '}{link('appointments/setup', tr('Open booking setup'))}</Alert>}
              </div>
            )}
          </Row>
        </div>
      </Section>

      {f.students && <StudentMessages value={f.students} editable={editable} onChange={(students) => setF({ ...f, students })} />}

      <Section title={tr('Google reviews')}>
        <Row label={tr('Ask for a review')} text={tr('Everyone gets the same message, at most once in 6 months. Google does not allow asking only happy customers or offering a reward.')} checked={f.review.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, review: { ...f.review, enabled } })}>
          {f.review.enabled && (
            <div className="space-y-3">
              <Field label={education ? tr('Days after admission') : tr('Days after the visit')} htmlFor="pa-review" hint={tr('Starts with people whose turn comes from today.')}><Input id="pa-review" type="number" className="max-w-32" required min={0} max={90} disabled={!editable} value={f.review.days} onChange={(e) => setF({ ...f, review: { ...f.review, days: Number(e.target.value) } })} /></Field>
              {!initial.reviewLink && !err('review') && <Alert tone="info">{tr('Save your Google review link first, further down on this page.')}</Alert>}
            </div>
          )}
          {err('review') && <Alert>{err('review')}</Alert>}
        </Row>
      </Section>

      <Section title={tr('Appointments and daily summary')}>
        <div className="divide-y divide-slate-100">
          <Row label={tr('Message after a missed appointment')} text={tr('Sent once when an appointment is marked as no-show, unless a new one is booked.')} checked={f.noShow.enabled} disabled={!editable} onChange={(enabled) => setF({ ...f, noShow: { enabled } })}>
            {f.noShow.enabled && elsewhere.noShowMessage && <Alert tone="info">{tr('A Calling automation already writes about missed appointments, so this message is skipped.')}{' '}{link('calling/automations', tr('See automations'))}</Alert>}
          </Row>
          <Row
            label={tr('Daily summary for the owner')}
            text={workspace.panel === 'education' ? tr('Enquiries, admissions, attendance, fees collected and fees due.') : tr('New leads, visits, no-shows, collection and dues.')}
            checked={f.summary.enabled}
            disabled={!editable}
            onChange={(enabled) => setF({ ...f, summary: { ...f.summary, enabled } })}
          >
            {f.summary.enabled && (
              <div className="space-y-3">
                <div className="grid max-w-md grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={tr('Time')} htmlFor="pa-hour">
                    <Select id="pa-hour" disabled={!editable} value={f.summary.hour} onChange={(e) => setF({ ...f, summary: { ...f.summary, hour: Number(e.target.value) } })}>
                      {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>)}
                    </Select>
                  </Field>
                  <Field label={tr('WhatsApp number (optional)')} htmlFor="pa-phone" error={err('phone')} hint={tr('The email goes to the owner in any case.')}><Input id="pa-phone" type="tel" disabled={!editable} value={f.summary.phone} onChange={(e) => setF({ ...f, summary: { ...f.summary, phone: e.target.value } })} /></Field>
                </div>
                {elsewhere.callingSummary && <Alert tone="info">{tr('This replaces the daily summary of Calling. Its call numbers are in the same email.')}</Alert>}
              </div>
            )}
          </Row>
          <div className="space-y-3 py-4 last:pb-0">
            <p className="text-sm font-medium text-ink">{tr('Quiet hours for follow-ups, offers, reviews and missed appointments')}</p>
            <QuietFields id="pq" value={f.quiet} disabled={!editable} onChange={(quiet) => setF({ ...f, quiet })} />
          </div>
          <div className="space-y-1 py-4 text-sm text-slate-500 last:pb-0">
            <p>{elsewhere.appointmentReminders ? tr('Appointment reminders are on.') : tr('Appointment reminders are off.')}{' '}{link('reminder-flow', tr('Open reminders'))}</p>
            <p>{elsewhere.missedCall ? tr('Messages after a missed call are on.') : tr('Messages after a missed call are off.')}{' '}{link('calling/automations', tr('Open call automations'))}</p>
          </div>
        </div>
        {save.error && !err('followUpDays') && !err('memberIds') && !err('phone') && !err('review') && !err('offerStage') && <div className="mt-4"><Alert>{errorMessage(save.error)}</Alert></div>}
        {editable && <Button type="submit" className="mt-4" loading={save.isPending}>{tr('Save automations')}</Button>}
      </Section>
    </form>
  );
}

/** What parents hear without anybody typing. */
function StudentMessages({ value: v, editable, onChange }: { value: NonNullable<Automations['students']>; editable: boolean; onChange: (v: NonNullable<Automations['students']>) => void }) {
  const { workspace } = useWorkspace();
  return (
    <Section title={tr('Messages to parents')} description={tr('Parents who asked for no messages get none. Choose a template for each message further down, for chats older than 24 hours.')}>
      <div className="divide-y divide-slate-100">
        <Row label={tr('Present message')} text={tr('Tells the parent every day that the child came. WhatsApp may charge for each message.')} checked={v.present.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, present: { enabled } })} />
        <Row label={tr('Absent many days in a row')} text={tr('Makes a task for your team to call the parent.')} checked={v.absence.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, absence: { ...v.absence, enabled } })}>
          {v.absence.enabled && <Field label={tr('Days in a row')} htmlFor="sm-days"><Input id="sm-days" type="number" className="max-w-32" required min={2} max={10} disabled={!editable} value={v.absence.days || ''} onChange={(e) => onChange({ ...v, absence: { ...v.absence, days: Number(e.target.value) } })} /></Field>}
        </Row>
        <Row label={tr('Low attendance')} text={tr('A message when the last 30 days fall below the limit, at most once a month.')} checked={v.low.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, low: { ...v.low, enabled } })}>
          {v.low.enabled && <Field label={tr('Below (%)')} htmlFor="sm-below"><Input id="sm-below" type="number" className="max-w-32" required min={30} max={95} disabled={!editable} value={v.low.below || ''} onChange={(e) => onChange({ ...v, low: { ...v.low, below: Number(e.target.value) } })} /></Field>}
        </Row>
        <Row label={tr('Monthly report')} text={tr('Attendance and test marks of the month, at the start of the next one.')} checked={v.report.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, report: { enabled } })} />
        <Row label={tr('Birthday wish')} text={tr('On the birthday saved on the student’s profile.')} checked={v.birthday.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, birthday: { enabled } })} />
        <Row label={tr('Homework reminder')} text={tr('The day before the last date, to families whose child has not handed it in.')} checked={v.homework.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, homework: { enabled } })} />
        <Row label={tr('Exam reminder')} text={tr('The day before each paper, once the exam timetable is out.')} checked={v.exam.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, exam: { enabled } })} />
        <Row label={tr('Event reminder')} text={tr('The day before, to everybody who was invited and did not say no.')} checked={v.event.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, event: { enabled } })} />
        {workspace.institute?.services.library && <Row label={tr('Library reminder')} text={tr('The day before a book is due, and once when it is late.')} checked={v.library.enabled} disabled={!editable} onChange={(enabled) => onChange({ ...v, library: { enabled } })} />}
      </div>
    </Section>
  );
}

function Log() {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['panel-automations', workspace.id, 'log'], queryFn: () => api.get<{ log: LogLine[] }>(`/workspaces/${workspace.id}/panel/automations/log`) });
  return (
    <Section title={tr('What the automations did')} description={workspace.panel === 'education' ? tr('Leads, offers, reviews, missed appointments and summaries. Fee reminders are listed under Fees, Recovery.') : tr('Leads, offers, reviews, missed appointments and summaries. Bill reminders are listed under Billing, Recovery.')}>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the log')} onRetry={() => void q.refetch()} />
      ) : !q.data.log.length ? (
        <p className="text-sm text-slate-500">{tr('Nothing yet.')}</p>
      ) : (
        <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto text-sm">
          {q.data.log.map((l) => (
            <li key={l.id} className="flex items-start gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-ink">{tr(KIND_TEXT[l.kind])}{l.contact && `: ${l.contact.name}`}</span>
                <span className="block text-xs text-slate-500">{[when(l.at), l.detail].filter(Boolean).join(' · ')}</span>
              </span>
              <Badge tone={l.status === 'done' ? 'green' : l.status === 'failed' ? 'red' : l.status === 'skipped' ? 'amber' : 'gray'}>{l.status === 'done' ? tr('Done') : l.status === 'failed' ? tr('Failed') : l.status === 'skipped' ? tr('Skipped') : l.status === 'waiting' ? tr('Waiting') : tr('Working on it')}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
