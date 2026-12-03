import { useQuery } from '@tanstack/react-query';
import { Badge, Field, Input, Select } from '../../components/ui';
import { api, type LeadRow, type LeadTemplate } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';

export const MODE_OPTIONS = [
  { value: 'draft', label: 'Draft only', hint: 'The AI draft waits in the Team Inbox for a person to approve.' },
  { value: 'auto', label: 'Auto-send', hint: 'Sends the approved template below as soon as the lead arrives.' },
  { value: 'off', label: 'Contact only', hint: 'Creates the contact and tags, sends nothing.' },
] as const;

/** Placeholders a template variable can use; filled per lead. */
export const PLACEHOLDERS = [
  { value: '{first_name}', label: 'First name' },
  { value: '{name}', label: 'Full name' },
  { value: '{form}', label: 'Form name' },
  { value: '{business}', label: 'Business name' },
];

export function useLeadTemplates() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['lead-templates', workspace.id], queryFn: () => api.get<{ templates: LeadTemplate[] }>(`/workspaces/${workspace.id}/facebook-ads/lead-templates`) });
}

/** What happened on WhatsApp for a lead, in words. */
export function LeadWaBadge({ lead }: { lead: Pick<LeadRow, 'waStatus' | 'messageStatus' | 'status'> }) {
  if (lead.status === 'failed') return <Badge tone="red">Not processed</Badge>;
  if (lead.status !== 'done') return <Badge tone="blue">Processing…</Badge>;
  if (lead.waStatus === 'queued') {
    const s = lead.messageStatus;
    if (s === 'failed') return <Badge tone="red">Failed</Badge>;
    if (s === 'read') return <Badge tone="green">Read</Badge>;
    if (s === 'delivered') return <Badge tone="green">Delivered</Badge>;
    return <Badge tone="green">Sent</Badge>;
  }
  const map: Record<string, { label: string; tone: 'gray' | 'amber' | 'red' | 'blue' }> = {
    draft: { label: 'Draft to approve', tone: 'amber' },
    no_template: { label: 'Needs a template', tone: 'amber' },
    spam: { label: 'Skipped: spam', tone: 'gray' },
    no_phone: { label: 'No valid phone', tone: 'gray' },
    opted_out: { label: 'Opted out', tone: 'gray' },
    off: { label: 'Not messaged', tone: 'gray' },
    failed: { label: 'Failed', tone: 'red' },
    none: { label: '—', tone: 'gray' },
  };
  const m = map[lead.waStatus] ?? map.none!;
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function QualityBadge({ score, spam }: { score: number | null; spam: boolean | null }) {
  if (spam) return <Badge tone="red">Spam</Badge>;
  if (score === null) return <span className="text-slate-400">—</span>;
  const tone = score >= 70 ? 'green' : score >= 40 ? 'amber' : 'gray';
  return (
    <span className="inline-flex items-center gap-2">
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <span className={tone === 'green' ? 'block h-full bg-brand-600' : tone === 'amber' ? 'block h-full bg-amber-500' : 'block h-full bg-slate-400'} style={{ width: `${score}%` }} />
      </span>
      <span className="text-sm tabular-nums text-slate-700">{score}</span>
    </span>
  );
}

/** Template choice plus one value per body variable ({first_name} etc. allowed). */
export function TemplateParams({
  idPrefix,
  templates,
  templateId,
  params,
  onChange,
  error,
}: {
  idPrefix: string;
  templates: LeadTemplate[];
  templateId: string | null;
  params: string[];
  onChange: (templateId: string | null, params: string[]) => void;
  error?: string;
}) {
  const usable = templates.filter((t) => !t.problem);
  const chosen = templates.find((t) => t.id === templateId) ?? null;
  return (
    <div className="space-y-3">
      <Field label="Template" htmlFor={`${idPrefix}-template`} error={error} hint={usable.length ? 'WhatsApp needs an approved template for the first message to a new lead.' : 'No usable approved template yet. Create one with only text variables in the body.'}>
        <Select
          id={`${idPrefix}-template`}
          value={templateId ?? ''}
          invalid={!!error}
          onChange={(e) => {
            const t = templates.find((x) => x.id === e.target.value) ?? null;
            onChange(t?.id ?? null, t ? Array.from({ length: t.variables }, (_, i) => params[i] || (i === 0 ? '{first_name}' : '')) : []);
          }}
        >
          <option value="">Choose a template…</option>
          {usable.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.language})
            </option>
          ))}
        </Select>
      </Field>
      {chosen && (
        <>
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm whitespace-pre-wrap text-slate-700">{chosen.body}</p>
          {Array.from({ length: chosen.variables }, (_, i) => (
            <div key={i} className="flex items-center gap-2">
              <label htmlFor={`${idPrefix}-var-${i}`} className="w-12 shrink-0 font-mono text-xs text-slate-500">{`{{${i + 1}}}`}</label>
              <Input id={`${idPrefix}-var-${i}`} value={params[i] ?? ''} onChange={(e) => onChange(templateId, params.map((p, j) => (j === i ? e.target.value : p)))} placeholder="{first_name}" list={`${idPrefix}-placeholders`} />
            </div>
          ))}
          <datalist id={`${idPrefix}-placeholders`}>
            {PLACEHOLDERS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </datalist>
          <p className="text-xs text-slate-500">Use {PLACEHOLDERS.map((p) => p.value).join(', ')} to fill each lead's details.</p>
        </>
      )}
    </div>
  );
}
