import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ConfirmDialog, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, Field, Input, LoadError, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { callingBase, useCallingSettings, when, type CallingSettings } from './shared';

function Section({ title, description, badge, children }: { title: string; description?: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2"><h2 className="text-base font-medium text-ink">{title}</h2>{badge}</div>
      {description && <p className="mt-1 max-w-3xl text-sm text-slate-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

/** Calling → Settings: the business's own Exotel or Twilio account, and the rules for calls. */
export function ProviderSettings() {
  const { workspace } = useWorkspace();
  const q = useCallingSettings();
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-6">
      <Account key={`${workspace.id}-${q.data.provider.key}`} data={q.data} />
      <Rules key={workspace.id} data={q.data} />
      {q.data.inAudience > 0 && <Separate count={q.data.inAudience} />}
    </div>
  );
}

function useSaved() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  return (d: CallingSettings) => qc.setQueryData(['calling-settings', workspace.id], d);
}

function Account({ data }: { data: CallingSettings }) {
  const { workspace } = useWorkspace();
  const base = callingBase(workspace.id);
  const p = data.provider;
  const saved = useSaved();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(p.fields.map((f) => [f.key, f.value ?? ''])));
  const [removing, setRemoving] = useState(false);
  const save = useMutation({
    mutationFn: () => api.put<CallingSettings & { message: string }>(`${base}/provider`, { credentials: values }),
    onSuccess: ({ message, ...d }) => {
      saved(d);
      setValues(Object.fromEntries(d.provider.fields.map((f) => [f.key, f.value ?? ''])));
      toast.success(`Saved. ${message}`);
    },
  });
  const test = useMutation({ mutationFn: () => api.post<{ message: string }>(`${base}/provider/test`), onSuccess: (r) => toast.success(r.message) });
  const remove = useMutation({ mutationFn: () => api.delete<CallingSettings>(`${base}/provider`), onSuccess: (d) => (d && saved(d), setRemoving(false), setValues({})) });
  return (
    <Section
      title={`${p.label} account`}
      badge={p.lastError ? <Badge tone="red">Not working</Badge> : p.connected ? <Badge tone="green">Connected</Badge> : <Badge>Not connected</Badge>}
      description={`Calls go through your own ${p.label} account and ${p.label} bills you for them. Keys are stored encrypted and never shown again.`}
    >
      <form onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {p.fields.map((f) => (
            <Field key={f.key} label={f.label} htmlFor={`cp-${f.key}`} hint={f.hint} error={fieldError(save.error, f.key)}>
              {f.options ? (
                <Select id={`cp-${f.key}`} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}>
                  <option value="">Choose</option>
                  {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              ) : (
                <Input id={`cp-${f.key}`} type={f.secret ? 'password' : 'text'} autoComplete="off" placeholder={f.secret && f.saved ? 'Saved. Type to replace.' : undefined} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              )}
            </Field>
          ))}
        </div>
        {(save.error ?? test.error ?? remove.error) && <div className="mt-4"><Alert>{errorMessage(save.error ?? test.error ?? remove.error)}</Alert></div>}
        {!save.error && !test.error && p.lastError && <div className="mt-4"><Alert>{p.lastError}</Alert></div>}
        {!data.publicUrlReady && p.key !== 'sandbox' && <div className="mt-4"><Alert tone="info">The server has no public https address yet, so {p.label} cannot report call results straight away. Ask your platform admin to set the Public API URL.</Alert></div>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button type="submit" loading={save.isPending}>Save and check keys</Button>
          {p.connected && <Button type="button" variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button>}
          {p.connected && <Button type="button" variant="ghost" onClick={() => setRemoving(true)}>Remove account</Button>}
          {p.testedAt && <span className="text-xs text-slate-500">Last checked {when(p.testedAt)}</span>}
        </div>
      </form>
      {removing && (
        <ConfirmDialog title={`Remove the ${p.label} account?`} confirmLabel="Remove" loading={remove.isPending} onConfirm={() => remove.mutate()} onClose={() => setRemoving(false)}>
          Calls stop working until new keys are saved, and recordings made through this account can no longer be played here. The call log stays.
        </ConfirmDialog>
      )}
    </Section>
  );
}

function Rules({ data }: { data: CallingSettings }) {
  const { workspace } = useWorkspace();
  const saved = useSaved();
  const toast = useToast();
  const [v, setV] = useState(data.voice);
  const [confirmed, setConfirmed] = useState(false);
  const turningOn = v.record && !data.voice.record;
  const save = useMutation({
    mutationFn: () => api.put<CallingSettings>(`${callingBase(workspace.id)}/rules`, { ...v, recordingConfirmed: confirmed }),
    onSuccess: (d) => (saved(d), setV(d.voice), toast.success('Calling rules saved.')),
  });
  const row = 'flex items-start gap-3 text-sm';
  return (
    <Section title="Recording, consent and calling hours" description="These rules apply to every call made from here. Someone marked “Do not call”, or who said no to calls, can never be called.">
      <form className="space-y-5" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className={row}>
          <Toggle checked={v.record} onChange={(record) => setV({ ...v, record })} label="Record calls" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-ink">Record calls</p>
            <p className="text-slate-500">Leads who refused recording are called without it.</p>
            {v.record && (
              <div className="mt-3 max-w-xl space-y-3">
                {data.provider.key === 'exotel' ? (
                  <Field label="Announcement audio (link)" htmlFor="vr-audio" hint="An MP3 or WAV the customer hears before you are connected. Without it, tell the customer yourself." error={fieldError(save.error, 'announcementAudioUrl')}>
                    <Input id="vr-audio" type="url" placeholder="https://" value={v.announcementAudioUrl} onChange={(e) => setV({ ...v, announcementAudioUrl: e.target.value })} />
                  </Field>
                ) : (
                  <Field label="Announcement" htmlFor="vr-text" hint="Read out to the customer before you are connected." error={fieldError(save.error, 'announcementText')}>
                    <Input id="vr-text" maxLength={300} value={v.announcementText} onChange={(e) => setV({ ...v, announcementText: e.target.value })} />
                  </Field>
                )}
                {turningOn && (
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                    <span>I confirm that our customers are told that calls are recorded, as the law requires.{fieldError(save.error, 'recordingConfirmed') && <span className="block text-xs text-red-600">{fieldError(save.error, 'recordingConfirmed')}</span>}</span>
                  </label>
                )}
              </div>
            )}
          </div>
        </div>
        <div className={row}>
          <Toggle checked={v.requireConsent} onChange={(requireConsent) => setV({ ...v, requireConsent })} label="Only call people who agreed" />
          <div><p className="font-medium text-ink">Only call people who agreed</p><p className="text-slate-500">A lead can be called once “Agreed to calls” is set on it.</p></div>
        </div>
        <div className={row}>
          <Toggle checked={v.hours.enabled} onChange={(enabled) => setV({ ...v, hours: { ...v.hours, enabled } })} label="Calling hours" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-ink">Only call during these hours</p>
            <p className="text-slate-500">In your business time zone, {workspace.timezone}.</p>
            {v.hours.enabled && (
              <div className="mt-2 flex items-center gap-2">
                <Input type="time" className="w-32" aria-label="From" value={v.hours.start} onChange={(e) => setV({ ...v, hours: { ...v.hours, start: e.target.value } })} />
                <span className="text-slate-500">to</span>
                <Input type="time" className="w-32" aria-label="To" value={v.hours.end} onChange={(e) => setV({ ...v, hours: { ...v.hours, end: e.target.value } })} />
              </div>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-500">In India, check promotional lists against the DND registry before importing them, and mark registered numbers “Do not call”.</p>
        {save.error && <Alert>{errorMessage(save.error)}</Alert>}
        <Button type="submit" loading={save.isPending}>Save rules</Button>
      </form>
    </Section>
  );
}

function Separate({ count }: { count: number }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const run = useMutation({
    mutationFn: () => api.post<{ moved: number }>(`${callingBase(workspace.id)}/separate`),
    onSuccess: (r) => {
      setAsking(false);
      toast.success(`${r.moved} number(s) now live only in Calling.`);
      void qc.invalidateQueries();
    },
  });
  return (
    <Section title="Calling numbers still in Audience" description={`${count} number(s) came from Calling before the two lists were separate, and never used WhatsApp. Hide them from Audience and campaigns; they stay in Calling with their full history.`}>
      <Button variant="secondary" onClick={() => setAsking(true)}>Hide {count} from Audience</Button>
      {asking && (
        <ConfirmDialog title={`Hide ${count} number(s) from Audience?`} danger={false} confirmLabel="Hide from Audience" loading={run.isPending} onConfirm={() => run.mutate()} onClose={() => setAsking(false)}>
          They leave Audience, campaigns and contact counts. You can bring any of them back with “Add to Audience” on the lead.
          {run.error && <div className="mt-3"><Alert>{errorMessage(run.error)}</Alert></div>}
        </ConfirmDialog>
      )}
    </Section>
  );
}
