import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api } from './api';

/**
 * White-label branding set by the platform owner (Admin → Branding): product name,
 * logo, accent colour and surface tone. Applied as CSS variables, so every
 * `brand-*`, `bg-surface` and `bg-canvas` class follows it.
 */
export type Surface = 'soft' | 'warm' | 'bright';
export interface Branding {
  appName: string;
  brandColor: string;
  surface: Surface;
  logoUrl: string | null;
}

export const DEFAULT_BRANDING: Branding = { appName: 'Connect CRM', brandColor: '#080808', surface: 'bright', logoUrl: null };
const STORAGE_KEY = 'branding';

/** Surface tones. `soft` (default) dims the bright whites; `bright` is the classic pure white. */
export const SURFACES: Record<Surface, { label: string; description: string; vars: Record<string, string> }> = {
  soft: {
    label: 'Soft',
    description: 'Dimmed grey-white. Lower contrast; cards blend more into the page.',
    vars: { canvas: '#ebedf1', surface: '#f8f9fa', 'slate-50': '#f1f2f5', 'slate-100': '#e6e8ed', 'slate-200': '#d4d8df' },
  },
  warm: {
    label: 'Warm',
    description: 'Cream paper tone, warmer and softer.',
    vars: { canvas: '#ebe8e2', surface: '#f7f5f1', 'slate-50': '#f1eee9', 'slate-100': '#e9e5de', 'slate-200': '#dcd7ce' },
  },
  bright: {
    label: 'Bright (recommended)',
    description: 'Pure white cards with clear borders on a light grey page.',
    vars: { canvas: '#ebedf1', surface: '#ffffff', 'slate-50': '#f6f7f9', 'slate-100': '#ebedf1', 'slate-200': '#d4d8df' },
  },
};

let current: Branding = DEFAULT_BRANDING;
/** The platform runs under our own name. Everybody else sees their own logo or first letter. */
export const isZeta = (b: Branding) => /^zeta\b/i.test(b.appName) || (b.appName === DEFAULT_BRANDING.appName && !b.logoUrl);
/** Product name, for code outside React components. */
export const brandName = () => current.appName;

function faviconSvg(b: Branding): string {
  const letter = (b.appName.trim()[0] ?? 'A').toUpperCase().replace(/[<>&"']/g, '');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='${b.brandColor}'/><text x='16' y='22' font-family='Arial,sans-serif' font-size='18' font-weight='700' fill='white' text-anchor='middle'>${letter}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function applyBranding(b: Branding) {
  current = b;
  const root = document.documentElement.style;
  // The ramp is mixed from these in index.css. The default black turns light in the dark themes (data-brand, theme.css).
  document.documentElement.dataset.brand = b.brandColor === DEFAULT_BRANDING.brandColor ? 'default' : 'custom';
  root.setProperty('--brand', b.brandColor);
  root.setProperty('--brand-accent', b.brandColor === DEFAULT_BRANDING.brandColor ? '#353536' : `color-mix(in oklab, ${b.brandColor} 88%, white)`);
  // Only the light theme uses the surface tone.
  for (const [k, v] of Object.entries(SURFACES[b.surface].vars)) root.setProperty(`--light-${k}`, v);
  document.title = b.appName;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  const zeta = !b.logoUrl && /^zeta\b/i.test(b.appName);
  link.href = b.logoUrl ?? (zeta ? '/icons/zeta.svg' : faviconSvg(b));
  // The icon an iPhone uses on the home screen. Android and computers read the manifest (/api/branding/manifest.webmanifest).
  let touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (!touch) {
    touch = document.createElement('link');
    touch.rel = 'apple-touch-icon';
    document.head.appendChild(touch);
  }
  touch.href = b.logoUrl ?? (isZeta(b) ? '/icons/zeta-180.png' : '/api/branding/icon.svg');
}

/** Runs before the first render with the last known branding, so the page does not flash. */
export function applyStoredBranding() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    applyBranding(saved ? { ...DEFAULT_BRANDING, ...(JSON.parse(saved) as Partial<Branding>) } : DEFAULT_BRANDING);
  } catch {
    applyBranding(DEFAULT_BRANDING);
  }
}

const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

export function BrandingProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<{ branding: Branding }>('/branding'),
    staleTime: 5 * 60_000,
  });
  const branding = query.data?.branding ?? current;
  useEffect(() => {
    if (!query.data) return;
    applyBranding(query.data.branding);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(query.data.branding));
  }, [query.data]);
  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}

export const useBranding = () => useContext(BrandingContext);

/** WCAG contrast ratio of white text on a colour (accent buttons carry white text). */
export function contrastWithWhite(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const l = 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  return 1.05 / (l + 0.05);
}
