import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CalendarCheck, CalendarX2, CheckCheck, CircleSlash, Clock, MessageCircleReply, Plus, RefreshCw, Save, Send, Trash2, TriangleAlert, UserCheck, X, type LucideIcon } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { TemplatePreview } from '../../components/TemplatePreview';
import { leadLabel, whenIn } from '../../components/booking';
import { confirmThen } from '../../components/confirm';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LinkButton, LoadError, PageHeader, Select, Tabs, Toggle, cn, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type MessageTemplate, type ReminderFlow, type ReminderFlowStep, type ReminderLogItem, type ReminderStepKind } from '../../lib/api';
import { formatPhone } from '../../lib/phone';

interface Payload {
  flow: ReminderFlow;
  stats: { sent: number; delivered: number; failed: number; skipped: number; confirmed: number };
}
const KIND: Record<Exclude<ReminderStepKind, 'before'>, { title: string; hint: string; icon: LucideIcon; standard: string }> = {
  booked: { title: 'Booking confirmation', hint: 'Sent as soon as an appointment is booked.', icon: Send, standard: 'Your appointment is booked: {{service}} on {{date}}.' },
  rescheduled: { title: 'New time', hint: 'Sent when the appointment moves.', icon: RefreshCw, standard: 'Your appointment is moved: {{service}} on {{date}}.' },
  cancelled: { title: 'Cancellation', hint: 'Sent when the appointment is cancelled.', icon: CalendarX2, standard: 'Your appointment is cancelled: {{service}} on {{date}}.' },
};
const BEFORE_TEXT = 'Hi {{name}}, a reminder: your {{service}} is on {{date}}. Can you make it?';
export const stepTitle = (s: { kind: ReminderStepKind; minutes: number }) => (s.kind === 'before' ? `Reminder, ${leadLabel(s.minutes)} before` : KIND[s.kind].title);
const WORDS = ['{{name}}', '{{service}}', '{{date}}', '{{staff}}', '{{business}}', '{{address}}'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The messages around an appointment, drawn as a flow: what starts it, what is sent, and what the customer can answer. */
export function ReminderFlowPage() {
  const { workspace, can } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const editable = can('calling:manage') && workspace.status !== 'suspended';
  const url = `/workspaces/${workspace.id}/reminder-flow`;
  const query = useQuery({ queryKey: ['reminder-flow', workspace.id], queryFn: () => api.get<Payload>(url) });
  const templates = useQuery({ queryKey: ['templates', workspace.id, 'APPROVED'], queryFn: () => api.get<{ templates: MessageTemplate[] }>(`/workspaces/${workspace.id}/templates?status=APPROVED`) }).data?.templates;
  const [draft, setDraft] = useState<ReminderFlow | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<'flow' | 'upcoming' | 'log'>('flow');
  const saved = query.data?.flow;
  const flow = draft ?? saved;
  const dirty = !!draft && !!saved && !same(draft, saved);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: ({ next }: { next: ReminderFlow; done: string }) => api.put<{ flow: ReminderFlow }>(url, next),
    onSuccess: (r, { done }) => {
      client.setQueryData<Payload>(['reminder-flow', workspace.id], (old) => (old ? { ...old, flow: r.flow } : old));
      void client.invalidateQueries({ queryKey: ['reminder-flow-upcoming', workspace.id] });
      setDraft(null);
      toast.success(done);
    },
  });

  if (query.error) return <LoadError error={query.error} what="the reminder flow" onRetry={() => void query.refetch()} />;
  const setStep = (key: string, patch: Partial<ReminderFlowStep>) => flow && setDraft({ ...flow, steps: flow.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  const stats = query.data?.stats;
  const step = flow?.steps.find((s) => s.key === selected) ?? null;
  const addReminder = () => {
    if (!flow) return;
    const used = new Set(flow.steps.map((s) => s.minutes));
    const minutes = [60, 180, 2880, 4320, 30, 10080, 720].find((m) => !used.has(m)) ?? 90;
    const key = `r${Math.random().toString(36).slice(2, 9)}`;
    setDraft({ ...flow, steps: [...flow.steps, { key, kind: 'before', minutes, enabled: true, templateId: null, text: '' }] });
    setSelected(key);
  };

  return (
    <>
      <PageHeader
        title="Reminder flow"
        description="Confirms every booking on WhatsApp, reminds the customer before the visit, and handles their answer."
        actions={
          flow && (
            <>
              <span className="mr-1 inline-flex items-center gap-2 text-sm font-medium text-slate-700">
                {flow.active ? 'Running' : 'Not running'}
                <Toggle checked={flow.active} label="Reminder flow" disabled={!editable || save.isPending} onChange={(active) => save.mutate({ next: { ...flow, active }, done: active ? 'Reminder flow turned on' : 'Reminder flow turned off' })} />
              </span>
              {editable && (
                <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ next: flow, done: 'Saved' })}>
                  <Save className="size-4" /> {dirty ? 'Save changes' : 'Saved'}
                </Button>
              )}
            </>
          )
        }
      />
      {save.error != null && (
        <div className="mb-4">
          <Alert>{errorMessage(save.error)}</Alert>
        </div>
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat icon={Send} label="Sent" value={stats?.sent} tone="bg-sky-600 text-white" />
        <Stat icon={CheckCheck} label="Delivered" value={stats?.delivered} tone="bg-emerald-600 text-white" />
        <Stat icon={UserCheck} label="Confirmed" value={stats?.confirmed} tone="bg-emerald-600 text-white" />
        <Stat icon={TriangleAlert} label="Failed" value={stats?.failed} tone="bg-red-600 text-white" />
        <Stat icon={CircleSlash} label="Not sent" value={stats?.skipped} tone="bg-slate-500 text-white" />
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Tabs
          label="Reminder flow"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'flow', label: 'Flow' },
            { value: 'upcoming', label: 'Next up' },
            { value: 'log', label: 'Log' },
          ]}
        />
        <span className="text-xs text-slate-500">Numbers are for the last 30 days</span>
      </div>

      {tab === 'upcoming' && <Upcoming url={url} active={!!saved?.active} />}
      {tab === 'log' && <Log url={url} />}
      {tab === 'flow' &&
        (!flow ? (
          <Card>
            <SkeletonRows rows={5} />
          </Card>
        ) : (
          <div className={cn('grid items-start gap-4', step && 'xl:grid-cols-[minmax(0,1fr)_22rem]')}>
            <Canvas flow={flow} templates={templates} selected={selected} onSelect={setSelected} onAdd={editable && flow.steps.filter((s) => s.kind === 'before').length < 8 ? addReminder : undefined} />
            {step && (
              <StepPanel
                key={step.key}
                step={step}
                templates={templates ?? []}
                editable={editable}
                onChange={(patch) => setStep(step.key, patch)}
                onClose={() => setSelected(null)}
                onDelete={() =>
                  confirmThen(`Delete this reminder? Customers will no longer get the message ${leadLabel(step.minutes)} before.`, () => {
                    setDraft({ ...flow, steps: flow.steps.filter((s) => s.key !== step.key) });
                    setSelected(null);
                  })
                }
              />
            )}
          </div>
        ))}
    </>
  );
}

