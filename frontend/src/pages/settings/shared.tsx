import type { ReactNode } from 'react';
import { Card } from '../../components/ui';

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="max-w-3xl p-5 sm:p-6">
      <h2 className="text-base font-medium text-ink">{title}</h2>
      {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </Card>
  );
}

export const areaClass = 'block w-full rounded-lg border border-slate-300 bg-surface px-3 py-2 text-sm focus:border-brand-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500';
