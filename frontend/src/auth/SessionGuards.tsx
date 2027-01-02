import { AppWindow, LogIn, MonitorSmartphone } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Button } from '../components/ui';
import { useAuth } from './AuthContext';
import { brandName } from '../lib/branding';

type TabMessage = { type: 'ping'; from: string } | { type: 'pong'; from: string } | { type: 'takeover'; from: string };

const CHANNEL = 'zeta-connect-tabs';
/** How long a new tab listens for an already-open tab before taking over. */
const PING_WAIT_MS = 400;

/**
 * One business tab at a time. A newly opened tab asks the others whether one
 * is active; if so it offers "Use here", which hands the session over and puts
 * the other tab to sleep (with its own "Use here" to take it back).
 * The Super Admin portal and the public pages are exempt.
 */
export function SingleTabGuard() {
  const { status } = useAuth();
  const location = useLocation();
  // Public pages (privacy, booking, family portal…) do not use the business session: never pause a tab for them.
  const exempt = /^\/(admin|portal|book)(\/|$)/.test(location.pathname) || ['/privacy', '/terms', '/support'].includes(location.pathname);
  const enabled = status === 'authenticated' && !exempt && typeof BroadcastChannel !== 'undefined';
  const [state, setState] = useState<'checking' | 'active' | 'elsewhere' | 'taken'>('checking');
  const tabId = useRef(Math.random().toString(36).slice(2));
  const channel = useRef<BroadcastChannel | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (!enabled) return;
    const ch = new BroadcastChannel(CHANNEL);
    channel.current = ch;
    const post = (m: TabMessage) => ch.postMessage(m);
    ch.onmessage = (e: MessageEvent<TabMessage>) => {
      const m = e.data;
      if (m.from === tabId.current) return;
      if (m.type === 'ping' && stateRef.current === 'active') post({ type: 'pong', from: tabId.current });
      if (m.type === 'pong' && stateRef.current === 'checking') setState('elsewhere');
      if (m.type === 'takeover' && stateRef.current === 'active') setState('taken');
    };
    setState('checking');
    post({ type: 'ping', from: tabId.current });
    const t = setTimeout(() => setState((s) => (s === 'checking' ? 'active' : s)), PING_WAIT_MS);
    return () => {
      clearTimeout(t);
      ch.close();
      channel.current = null;
    };
  }, [enabled]);

  const useHere = () => {
    channel.current?.postMessage({ type: 'takeover', from: tabId.current } satisfies TabMessage);
    setState('active');
  };

  if (!enabled || state === 'active' || state === 'checking') return null;
  return (
    <BlockingDialog
      icon={<AppWindow className="size-7" />}
      title={state === 'taken' ? 'Opened in another tab' : 'Already open in another tab'}
      body={
        state === 'taken'
          ? `${brandName()} is now being used in another tab. Only one tab can be used at a time.`
          : `${brandName()} is already open in another tab of this browser. Only one tab can be used at a time, so the other tab will be paused.`
      }
      action={
        <Button className="w-full rounded-xl py-2.5" onClick={useHere}>
          <LogIn className="size-4" /> Use here instead
        </Button>
      }
    />
  );
}

/** Shown when this tab's session was closed from another device. */
export function SessionReplacedDialog() {
  const { endedReason, clearEndedReason } = useAuth();
  const navigate = useNavigate();
  if (endedReason !== 'replaced') return null;
  return (
    <BlockingDialog
      icon={<MonitorSmartphone className="size-7" />}
      title="You've been logged out"
      body="This device was logged out from another device. If that was not you, log in and change your password."
      action={
        <Button
          className="w-full rounded-xl py-2.5"
          onClick={() => {
            clearEndedReason();
            navigate('/login', { replace: true });
          }}
        >
          <LogIn className="size-4" /> Log in again
        </Button>
      }
    />
  );
}

function BlockingDialog({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 " role="alertdialog" aria-modal="true" aria-labelledby="guard-title">
      <div className="w-full max-w-sm rounded-2xl bg-surface p-6 text-center shadow-xl">
        <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600 ring-1 ring-amber-100">{icon}</span>
        <h2 id="guard-title" className="mt-4 text-lg font-semibold text-ink">
          {title}
        </h2>
        <p className="mt-2 text-sm text-slate-600">{body}</p>
        <div className="mt-6">{action}</div>
      </div>
    </div>
  );
}