function Stat({ icon: Icon, label, value, tone }: { icon: LucideIcon; label: string; value: number | undefined; tone: string }) {
  return (
    <Card className="flex items-center gap-3 p-4">
      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-full shadow-key', tone)}>
        <Icon className="size-4" strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <p className="text-xl leading-6 font-semibold text-ink tabular-nums">{value ?? '–'}</p>
        <p className="truncate text-xs text-slate-500">{label}</p>
      </div>
    </Card>
  );
}

// ---- The drawing ----

function Canvas({ flow, templates, selected, onSelect, onAdd }: { flow: ReminderFlow; templates: MessageTemplate[] | undefined; selected: string | null; onSelect: (key: string) => void; onAdd?: () => void }) {
  const of = (kind: ReminderStepKind) => flow.steps.find((s) => s.kind === kind)!;
  const before = flow.steps.filter((s) => s.kind === 'before').sort((a, b) => b.minutes - a.minutes);
  const node = (s: ReminderFlowStep) => <StepCard key={s.key} step={s} template={templates?.find((t) => t.id === s.templateId)} known={!!templates} on={selected === s.key} running={flow.active} onClick={() => onSelect(s.key)} />;
  return (
    <div className="flow-dots space-y-5 overflow-hidden rounded-2xl border border-slate-200 bg-canvas p-4 sm:p-6">
      <Lane>
        <Start icon={CalendarCheck} title="Appointment booked" text="WhatsApp, booking page or your team" />
        <Next on={flow.active && of('booked').enabled}>{node(of('booked'))}</Next>
        {before.map((s, i) => (
          <Fragment key={s.key}>
            <Next on={flow.active && s.enabled}>{node(s)}</Next>
            {i === 0 && (
              <Next on={flow.active && s.enabled}>
                <Answers />
              </Next>
            )}
          </Fragment>
        ))}
        {onAdd && (
          <button type="button" onClick={onAdd} className="flex w-full shrink-0 items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-400 bg-surface/60 px-4 py-6 text-sm font-medium text-slate-600 transition hover:border-slate-600 hover:bg-surface hover:text-ink max-lg:mt-4 lg:ml-4 lg:w-44">
              <Plus className="size-4" /> Add reminder
            </button>
        )}
      </Lane>
      <div className="grid gap-5 lg:grid-cols-2">
        <Lane>
          <Start icon={RefreshCw} title="Rescheduled" text="Reminders move to the new time" />
          <Next on={flow.active && of('rescheduled').enabled}>{node(of('rescheduled'))}</Next>
        </Lane>
        <Lane>
          <Start icon={CalendarX2} title="Cancelled" text="All further reminders stop" tone="bg-red-600 text-white" />
          <Next on={flow.active && of('cancelled').enabled}>{node(of('cancelled'))}</Next>
        </Lane>
      </div>
    </div>
  );
}

