import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LinkButton, LoadError, Select, Spinner, Toggle, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { PanelAutomationSettings } from './PanelAutomationSettings';
import { Section, areaClass } from './shared';

type Language = 'en' | 'hinglish' | 'hi';
interface PanelMessage {
  key: string;
  label: string;
  /** The ready wording. */
  texts: Record<Language, string>;
  values: string[];
  /** A sample for each value, for the preview. */
  examples: string[];
  /** The business's own wording, and how far its template for closed chats is. */
  own: { text: string; template: { status: string; rejectedReason: string | null } | null } | null;
  enabled: boolean;
  templateId: string | null;
  /** Meta has not decided about the chosen template yet. */
  waiting: boolean;
  /** Approved templates that fit this message. */
  options: { id: string; name: string; language: string }[];
}
interface PanelSettings {
  messages: PanelMessage[];
  language: Language;
  reviewUrl: string;
}
/** People write [student]; the server keeps {{student}}. */
const shown = (text: string) => text.replace(/\{\{(\w+)\}\}/g, '[$1]');
const stored = (text: string, values: string[]) => text.replace(/\[(\w+)\]/g, (all, v: string) => (values.includes(v) ? `{{${v}}}` : all));

/** WhatsApp messages the Education or Clinic panel sends: on or off, the wording, and the template for closed chats. */
export function PanelMessagesTab() {
  const { workspace, can } = useWorkspace();
  const q = useQuery({ queryKey: ['panel-settings', workspace.id], queryFn: () => api.get<PanelSettings>(`/workspaces/${workspace.id}/panel/settings`), enabled: can('fees:view') });
  if (!can('fees:view')) return <Alert tone="info">Your role cannot see these settings.</Alert>;
  return q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} onRetry={() => void q.refetch()} /> : (
    <div className="space-y-6" key={workspace.id}>
      {can('workspace:update') && <PanelAutomationSettings />}
      <MessagesForm initial={q.data} />
    </div>
  );
}

/** The ready texts have their own page under Templates. */
function StarterTemplates() {
  const { workspace } = useWorkspace();
  return (
    <Section title={tr('Ready-made templates')} description={tr('A ready text for every message below. Send them to Meta with one press; each is chosen here by itself.')}>
      <LinkButton to={`/w/${workspace.id}/templates/ready`}>{tr('Open ready-made templates')}</LinkButton>
    </Section>
  );
}

