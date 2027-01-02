import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, ChevronsUpDown, CircleHelp, CreditCard, LayoutDashboard, LogOut, Plus, ShieldCheck, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ThemeSwitch } from '../components/ThemeSwitch';
import { cn } from '../components/ui';
import { PANEL_INFO, isLimitedRole } from '../config/panels';
import { api, type AppNotification, type InboxCounts } from '../lib/api';
import { t } from '../lib/i18n';
import { ROLE_INFO } from '../lib/options';
import { useSwitchLayout } from './institute/scope';
import { TOP_TABS, currentTool, inMenu, menuOf, type NavItem } from './nav';
import { useWorkspace } from './workspaceContext';

/** Pieces that the standard layout and the institute layout share. */
const pathOf = (workspaceId: string, item: NavItem) => `/w/${workspaceId}${item.to ? `/${item.to}` : ''}`;

/** What this person may open, and the tool that is open now. */
export function useNav() {
  const { workspace, membership } = useWorkspace();
  const { pathname } = useLocation();
  const allowed = (item: NavItem) => inMenu(item, membership.role, membership.permissions);
  return { current: currentTool(pathname, workspace), tabs: TOP_TABS[workspace.panel].filter((x) => allowed(x.item)), href: (item: NavItem) => pathOf(workspace.id, item), groups: menuOf(workspace).map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length) };
}

/** Closes a dropdown on Escape. */
export function useEscape(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);
}

const SEEN_KEY = 'zc.notifications.seen';
const NOTE_DOT = { red: 'bg-red-500', amber: 'bg-amber-500', blue: 'bg-sky-500' } as const;

export function NotificationBell() {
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

export function ProfileMenu() {
  const { user, logout } = useAuth();
  const { workspace, membership, can } = useWorkspace();
  const look = useSwitchLayout();
  const institute = !!workspace.institute?.newUi;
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
              <p className="mt-1 text-xs text-slate-500">{membership.roleName || t(ROLE_INFO[membership.role].label)}</p>
            </div>
            <Link to={`/w/${workspace.id}/settings`} className={item}>
              <UserRound className="size-4 text-slate-400" /> {t('Profile & settings')}
            </Link>
            {!isLimitedRole(membership.role) && (
              <Link to={`/w/${workspace.id}/billing`} className={item}>
                <CreditCard className="size-4 text-slate-400" /> {t('Billing & usage')}
              </Link>
            )}
            {institute && !isLimitedRole(membership.role) && (
              <Link to={`/w/${workspace.id}/help`} className={cn(item, 'xl:hidden')}>
                <CircleHelp className="size-4 text-slate-400" /> {t('Help Center')}
              </Link>
            )}
            {workspace.panel === 'education' && can('workspace:update') && (
              <button type="button" disabled={look.isPending} onClick={() => look.mutate(!institute)} className={item}>
                <LayoutDashboard className="size-4 text-slate-400" /> {institute ? t('Back to the earlier design') : t('Try the new design')}
              </button>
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

export function WorkspaceSwitcher({ onNavigate }: { onNavigate: () => void }) {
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
export function InboxBadge({ corner = false }: { corner?: boolean }) {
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

export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]!.toUpperCase())
      .join('') || '?'
  );
}