/** Left to right on a laptop (wrapping when long), top to bottom on a phone. */
const Lane = ({ children }: { children: ReactNode }) => <div className="flex flex-col items-center lg:flex-row lg:flex-wrap lg:gap-y-5">{children}</div>;

/** A card with the line that leads to it; they stay together when the row wraps. */
const Next = ({ on, children }: { on: boolean; children: ReactNode }) => (
  <div className="flex w-full flex-col items-center lg:w-auto lg:flex-row">
    <Wire on={on} />
    {children}
  </div>
);

/** The moving line between two cards; grey and still when the next message is off. */
function Wire({ on }: { on: boolean }) {
  const cls = on ? 'flow-wire stroke-emerald-500' : 'stroke-slate-400';
  return (
    <>
      <svg className="hidden h-6 w-9 shrink-0 lg:block" viewBox="0 0 36 24" fill="none" aria-hidden>
        <path d="M0 12 C12 4 22 20 32 12" className={cls} strokeWidth="2" strokeDasharray="5 5" />
        <path d="M28 7 L34 12 L28 17" className={on ? 'stroke-emerald-500' : 'stroke-slate-400'} strokeWidth="2" />
      </svg>
      <svg className="h-8 w-6 shrink-0 lg:hidden" viewBox="0 0 24 32" fill="none" aria-hidden>
        <path d="M12 0 L12 28" className={cls} strokeWidth="2" strokeDasharray="5 5" />
        <path d="M7 23 L12 30 L17 23" className={on ? 'stroke-emerald-500' : 'stroke-slate-400'} strokeWidth="2" />
      </svg>
    </>
  );
}

function Start({ icon: Icon, title, text, tone = 'bg-emerald-600 text-white' }: { icon: LucideIcon; title: string; text: string; tone?: string }) {
  return (
    <div className="w-full shrink-0 rounded-2xl border border-slate-200 bg-surface px-3.5 py-3 shadow-card lg:w-48">
      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full shadow-key', tone)}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        {title}
      </p>
      <p className="mt-1.5 text-xs text-slate-500">{text}</p>
    </div>
  );
}

