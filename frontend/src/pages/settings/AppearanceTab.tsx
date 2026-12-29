import { Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Toggle, cn } from '../../components/ui';
import { useBranding } from '../../lib/branding';
import { ACCENTS, FONTS, SIZES, THEMES, setAppearance, useAppearance, type Appearance } from '../../lib/theme';
import { Section } from './shared';

const THEME_LABEL = { light: 'Light', dark: 'Dark', night: 'Night (black)' };
const ACCENT = { brand: ['Standard (black)', ''], blue: ['Blue', '#1d4ed8'], violet: ['Violet', '#6d28d9'], rose: ['Rose', '#be123c'], orange: ['Orange', '#c2410c'], teal: ['Teal', '#0f766e'] } as const;
const FONT = {
  default: ['Standard', "'Inter Variable', sans-serif"],
  system: ['Device font', 'system-ui, sans-serif'],
  classic: ['Arial', "Arial, 'Liberation Sans', sans-serif"],
  readable: ['Wide, easy to read', "Verdana, 'DejaVu Sans', sans-serif"],
  serif: ['Serif', "Georgia, 'DejaVu Serif', serif"],
} as const;
const SIZE = { small: ['Small', '0.8125rem'], normal: ['Normal', '0.9375rem'], large: ['Large', '1.125rem'] } as const;

export function AppearanceTab() {
  const a = useAppearance();
  const { brandColor } = useBranding();
  return (
    <div className="space-y-6">
      <Section title="Appearance" description="Saved on your account and used on every device you log in on. Your teammates keep their own.">
        <div className="space-y-6">
          <Choice label="Theme" name="theme" options={THEMES} value={a.theme} render={(t) => (
            <>
              {/* A small page in that theme: data-theme works on any element. */}
              <span data-theme={t} className={cn('flex h-14 w-full gap-1.5 overflow-hidden rounded-md border border-slate-200 bg-canvas p-1.5', t === 'light' && 'bg-[#ebedf1]')} aria-hidden="true">
                <span className="w-1/4 rounded-sm bg-side" />
                <span className={cn('flex flex-1 flex-col justify-center gap-1 rounded-sm bg-surface px-1.5', t === 'light' && 'bg-white')}>
                  <span className={cn('h-1.5 w-3/4 rounded-full', t === 'light' ? 'bg-[#353536]' : 'bg-[#ebedf1]')} />
                  <span className={cn('h-1.5 w-1/2 rounded-full', t === 'light' ? 'bg-[#acadb1]' : 'bg-[#706f70]')} />
                </span>
              </span>
              {THEME_LABEL[t]}
            </>
          )} />
          <Choice label="Accent colour" name="accent" options={ACCENTS} value={a.accent} render={(c) => (
            <span className="flex items-center gap-2">
              <span className="flex size-5 items-center justify-center rounded-full text-white" style={{ background: ACCENT[c][1] || brandColor }}>{a.accent === c && <Check className="size-3.5" />}</span>
              {ACCENT[c][0]}
            </span>
          )} />
          <Choice label="Font" name="font" options={FONTS} value={a.font} render={(f) => <span style={{ fontFamily: FONT[f][1] }}>{FONT[f][0]}</span>} />
          <Choice label="Text size" name="size" options={SIZES} value={a.size} render={(s) => <span style={{ fontSize: SIZE[s][1] }}>{SIZE[s][0]}</span>} />
          <div className="flex items-start gap-3 text-sm">
            <Toggle checked={a.compact} onChange={(compact) => setAppearance({ compact })} label="Compact view" />
            <div><p className="font-medium text-ink">Compact view</p><p className="text-slate-500">Less space between things, so more rows and chats fit on the screen.</p></div>
          </div>
        </div>
      </Section>
    </div>
  );
}

function Choice<K extends 'theme' | 'accent' | 'font' | 'size'>({ label, name, options, value, render }: { label: string; name: K; options: readonly Appearance[K][]; value: Appearance[K]; render: (o: Appearance[K]) => ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">{label}</legend>
      <div className={cn('grid gap-2', name === 'theme' || name === 'size' ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-3')}>
        {options.map((o) => (
          <label key={o} className={cn('flex cursor-pointer flex-col justify-center gap-2 rounded-lg border px-3 py-2.5 text-sm text-ink focus-within:ring-3 focus-within:ring-brand-600/25', value === o ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200 hover:bg-slate-50')}>
            <input type="radio" name={name} value={o} checked={value === o} onChange={() => setAppearance({ [name]: o } as Partial<Appearance>)} className="sr-only" />
            {render(o)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
