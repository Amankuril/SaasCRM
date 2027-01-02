import { useSearchParams } from 'react-router';
import { PageHeader, Tabs } from '../../../components/ui';
import { t as tr } from '../../../lib/i18n';
import { CalendarTab } from './CalendarTab';
import { NoticesTab } from './NoticesTab';
import { TimetableTab } from './TimetableTab';

const TABS = ['calendar', 'timetable', 'notices'] as const;
type Tab = (typeof TABS)[number];

/** Everything with a date: events, holidays and exams, the classes of each day, and notices. */
export function EventsPage() {
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((t) => t === params.get('tab')) ?? 'calendar';
  return (
    <>
      <PageHeader title={tr('Events & Timetable')} />
      <div className="mb-4">
        <Tabs label={tr('Events & Timetable')} value={tab} onChange={(t: Tab) => setParams(t === 'calendar' ? {} : { tab: t }, { replace: true })} tabs={[{ value: 'calendar', label: tr('Calendar') }, { value: 'timetable', label: tr('Timetable') }, { value: 'notices', label: tr('Notices') }]} />
      </div>
      {tab === 'calendar' ? <CalendarTab /> : tab === 'timetable' ? <TimetableTab /> : <NoticesTab />}
    </>
  );
}