function MessagesForm({ initial }: { initial: PanelSettings }) {
  const { workspace, can, subscription } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const editable = can('workspace:update') && workspace.status !== 'suspended' && subscription.access;
  const [list, setList] = useState(initial.messages);
  const [language, setLanguage] = useState(initial.language);
  const [reviewUrl, setReviewUrl] = useState(initial.reviewUrl);
  const [saved, setSaved] = useState(initial);
  const set = (key: string, patch: Partial<PanelMessage>) => setList((now) => now.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  const keep = (d: PanelSettings) => (qc.setQueryData(['panel-settings', workspace.id], d), setSaved(d));
  const save = useMutation({
    mutationFn: () =>
      api.patch<PanelSettings>(`/workspaces/${workspace.id}/panel/settings`, {
        messages: Object.fromEntries(list.map((m) => [m.key, { enabled: m.enabled, templateId: m.templateId, own: m.own && stored(m.own.text, m.values) }])),
        language,
        reviewUrl: reviewUrl.trim(),
      }),
    onSuccess: (d) => (keep(d), void qc.invalidateQueries({ queryKey: ['panel-automations', workspace.id] }), setList(d.messages), setLanguage(d.language), setReviewUrl(d.reviewUrl), toast.success('Saved.')),
    onError: toast.error,
  });
  const submit = useMutation({
    mutationFn: (key: string) => api.post<PanelSettings>(`/workspaces/${workspace.id}/panel/messages/${key}/own-template`),
    // Other texts that are being written stay as they are.
    onSuccess: (d, key) => (keep(d), set(key, { own: d.messages.find((m) => m.key === key)?.own ?? null }), toast.success(tr('Sent to Meta for approval.'))),
    onError: toast.error,
  });
  const known = [...list.flatMap((m) => [m.key, `own.${m.key}`]), 'reviewUrl'].some((k) => fieldError(save.error, k));
  return (
    <form className="space-y-6" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <Section title={tr('Language of the messages')} description={tr('All ready texts below change to this language. Your own texts stay as you wrote them.')}>
        <div className="max-w-xs">
          <Select aria-label={tr('Language of the messages')} disabled={!editable} value={language} onChange={(e) => setLanguage(e.target.value as Language)}>
            <option value="en">{tr('English')}</option>
            <option value="hinglish">{tr('Hinglish')}</option>
            <option value="hi">{tr('Hindi')}</option>
          </Select>
        </div>
      </Section>
      {can('templates:manage') && editable && <StarterTemplates />}
      <Section title={tr('Message texts and templates')} description={tr("Use our ready text, or write your own. Within 24 hours of someone's last message this text is sent as it is. After that WhatsApp only allows a template that Meta has approved.")}>
        <ul className="divide-y divide-slate-100">
          {list.map((m) => {
            const dirty = !!m.own && stored(m.own.text, m.values).trim() !== saved.messages.find((x) => x.key === m.key)?.own?.text;
            return (
            <li key={m.key} className="space-y-3 py-5 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-4">
                <p className="min-w-0 text-sm font-medium text-ink">{tr(m.label)}</p>
                <Toggle label={tr(m.label)} checked={m.enabled} disabled={!editable} onChange={(enabled) => set(m.key, { enabled })} />
              </div>
              {m.enabled && (
                <>
                  <Wording m={m} language={language} editable={editable} error={fieldError(save.error, `own.${m.key}`)} onChange={(own) => set(m.key, { own })} />
                  {m.own && can('templates:manage') && editable && <OwnTemplate m={m} dirty={dirty} busy={submit.isPending && submit.variables === m.key} onSend={() => submit.mutate(m.key)} />}
                  {/* An approved own text needs no other template. */}
                  {(!m.own || dirty || m.own.template?.status !== 'APPROVED') && <div className="max-w-md">
                    <Field label={m.own ? tr('Until your text is approved, after 24 hours send') : tr('Template after 24 hours')} htmlFor={`pm-${m.key}`} error={fieldError(save.error, m.key)}>
                      <Select id={`pm-${m.key}`} disabled={!editable} value={m.templateId ?? ''} onChange={(e) => set(m.key, { templateId: e.target.value || null })}>
                        <option value="">{tr('None: not sent after 24 hours')}</option>
                        {m.options.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.language})
                          </option>
                        ))}
                        {m.templateId && !m.options.some((t) => t.id === m.templateId) && <option value={m.templateId}>{m.waiting ? tr('Waiting for approval by Meta') : tr('No longer approved: choose another')}</option>}
                      </Select>
                    </Field>
                  </div>}
                </>
              )}
            </li>
            );
          })}
        </ul>
      </Section>
      <Section title={tr('Google review link')} description={tr('Everyone gets the same link, for example your Google review page.')}>
        <div className="max-w-md">
          <Field label={tr('Link')} htmlFor="pm-review" error={fieldError(save.error, 'reviewUrl')}>
            <Input id="pm-review" type="url" placeholder="https://g.page/r/…" disabled={!editable} value={reviewUrl} onChange={(e) => setReviewUrl(e.target.value)} />
          </Field>
        </div>
      </Section>
      {save.error != null && !known && <div className="max-w-3xl"><Alert>{errorMessage(save.error)}</Alert></div>}
      {editable ? <div className="pointer-events-none sticky bottom-4 z-10 flex max-w-3xl justify-end pr-4 *:pointer-events-auto"><Button type="submit" loading={save.isPending}>{tr('Save')}</Button></div> : <div className="max-w-3xl"><Alert tone="info">{subscription.access ? tr('Only workspace owners and admins can change these settings.') : tr('Choose a plan to change these settings.')}</Alert></div>}
    </form>
  );
}

