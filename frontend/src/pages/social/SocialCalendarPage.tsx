import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, ExternalLink, Plus } from 'lucide-react';
import { useState } from 'react';
import { DatePicker, TimePicker, nowInZone, ymd } from '../../components/DateTimePicker';
import { Modal } from '../../components/crm';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { Alert, Badge, Button, Card, Field, LoadError, PageHeader, Select, Spinner, cn, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api, type ApiError } from '../../lib/api';
import { formatInZone, zonedLocalToIso } from '../../lib/options';
import { PlatformBoxes } from './SocialRepliesPage';
import { FileView, PLATFORM, SetupNotice, UploadButton, socialBase, useBrand, useSocialSetup, type Platform, type SocialFile } from './shared';

type Status = 'draft' | 'pending' | 'scheduled' | 'publishing' | 'published' | 'partly' | 'failed';
interface Post {
  id: string;
  type: 'text' | 'image' | 'reel';
  text: string;
  file: SocialFile | null;
  pageId: string;
  platforms: Platform[];
  scheduledAt: string | null;
  status: Status;
  rev: number;
  targets: { platform: Platform; status: 'waiting' | 'sending' | 'container' | 'sent' | 'failed' | 'unconfirmed'; error: string | null; permalink: string | null; likes: number | null; comments: number | null; resultsAt: string | null }[];
  history: { at: string; text: string; by: string | null }[];
}
const STATUS: Record<Status, { label: string; tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' }> = {
  draft: { label: 'Draft', tone: 'gray' },
  pending: { label: 'Needs approval', tone: 'amber' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  publishing: { label: 'Publishing', tone: 'blue' },
  published: { label: 'Published', tone: 'green' },
  partly: { label: 'Partly published', tone: 'red' },
  failed: { label: 'Not published', tone: 'red' },
};
const TARGET = { waiting: 'Waiting', sending: 'Sending', container: 'Being prepared', sent: 'Published', failed: 'Not published', unconfirmed: 'Not sure if it went out' };
const TYPES = { text: 'Text', image: 'Picture', reel: 'Reel' };

const dayOf = (iso: string, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const timeOf = (iso: string, zone: string) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const title = (p: Post) => p.text.split('\n')[0] || TYPES[p.type];

/** Social > Calendar: plan, approve and publish posts. */
export function SocialCalendarPage() {
  const { workspace, can } = useWorkspace();
  const zone = workspace.timezone;
  const today = nowInZone(zone).date;
  const [month, setMonth] = useState({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 });
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ post: Post | null; date: string | null } | null>(null);
  const next = new Date(Date.UTC(month.y, month.m + 1, 1));
  const from = zonedLocalToIso(`${ymd(month.y, month.m, 1)}T00:00`, zone);
  const to = zonedLocalToIso(`${ymd(next.getUTCFullYear(), next.getUTCMonth(), 1)}T00:00`, zone);
  const list = useQuery({
    queryKey: ['social', workspace.id, 'posts', from],
    queryFn: () => api.get<{ posts: Post[] }>(`${socialBase(workspace.id)}/posts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    refetchInterval: (q) => (q.state.data?.posts.some((p) => p.status === 'publishing') ? 5_000 : 60_000),
  });
  const move = (n: number) => { const d = new Date(Date.UTC(month.y, month.m + n, 1)); setMonth({ y: d.getUTCFullYear(), m: d.getUTCMonth() }); };
  const posts = list.data?.posts ?? [];
  const planned = posts.filter((p) => p.scheduledAt);
  const ideas = posts.filter((p) => !p.scheduledAt);
  const lead = (new Date(Date.UTC(month.y, month.m, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(month.y, month.m + 1, 0)).getUTCDate();
  const plan = can('campaigns:manage');
  const shown = posts.find((p) => p.id === open);

  return (
    <>
      <PageHeader
        title="Content calendar"
        description="Plan posts for Facebook and Instagram. Nothing goes out before it is approved."
        actions={plan && (
          <Button onClick={() => setEditing({ post: null, date: null })}>
            <Plus className="size-4" /> New post
          </Button>
        )}
      />
      <SetupNotice features={['facebook_posts', 'instagram_posts']} />
      <div className="mb-3 flex items-center gap-1">
        <Button variant="ghost" aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft className="size-4" /></Button>
        <h2 className="min-w-36 text-center font-medium text-ink">{new Date(Date.UTC(month.y, month.m, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2>
        <Button variant="ghost" aria-label="Next month" onClick={() => move(1)}><ChevronRight className="size-4" /></Button>
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} what="the calendar" />
      ) : (
        <>
          <Card className="hidden overflow-hidden md:block">
            <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-xs text-slate-500">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="px-2 py-2">{d}</div>)}
            </div>
            <div className="grid grid-cols-7">
              {Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => {
                const n = i - lead + 1;
                const date = n >= 1 && n <= days ? ymd(month.y, month.m, n) : null;
                return (
                  <div key={i} className={cn('min-h-28 min-w-0 border-r border-b border-slate-100 p-1.5', !date && 'bg-slate-50')}>
                    {date && (
                      <>
                        {plan && date >= today ? (
                          <button type="button" aria-label={`New post on ${date}`} className={cn('rounded px-1.5 text-xs hover:bg-slate-100', date === today ? 'font-semibold text-brand-700' : 'text-slate-500')} onClick={() => setEditing({ post: null, date })}>{n}</button>
                        ) : (
                          <span className={cn('px-1.5 text-xs', date === today ? 'font-semibold text-brand-700' : 'text-slate-400')}>{n}</span>
                        )}
                        <ul className="mt-1 space-y-1">
                          {planned.filter((p) => dayOf(p.scheduledAt!, zone) === date).map((p) => (
                            <li key={p.id}>
                              <button type="button" onClick={() => setOpen(p.id)} className="block w-full min-w-0 rounded-md border border-slate-200 bg-surface px-1.5 py-1 text-left text-xs hover:border-slate-400">
                                <span className="block truncate text-slate-800">{timeOf(p.scheduledAt!, zone)} {title(p)}</span>
                                <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
          <div className="md:hidden">
            <PostList posts={planned} zone={zone} empty="No posts planned this month." onOpen={setOpen} />
          </div>
          <h2 className="mt-6 mb-2 font-medium text-ink">Without a date</h2>
          <PostList posts={ideas} zone={zone} empty="Posts without a date wait here." onOpen={setOpen} />
        </>
      )}
      {shown && !editing && <PostDialog post={shown} onClose={() => setOpen(null)} onEdit={() => setEditing({ post: shown, date: null })} />}
      {editing && <PostForm key={editing.post?.id ?? 'new'} post={editing.post} date={editing.date} onClose={() => setEditing(null)} onSaved={(id) => (setEditing(null), setOpen(id))} />}
    </>
  );
}

function PostList({ posts, zone, empty, onOpen }: { posts: Post[]; zone: string; empty: string; onOpen: (id: string) => void }) {
  if (!posts.length) return <p className="rounded-xl border border-slate-200 px-4 py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <Card>
      <ul className="divide-y divide-slate-100">
        {posts.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onOpen(p.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50">
              {p.file?.kind === 'image' && <img src={p.file.url} alt="" className="size-10 shrink-0 rounded object-cover" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{title(p)}</span>
                <span className="text-xs text-slate-500">{[p.platforms.map((x) => PLATFORM[x]).join(' and '), p.scheduledAt && formatInZone(p.scheduledAt, zone)].filter(Boolean).join(' · ')}</span>
              </span>
              <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PostDialog({ post: p, onClose, onEdit }: { post: Post; onClose: () => void; onEdit: () => void }) {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useSocialSetup();
  const plan = can('campaigns:manage');
  const approve = can('ads:manage');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'posts'] });
  const act = useMutation<{ post: Post } | undefined, ApiError, { action: string; body?: object }>({
    mutationFn: (v) => api.post(`${socialBase(workspace.id)}/posts/${p.id}/${v.action}`, { rev: p.rev, ...v.body }),
    onSettled: () => void refresh(),
    onError: (e, v) => {
      if (e.code === 'CHECK_FIRST') confirmThen(`${e.message} Is the post missing there?`, () => act.mutate({ ...v, body: { checked: true } }), 'It is not there, try again');
      else toast.error(e);
    },
  });
  const remove = useMutation({ mutationFn: () => api.delete(`${socialBase(workspace.id)}/posts/${p.id}`), onSuccess: () => (void refresh(), onClose()), onError: (e) => toast.error(e), meta: { done: 'Post deleted.' } });
  const busy = (a: string) => act.isPending && act.variables.action === a;
  const waiting = p.status === 'draft' || p.status === 'pending';
  const out = p.targets.some((t) => t.status === 'sent');
  const page = setup.data?.pages.find((x) => x.id === p.pageId);
  return (
    <Modal title={TYPES[p.type]} onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
          <span className="text-slate-600">{[page?.name, p.platforms.map((x) => PLATFORM[x]).join(' and '), p.scheduledAt ? formatInZone(p.scheduledAt, workspace.timezone) : 'No date'].filter(Boolean).join(' · ')}</span>
        </p>
        {p.file && <FileView file={p.file} className="max-h-80 w-full rounded-lg bg-slate-100 object-contain" />}
        {p.text && <p className="break-words whitespace-pre-wrap text-slate-800">{p.text}</p>}
        {p.targets.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {p.targets.map((t) => (
              <li key={t.platform} className="px-3 py-2.5">
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{PLATFORM[t.platform]}: {TARGET[t.status]}</span>
                  {t.permalink && <a href={t.permalink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline">Open <ExternalLink className="size-3.5" /></a>}
                </p>
                {t.error && <p className="mt-1 text-red-700">{t.error}</p>}
                {t.resultsAt && <p className="mt-1 text-slate-600">{t.likes ?? '—'} likes, {t.comments ?? '—'} comments, read {formatInZone(t.resultsAt, workspace.timezone)}</p>}
              </li>
            ))}
          </ul>
        )}
        <details className="text-slate-600">
          <summary className="cursor-pointer">History</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {p.history.map((h, i) => <li key={i}>{formatInZone(h.at, workspace.timezone)}: {h.text}{h.by && `, ${h.by}`}</li>)}
          </ul>
        </details>
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
          {plan && ['draft', 'pending', 'scheduled', 'failed'].includes(p.status) && <Button variant="ghost" loading={remove.isPending} onClick={() => confirmThen('Delete this post? It is removed from the calendar.', () => remove.mutate(), 'Delete')}>Delete</Button>}
          {plan && !out && ['draft', 'pending', 'scheduled', 'failed'].includes(p.status) && <Button variant="secondary" onClick={onEdit}>Edit</Button>}
          {plan && ['pending', 'scheduled'].includes(p.status) && <Button variant="secondary" loading={busy('withdraw')} onClick={() => act.mutate({ action: 'withdraw' })}>Back to draft</Button>}
          {plan && !approve && p.status === 'draft' && <Button loading={busy('submit')} onClick={() => act.mutate({ action: 'submit' })}>Send for approval</Button>}
          {approve && waiting && (
            <>
              <Button variant="secondary" loading={busy('approve')} onClick={() => confirmThen(`Publish this now on ${p.platforms.map((x) => PLATFORM[x]).join(' and ')}? Everybody can see it.`, () => act.mutate({ action: 'approve', body: { now: true } }), 'Publish')}>Publish now</Button>
              {p.scheduledAt && <Button loading={busy('approve')} onClick={() => act.mutate({ action: 'approve' })}>Approve and schedule</Button>}
            </>
          )}
          {approve && ['failed', 'partly'].includes(p.status) && <Button loading={busy('retry')} onClick={() => act.mutate({ action: 'retry' })}>Try again</Button>}
          {out && <Button variant="secondary" loading={busy('results')} onClick={() => act.mutate({ action: 'results' })}>Read results</Button>}
        </div>
      </div>
    </Modal>
  );
}

function PostForm({ post, date, onClose, onSaved }: { post: Post | null; date: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const { workspace } = useWorkspace();
  const zone = workspace.timezone;
  const queryClient = useQueryClient();
  const setup = useSocialSetup();
  const brand = useBrand();
  const today = nowInZone(zone).date;
  const at = post?.scheduledAt ?? null;
  const [v, setV] = useState({ type: post?.type ?? ('image' as Post['type']), text: post?.text ?? '', file: post?.file ?? (null as SocialFile | null), pageId: post?.pageId ?? '', platforms: post?.platforms ?? (['facebook'] as Platform[]), date: at ? dayOf(at, zone) : (date ?? ''), time: at ? timeOf(at, zone) : '10:00' });
  const pages = setup.data?.pages ?? [];
  const pageId = v.pageId || (pages.length === 1 ? pages[0]!.id : '');
  const kind = v.type === 'reel' ? 'video' : 'image';
  const library = (brand.data?.creatives ?? []).filter((c) => c.kind === kind);
  const limit = v.platforms.includes('instagram') ? 2200 : 5000;
  const save = useMutation({
    mutationFn: () => {
      const body = { type: v.type, text: v.text, fileId: v.type === 'text' ? null : (v.file?.id ?? null), pageId, platforms: v.platforms, scheduledAt: v.date ? zonedLocalToIso(`${v.date}T${v.time}`, zone) : null };
      const base = `${socialBase(workspace.id)}/posts`;
      return post ? api.put<{ post: Post }>(`${base}/${post.id}`, { ...body, rev: post.rev }) : api.post<{ post: Post }>(base, body);
    },
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'posts'] });
      void queryClient.invalidateQueries({ queryKey: ['social', workspace.id, 'brand'] });
      onSaved(r.post.id);
    },
    meta: { done: 'Post saved. It goes out after it is approved.' },
  });
  const err = (k: string) => fieldError(save.error, k);
  const setType = (type: Post['type']) => setV({ ...v, type, file: (type === 'reel') === (v.file?.kind === 'video') ? v.file : null, platforms: type === 'text' ? ['facebook'] : v.platforms });
  return (
    <Modal title={post ? 'Edit post' : 'New post'} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Page" htmlFor="post-page" error={err('pageId')}>
            <Select id="post-page" value={pageId} onChange={(e) => setV({ ...v, pageId: e.target.value })}>
              <option value="">{setup.isPending ? 'Loading…' : pages.length ? 'Choose a Page' : 'No Pages yet, open Setup'}</option>
              {pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Kind" htmlFor="post-type">
            <Select id="post-type" value={v.type} onChange={(e) => setType(e.target.value as Post['type'])}>
              <option value="image">Picture</option>
              <option value="text">Text only (Facebook)</option>
              <option value="reel">Reel</option>
            </Select>
          </Field>
        </div>
        {v.type !== 'text' ? <PlatformBoxes value={v.platforms} onChange={(platforms) => setV({ ...v, platforms })} error={err('platforms')} /> : err('platforms') && <p className="text-xs text-red-600">{err('platforms')}</p>}
        {v.type !== 'text' && (
          <div>
            <p className="mb-2 text-sm font-medium text-slate-700">{kind === 'video' ? 'Video' : 'Picture'}</p>
            {v.file && <FileView file={v.file} className="mb-2 max-h-56 rounded-lg bg-slate-100 object-contain" />}
            <div className="flex flex-wrap items-start gap-2">
              <UploadButton accept={kind === 'video' ? 'video/mp4' : 'image/jpeg,image/png'} label={v.file ? 'Upload another' : 'Upload'} onDone={(file) => setV((x) => ({ ...x, file }))} />
              {library.length > 0 && (
                <Select aria-label="Choose from the library" className="w-full sm:w-60" value={library.find((c) => c.file.id === v.file?.id)?.file.id ?? ''} onChange={(e) => { const c = library.find((x) => x.file.id === e.target.value); if (c) setV({ ...v, file: c.file }); }}>
                  <option value="">From the library…</option>
                  {library.map((c) => <option key={c.id} value={c.file.id}>{c.name}</option>)}
                </Select>
              )}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">{kind === 'video' ? 'MP4, upright (9:16), 3 to 90 seconds, at least 540 x 960, up to 16 MB.' : 'JPG or PNG. Instagram takes JPG only.'}</p>
            {err('fileId') && <p className="mt-1 text-xs text-red-600">{err('fileId')}</p>}
          </div>
        )}
        <Field label="Text" htmlFor="post-text" error={err('text')} hint={`${v.text.length} of ${limit} letters`}>
          <textarea id="post-text" rows={5} className="w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm text-ink focus:border-brand-600 focus:outline-none" value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} />
        </Field>
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">When (optional)</p>
          <div className="flex flex-wrap items-center gap-2">
            <DatePicker value={v.date} min={today} onChange={(d) => setV({ ...v, date: d })} />
            {v.date && <TimePicker value={v.time} onChange={(time) => setV({ ...v, time })} />}
            {v.date && <Button type="button" variant="ghost" onClick={() => setV({ ...v, date: '' })}>Clear</Button>}
          </div>
        </div>
        {workspace.panel === 'clinic' && <p className="text-sm text-slate-500">Do not show or name patients without their written permission.</p>}
        {post && post.status !== 'draft' && <Alert tone="info">After a change this post needs approval again.</Alert>}
        {save.error && !['pageId', 'platforms', 'fileId', 'text'].some(err) && <Alert>{errorMessage(save.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
