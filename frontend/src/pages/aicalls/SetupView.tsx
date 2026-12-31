import { useMutation } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, Field, Input, Select, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/options';
import { fromMinor, moneyStep, toMinor } from '../../modules/fees/shared';
import { KINDS, KIND_LABEL, useSetAiCalls, type AiCallSettings, type CallKind, type CallRules, type Hours } from './shared';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const area = 'block w-full rounded-xl border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none';

export function SetupView({ settings: s }: { settings: AiCallSettings }) {
  const { workspace } = useWorkspace();
  const locked = !s.included || workspace.status === 'suspended';
  return (
    <fieldset disabled={locked} className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
      <div className="space-y-6">
        <AccountCard s={s} />
        <ScriptCard s={s} />
        <ChecklistCard s={s} />
        <ToolsCard s={s} />
      </div>
      <RulesCard key={JSON.stringify([s.rules, s.hours, s.monthlyCap, s.dailyLimit])} s={s} />
    </fieldset>
  );
}

function Section({ title, done, children }: { title: string; done?: boolean; children: ReactNode }) {
  return (
    <Card className="space-y-4 p-5 text-sm">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-ink">{title}</h2>
        {done !== undefined && <Badge tone={done ? 'green' : 'amber'}>{done ? 'Done' : 'To do'}</Badge>}
      </div>
      {children}
    </Card>
  );
}

function AccountCard({ s }: { s: AiCallSettings }) {
  const { workspace } = useWorkspace();
  const setSettings = useSetAiCalls();
  const toast = useToast();
  const a = s.account!;
  const base = `/workspaces/${workspace.id}/ai-calls/account`;
  const [form, setForm] = useState({ apiKey: '', agentId: a.agentId, serviceNumber: a.serviceNumber, promoNumber: a.promoNumber });
  const save = useMutation({ mutationFn: () => api.put<AiCallSettings>(base, form), onSuccess: (r) => { setSettings(r); setForm((f) => ({ ...f, apiKey: '' })); toast.success('Bolna accepted the key and the agent.'); } });
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; message: string; settings: AiCallSettings }>(`${base}/test`), onSuccess: (r) => { setSettings(r.settings); (r.ok ? toast.success : toast.error)(r.message); }, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: () => api.delete<AiCallSettings>(base), onSuccess: (r) => { setSettings(r); setForm({ apiKey: '', agentId: '', serviceNumber: a.serviceNumber, promoNumber: a.promoNumber }); }, onError: (e) => toast.error(errorMessage(e)) });
  const err = save.error;
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Section title="1. Your Bolna account" done={a.connected && !!a.agentId}>
      <p className="text-slate-600">Calls run on your own Bolna account and are paid from your Bolna wallet. Make a voice agent there, then paste its ID and your API key.</p>
      {err != null && !fieldError(err, 'apiKey') && !fieldError(err, 'agentId') && !fieldError(err, 'serviceNumber') && !fieldError(err, 'promoNumber') && <Alert>{errorMessage(err)}</Alert>}
      <Field label="API key" htmlFor="b-key" error={fieldError(err, 'apiKey')} hint={a.last4 ? `A key ending in ${a.last4} is saved. Leave empty to keep it.` : 'Stored encrypted and never shown again.'}>
        <Input id="b-key" type="password" autoComplete="off" value={form.apiKey} onChange={(e) => set({ apiKey: e.target.value })} />
      </Field>
      <Field label="Agent ID" htmlFor="b-agent" error={fieldError(err, 'agentId')} hint={a.agentName ? `Now: ${a.agentName}` : undefined}><Input id="b-agent" autoComplete="off" value={form.agentId} onChange={(e) => set({ agentId: e.target.value })} /></Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Number for service calls" htmlFor="b-serv" error={fieldError(err, 'serviceNumber')} hint="Reminders and dues. 1600 or 1601 series in India."><Input id="b-serv" inputMode="tel" value={form.serviceNumber} onChange={(e) => set({ serviceNumber: e.target.value })} /></Field>
        <Field label="Number for promotional calls" htmlFor="b-promo" error={fieldError(err, 'promoNumber')} hint="Leads and old enquiries. 140 series in India."><Input id="b-promo" inputMode="tel" value={form.promoNumber} onChange={(e) => set({ promoNumber: e.target.value })} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button loading={save.isPending} onClick={() => save.mutate()}>Save and check</Button>
        {a.connected && <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button>}
        {a.connected && <Button variant="secondary" loading={remove.isPending} onClick={() => confirmThen('Remove your Bolna account from Zeta Connect? Waiting calls are stopped.', () => remove.mutate(), 'Remove')}>Remove</Button>}
      </div>
      {!s.publicUrlReady && <p className="text-xs text-slate-500">This server has no public https address, so Bolna cannot send results or use the booking tools. We ask Bolna for the results instead, which takes a few minutes.</p>}
    </Section>
  );
}