function Answers() {
  return (
    <div className="w-full shrink-0 rounded-2xl border border-slate-200 bg-surface px-3.5 py-3 shadow-card lg:w-52">
      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-500 text-slate-950 shadow-key">
          <MessageCircleReply className="size-4" strokeWidth={1.75} />
        </span>
        Customer answers
      </p>
      <ul className="mt-2 space-y-1 text-xs text-slate-600">
        {(
          [
            ['Confirm', 'marked as confirmed', 'bg-emerald-500'],
            ['Reschedule', 'picks a new free time', 'bg-sky-500'],
            ['Cancel', 'the time is free again', 'bg-red-500'],
          ] as const
        ).map(([word, result, dot]) => (
          <li key={word} className="flex items-baseline gap-1.5">
            <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden />
            <span>
              <span className="font-medium text-ink">{word}</span>: {result}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function StepCard({ step: s, template, known, on, running, onClick }: { step: ReminderFlowStep; template?: MessageTemplate; known: boolean; on: boolean; running: boolean; onClick: () => void }) {
  const Icon = s.kind === 'before' ? BellRing : KIND[s.kind].icon;
  const problem = s.enabled && known && !template;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cn('relative w-full shrink-0 overflow-hidden rounded-2xl border bg-surface px-3.5 pt-3.5 pb-3 text-left shadow-card transition hover:-translate-y-0.5 hover:shadow-card-lift lg:w-56', on ? 'border-brand-600 ring-2 ring-brand-600' : 'border-slate-200')}
    >
      <span className={cn('absolute inset-x-5 top-0 h-1 rounded-b-full', s.enabled ? 'bg-sky-500' : 'bg-off')} aria-hidden />
      <span className="flex items-center gap-2">
        <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full shadow-key', s.enabled ? 'bg-sky-600 text-white' : 'bg-slate-200 text-slate-600')}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1 text-sm leading-5 font-semibold text-ink">{s.kind === 'before' ? `${leadLabel(s.minutes)} before` : KIND[s.kind].title}</span>
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', s.enabled ? (running ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800') : 'bg-slate-200 text-slate-600')}>{s.enabled ? 'ON' : 'OFF'}</span>
      </span>
      <span className="mt-2 block truncate text-xs text-slate-600">{template ? `Template: ${template.name}` : s.templateId && known ? 'Template is no longer approved' : 'No template chosen'}</span>
      {problem && (
        <span className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-800">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden /> Only reaches customers who wrote in the last 24 hours
        </span>
      )}
    </button>
  );
}

// ---- Settings of one message ----

const UNITS = [
  ['minutes', 1],
  ['hours', 60],
  ['days', 1440],
] as const;
const bestUnit = (m: number) => (m % 1440 === 0 ? 1440 : m % 60 === 0 ? 60 : 1);

