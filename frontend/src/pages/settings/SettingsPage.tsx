import { useSearchParams } from 'react-router';
import { PageHeader, Tabs } from '../../components/ui';
import { AppearanceTab } from './AppearanceTab';
import { BusinessTab } from './BusinessTab';
import { DataTab } from './DataTab';
import { MessagesTab } from './MessagesTab';
import { NotificationsTab } from './NotificationsTab';
import { ProfileTab } from './ProfileTab';

const TABS = [
  { value: 'profile', label: 'Profile & security', view: ProfileTab },
  { value: 'appearance', label: 'Appearance', view: AppearanceTab },
  { value: 'notifications', label: 'Notifications', view: NotificationsTab },
  { value: 'business', label: 'Business', view: BusinessTab },
  { value: 'messages', label: 'Hours & messages', view: MessagesTab },
  { value: 'data', label: 'Data & tools', view: DataTab },
] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.value === params.get('tab')) ?? TABS[0];
  const View = tab.view;
  return (
    <>
      <PageHeader title="Settings" description="Your own account and the rules of this workspace." />
      <div className="mb-6">
        <Tabs label="Settings" value={tab.value} onChange={(v) => setParams({ tab: v })} tabs={TABS.map(({ value, label }) => ({ value, label }))} />
      </div>
      <View />
    </>
  );
}
