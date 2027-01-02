import { useQuery } from '@tanstack/react-query';
import { CircleHelp, GraduationCap, IndianRupee, Megaphone, Menu, MessageCircle, Moon, Plus, Sparkles, Sun, Upload, UserCheck, UserPlus, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { openAssistant } from '../../components/AssistantPanel';
import { GlobalSearch } from '../../components/GlobalSearch';
import { Select, cn } from '../../components/ui';
import { isLimitedRole } from '../../config/panels';
import { api, type ConnectionPayload } from '../../lib/api';
import { t } from '../../lib/i18n';
import { setTheme, useTheme } from '../../lib/theme';
import { NotificationBell, ProfileMenu, WorkspaceSwitcher, useEscape } from '../parts';
import { useWorkspace } from '../workspaceContext';
import { useScope } from './scope';

const square = 'relative grid size-[38px] shrink-0 place-items-center rounded-[10px] border border-slate-200 bg-surface text-slate-700 transition-colors hover:border-brand-500 hover:text-ink';
const primary = 'inline-flex h-[38px] shrink-0 items-center gap-2 rounded-[10px] bg-brand-600 px-3 text-sm font-semibold text-white shadow-key transition-colors hover:bg-brand-700';

/** Institute, branch and year; search; and the things people add all day. */
export function InstituteHeader({ onMenu }: { onMenu: () => void }) {
  const { workspace, membership, can } = useWorkspace();
  const navigate = useNavigate();
  const scope = useScope();
  const limited = isLimitedRole(membership.role);
  const home = `/w/${workspace.id}`;
  const upload = can('students:import') || can('fees:manage') || can('attendance:mark');
  const box = 'h-[38px] w-auto max-w-40 rounded-[10px] text-sm';
  return (
    <header className="no-print z-30 flex h-16 shrink-0 items-center gap-2 border-b border-slate-200 bg-surface px-3 sm:px-5">
      <button type="button" onClick={onMenu} className={cn(square, 'lg:hidden')} aria-label={t('Open menu')}>
        <Menu className="size-5" />
      </button>
      <div className="hidden w-44 shrink-0 sm:block xl:w-52">
        <WorkspaceSwitcher onNavigate={() => undefined} />
      </div>
      <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink sm:hidden">{workspace.name}</p>
      {scope.branches.length > 1 && (
        <div className="hidden shrink-0 xl:block">
          <Select aria-label={t('Branch')} className={box} value={scope.branchId} onChange={(e) => scope.setBranch(e.target.value)}>
            <option value="">{t('All branches')}</option>
            {scope.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      {scope.years.length > 0 && (
        <div className="hidden shrink-0 xl:block">
          <Select
            aria-label={workspace.institute?.mode === 'school' ? t('Academic year') : t('Session')}
            className={box}
            value={scope.year?.id ?? ''}
            onChange={(e) => {
              scope.setYear(e.target.value);
              void navigate(`${home}?range=year`);
            }}
          >
            {scope.years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.name}
              </option>
            ))}
          </Select>
        </div>
      )}
      <GlobalSearch bar />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <QuickAdd upload={upload} />
        {upload && (
          <Link to={`${home}/education/imports`} className="hidden h-[38px] shrink-0 items-center gap-2 rounded-[10px] border border-slate-200 bg-surface px-3 text-sm font-semibold text-slate-700 transition-colors hover:border-brand-500 hover:text-ink md:inline-flex" aria-label={t('Bulk upload')} title={t('Bulk upload')}>
            <Upload className="size-4" /> <span className="hidden 2xl:inline">{t('Bulk upload')}</span>
          </Link>
        )}
        {!limited && <WhatsAppState />}
        {!limited && <NotificationBell />}
        {!limited && (
          <button type="button" onClick={() => openAssistant()} className={cn(square, 'hidden md:grid')} aria-label={t('AI assistant')} title={t('AI assistant')}>
            <Sparkles className="size-[18px]" />
          </button>
        )}
        <ThemeButton />
        {!limited && (
          <Link to={`${home}/help`} className={cn(square, 'hidden xl:grid')} aria-label={t('Help Center')} title={t('Help Center')}>
            <CircleHelp className="size-[18px]" />
          </Link>
        )}
        <ProfileMenu />
      </div>
    </header>
  );
}

function ThemeButton() {
  const light = useTheme() === 'light';
  const label = light ? t('Dark mode') : t('Light mode');
  return (
    <button type="button" onClick={() => setTheme(light ? 'dark' : 'light')} className={cn(square, 'hidden md:grid')} aria-label={label} title={label}>
      {light ? <Moon className="size-[18px]" /> : <Sun className="size-[18px]" />}
    </button>
  );
}

function WhatsAppState() {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['whatsapp', workspace.id], queryFn: () => api.get<ConnectionPayload>(`/workspaces/${workspace.id}/whatsapp/connection`), staleTime: 60_000 });
  const conn = q.data?.connection;
  const [dot, text] = q.isPending ? ['bg-slate-300', t('Checking WhatsApp…')] : !conn ? ['bg-amber-500', t('WhatsApp not connected')] : conn.status === 'error' ? ['bg-red-500', t('WhatsApp disconnected')] : ['bg-emerald-500', `${t('WhatsApp connected')}${conn.displayPhoneNumber ? `: ${conn.displayPhoneNumber}` : ''}`];
  return (
    <Link to={`/w/${workspace.id}/whatsapp`} className={cn(square, 'hidden sm:grid')} aria-label={text} title={text}>
      <MessageCircle className="size-[18px]" />
      <span className={cn('absolute -top-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-surface', dot)} aria-hidden />
    </Link>
  );
}