function StepPanel({ step: s, templates, editable, onChange, onClose, onDelete }: { step: ReminderFlowStep; templates: MessageTemplate[]; editable: boolean; onChange: (patch: Partial<ReminderFlowStep>) => void; onClose: () => void; onDelete: () => void }) {
  const { workspace } = useWorkspace();
  const [unit, setUnit] = useState<number>(() => bestUnit(s.minutes || 60));
  const template = templates.find((t) => t.id === s.templateId);
  const sample = ['Asha', 'Consultation', 'Mon, 5 Jan, 11:00 am', 'Dr. Patel', workspace.name, 'Main Road'];
  const fill = (text: string) => WORDS.reduce((out, w, i) => out.replaceAll(w, sample[i]!), text);
  const standard = s.kind === 'before' ? BEFORE_TEXT : KIND[s.kind].standard;
  // A confirmation is written freely while the chat is open; a reminder uses its template unless you write your own text.
  const textUsed = s.kind !== 'before' || !!s.text || !s.templateId;
  return (
    <aside className="panel-in rounded-2xl border border-slate-200 bg-surface shadow-card max-xl:fixed max-xl:inset-x-0 max-xl:bottom-0 max-xl:z-40 max-xl:max-h-[80dvh] max-xl:overflow-y-auto max-xl:rounded-b-none max-xl:shadow-xl" aria-label="Message settings">
      <div className="sticky top-0 z-10 flex items-center gap-3 rounded-t-2xl border-b border-slate-200 bg-surface px-4 py-3">
        <h2 className="min-w-0 flex-1 text-sm font-semibold text-ink">{stepTitle(s)}</h2>
        <Toggle checked={s.enabled} disabled={!editable} label={stepTitle(s)} onChange={(enabled) => onChange({ enabled })} />
        <button type="button" onClick={onClose} className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>
      <fieldset disabled={!editable} className="space-y-5 p-4">
        {s.kind === 'before' ? (
          <div>
            <p className="mb-1.5 text-sm font-medium text-slate-700">Send this long before the appointment</p>
            <div className="flex gap-2">
              <Input
                type="number"
                min={1}
                aria-label="How long before"
                value={s.minutes / unit}
                onChange={(e) => {
                  const n = Math.round(Number(e.target.value) * unit);
                  if (n > 0) onChange({ minutes: Math.min(43_200, n) });
                }}
                className="w-24"
              />
              <Select
                aria-label="Unit"
                value={unit}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  onChange({ minutes: Math.min(43_200, Math.max(1, Math.round(s.minutes / unit)) * next) });
                  setUnit(next);
                }}
              >
                {UNITS.map(([name, n]) => (
                  <option key={name} value={n}>
                    {s.minutes / unit === 1 ? name.slice(0, -1) : name}
                  </option>
                ))}
              </Select>
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-500">{KIND[s.kind].hint}</p>
        )}

        <Field label="Approved template" htmlFor="rf-template" hint={s.kind === 'before' ? 'Best with quick reply buttons named Confirm, Reschedule and Cancel.' : undefined}>
          <Select id="rf-template" value={s.templateId ?? ''} onChange={(e) => onChange({ templateId: e.target.value || null })}>
            <option value="">No template</option>
            {s.templateId && !template && <option value={s.templateId}>(no longer approved)</option>}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.language})
              </option>
            ))}
          </Select>
        </Field>
        {template ? (
          <div>
            <TemplatePreview components={template.components} headerParams={[workspace.name]} bodyParams={sample} mediaUrl={template.requirements.savedMedia?.header?.link} />
            <p className="mt-2 text-xs text-slate-500">The template is filled in this order: name, service, date and time, staff, business, address. Media saved with it is attached on its own.</p>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            WhatsApp needs an approved template for customers who have not written in 24 hours.{' '}
            <Link to={`/w/${workspace.id}/templates/new`} className="font-medium text-ink underline">
              Create one
            </Link>{' '}
            or take a{' '}
            <Link to={`/w/${workspace.id}/templates/library`} className="font-medium text-ink underline">
              ready one from Meta
            </Link>
            .
          </p>
        )}

        <div>
          <label htmlFor="rf-text" className="mb-1.5 block text-sm font-medium text-slate-700">
            Message while the chat is open
          </label>
          <textarea
            id="rf-text"
            rows={4}
            maxLength={900}
            value={s.text}
            placeholder={standard}
            onChange={(e) => onChange({ text: e.target.value })}
            className="block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm placeholder:text-slate-500 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/40 focus:outline-none disabled:bg-slate-50"
          />
          <div className="mt-1.5 flex flex-wrap gap-1">
            {WORDS.map((w) => (
              <button key={w} type="button" onClick={() => onChange({ text: `${s.text || standard}${s.text.endsWith(' ') ? '' : ' '}${w}` })} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-200">
                {w}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {textUsed
              ? 'Used when the customer wrote in the last 24 hours. It costs nothing at Meta. Leave it empty for the standard sentence.'
              : 'Empty: the template is sent every time. Write a message to use it when the customer wrote in the last 24 hours.'}
          </p>
          {textUsed && (
            <div className="mt-3 rounded-xl bg-wallpaper p-3">
              <p className="w-fit max-w-full rounded-lg bg-surface px-3 py-2 text-sm whitespace-pre-wrap text-slate-800 shadow-sm">{fill(s.text || standard)}</p>
              {s.kind === 'before' && (
                <div className="mt-1 grid gap-1">
                  {['Confirm', 'Reschedule', 'Cancel'].map((b) => (
                    <span key={b} className="rounded-lg bg-surface py-1.5 text-center text-sm font-medium text-sky-700 shadow-sm">
                      {b}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        {s.kind === 'before' && editable && (
          <Button variant="danger" className="w-full" onClick={onDelete}>
            <Trash2 className="size-4" /> Delete this reminder
          </Button>
        )}
      </fieldset>
    </aside>
  );
}

// ---- Lists ----

const th = 'px-4 py-3 text-left font-medium';

function Upcoming({ url, active }: { url: string; active: boolean }) {
  const { workspace } = useWorkspace();
  const query = useQuery({ queryKey: ['reminder-flow-upcoming', workspace.id], queryFn: () => api.get<{ items: { appointmentId: string; contact: ReminderLogItem['contact']; service: string; startAt: string; minutes: number; at: string }[] }>(`${url}/upcoming`) });
  if (query.error) return <LoadError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Card><SkeletonRows rows={5} /></Card>;
  if (!query.data.items.length) {
    return (
      <Card>
        <EmptyState icon={<Clock className="size-5" />} title="Nothing planned">
          {active ? 'Reminders for booked appointments show here before they go out.' : 'The reminder flow is off. Turn it on to plan reminders.'}
        </EmptyState>
      </Card>
    );
  }
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[620px] text-sm">
        <thead className="border-b border-slate-200 text-slate-600">
          <tr>
            <th className={th}>Goes out</th>
            <th className={th}>Customer</th>
            <th className={th}>Message</th>
            <th className={th}>Appointment</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {query.data.items.map((x) => (
            <tr key={`${x.appointmentId}:${x.minutes}`} className="hover:bg-slate-50">
              <td className="px-4 py-3 font-medium whitespace-nowrap text-ink">{whenIn(x.at, workspace.timezone)}</td>
              <td className="px-4 py-3">{x.contact?.name ?? 'Deleted customer'}</td>
              <td className="px-4 py-3 text-slate-600">{leadLabel(x.minutes)} before</td>
              <td className="px-4 py-3 text-slate-600">
                {x.service}, {whenIn(x.startAt, workspace.timezone)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

const LOG_STATUS: Record<ReminderLogItem['status'], { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  queued: { label: 'Pending', tone: 'amber' },
  submitted: { label: 'Sent', tone: 'blue' },
  sent: { label: 'Sent', tone: 'blue' },
  delivered: { label: 'Delivered', tone: 'green' },
  read: { label: 'Read', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  skipped: { label: 'Not sent', tone: 'gray' },
};

function Log({ url }: { url: string }) {
  const { workspace } = useWorkspace();
  const [page, setPage] = useState(1);
  const query = useQuery({ queryKey: ['reminder-flow-log', workspace.id, page], queryFn: () => api.get<{ items: ReminderLogItem[]; total: number; pages: number }>(`${url}/log?page=${page}`), placeholderData: keepPreviousData, refetchInterval: 15_000 });
  if (query.error) return <LoadError error={query.error} onRetry={() => void query.refetch()} />;
  if (!query.data) return <Card><SkeletonRows rows={6} /></Card>;
  if (!query.data.items.length) {
    return (
      <Card>
        <EmptyState icon={<BellRing className="size-5" />} title="No messages yet">
          Every message of this flow is listed here with its delivery status.{' '}
        </EmptyState>
        <div className="-mt-4 flex justify-center pb-6">
          <LinkButton to={`/w/${workspace.id}/audience/appointments`}>Open appointments</LinkButton>
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="border-b border-slate-200 text-slate-600">
            <tr>
              <th className={th}>When</th>
              <th className={th}>Customer</th>
              <th className={th}>Message</th>
              <th className={th}>Appointment</th>
              <th className={th}>Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {query.data.items.map((l) => (
              <tr key={l.id} className="align-top hover:bg-slate-50">
                <td className="px-4 py-3 whitespace-nowrap text-slate-600">{whenIn(l.at, workspace.timezone)}</td>
                <td className="px-4 py-3">
                  <span className="font-medium text-ink">{l.contact?.name ?? 'Deleted customer'}</span>
                  <span className="block text-xs text-slate-500 tabular-nums">{formatPhone(l.contact?.phone)}</span>
                </td>
                <td className="px-4 py-3 text-slate-700">{l.kind === 'before' ? `Reminder, ${leadLabel(l.minutes)} before` : KIND[l.kind].title}</td>
                <td className="px-4 py-3 text-slate-600">
                  {l.service}
                  <span className="block text-xs">{whenIn(l.startAt, workspace.timezone)}</span>
                </td>
                <td className="max-w-72 px-4 py-3">
                  <Badge tone={LOG_STATUS[l.status].tone}>{LOG_STATUS[l.status].label}</Badge>
                  {l.reason && <p className="mt-1 text-xs text-slate-600">{l.reason}</p>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {query.data.pages > 1 && (
        <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
          <span>
            Page {page} of {query.data.pages}
          </span>
          <span className="flex gap-2">
            <Button variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>
              Newer
            </Button>
            <Button variant="secondary" disabled={page === query.data.pages} onClick={() => setPage(page + 1)}>
              Older
            </Button>
          </span>
        </div>
      )}
    </Card>
  );
}
