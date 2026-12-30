import { useSearchParams } from 'react-router';
import { PageHeader, Tabs } from '../../components/ui';
import { AppearanceTab } from './AppearanceTab';
import { BusinessTab } from './BusinessTab';
import { DataTab } from './DataTab';
import { MessagesTab } from './MessagesTab';
import { NotificationsTab } from './NotificationsTab';
import { PanelMessagesTab } from './PanelMessagesTab';
import { ProfileTab } from './ProfileTab';
import { isLimitedRole } from '../../config/panels';
import { useWorkspace } from '../../layouts/workspaceContext';

const TABS = [
  { value: 'profile', label: 'Profile & security', view: ProfileTab },
  { value: 'appearance', label: 'Appearance', view: AppearanceTab },
  { value: 'notifications', label: 'Notifications', view: NotificationsTab },
  { value: 'business', label: 'Business', view: BusinessTab },
  { value: 'messages', label: 'Hours & messages', view: MessagesTab },
  { value: 'panel', label: 'Automatic messages', view: PanelMessagesTab },
  { value: 'data', label: 'Data & tools', view: DataTab },
] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const { workspace, membership } = useWorkspace();
  // Teachers, doctors and accountants have only their own account here.
  const limited = isLimitedRole(membership.role);
  const tabs = TABS.filter((t) => (limited ? t.value === 'profile' || t.value === 'appearance' : t.value !== 'panel' || workspace.panel !== 'general'));
  const tab = tabs.find((t) => t.value === params.get('tab')) ?? tabs[0]!;
  const View = tab.view;
  return (
    <>
      <PageHeader title="Settings" description={limited ? 'Your own account.' : 'Your own account and the rules of this workspace.'} />
      <div className="mb-6">
        <Tabs label="Settings" value={tab.value} onChange={(v) => setParams({ tab: v })} tabs={tabs.map(({ value, label }) => ({ value, label }))} />
      </div>
      <View />
    </>
  );
}
