import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { useWorkspace } from '../../layouts/workspaceContext';
import type { Permission } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { NotFoundPage } from '../../pages/NotFoundPage';
import { LeadsPage } from './LeadsPage';
import { PackagesPage } from './PackagesPage';
import { PatientPage } from './PatientPage';
import { PatientsPage } from './PatientsPage';
import { QueuePage } from './QueuePage';
import { RecallPage } from './RecallPage';
import { ReportsPage } from './ReportsPage';
import { TodayPage } from './TodayPage';

export const ClinicToday = TodayPage;

function Needs({ any, children }: { any: Permission[]; children: ReactNode }) {
  const { can } = useWorkspace();
  return any.some(can) ? children : <NotFoundPage message={tr("You don't have access to this page.")} />;
}

/** Everything under /practice. This whole file is loaded only in a clinic workspace. */
export function ClinicPages() {
  const front = (page: ReactNode) => <Needs any={['patients:manage']}>{page}</Needs>;
  return (
    <Routes>
      <Route index element={<Navigate to="queue" replace />} />
      <Route path="leads" element={front(<LeadsPage />)} />
      <Route path="queue" element={<Needs any={['patients:manage', 'clinical:view']}><QueuePage /></Needs>} />
      <Route path="patients" element={<Needs any={['patients:view']}><PatientsPage /></Needs>} />
      <Route path="patients/:id" element={<Needs any={['patients:view']}><PatientPage /></Needs>} />
      <Route path="packages" element={front(<PackagesPage />)} />
      <Route path="recall" element={front(<RecallPage />)} />
      <Route path="reports" element={<ReportsPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
