import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../components/feedback';
import { Button, Card, Field, Input, Select, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type AiSettings } from '../../lib/api';
import { textarea, type AiConfig, type SetConfig, type Studio } from './shared';

type Props = { form: AiConfig; set: SetConfig; error: unknown; studio: Studio };

/** The facts customers ask for most. */
export function ProfileTab({ form, set, error, studio }: Props) {
  return (
    <Card className="space-y-5 p-5">
      <p className="text-sm text-slate-600">Fill in what you know. The assistant uses every field as a source, and says it does not know when a field is empty.</p>
      <Field label="About your business" htmlFor="ai-ctx" error={fieldError(error, 'businessContext')}>
        <textarea id="ai-ctx" rows={3} maxLength={2000} className={textarea} value={form.businessContext} onChange={(e) => set({ businessContext: e.target.value })} />
      </Field>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {studio.profileFields.map((f) => (
          <Field key={f.key} label={f.label} htmlFor={`p-${f.key}`} error={fieldError(error, `profile.${f.key}`)}>
            <textarea id={`p-${f.key}`} rows={4} maxLength={3000} className={textarea} value={form.profile[f.key] ?? ''} onChange={(e) => set({ profile: { ...form.profile, [f.key]: e.target.value } })} />
          </Field>
        ))}
      </div>
    </Card>
  );
}

export const LANGUAGES = [['auto', 'The language the customer writes in'], ['Hinglish', 'Hinglish'], ['Hindi', 'Hindi'], ['English', 'English']] as const;

export function BehaviourTab({ form, set, error, studio, settings, provider }: Props & { settings: AiSettings; provider: string }) {
  const known = LANGUAGES.some(([v]) => v === form.language);
  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card className="space-y-4 p-5">
          <h2 className="text-sm font-semibold text-ink">How it talks</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field label="Assistant name" htmlFor="ai-name" error={fieldError(error, 'name')}><Input id="ai-name" maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <Field label="Language" htmlFor="ai-lang">
              <Select id="ai-lang" value={form.language} onChange={(e) => set({ language: e.target.value })}>
                {LANGUAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                {!known && <option value={form.language}>{form.language}</option>}
              </Select>
            </Field>
            <Field label="Tone" htmlFor="ai-tone">
              <Select id="ai-tone" value={form.tone} onChange={(e) => set({ tone: e.target.value as AiConfig['tone'] })}>
                <option value="friendly">Friendly</option>
                <option value="professional">Professional</option>
                <option value="concise">Concise</option>
              </Select>
            </Field>
          </div>
          <Field label="Extra instructions" htmlFor="ai-ins" hint="For example: Offer a demo class when someone asks about a course." error={fieldError(error, 'instructions')}>
            <textarea id="ai-ins" rows={4} maxLength={4000} className={textarea} value={form.instructions} onChange={(e) => set({ instructions: e.target.value })} />
          </Field>
          <Field label="Never say" htmlFor="ai-never" hint="Words and phrases. An answer that contains one is not sent.">
            <Chips id="ai-never" min={2} max={100} value={form.neverSay} onChange={(neverSay) => set({ neverSay })} placeholder="Type a phrase, press Enter" />
          </Field>
          <div className="flex items-start gap-3">
            <Toggle label="Tell customers their own dues and appointments" checked={form.shareRecords} onChange={(shareRecords) => set({ shareRecords })} />
            <span>
              <span className="block text-sm font-medium text-slate-800">Tell customers their own dues and appointments</span>
              <span className="block text-xs text-slate-500">Only for the WhatsApp number that is writing, and only when the amount matches your records.</span>
            </span>
          </div>
        </Card>
        <Card className="space-y-4 p-5">
          <h2 className="text-sm font-semibold text-ink">When a person takes over</h2>
          <Field label="Hand over in these cases" htmlFor="ai-rules" hint="For example: Fee discounts, complaints, admission after the last date." error={fieldError(error, 'handoffRules')}>
            <textarea id="ai-rules" rows={3} maxLength={2000} className={textarea} value={form.handoffRules} onChange={(e) => set({ handoffRules: e.target.value })} />
          </Field>
          <Field label="Words that go straight to a person" htmlFor="ai-kw"><Chips id="ai-kw" min={1} max={40} value={form.escalationKeywords} onChange={(escalationKeywords) => set({ escalationKeywords })} placeholder="Type a word, press Enter" /></Field>
          <Field label="Message when handing over" htmlFor="ai-ho" error={fieldError(error, 'handoffMessage')}><Input id="ai-ho" maxLength={500} value={form.handoffMessage} onChange={(e) => set({ handoffMessage: e.target.value })} /></Field>
          <Field label="Message if the AI is unavailable" htmlFor="ai-fb" error={fieldError(error, 'fallbackMessage')}><Input id="ai-fb" maxLength={500} value={form.fallbackMessage} onChange={(e) => set({ fallbackMessage: e.target.value })} /></Field>
          <Field label="Most automatic replies in one conversation" htmlFor="ai-max" error={fieldError(error, 'maxRepliesPerConversation')}>
            <Input id="ai-max" className="w-28" type="number" min={1} max={50} value={form.maxRepliesPerConversation} onChange={(e) => set({ maxRepliesPerConversation: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })} />
          </Field>
        </Card>
      </div>
      <div className="space-y-6">
        <Card className="space-y-3 p-5 text-sm">
          <h2 className="flex items-center gap-2 font-semibold text-ink"><ShieldCheck className="size-4" /> Rules nobody can change</h2>
          <ul className="list-disc space-y-1.5 pl-4 text-slate-600">{studio.platformRules.map((r) => <li key={r}>{r}</li>)}</ul>
        </Card>
        <ModelCard form={form} set={set} settings={settings} provider={provider} />
      </div>
    </div>
  );
}

