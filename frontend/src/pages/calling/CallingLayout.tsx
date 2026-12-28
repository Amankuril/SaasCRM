import { BarChart3, CalendarCheck, Headphones, UserCog, LayoutDashboard, ListTodo, PhoneCall, Settings, Stethoscope, Users, Workflow } from 'lucide-react';
import { Outlet } from 'react-router';
import { SectionNav } from '../../components/SectionNav';
import { Alert } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { Link } from 'react-router';
import { CallPanelProvider } from './CallPanel';
import { useRmSettings } from './shared';

/** Calling area: calls and leads, follow-ups, clinic front desk. */
export function CallingLayout() {
  const { workspace, can } = useWorkspace();
  const base = `/w/${workspace.id}/calling`;
  const settings = useRmSettings();
  const health = settings.data?.health;
  const manage = can('calling:manage');
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SectionNav
        label="Calling"
        items={[
          { to: base, label: 'Dashboard', icon: LayoutDashboard, end: true },
          { to: `${base}/leads`, label: 'Leads', icon: Users },
          { to: `${base}/calls`, label: 'Call logs', icon: PhoneCall },
          { to: `${base}/followups`, label: 'Follow-ups', icon: ListTodo },
          { to: `${base}/front-desk`, label: 'Front desk', icon: CalendarCheck },
          { to: `${base}/recordings`, label: 'Recordings', icon: Headphones },
          { to: `${base}/reports`, label: 'Reports', icon: BarChart3 },
          { to: `${base}/team`, label: 'Callers', icon: UserCog },
          { to: `${base}/automations`, label: 'Automations', icon: Workflow },
          ...(manage ? [{ to: `${base}/clinic`, label: 'Booking setup', icon: Stethoscope }, { to: `${base}/settings`, label: 'Settings', icon: Settings }] : []),
        ]}
      />
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="w-full px-4 py-6 sm:px-6 lg:px-8">
          {health && health.state !== 'connected' && health.state !== 'setup' && (
            <div className="mb-4">
              <Alert tone={health.state === 'paused' ? 'info' : 'error'}>
                {health.detail}{' '}
                {manage && (
                  <Link to={`${base}/settings`} className="font-medium underline">
                    Open settings
                  </Link>
                )}
              </Alert>
            </div>
          )}
          <CallPanelProvider><Outlet /></CallPanelProvider>
        </div>
      </div>
    </div>
  );
}
