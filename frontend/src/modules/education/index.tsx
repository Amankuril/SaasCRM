import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { Card, EmptyState, Spinner } from '../../components/ui';
import type { Permission, ServiceKey } from '../../lib/api';
import { loadPage } from '../../lib/lazyPage';
import { useWorkspace } from '../../layouts/workspaceContext';
import { t as tr } from '../../lib/i18n';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { REPORTS } from '../../layouts/nav';

import { EducationToday as Today } from './Today';

const Dashboard = lazy(() => loadPage(() => import('./dashboard/DashboardPage')).then((m) => ({ default: m.InstituteDashboard })));
/** The first page: the dashboard of the institute layout, or the day at a glance of the earlier one. */
export function EducationToday() {
  const { workspace, membership } = useWorkspace();
  const tool = membership.role === 'librarian' ? 'library' : membership.role === 'transport_manager' ? 'transport' : null;
  // These two work in one tool only, so that is where they start.
  if (tool) return workspace.institute?.services[tool] ? <Navigate to={`/w/${workspace.id}/education/${tool}`} replace /> : <ServiceOff />;
  return workspace.institute?.newUi ? <Dashboard /> : <Today />;
}
const ServiceOff = () => (
  <Card>
    <EmptyState title={tr('This service is switched off')}>{tr('The owner can switch it on in Settings > Institute.')}</EmptyState>
  </Card>
);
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
const SyllabusPage = lazy(() => loadPage(() => import('./academic/SyllabusPage')).then((m) => ({ default: m.SyllabusPage })));
const ClassesPage = lazy(() => loadPage(() => import('./academic/ClassesPage')).then((m) => ({ default: m.ClassesPage })));
const ExamsPage = lazy(() => loadPage(() => import('./exams/ExamsPage')).then((m) => ({ default: m.ExamsPage })));
const ExamPage = lazy(() => loadPage(() => import('./exams/ExamPage')).then((m) => ({ default: m.ExamPage })));
const QuizzesPage = lazy(() => loadPage(() => import('./quiz/QuizzesPage')).then((m) => ({ default: m.QuizzesPage })));
const QuizPage = lazy(() => loadPage(() => import('./quiz/QuizPage')).then((m) => ({ default: m.QuizPage })));
const QuestionsPage = lazy(() => loadPage(() => import('./quiz/QuestionsPage')).then((m) => ({ default: m.QuestionsPage })));
const SetupPage = lazy(() => loadPage(() => import('./SetupPage')).then((m) => ({ default: m.SetupPage })));
const EventsPage = lazy(() => loadPage(() => import('./events/EventsPage')).then((m) => ({ default: m.EventsPage })));
const CounsellingPage = lazy(() => loadPage(() => import('./CounsellingPage')).then((m) => ({ default: m.CounsellingPage })));
const ReportsPage = lazy(() => loadPage(() => import('./reports/ReportsPage')).then((m) => ({ default: m.InstituteReports })));

const StaffPage = lazy(() => loadPage(() => import('../staff/StaffPage')).then((m) => ({ default: m.StaffPage })));
const StaffMember = lazy(() => loadPage(() => import('../staff/StaffMember')).then((m) => ({ default: m.StaffMember })));
const MyPage = lazy(() => loadPage(() => import('../staff/MyPage')).then((m) => ({ default: m.MyPage })));

const ReceptionPage = lazy(() => loadPage(() => import('./services/ReceptionPage')).then((m) => ({ default: m.ReceptionPage })));
const TransportPage = lazy(() => loadPage(() => import('./services/TransportPage')).then((m) => ({ default: m.TransportPage })));
const LibraryPage = lazy(() => loadPage(() => import('./services/LibraryPage')).then((m) => ({ default: m.LibraryPage })));
const HostelPage = lazy(() => loadPage(() => import('./services/HostelPage')).then((m) => ({ default: m.HostelPage })));
const InsightsPage = lazy(() => loadPage(() => import('./InsightsPage')).then((m) => ({ default: m.InsightsPage })));
const BranchesPage = lazy(() => loadPage(() => import('./BranchesPage')).then((m) => ({ default: m.BranchesPage })));
const CertificatesPage = lazy(() => loadPage(() => import('./CertificatesPage')).then((m) => ({ default: m.CertificatesPage })));

const PAGES: { path: string; needs: Permission | Permission[]; Page: React.ComponentType; service?: ServiceKey }[] = [
  { path: 'reception', needs: 'visitors:manage', Page: ReceptionPage, service: 'reception' },
  { path: 'transport', needs: 'transport:manage', Page: TransportPage, service: 'transport' },
  { path: 'library', needs: 'library:manage', Page: LibraryPage, service: 'library' },
  { path: 'hostel', needs: 'hostel:manage', Page: HostelPage, service: 'hostel' },
  { path: 'insights', needs: 'insights:view', Page: InsightsPage },
  { path: 'branches', needs: 'batches:manage', Page: BranchesPage },
  { path: 'certificates', needs: 'certificates:manage', Page: CertificatesPage },
  { path: 'setup', needs: 'batches:manage', Page: SetupPage },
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
  { path: 'syllabus', needs: 'attendance:mark', Page: SyllabusPage },
  { path: 'classes', needs: 'attendance:mark', Page: ClassesPage },
  { path: 'exams', needs: 'attendance:mark', Page: ExamsPage },
  { path: 'exams/:examId', needs: 'attendance:mark', Page: ExamPage },
  { path: 'quizzes', needs: 'attendance:mark', Page: QuizzesPage },
  { path: 'quizzes/:quizId', needs: 'attendance:mark', Page: QuizPage },
  { path: 'questions', needs: 'attendance:mark', Page: QuestionsPage },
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
        {PAGES.map(({ path, needs, Page, service }) => (
          <Route key={path} path={path} element={[needs].flat().some(can) ? service && !workspace.institute?.services[service] ? <ServiceOff /> : <Page /> : <NotFoundPage message={tr('Your role does not include this page.')} />} />
        ))}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