function ScriptCard({ s }: { s: AiCallSettings }) {
  const { workspace } = useWorkspace();
  const setSettings = useSetAiCalls();
  const toast = useToast();
  const put = useMutation({ mutationFn: () => api.post<AiCallSettings>(`/workspaces/${workspace.id}/ai-calls/account/script`, { replace: true }), onSuccess: (r) => { setSettings(r); toast.success('The script is on your agent.'); }, onError: (e) => toast.error(errorMessage(e)) });
  const sc = s.script!;
  return (
    <Section title="2. The script" done={!!s.account!.scriptAt}>
      <p className="text-slate-600">Every call starts with these words:</p>
      <blockquote className="rounded-xl bg-slate-50 p-3 text-slate-800">{sc.opening}</blockquote>
      <details>
        <summary className="cursor-pointer font-medium text-brand-700">Read what the assistant is told</summary>
        <div className="mt-3 space-y-3 text-slate-600">
          {sc.tasks.map((t) => <p key={t.kind}><span className="font-medium text-ink">{t.label}: </span>{t.text}</p>)}
          <pre className="max-h-72 overflow-y-auto rounded-xl bg-slate-50 p-3 text-xs whitespace-pre-wrap">{sc.prompt}</pre>
          <p className="text-xs">Words in braces are filled in for each call.</p>
        </div>
      </details>
      <Button variant={s.account!.scriptAt ? 'secondary' : 'primary'} disabled={!s.account!.connected} loading={put.isPending} onClick={() => confirmThen('This replaces the prompt, the first words, the webhook address and the calling hours of your agent at Bolna. Use an agent made only for Zeta Connect.', () => put.mutate(), 'Replace them')}>
        {s.account!.scriptAt ? 'Put the script on the agent again' : 'Put the script on the agent'}
      </Button>
      <p className="text-xs text-slate-500">We look at the agent before calling. If someone changed the script at Bolna, calls pause.</p>
    </Section>
  );
}

