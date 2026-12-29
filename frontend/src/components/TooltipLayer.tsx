import { useEffect, useRef, useState } from 'react';

const HOVER_MS = 350;
const HOLD_MS = 450;

interface Tip {
  text: string;
  x: number;
  y: number;
  side: 'right' | 'top' | 'bottom';
}

/**
 * The name of a control: `data-tip`, else its `title`, else (icon-only controls) its aria-label.
 * A native title is moved to data-tip, so the browser does not show a second, slower tooltip.
 */
function tipFor(target: EventTarget | null): { el: HTMLElement; text: string } | null {
  const el = (target as Element | null)?.closest?.<HTMLElement>('[data-tip], [title], button[aria-label], a[aria-label]');
  if (!el || el.closest('.react-flow__minimap')) return null;
  const title = el.getAttribute('title');
  if (title) {
    el.dataset.tip = title;
    if (!el.getAttribute('aria-label') && !el.textContent?.trim()) el.setAttribute('aria-label', title);
    el.removeAttribute('title');
  }
  // Three characters or fewer is a counter on an icon, not a label.
  const text = el.dataset.tip || ((el.textContent?.trim().length ?? 0) > 3 ? '' : el.getAttribute('aria-label'));
  return text ? { el, text } : null;
}

/** One tooltip for the whole app: on hover, on keyboard focus, and on tap-and-hold on a phone. */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let current: HTMLElement | null = null;
    const hide = () => {
      window.clearTimeout(timer.current);
      current = null;
      setTip(null);
    };
    const show = (target: EventTarget | null, delay: number) => {
      const found = tipFor(target);
      if (!found) return hide();
      if (found.el === current) return;
      hide();
      current = found.el;
      timer.current = window.setTimeout(() => {
        if (!found.el.isConnected) return;
        const r = found.el.getBoundingClientRect();
        const side = found.el.closest('[data-tip-side="right"]') ? 'right' : r.top > 48 ? 'top' : 'bottom';
        setTip({ text: found.text, side, x: side === 'right' ? r.right + 10 : Math.min(window.innerWidth - 12, Math.max(12, r.left + r.width / 2)), y: side === 'right' ? r.top + r.height / 2 : side === 'top' ? r.top - 8 : r.bottom + 8 });
      }, delay);
    };
    let held = false;
    const over = (e: PointerEvent) => e.pointerType !== 'touch' && show(e.target, HOVER_MS);
    const focus = (e: FocusEvent) => (e.target as Element).matches?.(':focus-visible') && show(e.target, HOVER_MS);
    const down = (e: PointerEvent) => {
      hide();
      held = false;
      if (e.pointerType !== 'touch') return;
      show(e.target, HOLD_MS);
      const mine = current;
      window.setTimeout(() => (held = !!mine && current === mine), HOLD_MS);
    };
    // Letting go after a hold only reads the name: it does not press the button.
    const click = (e: MouseEvent) => {
      if (!held) return;
      held = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      window.clearTimeout(timer.current);
      window.setTimeout(hide, held ? 900 : 0);
    };
    const on = { capture: true, passive: true } as const;
    document.addEventListener('pointerover', over, on);
    document.addEventListener('focusin', focus, on);
    document.addEventListener('pointerdown', down, on);
    document.addEventListener('pointerup', up, on);
    document.addEventListener('pointercancel', hide, on);
    document.addEventListener('scroll', hide, on);
    document.addEventListener('click', click, true);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('pointerover', over, on);
      document.removeEventListener('focusin', focus, on);
      document.removeEventListener('pointerdown', down, on);
      document.removeEventListener('pointerup', up, on);
      document.removeEventListener('pointercancel', hide, on);
      document.removeEventListener('scroll', hide, on);
      document.removeEventListener('click', click, true);
    };
  }, []);

  if (!tip) return null;
  const shift = { right: 'translate(0, -50%)', top: 'translate(-50%, -100%)', bottom: 'translate(-50%, 0)' }[tip.side];
  return (
    <div role="tooltip" className="fade-in no-print pointer-events-none fixed z-[100] max-w-64 rounded-lg bg-[#080808] px-2.5 py-1.5 text-xs font-medium text-[#ebedf1] shadow-lg" style={{ left: tip.x, top: tip.y, transform: shift }}>
      {tip.text}
    </div>
  );
}
