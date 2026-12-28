import { useSyncExternalStore } from 'react';

/** Colour theme of the app, remembered in this browser. The colours are in theme.css. */
export const THEMES = ['light', 'dark', 'night'] as const;
export type Theme = (typeof THEMES)[number];

const KEY = 'zc.theme';
const listeners = new Set<() => void>();
let current: Theme = 'light';

function apply(theme: Theme) {
  current = theme;
  document.documentElement.dataset.theme = theme;
  listeners.forEach((l) => l());
}

const read = (): Theme => {
  try {
    const saved = localStorage.getItem(KEY);
    return THEMES.find((t) => t === saved) ?? 'light';
  } catch {
    return 'light';
  }
};

/** Runs before the first render, so the page does not flash. Other tabs follow a change. */
export function applyStoredTheme() {
  apply(read());
  window.addEventListener('storage', (e) => e.key === KEY && apply(read()));
}

export function setTheme(theme: Theme) {
  apply(theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* only for this visit then */
  }
}

export const useTheme = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
