import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ReceiptIndianRupee } from 'lucide-react';
import { Link } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Card, Toggle } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import type { StepKey } from '../../modules/fees/collections';

interface Step {
  key: StepKey;
  enabled: boolean;
  days: number;
}
interface Settings {
  reminders: { enabled: boolean; steps: Step[]; extra: Step[] };
}

/** The same settings as under Settings, Automations: fee reminders have one home and are shown here too. */
function useFeeReminders() {
  const { workspace, can } = useWorkspace();
  const allowed = workspace.panel !== 'general' && can('workspace:update');
  return useQuery({ queryKey: ['collection-settings', workspace.id], queryFn: () => api.get<Settings>(`/workspaces/${workspace.id}/fees/collections/settings`), enabled: allowed });
}

const stepText = (s: Step): string => (s.days === 0 ? tr('on the due date') : s.days < 0 ? tr('{n} days before', { n: -s.days }) : tr('{n} days after', { n: s.days }));

/** Switch and steps of the automatic fee reminders, on the Date reminders page. */
export function FeeReminders() {
  const { workspace, subscription } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const q = useFeeReminders();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.patch<Settings>(`/workspaces/${workspace.id}/fees/collections/settings`, { reminders: { enabled, steps: q.data!.reminders.steps.map(({ key, enabled: on, days }) => ({ key, enabled: on, days })) } }),
    onSuccess: (d) => {
      client.setQueryData(['collection-settings', workspace.id], d);
      toast.success(d.reminders.enabled ? tr('Fee reminders are on.') : tr('Fee reminders are off.'));
    },
    onError: toast.error,
  });
  if (!q.data) return null;
  const { enabled, steps, extra } = q.data.reminders;
  const messages = [...steps, ...extra].filter((s) => s.enabled && ['early', 'before', 'due', 'after', 'late'].includes(s.key)).sort((a, b) => a.days - b.days);
  const education = workspace.panel === 'education';
  return (
    <Card className="mb-8 flex flex-wrap items-center gap-4 p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-700">
        <ReceiptIndianRupee className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-sm font-semibold text-ink">{education ? tr('Automatic fee reminders') : tr('Automatic bill reminders')}</p>
        <p className="text-sm text-slate-600">{enabled ? tr('Sent {steps}. They stop by themselves when the bill is paid.', { steps: messages.map(stepText).join(', ') || tr('never: every message is off') }) : tr('Off. Bills in this app get no reminder by themselves.')}</p>
        <p className="mt-1 flex flex-wrap gap-x-4 text-sm">
          <Link className="font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/settings?tab=panel`}>
            {tr('Change the days')}
          </Link>
          <Link className="font-medium text-brand-700 hover:underline" to={`/w/${workspace.id}/fees?tab=recovery`}>
            {tr('See what was sent')}
          </Link>
        </p>
      </div>
      <Toggle label={tr('Automatic fee reminders')} checked={enabled} disabled={toggle.isPending || !subscription.access || !subscription.features.fees || workspace.status === 'suspended'} onChange={(v) => toggle.mutate(v)} />
    </Card>
  );
}

/** A second reminder for money that the fee reminders already ask for would reach the parent twice. */
export function DoubleReminderWarning({ category }: { category: string }) {
  const { workspace } = useWorkspace();
  const q = useFeeReminders();
  if (workspace.panel === 'general' || !['payments', 'installments'].includes(category)) return null;
  return (
    <div className="mb-6">
      <Alert tone="info">
        {q.data?.reminders.enabled ? tr('Fee reminders are on: every unpaid bill in this app already gets its own messages. Use this page only for money that has no bill here, or people are reminded twice.') : tr('For fees with a bill in this app, switch on the automatic fee reminders instead: they stop when the bill is paid. This page does not know about payments.')}{' '}
        <Link className="font-medium underline" to={`/w/${workspace.id}/reminders`}>
          {tr('Open fee reminders')}
        </Link>
      </Alert>
    </div>
  );
}
