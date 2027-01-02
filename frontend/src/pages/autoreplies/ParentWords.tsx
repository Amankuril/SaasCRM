import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Lock, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { useToast } from '../../components/feedback';
import { Badge, Button, Card, Input, LoadError, Spinner, Toggle, cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';

interface Word {
  key: string;
  label: string;
  words: string[];
  extra: string[];
  on: boolean;
  used: number;
  clashes: { word: string; by: string }[];
}
interface Words {
  enabled: boolean;
  locked: string[];
  list: Word[];
}

/** Words parents can write on WhatsApp to get an answer about their own child. */
export function ParentWords() {
  const { workspace, can } = useWorkspace();
  const client = useQueryClient();
  const toast = useToast();
  const key = ['panel-automations', workspace.id];
  const url = `/workspaces/${workspace.id}/panel/automations`;
  const show = workspace.panel === 'education' && can('workspace:update');
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: key, queryFn: () => api.get<{ words: Words | null }>(url), enabled: show });
  const save = useMutation({
    mutationFn: (w: Words) => api.patch<{ words: Words | null }>(url, { words: { enabled: w.enabled, off: w.list.filter((x) => !x.on).map((x) => x.key), extra: Object.fromEntries(w.list.filter((x) => x.extra.length).map((x) => [x.key, x.extra])) } }),
    onSuccess: (d) => (client.setQueryData(key, d), toast.success(tr('Saved.'))),
    onError: toast.error,
  });
  if (!show) return null;
  if (q.error) return <LoadError error={q.error} what={tr('the parent keywords')} onRetry={() => void q.refetch()} />;
  const w = q.data?.words;
  if (!w) return <Spinner />;
  const change = (k: string, patch: Partial<Word>) => save.mutate({ ...w, list: w.list.map((x) => (x.key === k ? { ...x, ...patch } : x)) });
  return (
    <Card className="mb-6 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 basis-60 items-start gap-2 text-left">
          <ChevronDown className={cn('mt-0.5 size-4 shrink-0 text-slate-500 transition-transform', !open && '-rotate-90')} aria-hidden />
          <span>
            <span className="block text-sm font-semibold text-ink">{tr('Parent keywords')}</span>
            <span className="block text-xs text-slate-500">{tr('A parent writes FEES and gets the answer for their own child. Only numbers in your student records get an answer; everybody else reaches your keyword triggers and your team.')}</span>
          </span>
        </button>
        {w.list.some((x) => x.on && x.clashes.length) && (
          <Badge tone="amber">
            <TriangleAlert className="size-3" /> {tr('Keyword clash')}
          </Badge>
        )}
        <Toggle label={tr('Parent keywords')} checked={w.enabled} disabled={save.isPending} onChange={(enabled) => (setOpen(enabled || open), save.mutate({ ...w, enabled }))} />
      </div>
      {open && (
        <ul className="divide-y divide-slate-100 border-t border-slate-200">
          {w.list.map((x) => (
            <WordRow key={x.key} word={x} busy={save.isPending} on={w.enabled} onChange={(patch) => change(x.key, patch)} />
          ))}
          <li className="flex items-start gap-3 bg-slate-50 px-4 py-3 text-sm">
            <Lock className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden />
            <span>
              <span className="block font-medium text-ink">{tr('Stop and start messages')}</span>
              <span className="block text-xs text-slate-600">{w.locked.map((l) => l.toUpperCase()).join(', ')}</span>
              <span className="block text-xs text-slate-500">{tr('STOP ends offers, STOP ALL ends everything, START begins again. These words are fixed.')}</span>
            </span>
          </li>
        </ul>
      )}
    </Card>
  );
}

function WordRow({ word: x, busy, on, onChange }: { word: Word; busy: boolean; on: boolean; onChange: (patch: Partial<Word>) => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const fresh = text.split(',').map((w) => w.trim().toLowerCase()).filter((w) => w && !x.extra.includes(w) && !x.words.includes(w));
    if (fresh.length) onChange({ extra: [...x.extra, ...fresh] });
    setText('');
  };
  return (
    <li className={cn('flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3 text-sm', !(on && x.on) && 'text-slate-500')}>
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-medium text-ink">{tr(x.label)}</p>
        <p className="text-xs text-slate-500">{x.used ? tr('Used: {n}', { n: x.used }) : tr('Not used yet')}</p>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {x.words.map((w) => (
            <li key={w} className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-700">
              {w}
            </li>
          ))}
          {x.extra.map((w) => (
            <li key={w} className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-0.5 pr-1 pl-2.5 text-xs text-brand-700">
              {w}
              <button type="button" disabled={busy} aria-label={tr('Remove {x}', { x: w })} className="rounded-full p-1 hover:bg-brand-100" onClick={() => onChange({ extra: x.extra.filter((y) => y !== w) })}>
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
        {x.clashes.map((c) => (
          <p key={`${c.word}:${c.by}`} className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {tr('“{word}” is also used by the {by}, which answers instead.', { word: c.word, by: c.by })}
          </p>
        ))}
      </div>
      <form className="flex items-center gap-2" onSubmit={(e) => (e.preventDefault(), add())}>
        <Input className="w-40" maxLength={40} aria-label={tr('More words for {x}', { x: x.label })} placeholder={tr('Add a word')} value={text} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || !text.trim()}>
          {tr('Add')}
        </Button>
      </form>
      <Toggle label={tr(x.label)} checked={x.on} disabled={busy || !on} onChange={(v) => onChange({ on: v })} />
    </li>
  );
}
