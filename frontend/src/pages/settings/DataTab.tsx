import { useMutation } from '@tanstack/react-query';
import { ChevronRight, Download } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Button, Select, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type Permission } from '../../lib/api';
import { Section } from './shared';

const TOOLS: { to: string; label: string; text: string; permission?: Permission }[] = [
  { to: 'developer', label: 'API keys and webhooks', text: 'Connect your own software', permission: 'developer:manage' },
  { to: 'audit', label: 'Activity log', text: 'Who changed what, and when', permission: 'audit:read' },
  { to: 'calling/settings', label: 'Calling', text: 'Provider, API key, calling hours and recording', permission: 'calling:manage' },
  { to: 'catalog?tab=settings', label: 'Catalog and payments', text: 'Meta catalog, order updates, payment', permission: 'catalog:manage' },
  { to: 'whatsapp', label: 'WhatsApp number', text: 'Connection, profile and limits' },
];

export function DataTab() {
  const { workspace, can } = useWorkspace();
  const base = `/workspaces/${workspace.id}`;
  const [days, setDays] = useState('90');
  const get = useMutation({ mutationFn: ([path, name]: [string, string]) => api.download(path, name) });
  const files: [string, string, string, string][] = [
    ['Contacts', 'Everyone in Audience, with tags and fields', `${base}/contacts/export`, 'contacts.csv'],
    ['Orders', 'All orders with items and payment', `${base}/orders/export`, 'orders.csv'],
    ...(can('calling:view') ? ([['Calling leads', 'Leads with status and last call', `${base}/rmdialer/leads?format=csv`, 'leads.csv']] as [string, string, string, string][]) : []),
  ];
  return (
    <div className="space-y-6">
      {can('contacts:export') && (
        <Section title="Export your data" description="CSV files that open in Excel or Google Sheets. Each download is noted in the activity log.">
          <ul className="divide-y divide-slate-100 text-sm">
            {files.map(([label, text, path, name]) => (
              <li key={label} className="flex items-center justify-between gap-3 py-3">
                <div><p className="font-medium text-ink">{label}</p><p className="text-slate-500">{text}</p></div>
                <Button variant="secondary" aria-label={`Download ${label}`} loading={get.isPending && get.variables[0] === path} onClick={() => get.mutate([path, name])}><Download className="size-4" /> Download</Button>
              </li>
            ))}
            <li className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div><p className="font-medium text-ink">Chats</p><p className="text-slate-500">Every message with time and status</p></div>
              <div className="flex gap-2">
                <Select aria-label="Period" className="w-36" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="366">Last year</option></Select>
                <Button variant="secondary" aria-label="Download Chats" loading={get.isPending && get.variables[1] === 'messages.csv'} onClick={() => get.mutate([`${base}/settings/export/messages?days=${days}`, 'messages.csv'])}><Download className="size-4" /> Download</Button>
              </div>
            </li>
          </ul>
          {get.error && <Alert>{errorMessage(get.error)}</Alert>}
        </Section>
      )}
      <Section title="More settings">
        <ul className="divide-y divide-slate-100 text-sm">
          {TOOLS.filter((t) => !t.permission || can(t.permission)).map((t) => (
            <li key={t.to}>
              <Link to={`/w/${workspace.id}/${t.to}`} className="flex items-center justify-between gap-3 py-3 hover:bg-slate-50"><span><span className="block font-medium text-ink">{t.label}</span><span className="text-slate-500">{t.text}</span></span><ChevronRight className="size-4 shrink-0 text-slate-400" /></Link>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
