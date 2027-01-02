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

/** A school says class and section where a coaching institute says course and batch. */
let vocabulary: 'school' | null = null;
export const setVocabulary = (v: typeof vocabulary) => void (vocabulary = v);
const SCHOOL: Record<string, string> = { course: 'class', courses: 'classes', batch: 'section', batches: 'sections' };
const schoolWords = (line: string) =>
  line
    .replace(/(?<!of )(?<!\{)\b(courses?|batch(?:es)?)\b(?!\})/gi, (w) => {
      const to = SCHOOL[w.toLowerCase()]!;
      return w[0] === w[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to;
    })
    .replaceAll('कोर्स', 'कक्षा')
    .replaceAll('बैच', 'सेक्शन');

export function t(text: string, vars?: Vars): string {
  const own = shown === 'hi' ? words?.[text] : undefined;
  const line = vocabulary ? schoolWords(own ?? text) : own;
  if (!line || line === text) return fill(text, vars);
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
