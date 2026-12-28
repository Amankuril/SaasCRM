import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useToast } from '../../components/feedback';
import { Button, Card, Field, Input, PageHeader, Select, Toggle, fieldError } from '../../components/ui';
import { api } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { FormCard, FormError, SearchPicker } from '../facebook/AdsCreatePages';
import { WhenConnected, googleBase, useGoogleAds } from './shared';

type Match = 'BROAD' | 'PHRASE' | 'EXACT';
interface Geo {
  id: string;
  name: string;
  type: string;
}

export function NewGoogleAdPage() {
  return (
    <WhenConnected>
      <NewAd />
    </WhenConnected>
  );
}

/** Several short texts with their own letter limit. */
function Lines({ label, hint, max, limit, min, value, onChange, error }: { label: string; hint: string; max: number; limit: number; min: number; value: string[]; onChange: (v: string[]) => void; error?: string }) {
  return (
    <div>
      <p className="text-sm font-medium text-slate-700">{label}</p>
      <p className="mb-2 text-xs text-slate-500">{hint}</p>
      <div className="space-y-2">
        {value.map((v, i) => (
          <div key={i} className="flex items-center gap-2">
            <Input aria-label={`${label} ${i + 1}`} maxLength={max} value={v} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
            <span className="w-12 shrink-0 text-right text-xs text-slate-500 tabular-nums">
              {v.length}/{max}
            </span>
            {value.length > min && (
              <Button variant="ghost" aria-label={`Remove ${label} ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <X className="size-4" />
              </Button>
            )}
          </div>
        ))}
      </div>
      {value.length < limit && (
        <Button variant="secondary" className="mt-2" onClick={() => onChange([...value, ''])}>
          Add another
        </Button>
      )}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}

function NewAd() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const home = useGoogleAds();
  const currency = home.data?.connection?.currency ?? 'INR';
  const [f, setF] = useState({ name: '', finalUrl: '', headlines: ['', '', ''], descriptions: ['', ''], keywords: '', match: 'PHRASE' as Match, locations: [] as Geo[], dailyBudget: '', notPolitical: false, launch: false });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const trim = (list: string[]) => list.map((x) => x.trim()).filter(Boolean);
  const headlines = trim(f.headlines);
  const descriptions = trim(f.descriptions);
  const keywords = [...new Set(trim(f.keywords.split(/[\n,]/)))];
  const save = useMutation({
    mutationFn: () =>
      api.post(`${googleBase(workspace.id)}/campaigns`, { name: f.name, finalUrl: f.finalUrl, headlines, descriptions, keywords: keywords.map((text) => ({ text, match: f.match })), geoIds: f.locations.map((l) => l.id), dailyBudget: Number(f.dailyBudget) || 0, notPolitical: f.notPolitical, launch: f.launch }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['google-campaigns', workspace.id] });
      toast.success(f.launch ? 'Ad started. Google reviews it first, usually within a day.' : 'Ad saved, paused. Start it from Campaigns.');
      navigate('..', { relative: 'path' });
    },
  });
  const err = (k: string) => fieldError(save.error, k);
  let host = 'example.com';
  try {
    host = new URL(f.finalUrl).hostname;
  } catch {
    /* not a full link yet */
  }
  const ready = f.name.trim() && f.finalUrl && headlines.length >= 3 && descriptions.length >= 2 && keywords.length && f.locations.length && Number(f.dailyBudget) > 0 && f.notPolitical;
  return (
    <div className="max-w-5xl">
      <PageHeader title="Create a Google search ad" description="Shows when people search for your keywords. Google charges your ad account." />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <FormError error={save.error} />
          <FormCard title="The ad">
            <Field label="Campaign name" htmlFor="ga-name" hint="Only you see this." error={err('name')}>
              <Input id="ga-name" maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label="Website link" htmlFor="ga-url" error={err('finalUrl')}>
              <Input id="ga-url" type="url" placeholder="https://…" value={f.finalUrl} onChange={(e) => set({ finalUrl: e.target.value.trim() })} />
            </Field>
            <Lines label="Headlines" hint="At least 3, all different. Google mixes them." max={30} min={3} limit={15} value={f.headlines} onChange={(v) => set({ headlines: v })} error={err('headlines')} />
            <Lines label="Descriptions" hint="At least 2, all different." max={90} min={2} limit={4} value={f.descriptions} onChange={(v) => set({ descriptions: v })} error={err('descriptions')} />
          </FormCard>
          <FormCard title="Who sees it">
            <Field label="Keywords" htmlFor="ga-kw" hint="One per line, up to 50. What would a customer search for?" error={err('keywords')}>
              <textarea id="ga-kw" rows={4} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none" placeholder={'dentist near me\nteeth cleaning indore'} value={f.keywords} onChange={(e) => set({ keywords: e.target.value })} />
            </Field>
            <Field label="How close must the search be?" htmlFor="ga-match">
              <Select id="ga-match" value={f.match} onChange={(e) => set({ match: e.target.value as Match })}>
                <option value="PHRASE">Same meaning (phrase)</option>
                <option value="EXACT">Only this search (exact)</option>
                <option value="BROAD">Also related searches (broad)</option>
              </Select>
            </Field>
            <SearchPicker<Geo> path={`${googleBase(workspace.id)}/locations`} label="Locations" placeholder="Search a city, state or country" chosen={f.locations} keyOf={(l) => l.id} describe={(l) => l.type} onAdd={(l) => set({ locations: [...f.locations, l] })} onRemove={(l) => set({ locations: f.locations.filter((x) => x !== l) })} />
            {err('geoIds') && <p className="text-xs text-red-600">{err('geoIds')}</p>}
          </FormCard>
          <FormCard title="Budget">
            <Field label={`Per day (${currency})`} htmlFor="ga-budget" hint="Google may spend up to twice this on one day, but not more than 30.4 times it in a month." error={err('dailyBudget')}>
              <Input id="ga-budget" type="number" min={1} className="sm:w-48" value={f.dailyBudget} onChange={(e) => set({ dailyBudget: e.target.value })} />
            </Field>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={f.notPolitical} onChange={(e) => set({ notPolitical: e.target.checked })} />
              <span>
                This is not a political ad for the European Union. <span className="text-slate-500">Google asks every advertiser.</span>
              </span>
            </label>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-700">Start right away</p>
                <p className="text-xs text-slate-500">{f.launch ? 'Starts spending after Google approves it.' : 'Off: the ad is saved paused and spends nothing.'}</p>
              </div>
              <Toggle checked={f.launch} onChange={(launch) => set({ launch })} label="Start right away" />
            </div>
          </FormCard>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => navigate('..', { relative: 'path' })}>
              Cancel
            </Button>
            <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!ready}>
              {f.launch ? 'Create and start' : 'Save paused'}
            </Button>
          </div>
        </div>
        <aside className="lg:sticky lg:top-0 lg:self-start" aria-label="Preview">
          <p className="mb-2 text-sm font-medium text-slate-700">Preview</p>
          <Card className="p-4">
            <p className="text-xs text-slate-500">Sponsored · {host}</p>
            <p className="mt-1 text-base break-words text-blue-700">{(headlines.length ? headlines : ['Headline 1', 'Headline 2']).slice(0, 3).join(' | ')}</p>
            <p className="mt-1 text-sm break-words text-slate-600">{descriptions.slice(0, 2).join(' ') || 'Your description shows here.'}</p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
