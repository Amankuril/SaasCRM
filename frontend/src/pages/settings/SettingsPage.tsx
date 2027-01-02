import { useSearchParams } from 'react-router';
import { PageHeader, Tabs } from '../../components/ui';
import { AppearanceTab } from './AppearanceTab';
import { BusinessTab } from './BusinessTab';
import { DataTab } from './DataTab';
import { InstituteTab } from './InstituteTab';
import { PaymentsTab } from './PaymentsTab';
import { MessagesTab } from './MessagesTab';
import { NotificationsTab } from './NotificationsTab';
import { PanelMessagesTab } from './PanelMessagesTab';
import { PrivacyTab } from './PrivacyTab';
import { ProfileTab } from './ProfileTab';
import { isLimitedRole } from '../../config/panels';
import { t as tr } from '../../lib/i18n';
import { useWorkspace } from '../../layouts/workspaceContext';

const TABS = [
  { value: 'profile', label: 'Profile & security', view: ProfileTab },
  { value: 'appearance', label: 'Appearance', view: AppearanceTab },
  { value: 'notifications', label: 'Notifications', view: NotificationsTab },
  { value: 'business', label: 'Business', view: BusinessTab },
  { value: 'institute', label: 'Institute', view: InstituteTab },
  { value: 'payments', label: 'Payments', view: PaymentsTab },
  { value: 'messages', label: 'Hours & messages', view: MessagesTab },
  { value: 'panel', label: 'Automatic messages', view: PanelMessagesTab },
  { value: 'privacy', label: 'Privacy', view: PrivacyTab },
  { value: 'data', label: 'Data & tools', view: DataTab },
] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const { workspace, membership, can } = useWorkspace();
  // Teachers, doctors and accountants have only their own account here.
  const limited = isLimitedRole(membership.role);
  const tabs = TABS.filter((t) => (limited ? t.value === 'profile' || t.value === 'appearance' : (t.value !== 'panel' || workspace.panel !== 'general') && (t.value !== 'privacy' || can('contacts:manage')) && (t.value !== 'institute' || (workspace.panel === 'education' && can('students:view'))) && (t.value !== 'payments' || (workspace.panel === 'education' && can('workspace:update')))));
  const tab = tabs.find((t) => t.value === params.get('tab')) ?? tabs[0]!;
  const View = tab.view;
  return (
    <>
      <PageHeader title="Settings" description={limited ? tr('Your own account.') : tr('Your own account and the rules of this workspace.')} />
      <div className="mb-6">
        <Tabs label="Settings" value={tab.value} onChange={(v) => setParams({ tab: v })} tabs={tabs.map(({ value, label }) => ({ value, label: tr(label) }))} />
      </div>
      <View />
    </>
  );
}
