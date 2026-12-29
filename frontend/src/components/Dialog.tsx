import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './ui';

/** Modal with an icon header, scrollable body and an optional footer bar. */
export function Dialog({ icon, title, subtitle, onClose, children, footer, width = 'max-w-md', wrapTitle = false }: { icon: ReactNode; title: string; subtitle: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: string; wrapTitle?: boolean }) {
  return (
    <div className="fade-in fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onClick={onClose}>
      <div className={cn('sheet-in flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-surface shadow-xl sm:max-h-[90vh] sm:rounded-2xl', width)} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="flex shrink-0 items-start gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <span className="rounded-full bg-brand-600 p-2 text-white shadow-key">{icon}</span>
          <div className="min-w-0 flex-1">
            <h2 className={cn('font-semibold text-ink', wrapTitle && 'break-words')}>{title}</h2>
            <p className="truncate text-xs text-slate-500">{subtitle}</p>
          </div>
          <button onClick={onClose} className="rounded-full p-1 text-slate-500 ring-1 ring-slate-300 hover:bg-surface" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">{children}</div>
        {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}
