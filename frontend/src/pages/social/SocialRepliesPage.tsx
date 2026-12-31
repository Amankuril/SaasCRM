import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircleReply, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { confirmThen } from '../../components/confirm';
import { SkeletonRows, useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Toggle, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { PLATFORM, SetupNotice, socialBase, type Platform } from './shared';

interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  platforms: Platform[];
  trigger: 'comment' | 'message';
  match: 'any' | 'keywords';
  keywords: string[];
  publicReply: string;
  privateReply: string;
  capHours: number;
  answered: number;
}
const NEW: Omit<Rule, 'id' | 'enabled' | 'answered'> = { name: '', platforms: ['facebook'], trigger: 'comment', match: 'keywords', keywords: [], publicReply: '', privateReply: '', capHours: 24 };
const area = 'w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-ink focus:border-brand-600 focus:outline-none';

/** Social > Auto replies: rules for comments and private messages. */
export function SocialRepliesPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const manage = can('ads:manage');
  const base = `${socialBase(workspace.id)}/rules`;
  const key = ['social', workspace.id, 'rules'];
  const [editing, setEditing] = useState<Rule | typeof NEW | null>(null);
  const list = useQuery({ queryKey: key, queryFn: () => api.get<{ rules: Rule[] }>(base) });
  const done = () => queryClient.invalidateQueries({ queryKey: key });
  const flip = useMutation({ mutationFn: (v: { id: string; enabled: boolean }) => api.post(`${base}/${v.id}/enabled`, { enabled: v.enabled }), onSuccess: done, onError: (e) => toast.error(e), meta: { done: 'Rule saved.' } });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`${base}/${id}`), onSuccess: done, onError: (e) => toast.error(e), meta: { done: 'Rule deleted.' } });
  return (
    <>
      <PageHeader
        title="Auto replies"
        description="Answer comments and private messages on Facebook and Instagram. A new rule starts switched off."
        actions={manage && (
          <Button onClick={() => setEditing(NEW)}>
            <Plus className="size-4" /> New rule
          </Button>
        )}
      />
      <SetupNotice needsPage features={['facebook_comments', 'facebook_messages', 'instagram_comments', 'instagram_messages']} />
      <Card>
        {list.isPending ? (
          <SkeletonRows />
        ) : list.error ? (
          <LoadError error={list.error} onRetry={() => void list.refetch()} what="the rules" />
        ) : !list.data.rules.length ? (
          <EmptyState icon={<MessageCircleReply className="size-6" strokeWidth={1.5} />} title="No rules yet">
            For example: when a comment says “price”, answer under it and send the price list privately.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {list.data.rules.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{r.name}</span>
                    {r.platforms.map((p) => (
                      <Badge key={p}>{PLATFORM[p]}</Badge>
                    ))}
                  </p>
                  <p className="mt-0.5 break-words text-slate-600">
                    {r.trigger === 'comment' ? 'Comment' : 'Private message'} {r.match === 'any' ? 'with any text' : `with ${r.keywords.join(', ')}`}
                    {' → '}
                    {[r.publicReply && 'public answer', r.privateReply && 'private message'].filter(Boolean).join(' and ')}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">{r.answered ? `Used ${r.answered} ${r.answered === 1 ? 'time' : 'times'}` : 'Not used yet'}</p>
                </div>
                {manage && (
                  <>
                    <button type="button" aria-label={`Edit ${r.name}`} className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => setEditing(r)}>
                      <Pencil className="size-4" />
                    </button>
                    <button type="button" aria-label={`Delete ${r.name}`} className="rounded-md p-2 text-slate-500 hover:bg-slate-100" onClick={() => confirmThen(`Delete the rule “${r.name}”?`, () => remove.mutate(r.id), 'Delete')}>
                      <Trash2 className="size-4" />
                    </button>
                  </>
                )}
                <Toggle checked={r.enabled} label={`Rule ${r.name}`} disabled={!manage || flip.isPending} onChange={(enabled) => flip.mutate({ id: r.id, enabled })} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="mt-3 text-sm text-slate-500">
        The first rule that fits is used. A comment is answered once, your own comments never. Rules stop for a person who writes “stop”, or as soon as somebody from your team answers.
      </p>
      {editing && <RuleDialog rule={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RuleDialog({ rule, onClose }: { rule: Rule | typeof NEW; onClose: () => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const id = 'id' in rule ? rule.id : null;
  const [v, setV] = useState({ ...rule, words: rule.keywords.join(', '), cap: String(rule.capHours) });
  const save = useMutation({
    mutationFn: () => {
      const body = { name: v.name, platforms: v.platforms, trigger: v.trigger, match: v.match, keywords: v.words.split(/[,\n]/).map((w) => w.trim()).filter(Boolean), publicReply: v.publicReply, privateReply: v.privateReply, capHours: Number(v.cap) };
      const base = `${socialBase(workspace.id)}/rules`;
      return id ? api.put(`${base}/${id}`, body) : api.post(base, body);
    },
    onSuccess: () => (void queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'rules'] }), onClose()),
    meta: { done: id ? 'Rule saved.' : 'Rule saved. Switch it on when you are ready.' },
  });
  const err = (k: string) => fieldError(save.error, k);
  const shown = ['name', 'platforms', 'keywords', 'publicReply', 'privateReply', 'capHours'].some(err);
  return (
    <Modal title={id ? 'Edit rule' : 'New rule'} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" htmlFor="rule-name" error={err('name')}>
          <Input id="rule-name" value={v.name} maxLength={100} placeholder="Price questions" onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="When somebody" htmlFor="rule-trigger">
            <Select id="rule-trigger" value={v.trigger} onChange={(e) => setV({ ...v, trigger: e.target.value as Rule['trigger'] })}>
              <option value="comment">comments on a post</option>
              <option value="message">sends a private message</option>
            </Select>
          </Field>
          <PlatformBoxes value={v.platforms} onChange={(platforms) => setV({ ...v, platforms })} error={err('platforms')} />
          <Field label="With" htmlFor="rule-match">
            <Select id="rule-match" value={v.match} onChange={(e) => setV({ ...v, match: e.target.value as Rule['match'] })}>
              <option value="keywords">one of these words</option>
              <option value="any">any text</option>
            </Select>
          </Field>
          {v.match === 'keywords' && (
            <Field label="Words" htmlFor="rule-words" error={err('keywords')} hint="Separate with commas.">
              <Input id="rule-words" value={v.words} placeholder="price, cost, fees" onChange={(e) => setV({ ...v, words: e.target.value })} />
            </Field>
          )}
        </div>
        {v.trigger === 'comment' && (
          <Field label="Answer under the comment" htmlFor="rule-public" error={err('publicReply')} hint="Everybody can read this. Leave it empty to answer only in private.">
            <textarea id="rule-public" rows={2} maxLength={1000} className={area} value={v.publicReply} onChange={(e) => setV({ ...v, publicReply: e.target.value })} />
          </Field>
        )}
        <Field label={v.trigger === 'comment' ? 'Private message (optional)' : 'Answer'} htmlFor="rule-private" error={err('privateReply')} hint="{name} and {business} are filled in. Say that it is an automatic answer.">
          <textarea id="rule-private" rows={3} maxLength={1000} className={area} value={v.privateReply} onChange={(e) => setV({ ...v, privateReply: e.target.value })} />
        </Field>
        <Field label="Answer the same person again after (hours)" htmlFor="rule-cap" error={err('capHours')}>
          <Input id="rule-cap" type="number" min={1} max={720} className="w-32" value={v.cap} onChange={(e) => setV({ ...v, cap: e.target.value })} />
        </Field>
        <p className="text-sm text-slate-500">Facebook allows one private message per comment, within 7 days. Private messages are answered within 24 hours of the person’s last one.{workspace.panel === 'clinic' ? ' Do not write about illness or treatment in a public answer.' : ''}</p>
        {save.error && !shown && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save rule</Button>
        </div>
      </form>
    </Modal>
  );
}

export function PlatformBoxes({ value, onChange, error }: { value: Platform[]; onChange: (v: Platform[]) => void; error?: string }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-700">On</legend>
      <div className="flex min-h-9 flex-wrap items-center gap-4">
        {(['facebook', 'instagram'] as const).map((p) => (
          <label key={p} className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" className="size-4 accent-brand-600" checked={value.includes(p)} onChange={(e) => onChange(e.target.checked ? [...value, p] : value.filter((x) => x !== p))} />
            {PLATFORM[p]}
          </label>
        ))}
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </fieldset>
  );
}
