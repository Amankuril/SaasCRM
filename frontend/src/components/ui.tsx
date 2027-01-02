import { CircleAlert, Loader2, RefreshCw } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router';
import { ApiError } from '../lib/api';
import { t } from '../lib/i18n';

export { PageHeader } from './PageHeader';

export function cn(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const buttonStyles: Record<ButtonVariant, string> = {
  // Disabled primaries turn grey, so a pale green never reads as "can't press".
  primary: 'bg-brand-600 text-white shadow-key hover:bg-brand-700 hover:shadow-key-lift',
  secondary: 'border border-slate-200 bg-surface text-slate-800 shadow-key hover:shadow-key-lift',
  ghost: 'text-slate-600 hover:bg-slate-200/60 hover:text-ink',
  danger: 'border border-red-200 bg-surface text-red-600 shadow-key hover:bg-red-50 hover:shadow-key-lift',
};
/** Lifts on hover, pushes down when pressed. `ghost` has no edge to lift. */
const KEY = 'hover:-translate-y-0.5 active:translate-y-0.5 active:shadow-none disabled:translate-y-0 disabled:shadow-none';

/** A link that looks and moves like a Button. */
export function LinkButton({ variant = 'secondary', className, ...props }: LinkProps & { variant?: ButtonVariant }) {
  return <Link className={cn('zc-btn inline-flex min-h-9 items-center justify-center gap-2 rounded-xl px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,translate]', buttonStyles[variant], variant === 'ghost' ? 'active:translate-y-px' : KEY, className)} {...props} />;
}

export function Button({
  variant = 'primary',
  loading = false,
  className,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      className={cn(
        'zc-btn inline-flex min-h-9 items-center justify-center gap-2 rounded-xl px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,translate]',
        buttonStyles[variant],
        variant === 'ghost' ? 'active:translate-y-px' : KEY,
        // A disabled button is a flat grey, whatever its kind; a loading one keeps its colour.
        loading
          ? 'disabled:cursor-progress disabled:opacity-80'
          : variant === 'ghost'
            ? 'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent'
            : 'disabled:cursor-not-allowed disabled:border-transparent disabled:bg-slate-200 disabled:text-slate-500 disabled:hover:bg-slate-200',
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {typeof children === 'string' ? common(children) : Array.isArray(children) ? children.map((c: ReactNode) => (typeof c === 'string' ? common(c) : c)) : children}
    </button>
  );
}

/** Words that are buttons all over the app. Anything else on a button is left as the page wrote it. */
const COMMON = new Set(['Save', 'Cancel', 'Close', 'Delete', 'Edit', 'Add', 'Back', 'Next', 'Done', 'Send', 'Try again', 'Continue', 'Download', 'Upload', 'Search', 'Previous', 'Copy', 'Remove', 'Yes', 'No', 'Create', 'Turn on', 'Turn off', 'Reload', 'Retry']);
const common = (text: string): string => (COMMON.has(text.trim()) ? text.replace(text.trim(), t(text.trim())) : text);

/** Full width unless the caller gives a width. */
const fieldWidth = (className?: string) => (/(^|\s)w-/.test(className ?? '') ? '' : 'w-full');

const fieldBase =
  'block min-h-9 rounded-xl border bg-surface px-3 py-1.5 text-sm text-slate-900 transition-[border-color,box-shadow] placeholder:text-slate-400 ' +
  'hover:border-slate-400 focus:border-brand-600 focus:ring-3 focus:ring-brand-600/15 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500';

export function Input({ className, invalid, ...props }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input className={cn(fieldBase, fieldWidth(className), invalid ? 'border-red-400' : 'border-slate-300', className)} {...props} />;
}

export function Select({
  className,
  invalid,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  return (
    <select className={cn(fieldBase, 'zc-select', fieldWidth(className), invalid ? 'border-red-400' : 'border-slate-300', className)} {...props}>
      {children}
    </select>
  );
}

export function Field({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: ReactNode;
  htmlFor: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-red-600">{error}</p>
      ) : (
        hint && <p className="text-xs text-slate-500">{hint}</p>
      )}
    </div>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-2xl border border-slate-200 bg-surface shadow-card', className)}>{children}</div>;
}

type BadgeTone = 'gray' | 'green' | 'amber' | 'red' | 'blue';
const badgeTones: Record<BadgeTone, string> = {
  gray: 'bg-slate-100 text-slate-700',
  // Good news stays green, whatever accent colour the user chose.
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  red: 'bg-red-50 text-red-700 ring-red-600/20',
  blue: 'bg-blue-50 text-blue-700 ring-blue-600/20',
};

export function Badge({ tone = 'gray', children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-slate-500/10 ring-inset', badgeTones[tone])}>
      {children}
    </span>
  );
}

export function Spinner({ label = t('Loading…') }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500" role="status">
      <Loader2 className="size-5 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function Alert({ tone = 'error', children }: { tone?: 'error' | 'success' | 'info'; children: ReactNode }) {
  const styles = {
    error: 'border-red-200 bg-red-50 text-red-700',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    info: 'border-sky-200 bg-sky-50 text-sky-800',
  }[tone];
  return (
    <div className={cn('rounded-xl border px-3.5 py-2.5 text-sm', styles)} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      {icon && <div className="mb-4 flex size-12 items-center justify-center rounded-full bg-brand-600 text-white shadow-key">{icon}</div>}
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <div className="mt-1 flex max-w-md flex-col items-center gap-4 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

/** A failed load: what happened, and a way to try again. */
export function LoadError({ error, onRetry, what }: { error: unknown; onRetry?: () => void; what?: string }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center" role="alert">
      <div className="mb-4 flex size-10 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600">
        <CircleAlert className="size-5" strokeWidth={1.5} />
      </div>
      <p className="text-sm font-medium text-ink">{what ? t('Could not load {what}', { what: t(what) }) : t('Could not load this page')}</p>
      <p className="mt-1 max-w-md text-sm text-slate-500">{errorMessage(error)}</p>
      {onRetry && (
        <Button variant="secondary" className="mt-4" onClick={onRetry}>
          <RefreshCw className="size-4" /> {t('Try again')}
        </Button>
      )}
    </div>
  );
}

/** On/off control used in lists and settings. Says ON or OFF in words as well as in colour. */
export function Toggle({ checked, onChange, label, disabled, tone = 'green' }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; /** `red`: switching this on is the risky side. */ tone?: 'green' | 'red' }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group/toggle inline-flex shrink-0 items-center gap-1.5 rounded-full disabled:opacity-50"
    >
      <span className={cn('relative h-6 w-11 rounded-full shadow-[inset_0_1px_3px_rgb(8_8_8/0.25)] transition-colors', checked ? (tone === 'red' ? 'bg-red-500' : 'bg-emerald-500') : 'bg-off')}>
        <span className={cn('absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow-md transition-[translate,scale] group-active/toggle:scale-90', checked && 'translate-x-5')} />
      </span>
      <span aria-hidden className={cn('w-7 text-left text-xs font-semibold', checked ? (tone === 'red' ? 'text-red-600' : 'text-emerald-600') : 'text-slate-500')}>
        {checked ? t('ON') : t('OFF')}
      </span>
    </button>
  );
}

/** Classes of one choice in a `segmentTrack`: the selected one is black. */
export const segment = (on: boolean) => cn('rounded-lg transition-[color,background-color,box-shadow]', on ? 'bg-brand-600 font-medium text-white shadow-key' : 'text-slate-600 hover:bg-surface hover:text-ink');

/** Pill tabs with optional counts. */
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { value: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1.5" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={cn('flex h-9 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-medium transition-colors', value === t.value ? 'bg-brand-600 text-white shadow-key' : 'text-slate-600 hover:bg-surface hover:text-ink')}
        >
          {t.label}
          {t.count !== undefined && <span className="text-xs tabular-nums opacity-70">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  // fetch() throws a TypeError when the request never got an answer.
  if (err instanceof TypeError) return t('Could not reach the server. Check your internet connection and try again.');
  if (err instanceof Error && err.message) return err.message;
  return t('Something went wrong. Please try again.');
}

export function fieldError(err: unknown, field: string): string | undefined {
  return err instanceof ApiError ? err.details?.[field]?.[0] : undefined;
}
