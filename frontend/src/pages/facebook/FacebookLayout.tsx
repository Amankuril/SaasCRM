import { BarChart3, Crosshair, FileText, LayoutGrid, ListChecks, Megaphone, Radio, UserRoundSearch } from 'lucide-react';
import { NavLink, Outlet, useMatch } from 'react-router';
import { SectionNav, type SectionItem } from '../../components/SectionNav';
import { cn } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';

/** Ads Manager: Meta Ads (Facebook and Instagram) and Google Ads, each with its own sub-menu. */
export function FacebookLayout() {
  const { workspace } = useWorkspace();
  const base = `/w/${workspace.id}/ads-manager`;
  const google = !!useMatch('/w/:workspaceId/ads-manager/google/*');
  const section = useMatch('/w/:workspaceId/ads-manager/meta/:section/*')?.params.section ?? '';
  const items: SectionItem[] = google
    ? [
        { to: `${base}/google`, label: 'Campaigns', icon: Megaphone, end: true },
        { to: `${base}/google/leads`, label: 'Leads', icon: Radio },
        { to: `${base}/google/setup`, label: 'Setup', icon: ListChecks },
      ]
    : [
        { to: `${base}/meta`, label: 'Overview', icon: LayoutGrid, end: true },
        { to: `${base}/meta/campaigns`, label: 'Campaigns', icon: Megaphone, active: ['adsets', 'ads', 'creatives', 'create'].includes(section) },
        { to: `${base}/meta/leads`, label: 'Leads', icon: Radio },
        { to: `${base}/lead-forms`, label: 'Forms', icon: FileText },
        { to: `${base}/meta/audiences`, label: 'Audiences', icon: UserRoundSearch },
        { to: `${base}/meta/pixels`, label: 'Events', icon: Crosshair },
        { to: `${base}/meta/insights`, label: 'Results', icon: BarChart3 },
        { to: `${base}/setup`, label: 'Setup', icon: ListChecks },
      ];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 gap-1 bg-surface px-4 pt-3 sm:px-6 lg:px-8" role="group" aria-label="Ad platform">
        {[
          { to: `${base}/meta`, label: 'Meta Ads', on: !google },
          { to: `${base}/google`, label: 'Google Ads', on: google },
        ].map((p) => (
          <NavLink key={p.to} to={p.to} aria-current={p.on ? 'true' : undefined} className={cn('inline-flex min-h-9 items-center rounded-lg px-3 text-sm font-medium', p.on ? 'bg-brand-50 text-brand-800' : 'text-slate-500 hover:text-ink')}>
            {p.label}
          </NavLink>
        ))}
      </div>
      <SectionNav label="Ads Manager" items={items} />
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="w-full px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
