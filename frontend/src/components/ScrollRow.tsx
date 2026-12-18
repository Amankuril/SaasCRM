import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from './ui';

/**
 * A row of tabs that scrolls sideways. When it is cut off, the cut edge fades out and shows
 * an arrow, so people can tell more tabs exist. The active tab is scrolled into view on load.
 * `fade` is the gradient start colour and must match the row's background.
 */
export function ScrollRow({
  children,
  className,
  wrapperClassName,
  fade = 'from-surface',
  as: Tag = 'div',
  ...aria
}: {
  children: ReactNode;
  className?: string;
  wrapperClassName?: string;
  fade?: string;
  as?: 'div' | 'nav';
  role?: string;
  'aria-label'?: string;
}) {
  const ref = useRef<HTMLDivElement & HTMLElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    const active = el.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    if (active && (active.offsetLeft < el.scrollLeft || active.offsetLeft + active.offsetWidth > el.scrollLeft + el.clientWidth)) {
      el.scrollLeft = active.offsetLeft - 24;
    }
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      ro.disconnect();
    };
  }, []);

  const nudge = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.7, behavior: 'smooth' });
  const arrow = 'pointer-events-auto flex size-6 items-center justify-center rounded-full bg-surface text-slate-600 shadow-sm ring-1 ring-slate-200 hover:text-ink';

  return (
    <div className={cn('relative min-w-0', wrapperClassName)}>
      <Tag ref={ref} className={cn('no-scrollbar overflow-x-auto', className)} {...aria}>
        {children}
      </Tag>
      {edges.left && (
        <div className={cn('pointer-events-none absolute inset-y-0 left-0 flex w-12 items-center bg-gradient-to-r to-transparent pl-1', fade)}>
          <button type="button" tabIndex={-1} aria-hidden className={arrow} onClick={() => nudge(-1)}>
            <ChevronLeft className="size-3.5" />
          </button>
        </div>
      )}
      {edges.right && (
        <div className={cn('pointer-events-none absolute inset-y-0 right-0 flex w-12 items-center justify-end bg-gradient-to-l to-transparent pr-1', fade)}>
          <button type="button" tabIndex={-1} aria-hidden className={arrow} onClick={() => nudge(1)}>
            <ChevronRight className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
