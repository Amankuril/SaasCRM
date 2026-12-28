import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, LoadError, Spinner, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { CannedRepliesDialog } from '../inbox/ChatTools';
import { Section, areaClass } from './shared';

interface Rules {
  /** Sunday first. */
  hours: { enabled: boolean; days: { open: boolean; from: string; to: string }[] };
  away: { enabled: boolean; text: string };
  optOut: { words: string[]; confirm: boolean; text: string };
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function MessagesTab() {
  const { workspace } = useWorkspace();
  const [canned, setCanned] = useState(false);
  const q = useQuery({ queryKey: ['messaging-rules', workspace.id], queryFn: () => api.get<Rules>(`/workspaces/${workspace.id}/settings/messaging`) });
  return (
    <div className="space-y-6">
      {q.isPending ? <Spinner /> : q.error ? <LoadError error={q.error} onRetry={() => void q.refetch()} /> : <RulesForm key={workspace.id} rules={q.data} />}
      <Section title="Quick replies" description="Saved answers. Type / in a chat to insert one.">
        <Button variant="secondary" onClick={() => setCanned(true)}>Manage quick replies</Button>
      </Section>
      {canned && <CannedRepliesDialog onClose={() => setCanned(false)} />}
    </div>
  );
}

function RulesForm({ rules }: { rules: Rules }) {
  const { workspace, can } = useWorkspace();
  const qc = useQueryClient();
  const toast = useToast();
  const editable = can('workspace:update') && workspace.status !== 'suspended';
  const [r, setR] = useState(rules);
  const [words, setWords] = useState(rules.optOut.words.join(', '));
  const save = useMutation({
    mutationFn: () => api.put<Rules>(`/workspaces/${workspace.id}/settings/messaging`, { ...r, optOut: { ...r.optOut, words: words.split(/[,\n]/).map((w) => w.trim()).filter(Boolean) } }),
    onSuccess: (d) => (qc.setQueryData(['messaging-rules', workspace.id], d), setWords(d.optOut.words.join(', ')), toast.success('Saved.')),
  });
  const day = (i: number, patch: Partial<Rules['hours']['days'][number]>) => setR({ ...r, hours: { ...r.hours, days: r.hours.days.map((d, x) => (x === i ? { ...d, ...patch } : d)) } });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <form className="space-y-6" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
      <fieldset disabled={!editable} className="space-y-6">
        <Section title="Business hours" description={`When your team answers, in ${workspace.timezone} time.`}>
          <div className="flex items-center gap-3 text-sm"><Toggle checked={r.hours.enabled} disabled={!editable} onChange={(enabled) => setR({ ...r, hours: { ...r.hours, enabled }, away: { ...r.away, enabled: enabled && r.away.enabled } })} label="Use business hours" /> Use business hours</div>
          {r.hours.enabled && (
            <ul className="mt-4 space-y-2 text-sm">
              {[1, 2, 3, 4, 5, 6, 0].map((i) => {
                const d = r.hours.days[i]!;
                return (
                  <li key={i} className="flex min-h-9 flex-wrap items-center gap-3">
                    <Toggle checked={d.open} disabled={!editable} onChange={(open) => day(i, { open })} label={`Open on ${DAYS[i]}`} />
                    <span className="w-24 text-ink">{DAYS[i]}</span>
                    {d.open ? (
                      <span className="flex items-center gap-2">
                        <Input type="time" required className="w-32" aria-label={`${DAYS[i]} opens`} value={d.from} onChange={(e) => day(i, { from: e.target.value })} />
                        to
                        <Input type="time" required className="w-32" aria-label={`${DAYS[i]} closes`} value={d.to} onChange={(e) => day(i, { to: e.target.value })} />
                      </span>
                    ) : (
                      <span className="text-slate-500">Closed</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {err('hours') && <p className="mt-2 text-sm text-red-600">{err('hours')}</p>}
        </Section>
        <Section title="Away message" description="Sent when someone writes while you are closed and no automation answered. Each customer gets it at most once in 12 hours.">
          <div className="flex items-center gap-3 text-sm"><Toggle checked={r.away.enabled} disabled={!editable || !r.hours.enabled} onChange={(enabled) => setR({ ...r, away: { ...r.away, enabled } })} label="Send an away message" /> {r.hours.enabled ? 'Send an away message' : 'Switch on business hours first'}</div>
          {r.away.enabled && <textarea aria-label="Away message" rows={3} maxLength={1000} className={`mt-4 ${areaClass}`} value={r.away.text} onChange={(e) => setR({ ...r, away: { ...r.away, text: e.target.value } })} />}
          {err('away') && <p className="mt-2 text-sm text-red-600">{err('away')}</p>}
        </Section>
        <Section title="Opt-out" description="A customer who sends STOP or UNSUBSCRIBE gets no more broadcasts, sequences or reminders. START brings them back.">
          <div className="space-y-4">
            <Field label="Your own stop words" htmlFor="oo-words" hint="Separate with commas. They must be the customer's whole message, for example: band karo, no more." error={err('optOut')}><Input id="oo-words" value={words} onChange={(e) => setWords(e.target.value)} /></Field>
            <div className="flex items-center gap-3 text-sm"><Toggle checked={r.optOut.confirm} disabled={!editable} onChange={(confirm) => setR({ ...r, optOut: { ...r.optOut, confirm } })} label="Confirm the opt-out" /> Send a confirmation</div>
            {r.optOut.confirm && <textarea aria-label="Confirmation message" rows={2} maxLength={1000} className={areaClass} value={r.optOut.text} onChange={(e) => setR({ ...r, optOut: { ...r.optOut, text: e.target.value } })} />}
          </div>
        </Section>
      </fieldset>
      {save.error && !['hours', 'away', 'optOut'].some(err) && <div className="max-w-3xl"><Alert>{errorMessage(save.error)}</Alert></div>}
      {editable ? <Button type="submit" loading={save.isPending}>Save hours and messages</Button> : <div className="max-w-3xl"><Alert tone="info">Only workspace owners and admins can change these settings.</Alert></div>}
    </form>
  );
}
