import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, ChevronsUpDown, CreditCard, LogOut, Menu, MessageCircle, Plus, ShieldCheck, Sparkles, UserRound, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation, useMatch, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { AssistantPanel, openAssistant } from '../components/AssistantPanel';
import { reducedMotion } from '../components/charts';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { GlobalSearch } from '../components/GlobalSearch';
import { Logo } from '../components/Logo';
import { ScrollRow } from '../components/ScrollRow';
import { ThemeSwitch } from '../components/ThemeSwitch';
import { TooltipLayer } from '../components/TooltipLayer';
import { TwoFactorSetupScreen } from '../components/TwoFactor';
import { ZetaLoader, rememberLoaderLogo } from '../components/ZetaLoader';
import { LoadError, cn } from '../components/ui';
import { ApiError, api, type AppNotification, type ConnectionPayload, type InboxCounts, type WorkspaceContextPayload } from '../lib/api';
import { t } from '../lib/i18n';
import { ROLE_INFO, formatDate } from '../lib/options';
import { useRealtime } from '../lib/realtime';
import { NotFoundPage } from '../pages/NotFoundPage';
import { PANEL_INFO, isLimitedRole } from '../config/panels';
import { TOP_TABS, currentTool, inMenu, menuOf, type NavItem } from './nav';
import { WorkspaceContext, useWorkspace, type WorkspaceContextValue } from './workspaceContext';

export function WorkspaceLayout() {
  const { workspaceId } = useParams();
  const { workspaces } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  // The inbox, flow builder and templates use the full height/width instead of the padded page container.
  const inboxRoute = useMatch('/w/:workspaceId/inbox');
  const builderRoute = useMatch('/w/:workspaceId/flows/:flowId');
  const formBuilderRoute = useMatch('/w/:workspaceId/forms/:formId');
  const templatesRoute = useMatch('/w/:workspaceId/templates/*');
  const broadcastRoute = useMatch('/w/:workspaceId/broadcast/*');
  const audienceRoute = useMatch('/w/:workspaceId/audience/*');
  const sequencesRoute = useMatch('/w/:workspaceId/sequences/*');
  const callingRoute = useMatch('/w/:workspaceId/calling/*');
  const adsRoute = useMatch('/w/:workspaceId/ads-manager/*');
  const fullBleed = inboxRoute || builderRoute || formBuilderRoute || templatesRoute || broadcastRoute || audienceRoute || sequencesRoute || adsRoute || callingRoute;
  const { pathname } = useLocation();
  useRealtime(workspaceId!);
  // Every page opens at the top, whatever the last page was scrolled to.
  const mainRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    if (!reducedMotion()) contentRef.current?.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }, [pathname]);

  const query = useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () => api.get<WorkspaceContextPayload>(`/workspaces/${workspaceId}`),
  });

  const value = useMemo<WorkspaceContextValue | null>(
    () => (query.data ? { ...query.data, can: (p) => query.data.membership.permissions.includes(p) } : null),
    [query.data],
  );

  // The panel's own colour, unless this person picked another one in Settings.
  const panel = query.data?.workspace.panel;
  useEffect(() => {
    if (!panel || panel === 'general') return;
    const d = document.documentElement.dataset;
    d.panel = panel;
    return () => void delete d.panel;
  }, [panel]);

  const logo = query.data?.workspace.logoUrl;
  useEffect(() => {
    if (logo !== undefined) rememberLoaderLogo(logo);
  }, [logo]);

  if (query.isPending) return <ZetaLoader logo={workspaces.find((w) => w.id === workspaceId)?.logoUrl} onRetry={() => void query.refetch({ cancelRefetch: true })} />;
  if (query.error) {
    if (query.error instanceof ApiError && query.error.code === 'TWO_FACTOR_SETUP_REQUIRED') return <TwoFactorSetupScreen onDone={() => void query.refetch()} />;
    if (query.error instanceof ApiError && query.error.status === 404) return <NotFoundPage message="This workspace doesn't exist or you are not a member of it." />;
    return (
      <LoadError error={query.error} what="this workspace" onRetry={() => void query.refetch()} />
    );
  }

  // A panel without a free trial opens after the first payment.
  const limited = isLimitedRole(value!.membership.role);
  const locked = value!.subscription.status === 'unpaid' && !value!.supportAccess;
  const section = pathname.split('/')[3] ?? '';
  if (locked && value!.can('billing:manage') && !['billing', 'settings', 'help', 'team'].includes(section)) return <Navigate to={`/w/${workspaceId}/billing`} replace />;

  return (
    <WorkspaceContext.Provider value={value}>
      <div className="print-flow flex h-full">
        <Rail onMenu={() => setMenuOpen(true)} />
        {menuOpen && <MenuDrawer onClose={() => setMenuOpen(false)} />}

        <div className="print-flow flex min-w-0 flex-1 flex-col">
          <TopBar />

          {!limited && <WhatsAppMobileBanner />}
          {!limited && <AssistantPanel />}
          <main ref={mainRef} className={cn('flex-1', fullBleed ? 'flex min-h-0 flex-col overflow-hidden' : 'overflow-y-auto')}>
            <SupportBanner />
            <AnnouncementBanner />
            <PlanBanner />
            <TwoFactorBanner />
            {value!.workspace.status === 'suspended' && (
              <div className="border-b border-red-200 bg-red-50 px-6 py-2.5 text-sm text-red-700">
                This workspace is suspended and read-only. Contact support to restore access.
              </div>
            )}
            {locked && !value!.can('billing:manage') ? (
              <p className="px-4 py-16 text-center text-sm text-slate-600">This panel is not active yet. Ask the owner to choose a plan.</p>
            ) : fullBleed ? (
              <div ref={contentRef} className="min-h-0 flex-1">
                <ErrorBoundary resetKey={pathname}>
                  <Outlet key={workspaceId} />
                </ErrorBoundary>
              </div>
            ) : (
              <div ref={contentRef} className="w-full px-4 py-4 sm:px-6">
                <ErrorBoundary resetKey={pathname}>
                  <Outlet key={workspaceId} />
                </ErrorBoundary>
              </div>
            )}
          </main>
          <MobileBar onMenu={() => setMenuOpen(true)} />
        </div>
        <TooltipLayer />
      </div>
    </WorkspaceContext.Provider>
  );
}

