import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Bus, CalendarDays, FolderOpen, GraduationCap, House, Languages, ListChecks, LogOut, Megaphone, MessageCircle, MessageSquareText, MonitorCheck, NotebookPen, Trophy, UserCheck, Video, Wallet, type LucideIcon } from 'lucide-react';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { Skeleton } from '../../components/feedback';
import { Alert, Button, Field, Input, cn, fieldError } from '../../components/ui';
import { useLang } from '../book/shared';
import { LANGS, type Lang } from '../book/text';
import { ParentConsent } from './consent';
import { AttendancePage, DocumentsPage, FeesPage, NewsPage, RemarksPage } from './office';
import { ClassesPage, SyllabusPage } from './learning';
import { HomePage, HomeworkPage, MaterialsPage, ResultsPage, TimetablePage } from './school';
import { InstallPortal, ServicesPage, usePortalApp } from './services';
import { PortalProvider, call, lockedOut, moneyIn, problem, saveSession, savedSession, type About, type Me } from './shared';
import { OpenTests, TestsPage } from './tests';
import { say, type Word } from './text';

const PAGES: { path: string; word: Word; icon: LucideIcon; Page: ComponentType; /** In the bar at the bottom of a phone. */ main?: true }[] = [
  { path: '', word: 'home', icon: House, Page: HomePage, main: true },
  { path: 'timetable', word: 'timetable', icon: CalendarDays, Page: TimetablePage, main: true },
  { path: 'homework', word: 'homework', icon: NotebookPen, Page: HomeworkPage, main: true },
  { path: 'results', word: 'results', icon: Trophy, Page: ResultsPage, main: true },
  { path: 'fees', word: 'fees', icon: Wallet, Page: FeesPage, main: true },
  { path: 'tests', word: 'onlineTests', icon: MonitorCheck, Page: TestsPage },
  { path: 'classes', word: 'onlineClasses', icon: Video, Page: ClassesPage },
  { path: 'attendance', word: 'attendance', icon: UserCheck, Page: AttendancePage },
  { path: 'syllabus', word: 'syllabus', icon: ListChecks, Page: SyllabusPage },
  { path: 'materials', word: 'materials', icon: BookOpen, Page: MaterialsPage },
  { path: 'news', word: 'news', icon: Megaphone, Page: NewsPage },
  { path: 'remarks', word: 'remarks', icon: MessageSquareText, Page: RemarksPage },
  { path: 'services', word: 'services', icon: Bus, Page: ServicesPage },
  { path: 'documents', word: 'documents', icon: FolderOpen, Page: DocumentsPage },
];