/** The ready text or an own one, with a look at how it arrives. */
function Wording({ m, language, editable, error, onChange }: { m: PanelMessage; language: Language; editable: boolean; error?: string; onChange: (own: PanelMessage['own']) => void }) {
  const { workspace } = useWorkspace();
  const box = useRef<HTMLTextAreaElement>(null);
  // Switching to the ready text and back does not lose what was written.
  const [draft, setDraft] = useState(m.own);
  const change = (text: string) => {
    const own = { text, template: m.own?.template ?? null };
    setDraft(own);
    onChange(own);
  };
  const text = m.own ? shown(m.own.text) : shown(m.texts[language]);
  const example = (v: string) => (v === 'business' ? workspace.name : (m.examples[m.values.indexOf(v)] ?? ''));
  const preview = text.replace(/\[(\w+)\]/g, (all, v: string) => (m.values.includes(v) ? example(v) : all));
  const strange = m.own ? [...text.matchAll(/\[(\w+)\]/g)].map((x) => x[1]!).filter((v) => !m.values.includes(v)) : [];
  const insert = (v: string) => {
    const el = box.current;
    const [from, to] = [el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length];
    change(`${text.slice(0, from)}[${v}]${text.slice(to)}`);
    requestAnimationFrame(() => (el?.focus(), el?.setSelectionRange(from + v.length + 2, from + v.length + 2)));
  };
  return (
    <div className="space-y-3">
      <div className="inline-flex rounded-full border border-slate-200 p-0.5" role="radiogroup" aria-label={tr(m.label)}>
        {([false, true] as const).map((mine) => (
          <button key={String(mine)} type="button" role="radio" aria-checked={!!m.own === mine} disabled={!editable} onClick={() => !!m.own !== mine && onChange(mine ? (draft ?? { text: shown(m.texts[language]), template: null }) : null)} className={cn('h-8 rounded-full px-4 text-sm', !!m.own === mine ? 'bg-brand-600 font-medium text-white' : 'text-slate-600 hover:bg-slate-50')}>
            {mine ? tr('My own text') : tr('Ready text')}
          </button>
        ))}
      </div>
      <div className={cn('grid gap-4', m.own && 'md:grid-cols-2')}>
        {m.own && (
          <Field label={tr('Your text')} htmlFor={`pt-${m.key}`} error={error}>
            <textarea ref={box} id={`pt-${m.key}`} rows={9} maxLength={1000} disabled={!editable} className={areaClass} value={text} onChange={(e) => change(e.target.value)} />
            {editable && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-slate-500">{tr('Put in:')}</span>
                {m.values.map((v) => (
                  <button key={v} type="button" title={example(v)} onClick={() => insert(v)} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:border-brand-600">
                    [{v}]
                  </button>
                ))}
              </div>
            )}
          </Field>
        )}
        <div className="min-w-0">
          {m.own && <p className="mb-1.5 text-sm font-medium text-slate-700">{tr('This is how it arrives')}</p>}
          <p className="max-w-md rounded-2xl rounded-tl-sm border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm break-words whitespace-pre-wrap text-slate-800">{preview}</p>
          <p className="mt-1 text-xs text-slate-500">{tr('Name, date and amount are examples.')}</p>
        </div>
      </div>
      {strange.length > 0 && <Alert>{tr('Not known here: {x}. Use the buttons under the text.', { x: strange.map((v) => `[${v}]`).join(', ') })}</Alert>}
      {m.own && m.values.includes('link') && !text.includes('[link]') && <Alert>{tr('The [link] is missing. Without it nobody can open the page or pay.')}</Alert>}
    </div>
  );
}

/** An own text goes to Meta once, so it can also be sent after 24 hours. */
function OwnTemplate({ m, dirty, busy, onSend }: { m: PanelMessage; dirty: boolean; busy: boolean; onSend: () => void }) {
  const t = dirty ? null : m.own?.template;
  const sent = t && !['REJECTED', 'DRAFT'].includes(t.status);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
      {t?.status === 'APPROVED' ? (
        <span className="text-emerald-700">{tr('Meta has approved your text. It is also sent after 24 hours.')}</span>
      ) : sent ? (
        <span>{tr('Your text is with Meta. As soon as it is approved it is also sent after 24 hours.')}</span>
      ) : (
        <>
          <Button type="button" variant="secondary" disabled={dirty} loading={busy} onClick={onSend}>
            {tr('Send my text to Meta for approval')}
          </Button>
          <span className="min-w-0 flex-1 basis-60">{dirty ? tr('Save first. Then you can send it to Meta, so it also goes out after 24 hours.') : t?.status === 'REJECTED' ? tr('Meta refused this text. Change it and send it again. {reason}', { reason: t.rejectedReason ?? '' }) : tr('Needed once, so your text also goes out after 24 hours.')}</span>
        </>
      )}
    </div>
  );
}
