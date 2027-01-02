import { useSyncExternalStore } from 'react';

/**
 * How the app looks for this person. Kept in this browser so the first paint is right, and on the
 * account (Settings > Appearance) so every device gets it. The colours and fonts are in theme.css.
 */
export const THEMES = ['light', 'dark', 'night'] as const;
export type Theme = (typeof THEMES)[number];
export const ACCENTS = ['brand', 'blue', 'violet', 'rose', 'orange', 'teal'] as const;
export const FONTS = ['default', 'system', 'classic', 'readable', 'serif'] as const;
export const SIZES = ['small', 'normal', 'large'] as const;

export const LANGUAGES = ['en', 'hi'] as const;
export type Language = (typeof LANGUAGES)[number];

export interface Appearance {
  theme: Theme;
  accent: (typeof ACCENTS)[number];
  font: (typeof FONTS)[number];
  size: (typeof SIZES)[number];
  compact: boolean;
  /** Words of the app itself (lib/i18n). */
  language: Language;
}

const DEFAULT: Appearance = { theme: 'light', accent: 'brand', font: 'default', size: 'normal', compact: false, language: 'en' };
const KEY = 'zc.appearance';
const OLD_KEY = 'zc.theme';
const listeners = new Set<() => void>();
let current: Appearance = DEFAULT;
let save: ((a: Appearance) => void) | null = null;
/** This person picked their looks at some time; until then an institute opens in its dark navy. */
let chosen = false;
let navy = false;

function apply(a: Appearance) {
  current = a;
  const d = document.documentElement.dataset;
  d.theme = a.theme;
  d.accent = a.accent;
  d.font = a.font;
  d.size = a.size;
  if (a.compact) d.compact = '';
  else delete d.compact;
  listeners.forEach((l) => l());
}

const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => list.find((x) => x === v) ?? fallback;
const clean = (v: Partial<Appearance>): Appearance => ({
  theme: pick(THEMES, v.theme, DEFAULT.theme),
  accent: pick(ACCENTS, v.accent, DEFAULT.accent),
  font: pick(FONTS, v.font, DEFAULT.font),
  size: pick(SIZES, v.size, DEFAULT.size),
  compact: v.compact === true,
  language: pick(LANGUAGES, v.language, DEFAULT.language),
});

function read(): Appearance {
  try {
    const saved = localStorage.getItem(KEY);
    chosen = !!saved || !!localStorage.getItem(OLD_KEY);
    return clean(saved ? (JSON.parse(saved) as Partial<Appearance>) : { theme: localStorage.getItem(OLD_KEY) as Theme });
  } catch {
    return DEFAULT;
  }
}

function keep(a: Appearance) {
  chosen = true;
  apply(a);
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* only for this visit then */
  }
}

/** Runs before the first render, so the page does not flash. Other tabs follow a change. */
export function applyStoredTheme() {
  apply(read());
  window.addEventListener('storage', (e) => e.key === KEY && apply({ ...read(), ...(!chosen && navy && { theme: 'dark' as const }) }));
}

/** Signed in: take over what the account has saved, and save changes there from now on. */
export function connectAppearance(saved: Partial<Appearance> | null, saver: (a: Appearance) => void) {
  if (saved) keep(clean(saved));
  save = saver;
}
/** The institute layout is on the screen, or no longer. */
export function setInstituteLook(on: boolean) {
  navy = on;
  if (!chosen) apply({ ...current, theme: on ? 'dark' : DEFAULT.theme });
}
export const disconnectAppearance = () => {
  save = null;
};

export function setAppearance(patch: Partial<Appearance>) {
  keep({ ...current, ...patch });
  save?.(current);
}
export const setTheme = (theme: Theme) => setAppearance({ theme });

export const currentAppearance = () => current;
export const useAppearance = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
export const useTheme = () => useAppearance().theme;
