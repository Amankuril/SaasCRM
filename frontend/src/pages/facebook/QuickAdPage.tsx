import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Globe, ImageIcon, MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, Field, Input, PageHeader, Select, Spinner, Toggle, cn, fieldError } from '../../components/ui';
import { api, type LeadSetup } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { FormCard, FormError, MediaInput, SearchPicker, Segmented, toIso, type Location, type Upload } from './AdsCreatePages';
import { useFbRows } from './AdsDialogs';
import { NewLeadFormDialog } from './NewLeadFormDialog';
import { useAdsSetup } from './SetupPage';
import { useAdsHome } from './shared';

type Goal = 'whatsapp' | 'lead_form' | 'website';
const GOALS = [
  { value: 'whatsapp', label: 'WhatsApp chats', text: 'The button opens a chat with you.', icon: MessageCircle, button: 'WhatsApp' },
  { value: 'lead_form', label: 'Leads', text: 'People leave their name and number in a form.', icon: FileText, button: 'Sign up' },
  { value: 'website', label: 'Website visits', text: 'The button opens your website.', icon: Globe, button: 'Learn more' },
] as const;

/** Ads Manager > Meta Ads > Create ad: the whole ad on one page, with a preview. */
export function QuickAdPage() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const base = `/workspaces/${workspace.id}/facebook-ads`;
  const setup = useAdsSetup();
  const home = useAdsHome();
  const audiences = useFbRows('audience');
  const leadSetup = useQuery({ queryKey: ['lead-setup', workspace.id], queryFn: () => api.get<LeadSetup>(`${base}/lead-setup`) });
  const [newForm, setNewForm] = useState(false);
  const [image, setImage] = useState<Upload | null>(null);
  const [f, setF] = useState({
    goal: 'whatsapp' as Goal,
    name: '',
    leadFormId: '',
    link: '',
    dailyBudget: '',
    endTime: '',
    locations: [] as Location[],
    ageMin: 18,
    ageMax: 65,
    gender: 'all' as 'all' | 'male' | 'female',
    audienceId: '',
    platforms: 'both' as 'both' | 'facebook' | 'instagram',
    text: '',
    headline: '',
    specialAdCategory: 'NONE',
    launch: false,
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const page = setup.data?.page;
  const forms = (leadSetup.data?.forms ?? []).filter((x) => x.pageId === page?.id && x.status !== 'ARCHIVED');
  const currency = home.data?.connection?.currency ?? 'INR';
  const preview = image?.type === 'image' ? image.preview : null;
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const save = useMutation({
    mutationFn: () =>
      api.post<{ launched: boolean; warning: string | null }>(`${base}/quick-ad`, {
        ...f,
        pageId: page!.id,
        leadFormId: f.goal === 'lead_form' ? f.leadFormId || null : null,
        link: f.goal === 'website' ? f.link || null : null,
        dailyBudget: Number(f.dailyBudget) || 0,
        endTime: toIso(f.endTime),
        audienceId: f.audienceId || null,
        imageHash: image?.type === 'image' ? image.hash : '',
      }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['fbads-list', workspace.id] });
      void queryClient.invalidateQueries({ queryKey: ['fbads', workspace.id] });
      if (r.warning) toast.error(r.warning);
      else toast.success(r.launched ? 'Ad started. Meta reviews it first, usually within a day.' : 'Ad saved, paused. Start it from Campaigns.');
      navigate('../meta/campaigns');
    },
  });

  if (setup.isPending) return <Spinner />;
  if (!page)
    return (
      <div className="max-w-2xl">
        <PageHeader title="Create ad" />
        <Alert tone="info">
          Finish the setup first: connect Facebook and choose your Page.{' '}
          <Link to="../setup" className="font-medium underline">
            Open Setup
          </Link>
        </Alert>
      </div>
    );
  const goal = GOALS.find((g) => g.value === f.goal)!;
  const err = (k: string) => fieldError(save.error, k);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Create ad" description={`Runs in the name of ${page.name}. Meta charges your ad account.`} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <FormError error={save.error} />
          <FormCard title="What do you want?">
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Goal">
              {GOALS.map((g) => (
                <button key={g.value} type="button" role="radio" aria-checked={f.goal === g.value} onClick={() => set({ goal: g.value })} className={cn('rounded-lg border p-3 text-left', f.goal === g.value ? 'border-brand-500 bg-brand-50/60' : 'border-slate-200 hover:border-slate-300')}>
                  <g.icon className="mb-2 size-5 text-brand-600" strokeWidth={1.5} />
                  <span className="block text-sm font-medium text-ink">{g.label}</span>
                  <span className="block text-xs text-slate-500">{g.text}</span>
                </button>
              ))}
            </div>
            {f.goal === 'whatsapp' && setup.data?.whatsapp === false && <Alert tone="info">This Page has no WhatsApp number linked yet. Link it in Setup first, or Meta will refuse the ad.</Alert>}
            {f.goal === 'lead_form' && (
              <Field label="Lead form" htmlFor="qa-form" error={err('leadFormId')}>
                <div className="flex flex-wrap gap-2">
                  <Select id="qa-form" className="min-w-0 flex-1" value={f.leadFormId} onChange={(e) => set({ leadFormId: e.target.value })}>
                    <option value="">Choose a form…</option>
                    {forms.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </Select>
                  <Button variant="secondary" onClick={() => setNewForm(true)}>
                    New form
                  </Button>
                </div>
              </Field>
            )}
            {f.goal === 'website' && (
              <Field label="Website link" htmlFor="qa-link" error={err('link')}>
                <Input id="qa-link" type="url" placeholder="https://…" value={f.link} onChange={(e) => set({ link: e.target.value.trim() })} />
              </Field>
            )}
          </FormCard>

          <FormCard title="The ad">
            <Field label="Name" htmlFor="qa-name" hint="Only you see this." error={err('name')}>
              <Input id="qa-name" maxLength={150} placeholder="e.g. Free check-up, January" value={f.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <MediaInput label="Picture (JPG or PNG, 1080×1080 works everywhere)" accept="image/jpeg,image/png" value={image} onChange={setImage} />
            {err('imageHash') && <p className="text-xs text-red-600">{err('imageHash')}</p>}
            <Field label="Text" htmlFor="qa-text" error={err('text')}>
              <textarea id="qa-text" rows={3} maxLength={2000} className="block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none" placeholder="Book your free dental check-up this week." value={f.text} onChange={(e) => set({ text: e.target.value })} />
            </Field>
            <Field label="Headline" htmlFor="qa-head" error={err('headline')}>
              <Input id="qa-head" maxLength={255} value={f.headline} onChange={(e) => set({ headline: e.target.value })} />
            </Field>
          </FormCard>

          <FormCard title="Who sees it">
            <SearchPicker<Location> type="locations" label="Locations" placeholder="Search a city, state or country" chosen={f.locations} keyOf={(l) => `${l.type}:${l.key}`} describe={(l) => l.type} onAdd={(l) => set({ locations: [...f.locations, l] })} onRemove={(l) => set({ locations: f.locations.filter((x) => x !== l) })} />
            {err('locations') && <p className="text-xs text-red-600">{err('locations')}</p>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label="From age" htmlFor="qa-amin" error={err('ageMin')}>
                <Input id="qa-amin" type="number" min={18} max={65} value={f.ageMin} onChange={(e) => set({ ageMin: Number(e.target.value) })} />
              </Field>
              <Field label="To age" htmlFor="qa-amax" error={err('ageMax')}>
                <Input id="qa-amax" type="number" min={18} max={65} value={f.ageMax} onChange={(e) => set({ ageMax: Number(e.target.value) })} />
              </Field>
              <Field label="Gender" htmlFor="qa-gender">
                <Select id="qa-gender" value={f.gender} onChange={(e) => set({ gender: e.target.value as typeof f.gender })}>
                  <option value="all">Everyone</option>
                  <option value="female">Women</option>
                  <option value="male">Men</option>
                </Select>
              </Field>
            </div>
            <Field label="Audience" htmlFor="qa-aud" hint="Optional. Make one from your contacts under Audiences.">
              <Select id="qa-aud" value={f.audienceId} onChange={(e) => set({ audienceId: e.target.value })}>
                <option value="">Everyone in these locations</option>
                {(audiences.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <div>
              <p className="mb-1.5 text-sm font-medium text-slate-700">Where it shows</p>
              <Segmented label="Where it shows" value={f.platforms} onChange={(platforms) => set({ platforms })} options={[{ value: 'both', label: 'Both' }, { value: 'facebook', label: 'Facebook' }, { value: 'instagram', label: 'Instagram' }]} />
            </div>
          </FormCard>

          <FormCard title="Budget">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={`Per day (${currency})`} htmlFor="qa-budget" error={err('dailyBudget')}>
                <Input id="qa-budget" type="number" min={1} value={f.dailyBudget} onChange={(e) => set({ dailyBudget: e.target.value })} />
              </Field>
              <Field label="Ends" htmlFor="qa-end" hint="Empty: runs until you pause it." error={err('endTime')}>
                <Input id="qa-end" type="datetime-local" value={f.endTime} onChange={(e) => set({ endTime: e.target.value })} />
              </Field>
            </div>
            <Field label="Special category" htmlFor="qa-special" hint="Meta requires this for ads about these subjects.">
              <Select id="qa-special" value={f.specialAdCategory} onChange={(e) => set({ specialAdCategory: e.target.value })}>
                <option value="NONE">None of these</option>
                <option value="CREDIT">Loans and financial products</option>
                <option value="EMPLOYMENT">Jobs</option>
                <option value="HOUSING">Housing</option>
                <option value="ISSUES_ELECTIONS_POLITICS">Social issues, elections or politics</option>
              </Select>
            </Field>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-700">Start right away</p>
                <p className="text-xs text-slate-500">{f.launch ? `Spends up to about ${currency} ${f.dailyBudget || '0'} a day after Meta approves it.` : 'Off: the ad is saved paused and spends nothing.'}</p>
              </div>
              <Toggle checked={f.launch} onChange={(launch) => set({ launch })} label="Start right away" />
            </div>
          </FormCard>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => navigate('../meta')}>
              Cancel
            </Button>
            <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!f.name.trim() || !image || !f.text.trim() || !f.locations.length || !Number(f.dailyBudget)}>
              {f.launch ? 'Create and start' : 'Save paused'}
            </Button>
          </div>
        </div>

        <aside className="lg:sticky lg:top-0 lg:self-start" aria-label="Preview">
          <p className="mb-2 text-sm font-medium text-slate-700">Preview</p>
          <Card className="overflow-hidden">
            <div className="px-3 py-2.5">
              <p className="text-sm font-medium text-ink">{page.name}</p>
              <p className="text-xs text-slate-500">Sponsored</p>
            </div>
            <p className="px-3 pb-3 text-sm break-words whitespace-pre-wrap text-slate-700">{f.text || 'Your text shows here.'}</p>
            {preview ? <img src={preview} alt="" className="aspect-square w-full object-cover" /> : <div className="flex aspect-square w-full items-center justify-center bg-slate-100 text-slate-400"><ImageIcon className="size-8" strokeWidth={1.5} /></div>}
            <div className="flex items-center justify-between gap-3 bg-slate-50 px-3 py-2.5">
              <p className="min-w-0 truncate text-sm font-medium text-ink">{f.headline || 'Headline'}</p>
              <span className="shrink-0 rounded-md bg-slate-200 px-3 py-1.5 text-xs font-medium text-slate-800">{goal.button}</span>
            </div>
          </Card>
          <p className="mt-2 text-xs text-slate-500">Facebook and Instagram may show it slightly differently.</p>
        </aside>
      </div>
      {newForm && <NewLeadFormDialog pageId={page.id} onClose={() => setNewForm(false)} onCreated={(id) => set({ leadFormId: id })} />}
    </div>
  );
}
