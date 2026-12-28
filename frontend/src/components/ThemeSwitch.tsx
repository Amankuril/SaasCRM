import { Moon, MoonStar, Sun } from 'lucide-react';
import { THEMES, setTheme, useTheme } from '../lib/theme';
import { cn } from './ui';

const INFO = { light: { icon: Sun, label: 'Light' }, dark: { icon: Moon, label: 'Dark' }, night: { icon: MoonStar, label: 'Night (black)' } } as const;

export function ThemeSwitch({ className }: { className?: string }) {
  const theme = useTheme();
  return (
    <div className={cn('inline-flex shrink-0 rounded-full bg-slate-100 p-0.5', className)} role="group" aria-label="Theme">
      {THEMES.map((t) => {
        const { icon: Icon, label } = INFO[t];
        return (
          <button key={t} type="button" onClick={() => setTheme(t)} aria-pressed={theme === t} aria-label={label} title={label} className={cn('rounded-full p-1.5 transition-colors', theme === t ? 'bg-surface text-brand-600 shadow-sm' : 'text-slate-500 hover:text-ink')}>
            <Icon className="size-4" strokeWidth={1.75} />
          </button>
        );
      })}
    </div>
  );
}
