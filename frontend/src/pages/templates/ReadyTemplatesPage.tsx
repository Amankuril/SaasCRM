import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, LoadError, Select, Spinner, cn, errorMessage } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { NotConnectedAlert, StatusPill, TemplatesHeader, useConnection } from './shared';

interface Ready {
  key: string;
  label: string;
  category: 'UTILITY' | 'MARKETING';
  text: string;
  templateId: string | null;
  status: string | null;
  rejectedReason: string | null;
}
type Filter = 'all' | 'open' | 'review' | 'approved' | 'rejected';
const isOpen = (r: Ready) => !r.status || r.status === 'DRAFT';
const FILTERS: Record<Filter, { label: string; fits: (r: Ready) => boolean }> = {
  all: { label: 'All', fits: () => true },
  open: { label: 'Not sent yet', fits: isOpen },
  review: { label: 'With Meta', fits: (r) => r.status === 'PENDING' || r.status === 'IN_APPEAL' },
  approved: { label: 'Approved', fits: (r) => r.status === 'APPROVED' },
  rejected: { label: 'Rejected', fits: (r) => r.status === 'REJECTED' },
};

/** Ready texts for everything the panel sends by itself: one press sends them to Meta, and each is used once approved. */
export function ReadyTemplatesPage() {
  const { workspace, can } = useWorkspace();
  const client = useQueryClient();
  const connection = useConnection();
  const [chosenLanguage, setLanguage] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [run, setRun] = useState<{ done: number; of: number } | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const stop = useRef(false);
  const url = `/workspaces/${workspace.id}/panel/starter-templates`;
  const may = can('templates:manage') && workspace.status !== 'suspended';
  const q = useQuery({
    queryKey: ['templates', workspace.id, 'ready', chosenLanguage],
    queryFn: () => api.get<{ language: string; templates: Ready[] }>(chosenLanguage ? `${url}?language=${chosenLanguage}` : url),
    enabled: may,
    refetchInterval: (x) => (x.state.data?.templates.some((r) => r.status === 'PENDING') && !run ? 20_000 : false),
  });
  // Until one is chosen here: the language of the messages, from the settings.
  const language = chosenLanguage || (q.data?.language ?? 'en');
  const list = q.data?.templates ?? [];
  const open = list.filter(isOpen);
  const picked = open.filter((r) => !chosen || chosen.has(r.key));

  async function submit(rows: Ready[]) {
    stop.current = false;
    setFailed({});
    for (const [i, r] of rows.entries()) {
      if (stop.current) break;
      setRun({ done: i, of: rows.length });
      try {
        await api.post(`${url}/${r.key}/submit`, { language });
      } catch (err) {
        setFailed((f) => ({ ...f, [r.key]: errorMessage(err) }));
      }
    }
    setRun(null);
    setChosen(null);
    await client.invalidateQueries({ queryKey: ['templates', workspace.id] });
    void client.invalidateQueries({ queryKey: ['panel-settings', workspace.id] });
  }
  const toggle = (key: string) => {
    const next = new Set(chosen ?? open.map((r) => r.key));
    if (!next.delete(key)) next.add(key);
    setChosen(next);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <TemplatesHeader
        title={tr('Ready-made templates')}
        description={tr('Texts for everything this panel sends by itself. Send them to Meta once; each is used as soon as it is approved.')}
        actions={
          <Select aria-label={tr('Language')} className="w-32!" value={language} disabled={!!run} onChange={(e) => (setLanguage(e.target.value), setChosen(null), setFailed({}))}>
            <option value="en">{tr('English')}</option>
            <option value="hinglish">{tr('Hinglish')}</option>
            <option value="hi">{tr('Hindi')}</option>
          </Select>
        }
      />
      <div className="space-y-4 px-4 py-4 sm:px-6">
        {connection.loaded && !connection.connected && <NotConnectedAlert />}
        {!may ? (
          <Alert tone="info">{tr('Your role does not include this page.')}</Alert>
        ) : q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={tr('Template status')}>
                {(Object.keys(FILTERS) as Filter[]).map((f) => (
                  <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={cn('h-8 rounded-full px-3 text-sm', filter === f ? 'bg-brand-600 font-medium text-white' : 'text-slate-600 hover:bg-surface')}>
                    {tr(FILTERS[f].label)} <span className="tabular-nums opacity-70">{list.filter(FILTERS[f].fits).length}</span>
                  </button>
                ))}
              </div>
              {run ? (
                <span className="flex items-center gap-3 text-sm text-slate-600" role="status">
                  {tr('Sending {n} of {of}…', { n: run.done + 1, of: run.of })}
                  <Button variant="secondary" onClick={() => (stop.current = true)}>
                    {tr('Stop')}
                  </Button>
                </span>
              ) : open.length ? (
                <Button disabled={!picked.length || !connection.connected} onClick={() => void submit(picked)}>
                  <Send className="size-4" /> {tr('Send {n} to Meta for approval', { n: picked.length })}
                </Button>
              ) : (
                <span className="flex items-center gap-2 text-sm text-slate-600">
                  <CheckCircle2 className="size-4 text-emerald-600" /> {tr('All of them are with Meta or decided.')}
                </span>
              )}
            </div>
            {Object.keys(failed).length > 0 && <Alert>{tr('{n} could not be sent. The reason stands at each of them.', { n: Object.keys(failed).length })}</Alert>}
            <ul className="grid gap-3 lg:grid-cols-2">
              {list.filter(FILTERS[filter].fits).map((r) => (
                <li key={r.key} className="flex gap-3 rounded-2xl border border-slate-200 bg-surface p-4 shadow-card">
                  {isOpen(r) ? (
                    <input type="checkbox" className="mt-1 size-4 shrink-0" aria-label={tr(r.label)} disabled={!!run} checked={!chosen || chosen.has(r.key)} onChange={() => toggle(r.key)} />
                  ) : (
                    <span className="w-4 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                      {tr(r.label)}
                      {r.status ? <StatusPill status={r.status} /> : null}
                      {r.category === 'MARKETING' && <Badge tone="amber">{tr('Offer')}</Badge>}
                    </p>
                    <p className="mt-1.5 text-sm whitespace-pre-wrap text-slate-600">{r.text}</p>
                    {(failed[r.key] ?? (r.status === 'REJECTED' ? r.rejectedReason : null)) && <p className="mt-2 text-xs text-red-600">{failed[r.key] ?? r.rejectedReason}</p>}
                    {r.templateId && r.status !== 'PENDING' && (
                      <Link className="mt-2 inline-block text-xs font-medium text-brand-700 underline" to={`/w/${workspace.id}/templates/${r.templateId}/edit`}>
                        {tr('Change the text')}
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-xs text-slate-500">{tr('The words in [brackets] are examples; the real name, date and amount are filled in when a message goes out. Meta usually decides within a day and charges per message, not for approval.')} {tr('Templates you used before stay in use until the new ones are approved.')}</p>
          </>
        )}
      </div>
    </div>
  );
}
