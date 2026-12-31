import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { currentAppearance, useAppearance, type Language } from './theme';

/**
 * The app's words in the language each person chose (Settings > Appearance). The English text is
 * the key, so a line without a translation simply stays in English. Only the app's own words go
 * through t(): never names, notes, stages or anything else people typed in.
 */
type Vars = Record<string, string | number>;
let words: Record<string, string> | null = null;
let shown: Language = 'en';
/** Translated line -> its English source, for code that looks at the wording (components/confirm). */
const sources = new Map<string, string>();

const fill = (text: string, vars?: Vars) => (vars ? text.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all)) : text);

export function t(text: string, vars?: Vars): string {
  const line = shown === 'hi' ? words?.[text] : undefined;
  if (!line) return fill(text, vars);
  const out = fill(line, vars);
  if (sources.size > 500) sources.clear();
  sources.set(out, text);
  return out;
}
export const englishOf = (text: string): string => sources.get(text) ?? text;

/** Fetches the words of a language; only people who use it download them. */
async function load(language: Language): Promise<void> {
  if (language === 'hi' && !words) words = (await import('./hi')).HINDI;
  shown = language;
  document.documentElement.lang = language;
}
/** Before the first render, so the page does not start in the wrong language. */
export const loadLanguage = () => load(currentAppearance().language).catch(() => undefined);

/** Draws the app again when the language changes. */
export function LanguageGate({ children }: { children: ReactNode }) {
  const { language } = useAppearance();
  const [ready, setReady] = useState(shown);
  useEffect(() => {
    let live = true;
    // Offline or a new deploy: the app stays as it is.
    load(language).then(() => live && setReady(language), () => undefined);
    return () => {
      live = false;
    };
  }, [language]);
  return <Fragment key={ready}>{children}</Fragment>;
}