/** Public: families sign in with a code on WhatsApp and see only their own children. */
export function PortalPage() {
  const { workspaceId = '', page = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const client = useQueryClient();
  usePortalApp(workspaceId);
  const about = useQuery({ queryKey: ['portal-about', workspaceId], queryFn: () => call<About>(workspaceId, ''), retry: false });
  const [lang, setLang] = useLang(about.data);
  const [session, setSession] = useState(() => savedSession(workspaceId));
  const [ended, setEnded] = useState(false);
  const me = useQuery({ queryKey: ['portal', workspaceId, session, 'me'], queryFn: () => call<Me>(workspaceId, '/me', { session }), enabled: !!session && !!about.data, retry: false });

  const leave = (again: boolean) => {
    saveSession(workspaceId, null);
    setSession(null);
    setEnded(again);
    // Nothing of this family stays in memory on a shared phone.
    client.removeQueries({ queryKey: ['portal', workspaceId] });
  };
  // Any page may find out that the session is over.
  useEffect(
    () =>
      client.getQueryCache().subscribe((e) => {
        const key = e.query.queryKey;
        if (session && key[0] === 'portal' && key[1] === workspaceId && key[2] === session && lockedOut(e.query.state.error)) queueMicrotask(() => leave(true));
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, workspaceId, session],
  );
  const name = about.data?.name;
  useEffect(() => {
    const root = document.documentElement;
    const title = document.title;
    root.dataset.book = 'education';
    if (name) document.title = `${say(lang, 'title')} · ${name}`;
    return () => {
      delete root.dataset.book;
      document.title = title;
    };
  }, [name, lang]);

  if (about.isPending) return <Loading />;
  if (!about.data) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <Alert>{problem(about.error, lang)}</Alert>
      </div>
    );
  }
  const a = about.data;
  const now = PAGES.find((p) => p.path === page);
  if (!now) return <Navigate to={`/portal/${workspaceId}`} replace />;

  if (!session) {
    return (
      <Frame about={a} lang={lang} onLang={setLang}>
        <div className="space-y-4">
          {ended && <Alert tone="info">{say(lang, 'ended')}</Alert>}
          <SignIn workspaceId={workspaceId} lang={lang} onSession={(s) => (setEnded(false), setSession(s))} />
        </div>
      </Frame>
    );
  }
  if (!me.data) {
    return (
      <Frame about={a} lang={lang} onLang={setLang}>
        {me.error && !lockedOut(me.error) ? (
          <div className="space-y-3">
            <Alert>{problem(me.error, lang)}</Alert>
            <Button variant="secondary" onClick={() => void me.refetch()}>
              {say(lang, 'retry')}
            </Button>
          </div>
        ) : (
          <Skeleton className="h-40 rounded-2xl" />
        )}
      </Frame>
    );
  }
  const family = me.data;
  const child = family.children.find((c) => c.id === params.get('child')) ?? family.children[0]!;
  const to = (path: string) => `/portal/${workspaceId}${path ? `/${path}` : ''}${family.children.length > 1 ? `?child=${child.id}` : ''}`;
  const { Page } = now;
  return (
    <PortalProvider value={{ workspaceId, session, lang, me: family, child, to, money: moneyIn(family.currency) }}>
      <Frame
        about={a}
        lang={lang}
        onLang={setLang}
        onLeave={() => leave(false)}
        below={
          <nav aria-label={say(lang, 'menu')} className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden">
            <div className="flex">
              {PAGES.filter((p) => p.main).map((p) => (
                <Link key={p.path} to={to(p.path)} aria-current={p === now ? 'page' : undefined} className={cn('flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 text-[11px] font-medium', p === now ? 'text-brand-700' : 'text-slate-600')}>
                  <p.icon className="size-5" aria-hidden />
                  <span className="max-w-full truncate">{say(lang, p.word)}</span>
                </Link>
              ))}
            </div>
          </nav>
        }
      >
        <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-surface p-4">
          <GraduationCap className="size-5 shrink-0 text-brand-700" aria-hidden />
          <div className="min-w-0 flex-1 basis-40">
            {family.children.length > 1 ? (
              <select aria-label={say(lang, 'child')} value={child.id} onChange={(e) => setParams({ child: e.target.value }, { replace: true })} className="min-h-11 w-full max-w-sm rounded-xl border border-slate-300 bg-surface px-3 font-semibold text-ink">
                {family.children.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="truncate font-semibold text-ink">{child.name}</p>
            )}
            <p className="mt-0.5 text-sm break-words text-slate-600">{[child.number && `#${child.number}`, ...child.batches].filter(Boolean).join(' · ')}</p>
          </div>
        </section>
        <nav aria-label={say(lang, 'menu')} className="hidden flex-wrap gap-1 rounded-2xl border border-slate-200 bg-surface p-1.5 sm:flex">
          {PAGES.map((p) => (
            <Link key={p.path} to={to(p.path)} aria-current={p === now ? 'page' : undefined} className={cn('inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-medium transition-colors', p === now ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100')}>
              <p.icon className="size-4" aria-hidden /> {say(lang, p.word)}
            </Link>
          ))}
        </nav>
        <main className="space-y-5" key={`${child.id}:${page}`}>
          {page !== '' && <h1 className="text-xl font-bold text-ink">{say(lang, now.word)}</h1>}
          {page === '' && <OpenTests />}
          {page === '' && <ParentConsent />}
          {page === '' && <InstallPortal lang={lang} />}
          <Page />
          {page === '' && (
            <div className="grid grid-cols-2 gap-2 sm:hidden">
              {PAGES.filter((p) => !p.main).map((p) => (
                <Link key={p.path} to={to(p.path)} className="flex min-h-14 items-center gap-2 rounded-2xl border border-slate-200 bg-surface px-3 text-sm font-medium text-ink">
                  <p.icon className="size-5 shrink-0 text-brand-700" aria-hidden /> <span className="min-w-0">{say(lang, p.word)}</span>
                </Link>
              ))}
            </div>
          )}
        </main>
      </Frame>
    </PortalProvider>
  );
}

function Loading() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:py-8" aria-busy>
      <Skeleton className="h-24 rounded-3xl" />
      <Skeleton className="h-40 rounded-2xl" />
    </div>
  );
}

function Frame({ about: a, lang, onLang, onLeave, below, children }: { about: About; lang: Lang; onLang: (l: Lang) => void; onLeave?: () => void; below?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-canvas" lang={lang === 'hi' ? 'hi' : 'en'}>
      <div className={cn('mx-auto max-w-3xl space-y-4 p-4 sm:py-8', below ? 'pb-28' : 'pb-12')}>
        <header className="rounded-3xl bg-brand-600 px-5 py-4 text-white sm:px-7 sm:py-6">
          <div className="flex items-center justify-between gap-3">
            <p className="flex min-w-0 items-center gap-2.5 font-semibold">
              {a.logoUrl && <img src={a.logoUrl} alt="" className="size-8 shrink-0 rounded-lg bg-white object-contain p-0.5" />}
              <span className="truncate">{a.name}</span>
            </p>
            <span className="flex shrink-0 items-center gap-1.5">
              <label className="flex items-center gap-1.5 rounded-full bg-white/15 py-1 pr-2 pl-3 text-sm focus-within:ring-2 focus-within:ring-white">
                <Languages className="size-4" aria-hidden />
                <span className="sr-only">{say(lang, 'language')}</span>
                <select value={lang} onChange={(e) => onLang(e.target.value as Lang)} className="bg-transparent py-1 outline-none [&>option]:text-black">
                  {LANGS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>
              {onLeave && (
                <button type="button" onClick={onLeave} aria-label={say(lang, 'signOut')} title={say(lang, 'signOut')} className="flex size-9 items-center justify-center rounded-full bg-white/15 hover:bg-white/25">
                  <LogOut className="size-4" />
                </button>
              )}
            </span>
          </div>
          <p className="mt-2 text-sm opacity-90">{say(lang, 'title')}</p>
        </header>
        {children}
        {a.whatsapp && (
          <footer className="border-t border-slate-200 pt-4 text-sm">
            <a href={`https://wa.me/${a.whatsapp.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1.5 font-medium text-slate-800 underline-offset-4 hover:underline">
              <MessageCircle className="size-4" aria-hidden /> {say(lang, 'write')}
            </a>
          </footer>
        )}
      </div>
      {below}
    </div>
  );
}

/** A code on WhatsApp, like the booking page, but for a session of some days. */
function SignIn({ workspaceId, lang, onSession }: { workspaceId: string; lang: Lang; onSession: (session: string) => void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const send = useMutation({ mutationFn: () => call(workspaceId, '/code', { body: { phone, language: lang } }) });
  const check = useMutation({
    mutationFn: () => call<{ session: string; minutes: number }>(workspaceId, '/login', { body: { phone, code } }),
    onSuccess: (r) => (saveSession(workspaceId, r), onSession(r.session)),
  });
  const sent = send.isSuccess || check.isError;
  const error = check.error ?? send.error;
  return (
    <form
      className="fade-in max-w-md space-y-4 rounded-2xl border border-slate-200 bg-surface p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (sent) check.mutate();
        else send.mutate();
      }}
    >
      <h1 className="text-lg font-semibold text-ink">{say(lang, 'signIn')}</h1>
      <p className="text-sm text-slate-600">{say(lang, sent ? 'codeSent' : 'askPhone')}</p>
      {error != null && !fieldError(error, 'phone') && <Alert>{problem(error, lang)}</Alert>}
      {!sent ? (
        <Field label={say(lang, 'phone')} htmlFor="portal-phone" error={fieldError(error, 'phone')}>
          <Input id="portal-phone" className="min-h-11" type="tel" inputMode="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
      ) : (
        <Field label={say(lang, 'code')} htmlFor="portal-code" hint={say(lang, 'noCode')}>
          <Input id="portal-code" className="min-h-11 text-lg tracking-[0.4em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" className="min-h-11 px-5" loading={send.isPending || check.isPending} disabled={sent ? code.length !== 6 : phone.replace(/\D/g, '').length < 8}>
          {say(lang, sent ? 'signIn' : 'sendCode')}
        </Button>
        {sent && (
          <>
            <button type="button" className="min-h-9 text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink" onClick={() => (check.reset(), setCode(''), send.mutate())}>
              {say(lang, 'newCode')}
            </button>
            <button type="button" className="min-h-9 text-sm font-medium text-slate-600 underline underline-offset-4 hover:text-ink" onClick={() => (check.reset(), send.reset(), setCode(''))}>
              {say(lang, 'otherNumber')}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
