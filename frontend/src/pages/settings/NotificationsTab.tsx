import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useToast } from '../../components/feedback';
import { Toggle } from '../../components/ui';
import { api } from '../../lib/api';
import { Section } from './shared';

const GROUPS = [
  { key: 'chats', label: 'Chats', text: 'Waiting for a person, or not assigned to anyone' },
  { key: 'leads', label: 'Leads and follow-ups', text: 'Follow-ups that are due and new leads nobody called' },
  { key: 'orders', label: 'Orders', text: 'New orders from your catalog' },
  { key: 'appointments', label: 'Appointments', text: 'Bookings in the next 24 hours' },
  { key: 'marketing', label: 'Broadcasts and templates', text: 'Failed broadcasts and reminders, rejected templates' },
  { key: 'account', label: 'Number and plan', text: 'WhatsApp disconnected, low quality, payment problems' },
];

export function NotificationsTab() {
  const { user, reload } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [n, setN] = useState(user?.notify ?? { muted: [], email: [] });
  const save = useMutation({
    mutationFn: (notify: typeof n) => api.patch('/auth/me/preferences', { notify }),
    onSuccess: async () => (await reload(), void qc.invalidateQueries({ queryKey: ['notifications'] })),
    onError: (e) => (setN(user?.notify ?? { muted: [], email: [] }), toast.error(e)),
  });
  const change = (list: 'muted' | 'email', key: string, on: boolean) => {
    const next = { ...n, [list]: on ? [...n[list], key] : n[list].filter((k) => k !== key) };
    setN(next);
    save.mutate(next);
  };
  return (
    <Section title="Notifications" description={`For you, in all your workspaces. Emails go to ${user?.email ?? 'your address'}, at most one every 30 minutes per workspace.`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-6 text-sm">
        <span />
        <span className="pb-2 text-center text-xs text-slate-500">Bell</span>
        <span className="pb-2 text-center text-xs text-slate-500">Email</span>
        {GROUPS.map((g) => (
          <div key={g.key} className="col-span-3 grid grid-cols-subgrid items-center border-t border-slate-100 py-3">
            <div><p className="font-medium text-ink">{g.label}</p><p className="text-slate-500">{g.text}</p></div>
            {g.key === 'account' ? <span className="text-xs text-slate-500">Always</span> : <Toggle checked={!n.muted.includes(g.key)} disabled={save.isPending} onChange={(on) => change('muted', g.key, !on)} label={`${g.label} in the bell`} />}
            <Toggle checked={n.email.includes(g.key)} disabled={save.isPending} onChange={(on) => change('email', g.key, on)} label={`${g.label} by email`} />
          </div>
        ))}
      </div>
    </Section>
  );
}
