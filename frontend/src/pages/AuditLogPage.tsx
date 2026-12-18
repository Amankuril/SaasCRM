import { useInfiniteQuery } from '@tanstack/react-query';
import { Bot, CreditCard, FileText, Megaphone, MessageCircle, ScrollText, Search, Settings, Users, Workflow, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, EmptyState, Input, PageHeader, Spinner, LoadError, cn } from '../components/ui';
import { api } from '../lib/api';
import { formatDate } from '../lib/options';
import { useWorkspace } from '../layouts/workspaceContext';

interface AuditItem {
  id: string;
  action: string;
  metadata?: Record<string, unknown> | null;
  actor: { name: string; email: string } | null;
  createdAt: string;
}

interface AuditPage {
  items: AuditItem[];
  nextCursor: string | null;
}

const CATEGORIES: { key: string; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'whatsapp', label: 'WhatsApp' },
  { key: 'templates', label: 'Templates' },
  { key: 'flows', label: 'Automations' },
  { key: 'campaigns', label: 'Broadcasts' },
  { key: 'team', label: 'Team' },
  { key: 'contacts', label: 'Contacts' },
  { key: 'settings', label: 'Settings & billing' },
];

/** Icon and colour per kind of change, from the action prefix. */
function kindOf(action: string): { icon: LucideIcon; tone: string } {
  const p = action.replace(/^admin\./, '').split('.')[0]!;
  if (p === 'whatsapp') return { icon: MessageCircle, tone: action.includes('lost') || action.includes('disconnected') ? 'bg-red-50 text-red-600' : 'bg-brand-50 text-brand-700' };
  if (p === 'template') return { icon: FileText, tone: 'bg-sky-50 text-sky-700' };
  if (['flow', 'auto_reply', 'sequence', 'reminder', 'reminders', 'form'].includes(p)) return { icon: Workflow, tone: 'bg-violet-50 text-violet-700' };
  if (p === 'ai') return { icon: Bot, tone: 'bg-violet-50 text-violet-700' };
  if (['campaign', 'contact_list'].includes(p)) return { icon: Megaphone, tone: 'bg-amber-50 text-amber-700' };
  if (['member', 'invitation'].includes(p)) return { icon: Users, tone: 'bg-slate-100 text-slate-700' };
  if (p === 'billing') return { icon: CreditCard, tone: 'bg-slate-100 text-slate-700' };
  return { icon: Settings, tone: 'bg-slate-100 text-slate-700' };
}

const REASON: Record<string, string> = {
  token_expired: 'the access token expired',
  access_revoked: 'access was removed in Meta',
  number_changed: 'the number was moved or deleted in Meta',
  unknown: 'WhatsApp rejected the saved credentials',
};

function describe(item: AuditItem): string {
  // Entries saved without metadata come back without the field (Mongoose drops empty objects).
  const m = (item.metadata ?? {}) as Record<string, string | undefined>;
  switch (item.action) {
    case 'workspace.created':
      return 'created the workspace';
    case 'workspace.updated':
      return `updated workspace settings (${Object.keys((m.after as unknown as object) ?? {}).join(', ')})`;
    case 'member.invited':
      return `invited ${m.email} as ${m.role}`;
    case 'invitation.revoked':
      return `revoked the invitation for ${m.email}`;
    case 'invitation.accepted':
      return `joined the workspace as ${m.role}`;
    case 'member.role_changed':
      return `changed a member's role from ${m.from} to ${m.to}`;
    case 'member.removed':
      return `removed a ${m.role} from the workspace`;
    case 'member.left':
      return 'left the workspace';
    case 'whatsapp.connection_lost':
      return `WhatsApp disconnected${m.displayPhoneNumber ? ` (${m.displayPhoneNumber})` : ''}: ${REASON[m.reason ?? 'unknown'] ?? REASON.unknown}`;
    case 'whatsapp.connected':
      return `connected WhatsApp${m.displayPhoneNumber ? ` (${m.displayPhoneNumber})` : ''}`;
    case 'whatsapp.disconnected':
      return `disconnected WhatsApp${m.displayPhoneNumber ? ` (${m.displayPhoneNumber})` : ''}`;
    case 'admin.workspace_status_changed':
      return `(platform admin) changed workspace status from ${m.from} to ${m.to}`;
    default:
      // "template.submitted" -> "template submitted: order_ready"
      return `${item.action.replace(/^admin\./, '(platform admin) ').replace(/[._]/g, ' ').replace(/\bwhatsapp\b/gi, 'WhatsApp').replace(/\bai\b/g, 'AI').replace(/\bapi\b/g, 'API')}${m.name ? `: ${m.name}` : ''}`;
  }
}

export function AuditLogPage() {
  const { workspace } = useWorkspace();
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const term = q.trim();
  const query = useInfiniteQuery({
    queryKey: ['audit', workspace.id, category, term],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '30' });
      if (pageParam) params.set('before', pageParam);
      if (category) params.set('category', category);
      if (term) params.set('q', term);
      return api.get<AuditPage>(`/workspaces/${workspace.id}/audit-logs?${params}`);
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: (prev) => prev,
  });

  const items = query.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader title="Audit log" description="A record of sensitive changes in this workspace." />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <Input aria-label="Search the audit log" placeholder="Search by person or change" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
        </div>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Type of change">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              role="tab"
              aria-selected={category === c.key}
              onClick={() => setCategory(c.key)}
              className={cn('h-8 rounded-lg px-3 text-sm', category === c.key ? 'bg-surface font-medium text-ink ring-1 ring-slate-300' : 'text-slate-600 hover:bg-slate-200/50')}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <Card>
        {query.isPending ? (
          <Spinner />
        ) : query.error ? (
            <LoadError error={query.error} what="this list" onRetry={() => void query.refetch()} />
          ) : items.length === 0 ? (
          <EmptyState icon={<ScrollText className="size-5" />} title={category || term ? 'Nothing matches' : 'No activity yet'} />
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((item) => {
              const kind = kindOf(item.action);
              const text = describe(item);
              return (
                <li key={item.id} className="flex items-start gap-3 px-5 py-3 text-sm">
                  <span className={cn('mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full', kind.tone)}>
                    <kind.icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-slate-800">
                      <span className="font-medium">{item.actor?.name ?? 'System'}</span> <span className="text-slate-600">{text}</span>
                    </span>
                    <span className="block truncate text-xs text-slate-500">{item.actor ? item.actor.email : 'Automatic, no person involved'}</span>
                  </span>
                  <time className="shrink-0 text-xs whitespace-nowrap text-slate-500" dateTime={item.createdAt}>
                    {formatDate(item.createdAt, true)}
                  </time>
                </li>
              );
            })}
          </ul>
        )}
        {query.hasNextPage && (
          <div className="border-t border-slate-100 p-3 text-center">
            <Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              Load more
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}
