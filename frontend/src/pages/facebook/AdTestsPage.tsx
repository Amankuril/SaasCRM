import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus } from 'lucide-react';
import { useState } from 'react';
import { DatePicker, formatDay, nowInZone } from '../../components/DateTimePicker';
import { confirmThen } from '../../components/confirm';
import { Modal } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { stepLabel } from './hubShared';
import { lastDays } from './InsightsPage';
import { money } from './shared';

type Verdict = { state: 'not_enough'; needs: string[] } | { state: 'close' } | { state: 'leading'; adId: string };
interface Result {
  id: string;
  name: string;
  campaign: string;
  from: string;
  to: string | null;
  days: number;
  currency: string;
  warning: string | null;
  ads: { id: string; name: string; spend: number | null; leads: number; junk: number; qualified: number; won: number; costPerLead: number | null; costPerQualified: number | null; costPerWon: number | null }[];
  qualified: Verdict;
  won: Verdict;
}

/** Ads Manager > All online > Creative test: which ad brings better leads for the money. */
export function AdTestsPage() {
  const { workspace, can } = useWorkspace();
  const manage = can('ads:manage');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const list = useQuery({ queryKey: ['ads-hub', workspace.id, 'tests'], queryFn: () => api.get<{ tests: { id: string; name: string; campaign: string; ads: number; from: string; to: string | null }[] }>(`/workspaces/${workspace.id}/ads-hub/tests`) });
  const shown = open ?? list.data?.tests[0]?.id ?? null;
  return (
    <>
      <PageHeader
        title="Creative test"
        description="Compare two or three ads of one campaign by the leads they really brought. Your ads are never changed."
        actions={manage && (
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> New test
          </Button>
        )}
      />
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} what="the tests" />
      ) : !list.data.tests.length ? (
        <Card>
          <EmptyState icon={<FlaskConical className="size-6" strokeWidth={1.5} />} title="No tests yet">
            Run two or three ads in the same campaign, then compare them here.
          </EmptyState>
        </Card>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <Card className="overflow-hidden">
            <ul className="divide-y divide-slate-100">
              {list.data.tests.map((t) => (
                <li key={t.id}>
                  <button type="button" aria-pressed={t.id === shown} onClick={() => setOpen(t.id)} className={cn('w-full px-4 py-3 text-left text-sm hover:bg-slate-50', t.id === shown && 'bg-slate-100')}>
                    <span className="block truncate font-medium text-ink">{t.name}</span>
                    <span className="block truncate text-xs text-slate-500">{t.campaign}</span>
                    <span className="text-xs text-slate-500">{t.to ? `Ended ${formatDay(t.to)}` : `Since ${formatDay(t.from)}`}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          {shown && <TestResult key={shown} id={shown} onGone={() => setOpen(null)} />}
        </div>
      )}
      {adding && <NewTest onClose={() => setAdding(false)} onDone={(id) => (setAdding(false), setOpen(id))} />}
    </>
  );
}