/** A platform admin working inside a customer's workspace: make it impossible to forget. */
function SupportBanner() {
  const { workspace, supportAccess } = useWorkspace();
  if (!supportAccess) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-6 py-2 text-sm text-white">
      <ShieldCheck className="size-4" />
      <span>
        Support access: you are inside <strong>{workspace.name}</strong> as owner. Every change is logged under your account.
      </span>
      <Link to={`/admin/workspaces/${workspace.id}`} className="ml-auto font-semibold underline">
        Back to Super Admin
      </Link>
    </div>
  );
}

const ANNOUNCEMENT_TONE = { info: 'border-sky-200 bg-sky-50 text-sky-800', warning: 'border-amber-200 bg-amber-50 text-amber-800', critical: 'border-red-200 bg-red-50 text-red-700' } as const;

/** Platform-wide message set from the Super Admin panel. */
function AnnouncementBanner() {
  const q = useQuery({
    queryKey: ['announcement'],
    queryFn: () => api.get<{ announcement: { text: string; tone: keyof typeof ANNOUNCEMENT_TONE } | null }>('/auth/announcement'),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
  const a = q.data?.announcement;
  if (!a) return null;
  return <div className={cn('border-b px-6 py-2.5 text-sm', ANNOUNCEMENT_TONE[a.tone])}>{a.text}</div>;
}

/** The business asks owners and admins for an authenticator app, and this person has none yet. */
function TwoFactorBanner() {
  const { workspace, twoFactorDeadline } = useWorkspace();
  const { user } = useAuth();
  if (!twoFactorDeadline || user?.twoFactor) return null;
  return (
    <div className="border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-sm text-amber-800">
      {t('This business asks for an authenticator app at login. Set it up before {date}.', { date: formatDate(twoFactorDeadline, true) })}{' '}
      <Link to={`/w/${workspace.id}/settings?tab=profile`} className="font-semibold underline">
        {t('Set up now')}
      </Link>
    </div>
  );
}

/** App-wide notice for trials ending, failed payments and read-only plans. */
function PlanBanner() {
  const { workspace, subscription: s, can, membership } = useWorkspace();
  const billing = isLimitedRole(membership.role) ? 'Ask the owner about the plan.' : <Link to={`/w/${workspace.id}/billing`} className="font-semibold underline">{can('billing:manage') ? 'Choose a plan' : 'Billing'}</Link>;
  const daysLeft = (d: string | null) => (d ? Math.max(0, Math.ceil((new Date(d).getTime() - Date.now()) / 86_400_000)) : 0);
  let tone = '';
  let text: ReactNode = null;
  if (s.status === 'trialing' && daysLeft(s.trialEndsAt) <= 5) {
    tone = 'border-amber-200 bg-amber-50 text-amber-800';
    text = <>Your free trial ends in {daysLeft(s.trialEndsAt)} day(s). {billing}{!isLimitedRole(membership.role) && ' to keep sending.'}</>;
  } else if (s.status === 'past_due') {
    tone = 'border-amber-200 bg-amber-50 text-amber-800';
    text = <>Your last payment failed. Everything keeps working until {new Date(s.graceEndsAt!).toLocaleDateString()}. {billing}</>;
  } else if (s.status === 'unpaid') {
    tone = 'border-amber-200 bg-amber-50 text-amber-800';
    text = can('billing:manage') ? <>This panel opens as soon as you choose a plan and pay. {billing}</> : null;
  } else if (!s.access) {
    tone = 'border-red-200 bg-red-50 text-red-700';
    const why = s.status === 'expired' ? 'Your free trial has ended' : s.status === 'suspended' ? 'Your subscription payment is overdue' : 'Your subscription has ended';
    text = <>{why}: sending, broadcasts and automations are paused. Your data is safe and exportable. {billing}</>;
  }
  if (!text) return null;
  return <div className={cn('border-b px-6 py-2.5 text-sm', tone)}>{text}</div>;
}

const pathOf = (workspaceId: string, item: NavItem) => `/w/${workspaceId}${item.to ? `/${item.to}` : ''}`;

/** What this person may open, and the tool that is open now. */
function useNav() {
  const { workspace, membership } = useWorkspace();
  const { pathname } = useLocation();
  const allowed = (item: NavItem) => inMenu(item, membership.role, membership.permissions);
  return { current: currentTool(pathname, workspace.panel), tabs: TOP_TABS[workspace.panel].filter((x) => allowed(x.item)), href: (item: NavItem) => pathOf(workspace.id, item), groups: menuOf(workspace.panel).map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length) };
}

const roundIcon = (on: boolean) =>
  cn(
    'relative flex size-10 shrink-0 items-center justify-center rounded-full border transition-[color,background-color,box-shadow,translate] active:translate-y-0.5 active:shadow-none',
    on ? 'border-transparent bg-brand-600 text-white shadow-key-lift' : 'border-slate-200 bg-surface text-slate-600 shadow-key hover:-translate-y-0.5 hover:text-ink hover:shadow-key-lift',
  );

/** Slim column of round icons, one per tool. The names are in the tooltips and in the full menu. */
function Rail({ onMenu }: { onMenu: () => void }) {
  const { user } = useAuth();
  const { current, href, groups } = useNav();
  const list = useRef<HTMLElement>(null);
  // The open tool stays in view on short screens.
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <aside className="no-print hidden w-[4.5rem] shrink-0 flex-col items-center lg:flex" data-tip-side="right">
      <div className="flex h-16 shrink-0 items-center">
        <button type="button" onClick={onMenu} className={roundIcon(false)} aria-label={t('All tools')} data-tip={t('All tools')}>
          <Menu className="size-[18px]" strokeWidth={1.75} />
        </button>
      </div>
      <nav ref={list} aria-label="Tools" className="no-scrollbar flex w-full flex-1 flex-col items-center gap-2 overflow-y-auto pt-1 pb-5">
        {groups.map((group, i) => (
          <div key={group.section} className="flex flex-col items-center gap-2">
            {i > 0 && <span className="h-px w-6 bg-slate-300" aria-hidden />}
            {group.items.map((item) => {
              const on = current === item;
              return (
                <Link key={item.to} to={href(item)} aria-label={t(item.label)} aria-current={on ? 'page' : undefined} data-tip={t(item.label)} className={roundIcon(on)}>
                  <item.icon className="size-[18px]" strokeWidth={1.75} />
                  {item.badge === 'inbox' && <InboxBadge corner />}
                </Link>
              );
            })}
          </div>
        ))}
        {user?.isPlatformAdmin && (
          <Link to="/admin" aria-label="Super Admin" data-tip="Super Admin" className={roundIcon(false)}>
            <ShieldCheck className="size-[18px]" strokeWidth={1.75} />
          </Link>
        )}
      </nav>
    </aside>
  );
}

