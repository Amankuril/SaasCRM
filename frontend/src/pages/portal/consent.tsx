import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Button, Field, Input } from '../../components/ui';
import { Box, call, problem, useChild, usePortal } from './shared';
import { atText, say } from './text';

interface State {
  minor: boolean;
  /** False for the student's own number. */
  mayAnswer: boolean;
  guardianName: string;
  relation: string;
  answer: { given: boolean; at: string; by: string } | null;
}
/** A parent says yes or no to the institute keeping the child's details, and can take it back here. */
export function ParentConsent() {
  const q = useChild<State>('/consent');
  const { child } = usePortal();
  if (!q.data?.minor || !q.data.mayAnswer) return null;
  return <Consent key={`${child.id}:${q.data.answer?.at ?? ''}`} s={q.data} />;
}

function Consent({ s }: { s: State }) {
  const { lang, me, child, workspaceId, session } = usePortal();
  const client = useQueryClient();
  const [open, setOpen] = useState(!s.answer);
  const [f, setF] = useState({ name: s.guardianName, relation: s.relation });
  const save = useMutation({
    mutationFn: (given: boolean) => call(workspaceId, `/students/${child.id}/consent`, { session, body: { ...f, given } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['portal', workspaceId, session, child.id, '/consent'] }),
  });
  if (!open) {
    return (
      <p className="text-sm text-slate-600">
        {say(lang, s.answer!.given ? 'consentYes' : 'consentNo', { date: atText(s.answer!.at, lang) })}{' '}
        <button type="button" className="font-medium text-brand-700 underline underline-offset-4" onClick={() => setOpen(true)}>
          {say(lang, 'consentChange')}
        </button>
      </p>
    );
  }
  return (
    <Box className="space-y-3">
      <h2 className="font-semibold text-ink">{say(lang, 'consentTitle', { name: child.name })}</h2>
      <p className="text-sm text-slate-700">{say(lang, 'consentText', { name: child.name, institute: me.name })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={say(lang, 'consentName')} htmlFor="pc-name">
          <Input id="pc-name" className="min-h-11" maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label={say(lang, 'consentRelation')} htmlFor="pc-relation">
          <Input id="pc-relation" className="min-h-11" maxLength={40} value={f.relation} onChange={(e) => setF({ ...f, relation: e.target.value })} />
        </Field>
      </div>
      {save.error != null && <Alert>{problem(save.error, lang)}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={!f.name.trim() || save.isPending} loading={save.isPending && save.variables} onClick={() => save.mutate(true)}>
          {say(lang, 'consentAgree')}
        </Button>
        <Button variant="secondary" className="min-h-11" disabled={!f.name.trim() || save.isPending} onClick={() => save.mutate(false)}>
          {say(lang, 'consentRefuse')}
        </Button>
      </div>
    </Box>
  );
}
