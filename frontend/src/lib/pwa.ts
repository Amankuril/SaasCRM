import { useSyncExternalStore } from 'react';

/** The app on the home screen: the worker that makes it installable, and the browser's install question. */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const set = (e: InstallEvent | null) => {
  offer = e;
  listeners.forEach((l) => l());
};

export function startPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Asked from Settings > Appearance instead of at a moment the browser picks.
    e.preventDefault();
    set(e as InstallEvent);
  });
  window.addEventListener('appinstalled', () => set(null));
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    // updateViaCache: the worker itself is always checked on the server.
    window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => undefined));
  }
}

export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** Asks to install, or null when this browser has not offered it. */
export function useInstall(): (() => Promise<void>) | null {
  const e = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => offer,
  );
  return e
    ? async () => {
        await e.prompt();
        await e.userChoice;
        set(null);
      }
    : null;
}