/** Every tool with its name and purpose. Opens from the rail, and from the bottom bar on phones. */
function MenuDrawer({ onClose }: { onClose: () => void }) {
  const { user } = useAuth();
  const { current, href, groups } = useNav();
  useEscape(true, onClose);
  return (
    <div className="no-print fixed inset-0 z-50">
      <div className="fade-in absolute inset-0 bg-black/40" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label={t('All tools')} className="drawer-in absolute inset-y-0 left-0 flex w-[min(20rem,88vw)] flex-col bg-surface shadow-xl">
        <div className="flex h-16 shrink-0 items-center justify-between px-4">
          <Logo />
          <button className="rounded-full p-2 text-slate-500 hover:bg-slate-100 hover:text-ink" onClick={onClose} aria-label={t('Close menu')}>
            <X className="size-5" />
          </button>
        </div>
        <div className="px-3 pb-2 sm:hidden">
          <WorkspaceSwitcher onNavigate={onClose} />
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto px-3 pt-1 pb-6" aria-label="All tools">
          {groups.map((group) => (
            <div key={group.section}>
              <p className="px-3 pb-1 text-xs font-medium text-slate-500">{t(group.section)}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const on = current === item;
                  return (
                    <li key={item.to}>
                      <Link to={href(item)} onClick={onClose} aria-current={on ? 'page' : undefined} className={cn('flex min-h-10 items-center gap-3 rounded-full px-3 text-sm transition-colors', on ? 'bg-brand-600 font-medium text-white shadow-key' : 'text-slate-700 hover:bg-slate-100 hover:text-ink')}>
                        <item.icon className="size-[18px] shrink-0" strokeWidth={1.75} />
                        <span className="truncate">{t(item.label)}</span>
                        {item.badge === 'inbox' && <InboxBadge />}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {user?.isPlatformAdmin && (
            <Link to="/admin" className="flex min-h-10 items-center gap-3 rounded-full px-3 text-sm text-slate-700 hover:bg-slate-100 hover:text-ink">
              <ShieldCheck className="size-[18px]" strokeWidth={1.75} /> Super Admin
            </Link>
          )}
        </nav>
      </aside>
    </div>
  );
}

/** Phones: the daily tools under the thumb, everything else behind "More". */
function MobileBar({ onMenu }: { onMenu: () => void }) {
  const { current, href, tabs: all } = useNav();
  const tabs = all.slice(0, 4);
  const cell = (on: boolean) => cn('flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1.5 text-[11px] font-medium', on ? 'text-ink' : 'text-slate-500');
  const bubble = (on: boolean) => cn('relative flex h-8 w-12 items-center justify-center rounded-full transition-colors', on && 'bg-brand-600 text-white shadow-key');
  const elsewhere = !tabs.some((x) => x.item === current);
  return (
    <nav aria-label="Main" className="no-print flex shrink-0 border-t border-slate-200 bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:hidden">
      {tabs.map(({ item, label }) => (
        <Link key={item.to} to={href(item)} aria-current={item === current ? 'page' : undefined} className={cell(item === current)}>
          <span className={bubble(item === current)}>
            <item.icon className="size-5" strokeWidth={1.75} />
            {item.badge === 'inbox' && <InboxBadge corner />}
          </span>
          {t(label)}
        </Link>
      ))}
      <button type="button" onClick={onMenu} className={cell(elsewhere)}>
        <span className={bubble(elsewhere)}>
          <Menu className="size-5" strokeWidth={1.75} />
        </span>
        {t('More')}
      </button>
    </nav>
  );
}

/** Closes a dropdown on Escape. */
function useEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);
}

/** App-wide header: business, the daily tools as pills, WhatsApp number status, notifications and the profile menu. */
function TopBar() {
  const { workspace, can, membership } = useWorkspace();
  const { current, href, tabs } = useNav();
  const limited = isLimitedRole(membership.role);
  const whatsapp = useQuery({
    queryKey: ['whatsapp', workspace.id],
    queryFn: () => api.get<ConnectionPayload>(`/workspaces/${workspace.id}/whatsapp/connection`),
    staleTime: 60_000,
    enabled: !limited,
  });
  const conn = whatsapp.data?.connection;
  const state = whatsapp.isPending ? 'loading' : !conn ? 'none' : conn.status === 'error' ? 'error' : 'ok';
  const STATE = {
    loading: { dot: 'bg-slate-300', text: t('Checking WhatsApp…'), className: 'border-slate-200 bg-surface text-slate-500' },
    none: { dot: 'bg-amber-500', text: can('provider:manage') ? t('Connect WhatsApp') : t('WhatsApp not connected'), className: 'border-amber-200 bg-amber-50 text-amber-800' },
    error: { dot: 'bg-red-500', text: can('provider:manage') ? t('WhatsApp disconnected · Reconnect') : t('WhatsApp disconnected'), className: 'border-red-200 bg-red-50 text-red-700' },
    ok: { dot: 'bg-emerald-500', text: conn?.displayPhoneNumber ?? t('WhatsApp connected'), className: 'border-slate-200 bg-surface text-slate-700 hover:text-ink' },
  }[state];

  return (
    <header className="no-print z-20 flex h-14 shrink-0 items-center gap-2 px-3 sm:h-16 sm:gap-3 sm:pr-5 sm:pl-4 lg:pl-1">
      <div className="hidden w-52 shrink-0 sm:block xl:w-56">
        <WorkspaceSwitcher onNavigate={() => undefined} />
      </div>
      <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink sm:hidden">{workspace.name}</p>
      <ScrollRow as="nav" aria-label="Main" fade="from-canvas" wrapperClassName="hidden flex-1 lg:block" className="flex gap-1 py-1">
        {tabs.map(({ item, label }) => (
          <Link
            key={item.to}
            to={href(item)}
            aria-current={item === current ? 'page' : undefined}
            className={cn('flex h-9 shrink-0 items-center rounded-full px-3.5 text-sm font-medium transition-colors xl:px-4', item === current ? 'bg-brand-600 text-white shadow-key' : 'text-slate-600 hover:bg-surface hover:text-ink')}
          >
            {t(label)}
          </Link>
        ))}
      </ScrollRow>
      <span className="hidden flex-1 sm:block lg:hidden" />

      {!limited && <Link
        to={`/w/${workspace.id}/whatsapp`}
        className={cn('inline-flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium', STATE.className)}
        title={state === 'ok' ? `WhatsApp number connected${conn?.qualityRating ? ` · quality ${conn.qualityRating.toLowerCase()}` : ''}` : (conn?.lastError ?? STATE.text)}
      >
        <span className={cn('size-2 rounded-full', STATE.dot, state === 'ok' && 'ring-2 ring-emerald-100')} />
        <MessageCircle className={cn('size-3.5', state === 'ok' ? '2xl:hidden' : 'sm:hidden')} />
        <span className={cn('hidden', state === 'ok' ? '2xl:inline' : 'sm:inline')}>{STATE.text}</span>
      </Link>}

      <GlobalSearch />
      {!limited && <button type="button" onClick={() => openAssistant()} className="inline-flex shrink-0 items-center gap-2 rounded-full p-2 text-sm font-medium text-slate-700 hover:text-ink sm:border sm:border-slate-200 sm:bg-surface sm:px-3 sm:py-1.5 sm:text-xs" aria-label={t('Ask the help assistant')}>
        <Sparkles className="size-5 sm:size-3.5" /> <span className="hidden xl:inline">{t('Ask')}</span>
      </button>}
      <div className="hidden 2xl:block">
        <ThemeSwitch />
      </div>
      {!limited && <NotificationBell />}
      <ProfileMenu />
    </header>
  );
}

/** Phones only: the header pill is just a dot there, so say it in words under the header. */
function WhatsAppMobileBanner() {
  const { workspace, can } = useWorkspace();
  const whatsapp = useQuery({
    queryKey: ['whatsapp', workspace.id],
    queryFn: () => api.get<ConnectionPayload>(`/workspaces/${workspace.id}/whatsapp/connection`),
    staleTime: 60_000,
  });
  const { pathname } = useLocation();
  if (whatsapp.isPending || whatsapp.error || pathname.endsWith('/whatsapp')) return null;
  const conn = whatsapp.data.connection;
  if (conn && conn.status !== 'error') return null;
  const lost = conn?.status === 'error';
  return (
    <Link
      to={`/w/${workspace.id}/whatsapp`}
      className={cn('flex items-center gap-2 border-b px-4 py-2 text-sm sm:hidden', lost ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800')}
    >
      <MessageCircle className="size-4 shrink-0" />
      <span className="flex-1">{lost ? t('WhatsApp disconnected') : t('WhatsApp not connected')}</span>
      {can('provider:manage') && <span className="font-semibold underline">{lost ? t('Reconnect') : t('Connect')}</span>}
    </Link>
  );
}

const SEEN_KEY = 'zc.notifications.seen';
const NOTE_DOT = { red: 'bg-red-500', amber: 'bg-amber-500', blue: 'bg-sky-500' } as const;

function NotificationBell() {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  useEscape(open, () => setOpen(false));
  const query = useQuery({
    queryKey: ['notifications', workspace.id],
    queryFn: () => api.get<{ notifications: AppNotification[] }>(`/workspaces/${workspace.id}/dashboard/notifications`),
    select: (d) => d.notifications,
    refetchInterval: 60_000,
  });
  // Which alerts this browser has already opened the bell for.
  const [seen, setSeen] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(`${SEEN_KEY}.${workspace.id}`) ?? '[]') as string[];
    } catch {
      return [];
    }
  });
  const items = query.data ?? [];
  const unseen = items.filter((n) => !seen.includes(n.id)).length;
  const toggle = () => {
    setOpen(!open);
    if (open || !unseen) return;
    const ids = items.map((n) => n.id);
    setSeen(ids);
    try {
      localStorage.setItem(`${SEEN_KEY}.${workspace.id}`, JSON.stringify(ids));
    } catch {
      /* per-browser preference only */
    }
  };

  return (
    <div className="relative">
      <button onClick={toggle} className="relative rounded-full p-2 text-slate-600 hover:bg-surface hover:text-ink" aria-label={unseen ? t('Notifications, {n} new', { n: unseen }) : t('Notifications')} aria-expanded={open}>
        <Bell className="size-5" />
        {unseen > 0 && <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] leading-4 font-semibold text-white">{unseen}</span>}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="sheet-in absolute right-0 z-40 mt-2 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-xl">
            <p className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-ink">{t('Notifications')}</p>
            {query.isPending ? (
              <p className="px-4 py-6 text-center text-sm text-slate-500">{t('Loading…')}</p>
            ) : query.error ? (
              <p className="px-4 py-6 text-center text-sm text-red-600">{t('Could not load notifications.')}</p>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <Bell className="mx-auto size-6 text-slate-300" />
                <p className="mt-2 text-sm font-medium text-slate-700">{t('You are all caught up')}</p>
                <p className="text-xs text-slate-500">{t('Alerts about your number, plan, chats and broadcasts show up here.')}</p>
              </div>
            ) : (
              <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
                {items.map((n) => (
                  <li key={n.id}>
                    <button
                      className="flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50"
                      onClick={() => {
                        setOpen(false);
                        navigate(`/w/${workspace.id}${n.path ? `/${n.path}` : ''}`);
                      }}
                    >
                      <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', NOTE_DOT[n.tone])} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-800">{n.title}</span>
                        <span className="block text-xs text-slate-500">{n.detail}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function ProfileMenu() {
  const { user, logout } = useAuth();
  const { workspace, membership } = useWorkspace();
  const [open, setOpen] = useState(false);
  useEscape(open, () => setOpen(false));
  const item = 'flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50';
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="flex items-center gap-2 rounded-full p-1 hover:bg-surface 2xl:pr-2" aria-label={t('Profile menu')} aria-expanded={open}>
        <span className="flex size-8 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold text-white">{initials(user?.name ?? '')}</span>
        <span className="hidden max-w-32 truncate text-sm font-medium text-slate-700 2xl:block">{user?.name}</span>
        <ChevronDown className="hidden size-4 text-slate-400 2xl:block" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="sheet-in absolute right-0 z-40 mt-2 w-60 overflow-hidden rounded-xl border border-slate-200 bg-surface py-1 shadow-xl" onClick={() => setOpen(false)}>
            <div className="border-b border-slate-100 px-4 py-3">
              <p className="truncate text-sm font-semibold text-ink">{user?.name}</p>
              <p className="truncate text-xs text-slate-500">{user?.email}</p>
              <p className="mt-1 text-xs text-slate-500">{t(ROLE_INFO[membership.role].label)}</p>
            </div>
            <Link to={`/w/${workspace.id}/settings`} className={item}>
              <UserRound className="size-4 text-slate-400" /> {t('Profile & settings')}
            </Link>
            {!isLimitedRole(membership.role) && (
              <Link to={`/w/${workspace.id}/billing`} className={item}>
                <CreditCard className="size-4 text-slate-400" /> {t('Billing & usage')}
              </Link>
            )}
            {user?.isPlatformAdmin && (
              <Link to="/admin" className={item}>
                <ShieldCheck className="size-4 text-slate-400" /> Super Admin
              </Link>
            )}
            <div className="flex items-center justify-between px-4 py-2 text-sm text-slate-700 2xl:hidden" onClick={(e) => e.stopPropagation()}>
              {t('Theme')} <ThemeSwitch />
            </div>
            <div className="my-1 border-t border-slate-100" />
            <button onClick={() => void logout()} className={cn(item, 'text-red-600 hover:bg-red-50')}>
              <LogOut className="size-4" /> {t('Log out')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function WorkspaceSwitcher({ onNavigate }: { onNavigate: () => void }) {
  const { workspaces } = useAuth();
  const { workspace, membership } = useWorkspace();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 w-full items-center gap-2 rounded-full border border-slate-200 bg-surface pr-2.5 pl-1.5 text-left shadow-key transition-[box-shadow] hover:shadow-key-lift"
        aria-expanded={open}
      >
        {workspace.logoUrl ? (
          <img src={workspace.logoUrl} alt="" className="size-7 shrink-0 rounded-full bg-white object-contain" />
        ) : (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-medium text-white">{initials(workspace.name)}</span>
        )}
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-medium text-slate-800">{workspace.name}</span>
          {workspace.panel !== 'general' && <span className="block truncate text-[11px] text-slate-500">{t(PANEL_INFO[workspace.panel].label)}</span>}
        </span>
        <ChevronsUpDown className="size-4 text-slate-400" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="sheet-in absolute left-0 z-40 mt-1.5 w-full min-w-72 overflow-hidden rounded-xl border border-slate-200 bg-surface py-1 shadow-lg">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                onClick={() => {
                  setOpen(false);
                  onNavigate();
                  navigate(`/w/${ws.id}`);
                }}
                className={cn('flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50', ws.id === workspace.id && 'font-medium text-brand-700')}
              >
                <span className="min-w-0">
                  <span className="block truncate">{ws.name}</span>
                  <span className="block truncate text-xs font-normal text-slate-500">
                    {t(PANEL_INFO[ws.panel].label)}
                    {ws.plan && ` · ${ws.plan.status === 'unpaid' ? t('Not paid yet') : ws.plan.name}`}
                  </span>
                </span>
                <span className="ml-2 shrink-0 text-xs text-slate-400">{t(ROLE_INFO[ws.role].label)}</span>
              </button>
            ))}
            {membership.role === 'owner' && (
              <Link to="/onboarding" className="mt-1 flex items-center gap-2 border-t border-slate-100 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50">
                <Plus className="size-4" /> {t('Add a new panel')}
              </Link>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** `corner`: on top of a round icon. */
function InboxBadge({ corner = false }: { corner?: boolean }) {
  const { workspace } = useWorkspace();
  const counts = useQuery({
    queryKey: ['conversation-counts', workspace.id],
    queryFn: () => api.get<InboxCounts>(`/workspaces/${workspace.id}/conversations/counts`),
  });
  // Chats with unread messages: drops the moment a chat is opened.
  const n = counts.data?.unread.chats ?? 0;
  if (n <= 0) return null;
  return (
    <span aria-label={`${n} unread`} className={cn('flex items-center justify-center rounded-full bg-red-600 font-semibold text-white tabular-nums', corner ? 'absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px]' : 'ml-auto h-5 min-w-5 px-1.5 text-[11px]')}>
      {n > 99 ? '99+' : n}
    </span>
  );
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join('') || '?'
  );
}
