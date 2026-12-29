import type { LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';
import { ScrollRow } from './ScrollRow';
import { cn } from './ui';

export interface SectionItem {
  /** Full path; leave out for sections that are not available yet. */
  to?: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** true: also highlighted on pages outside its own path. false: never. */
  active?: boolean;
  onSelect?: () => void;
}

const itemClass = (active: boolean, soon = false) =>
  cn(
    'flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-medium transition-colors',
    active ? 'bg-brand-600 text-white shadow-key' : soon ? 'cursor-not-allowed text-slate-400' : 'text-slate-600 hover:bg-surface hover:text-ink',
  );

/** The one secondary navigation of the app: a row of pills under the top bar, the same in every area. */
export function SectionNav({ label, items, className }: { label: string; items: SectionItem[]; className?: string }) {
  return (
    <ScrollRow as="nav" aria-label={label} fade="from-canvas" wrapperClassName="shrink-0" className={cn('flex gap-1.5 overflow-y-hidden px-4 pt-1 pb-2 sm:px-6', className)}>
      {items.map((item) => {
        const body = (
          <>
            <item.icon className="size-4 shrink-0" strokeWidth={1.5} />
            {item.label}
          </>
        );
        if (item.onSelect) {
          return (
            <button key={item.label} type="button" onClick={item.onSelect} aria-current={item.active ? 'page' : undefined} className={itemClass(!!item.active)}>
              {body}
            </button>
          );
        }
        if (!item.to) {
          return (
            <span key={item.label} className={itemClass(false, true)} title="Not available yet" aria-disabled>
              {body} <span className="text-xs font-normal">Soon</span>
            </span>
          );
        }
        return (
          <NavLink key={item.label} to={item.to} end={item.end} className={({ isActive }) => itemClass(item.active === false ? false : isActive || !!item.active)}>
            {body}
          </NavLink>
        );
      })}
    </ScrollRow>
  );
}
