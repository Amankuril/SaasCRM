import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useToast } from '../../components/feedback';
import { Alert, Button, Card, LoadError, PageHeader, Select, Spinner, cn, errorMessage } from '../../components/ui';
import { api } from '../../lib/api';
import { brandName } from '../../lib/branding';
import { useWorkspace } from '../../layouts/workspaceContext';
import { AccountPicker } from './AdsHomePage';
import { takeReturn } from './hubShared';
import { useAdsHome } from './shared';

export interface AdsSetup {
  login: boolean;
  adAccount: string | null;
  page: { id: string; name: string } | null;
  leadTerms: boolean | null;
  whatsapp: boolean | null;
  leads: boolean;
  ads: number;
}

export function useAdsSetup() {
  const { workspace } = useWorkspace();
  return useQuery({ queryKey: ['fbads', workspace.id, 'setup'], queryFn: () => api.get<AdsSetup>(`/workspaces/${workspace.id}/facebook-ads/setup`) });
}

/** One numbered line of a setup list. */
export function SetupStep({ n, done, title, text, children }: { n: number; done: boolean; title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3 px-4 py-4 sm:px-5">
      <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-medium', done ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600')}>{done ? <Check className="size-4" aria-label="Done" /> : n}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{title}</p>
        <div className="mt-0.5 text-sm text-slate-600">{text}</div>
        {children && <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>}
      </div>
    </li>
  );
}

export function SetupProgress({ done, total }: { done: number; total: number }) {
  return (
    <div className="mb-4">
      <p className="mb-1.5 text-sm text-slate-600">
        {done} of {total} steps done
      </p>
      <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Setup" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="h-full rounded-full bg-brand-600" style={{ width: `${(done / total) * 100}%` }} />
      </div>
    </div>
  );
}

const outside = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-surface px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-50';

