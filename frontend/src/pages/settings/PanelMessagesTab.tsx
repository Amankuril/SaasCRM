import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Select, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { PanelAutomationSettings } from './PanelAutomationSettings';
import { Section } from './shared';

interface PanelMessage {
  key: string;
  label: string;
  text: string;
  values: string[];
  enabled: boolean;
  templateId: string | null;
  /** Approved templates that fit this message. */
  options: { id: string; name: string; language: string }[];
}
interface PanelSettings {
  messages: PanelMessage[];
  reviewUrl: string;
}

/** WhatsApp messages the Education or Clinic panel sends: on or off, and the template for closed chats. */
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

/** Writes a draft template for every message that has none, ready to send to Meta. */
function StarterTemplates() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [language, setLanguage] = useState('en');
  const make = useMutation({
    mutationFn: () => api.post<{ created: string[]; already: number }>(`/workspaces/${workspace.id}/panel/starter-templates`, { language }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['templates', workspace.id] }),
  });
  const r = make.data;
  return (
    <Section title={tr('Ready-made templates')} description={tr('Makes a draft template for each message below. Check them, send them to Meta for approval, and choose them here once approved.')}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Field label={tr('Language')} htmlFor="pm-lang">
            <Select id="pm-lang" value={language} onChange={(e) => (setLanguage(e.target.value), make.reset())}>
              <option value="en">{tr('English')}</option>
              <option value="hi">{tr('Hindi')}</option>
            </Select>
          </Field>
        </div>
        <Button type="button" variant="secondary" loading={make.isPending} onClick={() => make.mutate()}>{tr('Make the drafts')}</Button>
      </div>
      {make.error != null && <div className="mt-3"><Alert>{errorMessage(make.error)}</Alert></div>}
      {r && (
        <div className="mt-3">
          <Alert tone="success">
            {r.created.length ? tr('{n} drafts made.', { n: r.created.length }) : tr('All drafts were there already.')}{' '}
            <Link className="font-medium underline" to={`/w/${workspace.id}/templates`}>{tr('Open templates')}</Link>
          </Alert>
        </div>
      )}
    </Section>
  );
}

function MessagesForm({ initial }: { initial: PanelSettings }) {
  const { workspace, can, subscription } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const editable = can('workspace:update') && workspace.status !== 'suspended' && subscription.access;
  const [list, setList] = useState(initial.messages);
  const [reviewUrl, setReviewUrl] = useState(initial.reviewUrl);
  const set = (key: string, patch: Partial<PanelMessage>) => setList(list.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  const save = useMutation({
    mutationFn: () =>
      api.patch<PanelSettings>(`/workspaces/${workspace.id}/panel/settings`, {
        messages: Object.fromEntries(list.map((m) => [m.key, { enabled: m.enabled, templateId: m.templateId }])),
        reviewUrl: reviewUrl.trim(),
      }),
    onSuccess: (d) => (qc.setQueryData(['panel-settings', workspace.id], d), void qc.invalidateQueries({ queryKey: ['panel-automations', workspace.id] }), setList(d.messages), setReviewUrl(d.reviewUrl), toast.success('Saved.')),
  });
  const known = [...list.map((m) => m.key), 'reviewUrl'].some((k) => fieldError(save.error, k));
  return (
    <form className="space-y-6" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      {can('templates:manage') && editable && <StarterTemplates />}
      <Section title="Message texts and templates" description="Within 24 hours of someone's last message the text below is sent as it is. After that WhatsApp only allows an approved template, so choose one for each message you use.">
        <ul className="divide-y divide-slate-100">
          {list.map((m) => (
            <li key={m.key} className="space-y-3 py-5 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{m.label}</p>
                  <p className="mt-1 text-sm text-slate-500">{m.text.replace(/\{\{(\w+)\}\}/g, '[$1]')}</p>
                </div>
                <Toggle label={m.label} checked={m.enabled} disabled={!editable} onChange={(enabled) => set(m.key, { enabled })} />
              </div>
              {m.enabled && (
                <div className="max-w-md">
                  <Field label="Template after 24 hours" htmlFor={`pm-${m.key}`} error={fieldError(save.error, m.key)} hint={`Its values are filled in this order: ${m.values.map((v, i) => `{{${i + 1}}} ${v}`).join(', ')}`}>
                    <Select id={`pm-${m.key}`} disabled={!editable} value={m.templateId ?? ''} onChange={(e) => set(m.key, { templateId: e.target.value || null })}>
                      <option value="">None: not sent after 24 hours</option>
                      {m.options.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.language})
                        </option>
                      ))}
                      {m.templateId && !m.options.some((t) => t.id === m.templateId) && <option value={m.templateId}>No longer approved: choose another</option>}
                    </Select>
                  </Field>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Google review link" description="Everyone gets the same link, for example your Google review page.">
        <div className="max-w-md">
          <Field label="Link" htmlFor="pm-review" error={fieldError(save.error, 'reviewUrl')}>
            <Input id="pm-review" type="url" placeholder="https://g.page/r/…" disabled={!editable} value={reviewUrl} onChange={(e) => setReviewUrl(e.target.value)} />
          </Field>
        </div>
      </Section>
      {save.error && !known && <div className="max-w-3xl"><Alert>{errorMessage(save.error)}</Alert></div>}
      {editable ? <Button type="submit" loading={save.isPending}>Save</Button> : <div className="max-w-3xl"><Alert tone="info">{subscription.access ? 'Only workspace owners and admins can change these settings.' : 'Choose a plan to change these settings.'}</Alert></div>}
    </form>
  );
}
