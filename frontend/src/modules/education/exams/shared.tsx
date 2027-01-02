import { ClipboardList, FileQuestion, MonitorCheck, Trophy } from 'lucide-react';
import { Badge } from '../../../components/ui';
import { t as tr } from '../../../lib/i18n';
import { AreaNav, type Named } from '../academic/parts';

export type ExamStatus = 'draft' | 'scheduled' | 'published';
export const EXAM_TYPES = { unit_test: 'Unit test', monthly: 'Monthly test', mid_term: 'Mid-term', final: 'Final exam', mock: 'Mock test', practical: 'Practical', other: 'Other' } as const;
export type ExamType = keyof typeof EXAM_TYPES;

export interface ExamRow {
  id: string;
  name: string;
  type: ExamType;
  status: ExamStatus;
  batches: Named[];
  papers: number;
  marked: number;
  from: string | null;
  to: string | null;
  publishedAt: string | null;
}
export interface Paper {
  id: string;
  batch: Named;
  subject: Named;
  day: string;
  start: string | null;
  end: string | null;
  room: string;
  maxMarks: number;
  passMarks: number | null;
  students: number;
  entered: number;
  absent: number;
}
export interface Exam {
  id: string;
  name: string;
  type: ExamType;
  status: ExamStatus;
  termId: string | null;
  instructions: string;
  publishedAt: string | null;
  publishedBy: string | null;
  by: string;
  batches: Named[];
  from: string | null;
  to: string | null;
  papers: Paper[];
  held: number;
}

export const ExamsNav = () => (
  <AreaNav
    label={tr('Exams & Results')}
    items={[
      { to: 'education/exams', label: tr('Exams'), icon: Trophy, needs: 'attendance:mark' },
      { to: 'education/tests', label: tr('Class tests'), icon: ClipboardList, needs: 'attendance:mark' },
      { to: 'education/quizzes', label: tr('Online and OMR tests'), icon: MonitorCheck, needs: 'attendance:mark' },
      { to: 'education/questions', label: tr('Question bank'), icon: FileQuestion, needs: 'attendance:mark' },
    ]}
  />
);

const STATUS = { draft: ['Draft', 'amber'], scheduled: ['Timetable out', 'blue'], published: ['Result out', 'green'] } as const;
export const ExamBadge = ({ status }: { status: ExamStatus }) => <Badge tone={STATUS[status][1]}>{tr(STATUS[status][0])}</Badge>;