/** Ads Manager > Meta Ads > Setup: from the Facebook login to the first ad. */
export function SetupPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [picking, setPicking] = useState(false);
  const manage = can('ads:manage');
  const base = `/workspaces/${workspace.id}/facebook-ads`;
  const setup = useAdsSetup();
  const home = useAdsHome();
  const s = setup.data;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['fbads', workspace.id] });

  // Back from the Facebook login.
  useEffect(() => {
    const fb = params.get('fb');
    const back = takeReturn();
    if (!fb) return;
    if (fb === 'choose' && !back) setPicking(true);
    if (fb === 'cancelled') toast.error('Facebook login was cancelled.');
    if (fb === 'expired') toast.error('That login link expired. Try again.');
    if (fb === 'error') toast.error(`Facebook login failed: ${params.get('message') ?? 'unknown error'}`);
    setParams({}, { replace: true });
    void refresh();
    // The login started on another page, such as Social: go back there once the ad account is known.
    if (back && fb !== 'choose') void navigate(back, { replace: true });
    else if (back) void setup.refetch().then((r) => (r.data?.adAccount ? navigate(back, { replace: true }) : setPicking(true)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = useMutation({ mutationFn: () => api.post<{ url: string }>(`${base}/connect`), onSuccess: (r) => window.location.assign(r.url), onError: (e) => toast.error(e) });
  const pages = useQuery({ queryKey: ['fbads-pages', workspace.id], queryFn: () => api.get<{ pages: { id: string; name: string }[] }>(`${base}/pages`), enabled: manage && !!s?.adAccount });
  const choose = useMutation({
    mutationFn: (pageId: string) => api.put<{ warning: string | null }>(`${base}/page`, { pageId }),
    onSuccess: (r) => {
      void refresh();
      void queryClient.invalidateQueries({ queryKey: ['lead-setup', workspace.id] });
      if (r.warning) toast.error(r.warning);
      else toast.success('Page saved. Its new leads will arrive in Contacts.');
    },
    onError: (e) => toast.error(e),
  });

  if (setup.isPending) return <Spinner />;
  if (setup.error) return <LoadError error={setup.error} onRetry={() => void setup.refetch()} />;
  const steps = [s!.login, !!s!.adAccount, !!s!.page && s!.leads, !!s!.leadTerms, !!s!.whatsapp, s!.ads > 0];
  const check = (
    <Button variant="ghost" onClick={() => void setup.refetch()} loading={setup.isFetching}>
      Check again
    </Button>
  );

  return (
    <div className="max-w-2xl">
      <PageHeader title="Set up Meta Ads" description="Connect once, then run Facebook and Instagram ads and get the leads here." />
      <SetupProgress done={steps.filter(Boolean).length} total={steps.length} />
      {!manage && <div className="mb-4"><Alert tone="info">Only an owner or admin can change this.</Alert></div>}
      <Card>
        <ol className="divide-y divide-slate-100">
          <SetupStep n={1} done={steps[0]!} title="Continue with Facebook" text={s!.login ? `Connected${home.data?.connection?.fbUserName ? ` as ${home.data.connection.fbUserName}` : ''}.` : `Log in and allow your Page and ad account. ${brandName()} never sees your password.`}>
            {manage && !s!.login && (
              <Button className="bg-[#1877F2] hover:bg-[#166FE5]" onClick={() => connect.mutate()} loading={connect.isPending}>
                Continue with Facebook
              </Button>
            )}
          </SetupStep>
          <SetupStep n={2} done={steps[1]!} title="Choose the ad account" text={s!.adAccount ?? 'Ads are paid from this account, directly to Meta.'}>
            {manage && s!.login && (
              <Button variant={s!.adAccount ? 'secondary' : 'primary'} onClick={() => setPicking(true)}>
                {s!.adAccount ? 'Change' : 'Choose ad account'}
              </Button>
            )}
          </SetupStep>
          <SetupStep n={3} done={steps[2]!} title="Choose your Facebook Page" text={s!.page && !s!.leads ? `${s!.page.name} is saved, but its leads do not arrive yet. Choose it again.` : 'Ads run in the name of this Page, and its leads arrive in Contacts.'}>
            {manage && s!.adAccount && (pages.isPending ? <Spinner /> : pages.error ? <Alert>{errorMessage(pages.error)}</Alert> : (
              <>
                <Select aria-label="Facebook Page" className="w-full sm:w-72" value={choose.isPending ? choose.variables : (s!.page?.id ?? '')} disabled={choose.isPending} onChange={(e) => e.target.value && choose.mutate(e.target.value)}>
                  <option value="">Choose a Page…</option>
                  {pages.data.pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                {s!.page && !s!.leads && <Button onClick={() => choose.mutate(s!.page!.id)} loading={choose.isPending}>Try again</Button>}
              </>
            ))}
          </SetupStep>
          <SetupStep n={4} done={steps[3]!} title="Accept the lead form terms" text={s!.leadTerms ? 'Accepted.' : s!.page && s!.leadTerms === null ? 'Facebook did not say if this is done. Open the page to check. Needed only for lead forms.' : 'Meta asks for this once per Page, before it can collect leads.'}>
            {s!.page && !s!.leadTerms && (
              <>
                <a className={outside} href={`https://www.facebook.com/ads/leadgen/tos?page_id=${s!.page.id}`} target="_blank" rel="noreferrer">
                  Open the terms <ExternalLink className="size-4" />
                </a>
                {check}
              </>
            )}
          </SetupStep>
          <SetupStep n={5} done={steps[4]!} title="Link your WhatsApp number to the Page" text={s!.whatsapp ? 'Linked.' : s!.page && s!.whatsapp === null ? 'Facebook did not say if this is done. Open the Page to check. Needed only for WhatsApp ads.' : 'Needed for ads that open a WhatsApp chat. In the Page settings, open Linked accounts, then WhatsApp.'}>
            {s!.page && !s!.whatsapp && (
              <>
                <a className={outside} href={`https://www.facebook.com/${s!.page.id}`} target="_blank" rel="noreferrer">
                  Open the Page <ExternalLink className="size-4" />
                </a>
                {check}
              </>
            )}
          </SetupStep>
          <SetupStep n={6} done={steps[5]!} title="Create your first ad" text={s!.ads ? `${s!.ads} ${s!.ads === 1 ? 'ad' : 'ads'} in this account.` : 'A picture, a text, a budget. You can start it paused.'}>
            {manage && s!.page && (
              <Link to="../meta/create" className="inline-flex min-h-9 items-center rounded-lg bg-brand-600 px-3.5 text-sm font-medium text-white hover:bg-brand-700">
                Create ad
              </Link>
            )}
          </SetupStep>
        </ol>
      </Card>
      {picking && <AccountPicker current={home.data?.connection ?? undefined} onClose={() => setPicking(false)} />}
    </div>
  );
}
