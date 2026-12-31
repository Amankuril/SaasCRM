import { BarChart3, BellRing, CalendarDays, Crosshair, FileText, FlaskConical, History, LayoutGrid, ListChecks, Megaphone, MessageCircleReply, Palette, Radio, RefreshCw, Repeat, UserRoundSearch, UsersRound } from 'lucide-react';
import { NavLink, Outlet, useMatch } from 'react-router';
import { SectionNav, type SectionItem } from '../../components/SectionNav';
import { cn, segment } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';

/** Ads Manager: Meta Ads, Google Ads, the leads of all of them together, and Facebook and Instagram pages. */
export function FacebookLayout() {
  const { workspace } = useWorkspace();
  const base = `/w/${workspace.id}/ads-manager`;
  const google = !!useMatch('/w/:workspaceId/ads-manager/google/*');
  const all = !!useMatch('/w/:workspaceId/ads-manager/all/*');
  const social = !!useMatch('/w/:workspaceId/ads-manager/social/*');
  const section = useMatch('/w/:workspaceId/ads-manager/meta/:section/*')?.params.section ?? '';
  const items: SectionItem[] = google
    ? [
        { to: `${base}/google`, label: 'Campaigns', icon: Megaphone, end: true },
        { to: `${base}/google/leads`, label: 'Leads', icon: Radio },
        { to: `${base}/google/setup`, label: 'Setup', icon: ListChecks },
      ]
    : all
    ? [
        { to: `${base}/all`, label: 'Report', icon: BarChart3, end: true },
        { to: `${base}/all/leads`, label: 'Lead list', icon: UsersRound },
        { to: `${base}/all/sync`, label: 'Lead sync', icon: RefreshCw },
        { to: `${base}/all/tests`, label: 'Creative test', icon: FlaskConical },
        { to: `${base}/all/retargeting`, label: 'Retargeting', icon: Repeat },
        { to: `${base}/all/alerts`, label: 'Cost alerts', icon: BellRing },
      ]
    : social
    ? [
        { to: `${base}/social`, label: 'Calendar', icon: CalendarDays, end: true },
        { to: `${base}/social/replies`, label: 'Auto replies', icon: MessageCircleReply },
        { to: `${base}/social/activity`, label: 'Activity', icon: History },
        { to: `${base}/social/brand`, label: 'Brand kit', icon: Palette },
        { to: `${base}/social/setup`, label: 'Setup', icon: ListChecks },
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
      <div className="mx-4 mt-1 mb-2 flex w-fit max-w-[calc(100%-2rem)] shrink-0 overflow-x-auto rounded-xl bg-slate-200/60 p-1 sm:mx-6" role="group" aria-label="Ads Manager area">
        {[
          { to: `${base}/meta`, label: 'Meta Ads', on: !google && !all && !social },
          { to: `${base}/google`, label: 'Google Ads', on: google },
          { to: `${base}/all`, label: 'All online', on: all },
          { to: `${base}/social`, label: 'Social', on: social },
        ].map((p) => (
          <NavLink key={p.to} to={p.to} aria-current={p.on ? 'true' : undefined} className={cn('inline-flex min-h-8 shrink-0 items-center px-3 text-sm whitespace-nowrap sm:px-4 font-medium', segment(p.on))}>
            {p.label}
          </NavLink>
        ))}
      </div>
      <SectionNav label="Ads Manager" items={items} />
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="w-full px-4 py-3 sm:px-6">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