interface Entry {
  label: string;
  icon: LucideIcon;
  to: string;
  on: boolean;
  /** Only in the menu on phones, where the button itself has no room. */
  small?: boolean;
}

/** One button for the person's main job; for everybody else a short menu of what they may add. */
function QuickAdd({ upload }: { upload: boolean }) {
  const { workspace, membership, can } = useWorkspace();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEscape(open, () => (setOpen(false), button.current?.focus()));
  const home = `/w/${workspace.id}`;
  const only: Partial<Record<string, Entry>> = {
    teacher: { label: 'Mark attendance', icon: UserCheck, to: 'education/attendance', on: can('attendance:mark') },
    accountant: { label: 'Collect fee', icon: IndianRupee, to: 'fees?status=due', on: can('fees:manage') },
  };
  const main = only[membership.role];
  if (main?.on)
    return (
      <Link to={`${home}/${main.to}`} className={primary} aria-label={t(main.label)}>
        <main.icon className="size-4" /> <span className="hidden md:inline">{t(main.label)}</span>
      </Link>
    );
  const entries: Entry[] = [
    { label: 'Lead', icon: UserPlus, to: 'education/admissions?new=1', on: can('students:manage') },
    { label: 'Student', icon: GraduationCap, to: 'education/students?new=1', on: can('students:manage') },
    { label: 'Fee payment', icon: IndianRupee, to: 'fees?status=due', on: can('fees:manage') },
    { label: 'Attendance', icon: UserCheck, to: 'education/attendance', on: can('attendance:mark') },
    { label: 'Announcement', icon: Megaphone, to: 'broadcast', on: can('campaigns:manage') },
    { label: 'Bulk upload', icon: Upload, to: 'education/imports', on: upload, small: true },
  ];
  const shown = entries.filter((e) => e.on);
  if (!shown.length) return null;
  return (
    <div className="relative">
      <button ref={button} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="true" className={primary} aria-label={t('Quick add')}>
        <Plus className="size-4" /> <span className="hidden lg:inline">{t('Quick add')}</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <ul className="sheet-in absolute right-0 z-40 mt-2 w-52 rounded-xl border border-slate-200 bg-surface p-1.5 shadow-xl">
            {shown.map((e) => (
              <li key={e.label} className={e.small ? 'md:hidden' : undefined}>
                <Link to={`${home}/${e.to}`} onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-100 hover:text-ink">
                  <e.icon className="size-4 text-slate-500" /> {t(e.label)}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
