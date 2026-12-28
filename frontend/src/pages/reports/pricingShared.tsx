import type { ReactNode } from 'react';
import { cn } from '../../components/ui';
import type { MessagePricingReport } from '../../lib/api';

export type Group = MessagePricingReport['range']['group'];

export const MAX_DAYS = 365;

export const TYPES: { value: string; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'regular', label: 'Regular' },
  { value: 'free_customer_service', label: 'Free customer service' },
  { value: 'free_entry_point', label: 'Free entry point' },
  { value: 'not_available', label: 'Not available' },
];
export const CATEGORIES: { value: string; label: string }[] = [
  { value: 'all', label: 'All categories' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'utility', label: 'Utility' },
  { value: 'authentication', label: 'Authentication' },
  { value: 'service', label: 'Service' },
  { value: 'not_available', label: 'Not available' },
];

/** Meta's lowercase keys in plain words ("free_customer_service" -> "Free customer service"). */
export function pricingLabel(key: string): string {
  const known = [...TYPES, ...CATEGORIES].find((o) => o.value === key);
  if (known) return known.label;
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const inr = (n: number) => n.toLocaleString('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = (n: number) => n.toLocaleString('en-IN');

export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}
export const spanDays = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

export const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
export const LABELS: Record<Group, { format: (d: string) => string; column: string }> = {
  daily: { format: fmtDay, column: 'Day' },
  weekly: { format: (d) => `Week of ${fmtDay(d)}`, column: 'Week' },
  monthly: { format: (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), column: 'Month' },
};

export function Kpi({ label, value, hint, accent, className }: { label: string; value: ReactNode; hint?: string; accent?: boolean; className?: string }) {
  return (
    <div className={cn('rounded-2xl border bg-surface p-3.5 shadow-card', accent ? 'border-brand-200' : 'border-slate-200', className)}>
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cn('mt-1 text-xl font-semibold tabular-nums', accent ? 'text-brand-700' : 'text-ink')}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}
