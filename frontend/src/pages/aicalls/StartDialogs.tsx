import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { ContactPicker, type PickedContact } from '../../components/ContactPicker';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Button, Field, Input, Select, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type ContactList } from '../../lib/api';
import { feeMoney } from '../../modules/fees/shared';
import { KINDS, KIND_LABEL, type AiCallRow, type CallKind, type RunPreview } from './shared';

const CONSENT_HINT = 'For example: "Ticked the box on our form". Leave empty if you do not know; those people are not called.';

export function CallNowDialog({ onClose }: { onClose: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [contact, setContact] = useState<PickedContact | null>(null);
  const [kind, setKind] = useState<CallKind>('new_lead');
  const [how, setHow] = useState('');
  // The same press twice, or a retry after a lost connection, is one call.
  const requestId = useRef(crypto.randomUUID());
  const start = useMutation({
    mutationFn: () => api.post<{ call: AiCallRow }>(`/workspaces/${workspace.id}/ai-calls/calls`, { contactId: contact!.id, kind, consentHow: how, requestId: requestId.current }),
    onSuccess: ({ call }) => {
      void queryClient.invalidateQueries({ queryKey: ['ai-calls', workspace.id] });
      if (call.status === 'calling') toast.success(`Calling ${call.name}.`);
      else toast.info(call.reason ?? 'The call is waiting.');
      onClose();
    },
  });
  return (
    <Modal title="Call a person" onClose={onClose}>
      <div className="space-y-4">
        {start.error != null && <Alert>{errorMessage(start.error)}</Alert>}
        <Field label="Who" htmlFor="ac-who"><ContactPicker id="ac-who" value={contact} onChange={(c) => { setContact(c); requestId.current = crypto.randomUUID(); }} /></Field>
        <Field label="About" htmlFor="ac-kind">
          <Select id="ac-kind" value={kind} onChange={(e) => { setKind(e.target.value as CallKind); requestId.current = crypto.randomUUID(); }}>
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </Select>
        </Field>
        <Field label="How did they agree to be called?" htmlFor="ac-how" hint="Only needed when it is not on record yet.">
          <Input id="ac-how" maxLength={200} value={how} onChange={(e) => setHow(e.target.value)} />
        </Field>
        <Button className="w-full" disabled={!contact} loading={start.isPending} onClick={() => start.mutate()}>Call now</Button>
      </div>
    </Modal>
  );
}

export function ListDialog({ currency, onClose, onStarted }: { currency: string; onClose: () => void; onStarted: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [from, setFrom] = useState<'list' | 'quiet'>('quiet');
  const [listId, setListId] = useState('');
  const [days, setDays] = useState('30');
  const [kind, setKind] = useState<'re_engage' | 'new_lead'>('re_engage');
  const [name, setName] = useState('');
  const [how, setHow] = useState('');
  const [made, setMade] = useState<{ id: string; preview: RunPreview } | null>(null);
  const base = `/workspaces/${workspace.id}/ai-calls/runs`;
  const lists = useQuery({ queryKey: ['contact-lists', workspace.id, ''], queryFn: () => api.get<{ lists: ContactList[] }>(`/workspaces/${workspace.id}/contact-lists`) });
  const preview = useMutation({ mutationFn: () => api.post<{ id: string; preview: RunPreview }>(base, { name, kind, consentHow: how, ...(from === 'list' ? { listId } : { quietDays: Number(days) }) }), onSuccess: setMade });
  const start = useMutation({
    mutationFn: () => api.post(`${base}/${made!.id}/start`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ai-calls', workspace.id] });
      onStarted();
    },
  });
  const money = (n: number) => feeMoney(n, currency);

  if (made) {
    const p = made.preview;
    return (
      <Modal title="Check before you start" onClose={onClose}>
        <div className="space-y-4 text-sm">
          {start.error != null && <Alert>{errorMessage(start.error)}</Alert>}
          <p className="text-2xl font-semibold text-ink tabular-nums">{p.callable} {p.callable === 1 ? 'person' : 'people'} will be called</p>
          <dl className="space-y-1.5 text-slate-600">
            <Row label="Estimated cost">about {money(p.estimate.likely)}</Row>
            <Row label="At most, with every retry">{money(p.estimate.most)}</Row>
            <Row label="Left in this month's cap">{money(p.left)}</Row>
            {p.days > 1 && <Row label="With your daily limit">{p.days} days</Row>}
          </dl>
          {p.estimate.most > p.left && <Alert tone="info">Your monthly cap may be reached before everyone is called. Calls then wait until next month or until they are too old.</Alert>}
          {p.skipped.length > 0 && (
            <div>
              <p className="font-medium text-ink">Not called</p>
              <ul className="mt-1 space-y-0.5 text-slate-600">{p.skipped.map((s) => <li key={s.reason} className="tabular-nums">{s.count}: {s.reason}</li>)}</ul>
            </div>
          )}
          {p.problem && <Alert>{p.problem}</Alert>}
          <p className="text-xs text-slate-500">The cost is worked out from your price per minute and two minutes a call. Every person is checked again right before their call.</p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setMade(null)}>Back</Button>
            <Button className="flex-1" disabled={!!p.problem} loading={start.isPending} onClick={() => start.mutate()}>Start calling</Button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Call a list" onClose={onClose}>
      <div className="space-y-4">
        {preview.error != null && <Alert>{errorMessage(preview.error)}</Alert>}
        <Field label="Who" htmlFor="al-from">
          <Select id="al-from" value={from} onChange={(e) => setFrom(e.target.value as 'list' | 'quiet')}>
            <option value="quiet">Old enquiries that went quiet</option>
            <option value="list">A contact list</option>
          </Select>
        </Field>
        {from === 'quiet' ? (
          <Field label="Quiet for at least (days)" htmlFor="al-days"><Input id="al-days" type="number" min={7} max={1000} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        ) : (
          <Field label="List" htmlFor="al-list">
            <Select id="al-list" value={listId} onChange={(e) => setListId(e.target.value)}>
              <option value="">Choose a list</option>
              {lists.data?.lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}
            </Select>
          </Field>
        )}
        <Field label="Script" htmlFor="al-kind">
          <Select id="al-kind" value={kind} onChange={(e) => setKind(e.target.value as 're_engage' | 'new_lead')}>
            <option value="re_engage">Old enquiry</option>
            <option value="new_lead">New lead</option>
          </Select>
        </Field>
        <Field label="How did they agree to be called?" htmlFor="al-how" hint={CONSENT_HINT}><Input id="al-how" maxLength={200} value={how} onChange={(e) => setHow(e.target.value)} /></Field>
        <Field label="Name for this list" htmlFor="al-name"><Input id="al-name" maxLength={120} placeholder="January re-engagement" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Button className="w-full" disabled={from === 'list' && !listId} loading={preview.isPending} onClick={() => preview.mutate()}>See count and cost</Button>
        <p className="text-center text-xs text-slate-500">Nobody is called yet.</p>
      </div>
    </Modal>
  );
}
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex justify-between gap-4"><dt>{label}</dt><dd className="font-medium text-ink tabular-nums">{children}</dd></div>
);
