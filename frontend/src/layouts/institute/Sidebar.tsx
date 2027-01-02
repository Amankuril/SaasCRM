import { ChevronDown, Menu, Pin, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../auth/AuthContext';
import { cn } from '../../components/ui';
import { t } from '../../lib/i18n';
import type { NavItem } from '../nav';
import { InboxBadge, WorkspaceSwitcher, initials, useEscape, useNav } from '../parts';
import { useWorkspace } from '../workspaceContext';
import { useSaved } from './scope';

const OPEN_MS = 120;
const CLOSE_MS = 300;
const PIN = 'zc.sidebar.pinned';
const CLOSED = 'zc.sidebar.closed';

/** Groups that open and close, one row per page. Used by the sidebar and by the drawer on phones. */
function MenuList({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useAuth();
  const { current, href, groups } = useNav();
  const [saved, save] = useSaved(CLOSED);
  const closed = new Set(saved ? saved.split('|') : []);
  const toggle = (section: string) => {
    if (!closed.delete(section)) closed.add(section);
    save([...closed].join('|'));
  };
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const row = (item: NavItem) => (
    <Link key={item.to} to={href(item)} onClick={onNavigate} aria-current={current === item ? 'page' : undefined} className="zi-item" style={{ '--c': item.color } as CSSProperties}>
      <span className="zi-icon">
        <item.icon className="size-[18px]" strokeWidth={1.9} aria-hidden />
        {item.badge === 'inbox' && <InboxBadge corner />}
      </span>
      <span className="zi-label">{t(item.label)}</span>
    </Link>
  );
  return (
    <nav ref={list} aria-label={t('Main menu')} className="zi-nav">
      {groups.map(({ section, items }) => {
        const shown = items.filter((i) => !i.hidden);
        if (!shown.length) return null;
        // The open page is never hidden inside a closed group.
        const shut = closed.has(section) && !shown.some((i) => i === current);
        return (
          <div key={section}>
            {section && (
              <button type="button" className="zi-section" aria-expanded={!shut} onClick={() => toggle(section)}>
                <span className="zi-label">{t(section)}</span>
                <ChevronDown className="size-3.5" aria-hidden />
              </button>
            )}
            {!shut && shown.map(row)}
          </div>
        );
      })}
      {user?.isPlatformAdmin && (
        <Link to="/admin" onClick={onNavigate} className="zi-item" style={{ '--c': '#64748b' } as CSSProperties}>
          <span className="zi-icon">
            <ShieldCheck className="size-[18px]" strokeWidth={1.9} aria-hidden />
          </span>
          <span className="zi-label">Super Admin</span>
        </Link>
      )}
    </nav>
  );
}

function Mark() {
  const { workspace } = useWorkspace();
  return workspace.logoUrl ? (
    <img src={workspace.logoUrl} alt="" className="size-9 shrink-0 rounded-[10px] bg-white object-contain" />
  ) : (
    <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-brand-600 text-sm font-semibold text-white">{initials(workspace.name)}</span>
  );
}

/**
 * Computers: icons only, and the names while the mouse or the keyboard is inside. It opens over the
 * page, so the content never moves; pinned it stays open and the page makes room.
 */
export function Sidebar() {
  const { workspace } = useWorkspace();
  const [pin, setPin] = useSaved(PIN);
  const pinned = pin === '1';
  const [over, setOver] = useState(false);
  const timer = useRef(0);
  const side = useRef<HTMLElement>(null);
  const later = (open: boolean, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOver(open), ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEscape(over, () => setOver(false));
  const open = pinned || over;
  return (
    <div className="zi-space no-print hidden lg:block" data-pinned={pinned || undefined}>
      <aside
        ref={side}
        className="zi-side"
        aria-label={t('Sidebar')}
        data-open={open || undefined}
        data-pinned={pinned || undefined}
        // A finger has no hover: on touch screens an icon opens its page right away.
        onPointerEnter={(e) => e.pointerType === 'mouse' && later(true, OPEN_MS)}
        onPointerLeave={() => later(false, CLOSE_MS)}
        onFocus={(e) => e.target.matches(':focus-visible') && later(true, 0)}
        onBlur={(e) => !side.current?.contains(e.relatedTarget) && !side.current?.matches(':hover') && later(false, 0)}
      >
        <div className="flex h-16 shrink-0 items-center gap-3 px-[18px] text-white">
          <Mark />
          <span className="zi-label flex-1 text-sm font-semibold">{workspace.name}</span>
          <button type="button" onClick={() => setPin(pinned ? '' : '1')} aria-pressed={pinned} aria-label={t('Keep the menu open')} title={t('Keep the menu open')} tabIndex={open ? 0 : -1} className={cn('zi-label shrink-0 rounded-lg p-1.5', pinned ? 'bg-[#2a3060] text-white' : 'text-[#aeb4dc] hover:text-white')}>
            <Pin className="size-4" />
          </button>
        </div>
        <MenuList />
      </aside>
    </div>
  );
}

/** Phones and tablets: the same menu, opened with a tap. */
export function MenuDrawer({ onClose }: { onClose: () => void }) {
  useEscape(true, onClose);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    return () => (before instanceof HTMLElement ? before.focus({ preventScroll: true }) : undefined);
  }, []);
  return (
    <div className="no-print fixed inset-0 z-50 lg:hidden">
      <div className="fade-in absolute inset-0 bg-black/50" onClick={onClose} />
      <aside ref={panel} role="dialog" aria-modal="true" aria-label={t('Main menu')} className="zi-drawer drawer-in absolute inset-y-0 left-0 flex w-[min(20rem,88vw)] flex-col shadow-xl">
        <div className="flex h-16 shrink-0 items-center gap-2 px-3">
          <div className="min-w-0 flex-1 text-slate-800">
            <WorkspaceSwitcher onNavigate={onClose} />
          </div>
          <button type="button" className="rounded-full p-2 hover:bg-white/10" onClick={onClose} aria-label={t('Close menu')}>
            <X className="size-5" />
          </button>
        </div>
        <MenuList onNavigate={onClose} />
      </aside>
    </div>
  );
}

const DAILY = ['', 'education/admissions', 'inbox', 'fees', 'education/attendance', 'education/students', 'education/tests'];
const SHORT: Record<string, string> = { '': 'Home', 'education/admissions': 'CRM', inbox: 'Inbox', fees: 'Fees', 'education/tests': 'Exams' };

/** Phones and tablets: four daily pages of this role, everything else behind More. */
export function BottomBar({ onMenu }: { onMenu: () => void }) {
  const { current, href, groups } = useNav();
  const all = groups.flatMap((g) => g.items);
  const tabs = DAILY.flatMap((to) => all.find((i) => i.to === to) ?? []).slice(0, 4);
  const elsewhere = !tabs.some((i) => i === current);
  const cell = (on: boolean) => cn('flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium', on ? 'text-brand-700' : 'text-slate-500');
  return (
    <nav aria-label={t('Daily pages')} className="no-print z-20 flex shrink-0 border-t border-slate-200 bg-surface px-1 pb-[env(safe-area-inset-bottom)] lg:hidden">
      {tabs.map((item) => (
        <Link key={item.to} to={href(item)} aria-current={item === current ? 'page' : undefined} className={cell(item === current)}>
          <span className="relative">
            <item.icon className="size-5" strokeWidth={1.9} aria-hidden />
            {item.badge === 'inbox' && <InboxBadge corner />}
          </span>
          <span className="max-w-full truncate">{t(SHORT[item.to] ?? item.label)}</span>
        </Link>
      ))}
      <button type="button" onClick={onMenu} className={cell(elsewhere)}>
        <Menu className="size-5" strokeWidth={1.9} aria-hidden />
        {t('More')}
      </button>
    </nav>
  );
}