function ChecklistCard({ s }: { s: AiCallSettings }) {
  const { workspace, can } = useWorkspace();
  const setSettings = useSetAiCalls();
  const toast = useToast();
  const tick = useMutation({ mutationFn: (v: { key: string; done: boolean }) => api.put<AiCallSettings>(`/workspaces/${workspace.id}/ai-calls/checklist`, v), onSuccess: setSettings, onError: (e) => toast.error(errorMessage(e)) });
  const list = s.checklist!;
  const owner = can('provider:manage');
  return (
    <Section title="3. Rules for calling in India" done={list.every((c) => c.done)}>
      <p className="text-slate-600">The telecom regulator has rules for automated and commercial calls, and they change. Check them with your operator. The owner confirms each line before the first call.</p>
      <ul className="space-y-3">
        {list.map((c) => (
          <li key={c.key}>
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={!!c.done} disabled={!owner || tick.isPending} onChange={(e) => tick.mutate({ key: c.key, done: e.target.checked })} />
              <span>
                <span className="text-slate-800">{c.text}</span>
                {c.done && <span className="block text-xs text-slate-500">Confirmed by {c.done.by}, {formatDate(c.done.at, true)}</span>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {!owner && <p className="text-xs text-slate-500">Only the owner can confirm these.</p>}
    </Section>
  );
}

function ToolsCard({ s }: { s: AiCallSettings }) {
  const { workspace } = useWorkspace();
  const setSettings = useSetAiCalls();
  const toast = useToast();
  const [booking, setBooking] = useState(s.tools!.booking);
  const [made, setMade] = useState<{ name: string }[] | null>(null);
  const create = useMutation({ mutationFn: () => api.post<{ functions: { name: string }[]; settings: AiCallSettings }>(`/workspaces/${workspace.id}/ai-calls/tools`, { booking }), onSuccess: (r) => { setMade(r.functions); setSettings(r.settings); }, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: () => api.delete<AiCallSettings>(`/workspaces/${workspace.id}/ai-calls/tools`), onSuccess: (r) => { setMade(null); setSettings(r); }, onError: (e) => toast.error(errorMessage(e)) });
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy. Select the text instead.');
    }
  };
  return (
    <Section title="Tools during a call (optional)">
      <p className="text-slate-600">With tools the assistant can tell us how the call went and, if you allow it, find a free time and book it. Add them in the Tools tab of your agent at Bolna. For calls to be passed to a person, add Bolna's transfer tool there as well.</p>
      <label className="flex items-center gap-3"><Toggle label="Let it book appointments" checked={booking} onChange={setBooking} /><span>Let it book appointments</span></label>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" loading={create.isPending} onClick={() => (s.tools!.hasKey ? confirmThen('Make a new key? The tools you added at Bolna stop working until you paste the new ones.', () => create.mutate(), 'Make new tools') : create.mutate())}>{s.tools!.hasKey ? 'Make new tools' : 'Make the tools'}</Button>
        {s.tools!.hasKey && <Button variant="secondary" loading={remove.isPending} onClick={() => confirmThen('Switch the tools off?', () => remove.mutate(), 'Switch off')}>Switch off</Button>}
      </div>
      {made && (
        <div className="space-y-3">
          <Alert tone="info">Copy these now. They hold a secret key and are shown only once.</Alert>
          {made.map((f) => (
            <div key={f.name}>
              <div className="mb-1 flex items-center justify-between"><span className="font-medium text-ink">{f.name}</span><Button variant="secondary" onClick={() => void copy(JSON.stringify(f, null, 2))}><Copy className="size-4" /> Copy</Button></div>
              <pre className="max-h-40 overflow-auto rounded-xl bg-slate-50 p-3 text-xs">{JSON.stringify(f, null, 2)}</pre>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function RulesCard({ s }: { s: AiCallSettings }) {
  const { workspace } = useWorkspace();
  const setSettings = useSetAiCalls();
  const toast = useToast();
  const cur = s.currency;
  const [r, setR] = useState<CallRules>(s.rules!);
  const [hours, setHours] = useState<Hours>(s.hours);
  const [daily, setDaily] = useState(String(s.dailyLimit));
  const [cap, setCap] = useState(s.monthlyCap ? fromMinor(s.monthlyCap, cur) : '');
  const [rate, setRate] = useState(fromMinor(s.rules!.minuteRate, cur));
  const [usd, setUsd] = useState(String(s.rules!.usdRate));
  const save = useMutation({
    mutationFn: () => api.put<AiCallSettings>(`/workspaces/${workspace.id}/ai-calls/rules`, { ...r, hours, dailyLimit: Number(daily), ...(cap ? { monthlyCap: toMinor(cap, cur) } : {}), minuteRate: toMinor(rate, cur), usdRate: Number(usd) }),
    onSuccess: (x) => { setSettings(x); toast.success('Saved'); },
  });
  const err = save.error;
  const set = (patch: Partial<CallRules>) => setR((x) => ({ ...x, ...patch }));
  const trig = <K extends keyof CallRules['triggers']>(k: K, patch: Partial<CallRules['triggers'][K]>) => set({ triggers: { ...r.triggers, [k]: { ...r.triggers[k], ...patch } } });
  const [note, setNote] = useState<CallKind>('new_lead');
  const education = workspace.panel === 'education';
  return (
    <Card className="space-y-6 p-5 text-sm">
      <section className="space-y-4">
        <h2 className="font-semibold text-ink">4. Limits</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={`Most to spend in a month (${cur})`} htmlFor="r-cap" error={fieldError(err, 'monthlyCap')}><Input id="r-cap" type="number" min={1} step={moneyStep(cur)} value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
          <Field label="Most calls in a day" htmlFor="r-day" error={fieldError(err, 'dailyLimit')}><Input id="r-day" type="number" min={1} max={2000} value={daily} onChange={(e) => setDaily(e.target.value)} /></Field>
          <Field label={`Price per minute (${cur})`} htmlFor="r-rate" error={fieldError(err, 'minuteRate')} hint="Used for estimates and to hold money back before a call."><Input id="r-rate" type="number" min={0} step={moneyStep(cur)} value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
          <Field label={`${cur} for one US dollar`} htmlFor="r-usd" error={fieldError(err, 'usdRate')} hint="Bolna reports the real cost in dollars."><Input id="r-usd" type="number" min={0} step="0.01" value={usd} onChange={(e) => setUsd(e.target.value)} /></Field>
          <Field label="Call from" htmlFor="r-start" error={fieldError(err, 'hours.start') ?? fieldError(err, 'hours')}><Input id="r-start" type="time" min="09:00" max="21:00" value={hours.start} onChange={(e) => setHours({ ...hours, start: e.target.value })} /></Field>
          <Field label="Call until" htmlFor="r-end" error={fieldError(err, 'hours.end')} hint={`Between 09:00 and 21:00, ${s.timezone} time.`}><Input id="r-end" type="time" min="09:00" max="21:00" value={hours.end} onChange={(e) => setHours({ ...hours, end: e.target.value })} /></Field>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
          {DAYS.map((d, i) => {
            const on = hours.days.includes(i);
            return <button key={d} type="button" aria-pressed={on} onClick={() => setHours({ ...hours, days: on ? hours.days.filter((x) => x !== i) : [...hours.days, i].sort() })} className={cn('min-h-9 rounded-lg px-3 text-xs font-medium', on ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600')}>{d}</button>;
          })}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Try again when nobody answers" htmlFor="r-ret"><Select id="r-ret" value={r.retries} onChange={(e) => set({ retries: Number(e.target.value) })}><option value={0}>Never</option><option value={1}>Once</option><option value={2}>Twice</option></Select></Field>
          <Field label="Minutes between tries" htmlFor="r-gap" error={fieldError(err, 'retryMinutes')}><Input id="r-gap" type="number" min={15} max={1440} value={r.retryMinutes} onChange={(e) => set({ retryMinutes: Number(e.target.value) })} /></Field>
        </div>
      </section>

      <section className="space-y-4 border-t border-slate-100 pt-5">
        <h2 className="font-semibold text-ink">Automatic calls</h2>
        <Trigger label="New leads" text="Calls a new lead who agreed to be called." on={r.triggers.newLead.enabled} onChange={(enabled) => trig('newLead', { enabled })}>
          <Field label="Minutes after they come in" htmlFor="t-delay"><Input id="t-delay" type="number" min={0} max={1440} value={r.triggers.newLead.delayMinutes} onChange={(e) => trig('newLead', { delayMinutes: Number(e.target.value) })} /></Field>
          <label className="flex items-start gap-3 text-slate-700"><input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={r.triggers.newLead.formConsent} onChange={(e) => trig('newLead', { formConsent: e.target.checked })} /><span>My Facebook and Google lead forms say that people will get an automated call. Count a filled form as their agreement.</span></label>
        </Trigger>
        <Trigger label={education ? 'Demo and visit reminders' : 'Appointment reminders'} text="Calls before the time, unless they confirmed already." on={r.triggers.appointment.enabled} onChange={(enabled) => trig('appointment', { enabled })}>
          <Field label="Hours before" htmlFor="t-hours"><Input id="t-hours" type="number" min={2} max={72} value={r.triggers.appointment.hoursBefore} onChange={(e) => trig('appointment', { hoursBefore: Number(e.target.value) })} /></Field>
        </Trigger>
        <Trigger label={education ? 'Fees due' : 'Bills due'} text="Calls once for each bill that is still unpaid. Older bills are left alone." on={r.triggers.feeDue.enabled} onChange={(enabled) => trig('feeDue', { enabled })}>
          <Field label="Days after the due date" htmlFor="t-days" hint="0 = on the day itself"><Input id="t-days" type="number" min={0} max={30} value={r.triggers.feeDue.daysAfter} onChange={(e) => trig('feeDue', { daysAfter: Number(e.target.value) })} /></Field>
        </Trigger>
      </section>

      <section className="space-y-4 border-t border-slate-100 pt-5">
        <h2 className="font-semibold text-ink">What it says</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Language of the first words" htmlFor="r-lang" hint="The voice and language are set on your agent at Bolna."><Select id="r-lang" value={r.language} onChange={(e) => set({ language: e.target.value as CallRules['language'] })}><option value="hinglish">Hinglish</option><option value="hindi">Hindi</option><option value="english">English</option></Select></Field>
          <Field label="Notes for" htmlFor="r-note"><Select id="r-note" value={note} onChange={(e) => setNote(e.target.value as CallKind)}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
        </div>
        <Field label={`Notes: ${KIND_LABEL[note]}`} htmlFor="r-text" error={fieldError(err, `notes.${note}`)} hint={education ? 'Facts it may use, such as batch timings and address.' : 'Facts it may use, such as timings and address. No illness or treatment.'}>
          <textarea id="r-text" rows={4} maxLength={1000} className={area} value={r.notes[note]} onChange={(e) => set({ notes: { ...r.notes, [note]: e.target.value } })} />
        </Field>
        <Row label="Calls are recorded" text="The first words then say so. Bolna records unless you switched that off there." on={r.recorded} onChange={(recorded) => set({ recorded })} />
      </section>

      <section className="space-y-4 border-t border-slate-100 pt-5">
        <h2 className="font-semibold text-ink">After a call</h2>
        <Row label="Make a follow-up task" text="An emergency or a request for a person always makes a task." on={r.followUpTask} onChange={(followUpTask) => set({ followUpTask })} />
        <Row label="Send a WhatsApp message" text='Inside the 24-hour window, or with an approved template chosen for "After an AI call" in Settings, Automatic messages.' on={r.whatsappSummary} onChange={(whatsappSummary) => set({ whatsappSummary })} />
      </section>
      {err != null && <Alert>{errorMessage(err)}</Alert>}
      <Button className="w-full sm:w-auto" loading={save.isPending} onClick={() => save.mutate()}><Check className="size-4" /> Save rules</Button>
    </Card>
  );
}

function Row({ label, text, on, onChange }: { label: string; text: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <Toggle label={label} checked={on} onChange={onChange} />
      <span><span className="block font-medium text-slate-800">{label}</span><span className="block text-xs text-slate-500">{text}</span></span>
    </div>
  );
}
function Trigger({ children, ...row }: { label: string; text: string; on: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl border border-slate-200 p-4">
      <Row {...row} />
      {row.on && <div className="space-y-3">{children}</div>}
    </div>
  );
}