function TestResult({ id, onGone }: { id: string; onGone: () => void }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/ads-hub/tests/${id}`;
  const test = useQuery({ queryKey: ['ads-hub', workspace.id, 'test', id], queryFn: () => api.get<{ test: Result }>(base), staleTime: 60_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id] });
  const end = useMutation({ mutationFn: () => api.post(`${base}/end`), onSuccess: refresh, onError: (e) => toast.error(e), meta: { done: 'The comparison ended. Your ads go on.' } });
  const remove = useMutation({ mutationFn: () => api.delete(base), onSuccess: () => (onGone(), void queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id, 'tests'] })), onError: (e) => toast.error(e), meta: { done: 'Test deleted.' } });
  if (test.isPending) return <Spinner label="Adding it up…" />;
  if (test.error) return <LoadError error={test.error} onRetry={() => void test.refetch()} what="the test" />;
  const t = test.data.test;
  const won = stepLabel('won', workspace.panel).toLowerCase();
  const cash = (n: number | null) => (n === null ? '—' : money(n / 100, t.currency));
  const leader = (v: Verdict, ad: string) => v.state === 'leading' && v.adId === ad;
  return (
    <div className="min-w-0 space-y-4">
      {t.warning && <Alert>{t.warning}</Alert>}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <VerdictCard title="Cost per qualified lead" v={t.qualified} ads={t.ads} />
        <VerdictCard title={won === 'converted' ? 'Cost per converted lead' : `Cost per ${won}`} v={t.won} ads={t.ads} />
      </div>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate font-medium text-ink">{t.name}</h2>
            <p className="text-sm text-slate-500">
              {t.campaign}, {formatDay(t.from)} to {t.to ? formatDay(t.to) : 'today'}
            </p>
          </div>
          {can('ads:manage') && (
            <div className="flex gap-2">
              {!t.to && <Button variant="secondary" onClick={() => confirmThen('End this comparison today? Your ads go on as they are.', () => end.mutate(), 'End')} loading={end.isPending}>End</Button>}
              <Button variant="ghost" onClick={() => confirmThen(`Delete the test “${t.name}”?`, () => remove.mutate(), 'Delete')} loading={remove.isPending}>Delete</Button>
            </div>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium">Ad</th>
                {['Spend', 'Leads', 'Junk', 'Qualified', 'Cost per qualified', stepLabel('won', workspace.panel), `Cost per ${won}`].map((h) => <th key={h} className="px-3 py-2.5 text-right font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {t.ads.map((a) => (
                <tr key={a.id}>
                  <td className="max-w-56 px-4 py-2.5">
                    <span className="block truncate font-medium text-slate-800">{a.name}</span>
                    {(leader(t.qualified, a.id) || leader(t.won, a.id)) && <Badge tone="green">Leading</Badge>}
                  </td>
                  {[cash(a.spend), a.leads, a.junk, a.qualified, cash(a.costPerQualified || null), a.won, cash(a.costPerWon || null)].map((x, i) => <td key={i} className="px-3 py-2.5 text-right">{x}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-sm text-slate-500">
        An ad is called leading only after 7 days, 20 leads per ad and enough results, and when the gap is hardly chance. Meta decides who sees which ad, so this is a strong hint and no proof. New leads need time to qualify.
      </p>
    </div>
  );
}

function VerdictCard({ title, v, ads }: { title: string; v: Verdict; ads: Result['ads'] }) {
  return (
    <Card className="p-4">
      <p className="text-sm text-slate-500">{title}</p>
      <p className="mt-1 font-medium text-ink">{v.state === 'leading' ? `${ads.find((a) => a.id === v.adId)?.name} is leading` : v.state === 'close' ? 'Too close to call' : 'Not enough data yet'}</p>
      <p className="mt-1 text-sm text-slate-600">{v.state === 'leading' ? 'It brings more for the same money, and the gap is hardly chance.' : v.state === 'close' ? 'The difference can still be chance.' : `Still needed: ${v.needs.join(', ')}.`}</p>
    </Card>
  );
}

function NewTest({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const base = `/workspaces/${workspace.id}/ads-hub/tests`;
  const options = useQuery({ queryKey: ['ads-hub', workspace.id, 'test-options'], queryFn: () => api.get<{ campaigns: { id: string; name: string; ads: { id: string; name: string }[] }[] }>(`${base}/options`) });
  const [v, setV] = useState({ name: '', campaignId: '', adIds: [] as string[], from: lastDays(14).from });
  const ads = options.data?.campaigns.find((c) => c.id === v.campaignId)?.ads ?? [];
  const save = useMutation({ mutationFn: () => api.post<{ id: string }>(base, v), onSuccess: async (r) => (await queryClient.invalidateQueries({ queryKey: ['ads-hub', workspace.id, 'tests'] }), onDone(r.id)), meta: { done: 'Test saved.' } });
  const err = (k: string) => fieldError(save.error, k);
  return (
    <Modal title="New test" onClose={onClose}>
      {options.isPending ? (
        <Spinner />
      ) : options.error ? (
        <LoadError error={options.error} onRetry={() => void options.refetch()} what="your campaigns" />
      ) : !options.data.campaigns.length ? (
        <Alert tone="info">No campaign has two ads yet. Add a second ad to a campaign under Meta Ads, then come back.</Alert>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
          <Field label="Name" htmlFor="test-name" error={err('name')}>
            <Input id="test-name" value={v.name} maxLength={100} placeholder="Photo or video" onChange={(e) => setV({ ...v, name: e.target.value })} />
          </Field>
          <Field label="Campaign" htmlFor="test-campaign" error={err('campaignId')}>
            <Select id="test-campaign" value={v.campaignId} onChange={(e) => setV({ ...v, campaignId: e.target.value, adIds: [] })}>
              <option value="">Choose a campaign</option>
              {options.data.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          {ads.length > 0 && (
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-slate-700">Two or three ads</legend>
              <div className="space-y-2">
                {ads.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" className="size-4 accent-brand-600" checked={v.adIds.includes(a.id)} disabled={v.adIds.length >= 3 && !v.adIds.includes(a.id)} onChange={(e) => setV({ ...v, adIds: e.target.checked ? [...v.adIds, a.id] : v.adIds.filter((x) => x !== a.id) })} />
                    <span className="min-w-0 truncate">{a.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {err('adIds') && <p className="text-xs text-red-600">{err('adIds')}</p>}
          <div>
            <p className="mb-1.5 text-sm font-medium text-slate-700">Count from</p>
            <DatePicker value={v.from} max={nowInZone(workspace.timezone).date} onChange={(from) => setV({ ...v, from })} />
            {err('from') && <p className="mt-1 text-xs text-red-600">{err('from')}</p>}
          </div>
          {save.error && !['name', 'campaignId', 'adIds', 'from'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>Start comparing</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
