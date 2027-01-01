import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog } from './Dialog';
import { englishOf, t } from '../lib/i18n';
import { Button, cn } from './ui';

interface Ask {
  message: string;
  label: string;
  danger: boolean;
  answer: (yes: boolean) => void;
}
let show: ((ask: Ask) => void) | null = null;

const LABELS: Record<string, string> = { Cancel: 'Yes, cancel', Turn: 'Turn off', Leave: 'Yes, leave', Create: 'Create', Pay: 'Pay' };
const SAFE = new Set(['Edit', 'Create', 'Pay', 'Roll']);

/** "Are you sure?" in the app's own style. The first word of the message names the button ("Delete …?" → Delete). */
export function askFirst(message: string, label?: string): Promise<boolean> {
  const verb = /^\w+/.exec(englishOf(message))?.[0] ?? 'Continue';
  return new Promise((answer) => {
    if (!show) return answer(window.confirm(message));
    show({ message, label: t(label ?? LABELS[verb] ?? verb), danger: !SAFE.has(verb), answer });
  });
}

/** Runs `action` only after the person says yes. */
export function confirmThen(message: string, action: () => void, label?: string) {
  void askFirst(message, label).then((yes) => yes && action());
}

/** Mounted once; shows whatever `askFirst` asks. */
export function ConfirmHost() {
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    show = (next) =>
      setAsk((open) => {
        open?.answer(false);
        return next;
      });
    return () => {
      show = null;
    };
  }, []);
  const close = (yes: boolean) => {
    ask?.answer(yes);
    setAsk(null);
  };
  useEffect(() => {
    if (!ask) return;
    // Capture: Escape closes this popup, not the dialog underneath.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  if (!ask) return null;
  const cut = ask.message.indexOf('?') + 1 || ask.message.length;
  const rest = ask.message.slice(cut).trim();
  return (
    // Its own layer, above drawers, popovers and other dialogs. Clicks stay here so a popover underneath does not close.
    <div className="relative z-[80]" data-confirm onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <Dialog
        icon={<AlertTriangle className="size-4" />}
        title={ask.message.slice(0, cut)}
        subtitle="Please confirm"
        wrapTitle
        onClose={() => close(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => close(false)}>
              No, go back
            </Button>
            <Button autoFocus onClick={() => close(true)} className={cn(ask.danger && 'bg-red-600 hover:bg-red-700')}>
              {ask.label}
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">{rest || (ask.danger ? 'Nothing changes until you confirm.' : 'You can go back and check first.')}</p>
      </Dialog>
    </div>
  );
}
