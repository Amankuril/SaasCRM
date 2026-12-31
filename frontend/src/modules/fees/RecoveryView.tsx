import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge, Card, LoadError, Spinner, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { when } from '../../pages/calling/shared';
import { InvoiceDrawer } from './InvoiceDrawer';
import { fallbackText, holdText, runText, type Recovery, type RecoveryBill } from './collections';
import { dayLabel, feeMoney } from './shared';

/** What still has to come in, and what was done about it. Totals and overdue by age stand above the tabs. */
export function RecoveryView() {
  const { workspace, can } = useWorkspace();
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['fees', workspace.id, 'recovery'], queryFn: () => api.get<Recovery>(`/workspaces/${workspace.id}/fees/collections/recovery`) });
  if (q.isPending) return <Spinner />;
  if (q.error) return <LoadError error={q.error} what={tr('the recovery view')} onRetry={() => void q.refetch()} />;
  const { dueToday, held, reminders: r, autopay } = q.data;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Block title={tr('Due today')} empty={!dueToday.length && tr('Nothing left to pay today.')}>
          {dueToday.map((b) => <BillRow key={b.id} bill={b} onOpen={setOpenId} />)}
        </Block>
        <Block title={tr('Promises and pauses')} empty={!held.length && tr('No promises and no paused reminders.')}>
          {held.map((b) => (
            <BillRow key={b.id} bill={b} onOpen={setOpenId} badge={b.broken ? <Badge tone="red">{tr('Promise missed')}</Badge> : undefined}>
              {[holdText(b), b.note].filter(Boolean).join('. ')}
            </BillRow>
          ))}
        </Block>
      </div>

      <Block
        title={tr('Reminders, last 30 days')}
        action={can('workspace:update') && <Link className="text-sm font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/settings?tab=panel`}>{tr('Reminder settings')}</Link>}
        lead={
          <dl className="grid grid-cols-2 gap-4 px-4 pb-4 sm:grid-cols-4">
            {([['Messages sent', r.sent], ['Not sent', r.notSent], ['Call tasks', r.calls], ['Owner alerts', r.alerts]] as const).map(([label, n]) => (
              <div key={label}>
                <dt className="text-xs text-slate-500">{tr(label)}</dt>
                <dd className={cn('mt-0.5 text-lg font-medium tabular-nums', label === 'Not sent' && n > 0 ? 'text-red-600' : 'text-ink')}>{n}</dd>
              </div>
            ))}
          </dl>
        }
        empty={!r.runs.length && tr('No automatic reminders yet. They are off until the owner switches them on.')}
      >
        {r.runs.map((x) => {
          const s = runText(x);
          return (
            <li key={x.id}>
              <button type="button" className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50" onClick={() => setOpenId(x.invoiceId)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{x.subjectName}</span>
                  <span className="block text-xs text-slate-500">{[x.title, x.reason].filter(Boolean).join(' · ')}</span>
                </span>
                <span className="shrink-0 text-right">
                  <Badge tone={s.tone}>{s.text}</Badge>
                  <span className="mt-1 block text-xs text-slate-500">{when(x.at)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </Block>

      {(autopay.approved > 0 || autopay.underWay > 0 || autopay.failed.length > 0) && (
        <Block title={tr('Failed AutoPay, last 30 days')} lead={<p className="px-4 pb-4 text-sm text-slate-500">{tr(autopay.underWay === 1 ? '{approved} approved. {underWay} debit under way.' : '{approved} approved. {underWay} debits under way.', { approved: autopay.approved, underWay: autopay.underWay })}</p>} empty={!autopay.failed.length && tr('No failed debits.')}>
          {autopay.failed.map((c) => (
            <BillRow key={c.id} bill={c.bill} amount={c.amount} onOpen={setOpenId}>
              {[when(c.at), c.reason, fallbackText(c)].filter(Boolean).join(' · ')}
            </BillRow>
          ))}
        </Block>
      )}
      {openId && <InvoiceDrawer key={openId} id={openId} onOpen={setOpenId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function Block({ title, action, lead, empty, children }: { title: string; action?: ReactNode; lead?: ReactNode; empty: string | false; children: ReactNode }) {
  return (
    <Card className="min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4">
        <h2 className="font-medium text-ink">{title}</h2>
        {action}
      </div>
      {lead}
      {empty ? <p className="border-t border-slate-100 px-4 py-4 text-sm text-slate-500">{empty}</p> : <ul className="max-h-112 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 text-sm">{children}</ul>}
    </Card>
  );
}

function BillRow({ bill: b, amount = b.balance, badge, onOpen, children }: { bill: RecoveryBill; amount?: number; badge?: ReactNode; onOpen: (id: string) => void; children?: ReactNode }) {
  return (
    <li>
      <button type="button" className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50" onClick={() => onOpen(b.id)}>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink">{b.subjectName}</span>
          <span className="block truncate text-xs text-slate-500">{tr('{title} · due {date}', { title: b.title, date: dayLabel(b.dueDate) })}</span>
          {children && <span className="mt-1 block text-xs text-slate-600">{children}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <span className="font-medium text-ink tabular-nums">{feeMoney(amount, b.currency)}</span>
          {badge}
        </span>
      </button>
    </li>
  );
}