function ModelCard({ form, set, settings, provider }: { form: AiConfig; set: SetConfig; settings: AiSettings; provider: string }) {
  const { workspace } = useWorkspace();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [apiKey, setApiKey] = useState('');
  // AI runs on the platform key and is billed through the plan. Businesses only see the key field
  // when no platform key is set up (or they already added their own); platform admins always see it.
  const showKey = !!user?.isPlatformAdmin || settings.apiKey?.source === 'workspace' || (!settings.apiKey && provider !== 'sandbox');
  const save = useMutation({
    mutationFn: (key: string | null) => api.put<{ settings: AiSettings }>(`/workspaces/${workspace.id}/ai/settings`, { apiKey: key }),
    onSuccess: ({ settings: s }) => {
      setApiKey('');
      queryClient.setQueryData(['ai-settings', workspace.id], { provider, settings: s });
      toast.success('Saved');
    },
    onError: (e) => toast.error(fieldError(e, 'apiKey') ?? errorMessage(e)),
  });
  return (
    <Card className="space-y-4 p-5">
      <h2 className="text-sm font-semibold text-ink">{showKey ? 'Model and API key' : 'Model'}</h2>
      <Field label="Claude model" htmlFor="ai-model" hint="Opus is the most capable; Sonnet and Haiku are faster and cheaper.">
        <Select id="ai-model" value={form.model} onChange={(e) => set({ model: e.target.value as AiSettings['model'] })}>
          <option value="claude-opus-5-5">Claude Opus 5.5</option>
          <option value="claude-sonnet-5-5">Claude Sonnet 5.5</option>
          <option value="claude-haiku-5-5">Claude Haiku 5.5</option>
        </Select>
      </Field>
      {!showKey ? (
        <p className="text-xs text-slate-500">AI replies are included in your plan. See the AI reply allowance under Billing &amp; usage.</p>
      ) : (
        <div className="space-y-2 text-sm">
          <p className="text-slate-600">
            {settings.apiKey?.source === 'workspace' ? `Your Anthropic key ending in ${settings.apiKey.last4} is in use.` : settings.apiKey?.source === 'platform' ? 'Using the platform key.' : provider === 'sandbox' ? 'No key needed in sandbox mode.' : 'No Anthropic key yet. Add one to turn the AI on.'}
          </p>
          <Input aria-label="New API key" type="password" autoComplete="off" placeholder="sk-ant-…" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          <p className="text-xs text-slate-500">Stored encrypted and never shown again. It is used at once, without publishing.</p>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={!apiKey.trim()} loading={save.isPending} onClick={() => save.mutate(apiKey.trim())}>Save key</Button>
            {settings.apiKey?.source === 'workspace' && <Button variant="secondary" loading={save.isPending} onClick={() => save.mutate(null)}>Remove my key</Button>}
          </div>
        </div>
      )}
    </Card>
  );
}

function Chips({ id, value, onChange, placeholder, min, max }: { id: string; value: string[]; onChange: (v: string[]) => void; placeholder: string; min: number; max: number }) {
  const [text, setText] = useState('');
  const add = () => {
    const fresh = text.split(',').map((x) => x.trim()).filter((x) => x.length >= min && !value.includes(x));
    if (fresh.length) onChange([...value, ...fresh].slice(0, 30));
    setText('');
  };
  return (
    <div className="space-y-2">
      <Input id={id} maxLength={max} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pr-1 pl-2.5 text-xs text-slate-700">
              {v}
              <button type="button" className="rounded-full p-1 text-slate-500 hover:bg-slate-200" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}><X className="size-3" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
