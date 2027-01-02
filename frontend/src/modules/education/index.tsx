import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { Spinner } from '../../components/ui';
import type { Permission } from '../../lib/api';
import { loadPage } from '../../lib/lazyPage';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { REPORTS } from '../../layouts/nav';

import { EducationToday as Today } from './Today';

const Dashboard = lazy(() => loadPage(() => import('./dashboard/DashboardPage')).then((m) => ({ default: m.InstituteDashboard })));
/** The first page: the dashboard of the institute layout, or the day at a glance of the earlier one. */
export function EducationToday() {
  const { workspace } = useWorkspace();
  return workspace.institute?.newUi ? <Dashboard /> : <Today />;
}
const ParentsPage = lazy(() => loadPage(() => import('./ParentsPage')).then((m) => ({ default: m.ParentsPage })));
const ImportsPage = lazy(() => loadPage(() => import('./ImportsPage')).then((m) => ({ default: m.ImportsPage })));

const AdmissionsPage = lazy(() => loadPage(() => import('./AdmissionsPage')).then((m) => ({ default: m.AdmissionsPage })));
const StudentsPage = lazy(() => loadPage(() => import('./StudentsPage')).then((m) => ({ default: m.StudentsPage })));
const StudentPage = lazy(() => loadPage(() => import('./StudentPage')).then((m) => ({ default: m.StudentPage })));
const BatchesPage = lazy(() => loadPage(() => import('./BatchesPage')).then((m) => ({ default: m.BatchesPage })));
const AttendancePage = lazy(() => loadPage(() => import('./AttendancePage')).then((m) => ({ default: m.AttendancePage })));
const TestsPage = lazy(() => loadPage(() => import('./TestsPage')).then((m) => ({ default: m.TestsPage })));
const MaterialsPage = lazy(() => loadPage(() => import('./academic/MaterialsPage')).then((m) => ({ default: m.MaterialsPage })));
const HomeworkPage = lazy(() => loadPage(() => import('./academic/HomeworkPage')).then((m) => ({ default: m.HomeworkPage })));
const SubjectsPage = lazy(() => loadPage(() => import('./academic/SubjectsPage')).then((m) => ({ default: m.SubjectsPage })));
const ExamsPage = lazy(() => loadPage(() => import('./exams/ExamsPage')).then((m) => ({ default: m.ExamsPage })));
const ExamPage = lazy(() => loadPage(() => import('./exams/ExamPage')).then((m) => ({ default: m.ExamPage })));
const EventsPage = lazy(() => loadPage(() => import('./events/EventsPage')).then((m) => ({ default: m.EventsPage })));
const CounsellingPage = lazy(() => loadPage(() => import('./CounsellingPage')).then((m) => ({ default: m.CounsellingPage })));
const ReportsPage = lazy(() => loadPage(() => import('./reports/ReportsPage')).then((m) => ({ default: m.InstituteReports })));

const StaffPage = lazy(() => loadPage(() => import('../staff/StaffPage')).then((m) => ({ default: m.StaffPage })));
const StaffMember = lazy(() => loadPage(() => import('../staff/StaffMember')).then((m) => ({ default: m.StaffMember })));
const MyPage = lazy(() => loadPage(() => import('../staff/MyPage')).then((m) => ({ default: m.MyPage })));

const PAGES: { path: string; needs: Permission | Permission[]; Page: React.ComponentType }[] = [
  { path: 'parents', needs: 'students:manage', Page: ParentsPage },
  { path: 'imports', needs: ['students:import', 'fees:manage', 'attendance:mark', 'members:manage'], Page: ImportsPage },
  { path: 'admissions', needs: 'students:manage', Page: AdmissionsPage },
  { path: 'students', needs: 'students:view', Page: StudentsPage },
  { path: 'students/:studentId', needs: 'students:view', Page: StudentPage },
  { path: 'batches', needs: 'students:view', Page: BatchesPage },
  { path: 'attendance', needs: 'attendance:mark', Page: AttendancePage },
  { path: 'tests', needs: 'attendance:mark', Page: TestsPage },
  { path: 'materials', needs: 'attendance:mark', Page: MaterialsPage },
  { path: 'homework', needs: 'attendance:mark', Page: HomeworkPage },
  { path: 'subjects', needs: 'students:view', Page: SubjectsPage },
  { path: 'exams', needs: 'attendance:mark', Page: ExamsPage },
  { path: 'exams/:examId', needs: 'attendance:mark', Page: ExamPage },
  { path: 'events', needs: 'students:view', Page: EventsPage },
  { path: 'counselling', needs: 'students:manage', Page: CounsellingPage },
  { path: 'reports', needs: REPORTS, Page: ReportsPage },
  { path: 'staff', needs: 'staff:view', Page: StaffPage },
  { path: 'staff/:staffId', needs: 'staff:view', Page: StaffMember },
  { path: 'me', needs: 'workspace:read', Page: MyPage },
];

export function EducationPages() {
  const { can, workspace } = useWorkspace();
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route index element={<Navigate to={`/w/${workspace.id}`} replace />} />
        {PAGES.map(({ path, needs, Page }) => (
          <Route key={path} path={path} element={[needs].flat().some(can) ? <Page /> : <NotFoundPage message={tr('Your role does not include this page.')} />} />
        ))}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
