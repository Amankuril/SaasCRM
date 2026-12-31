import { GraduationCap, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ConsentNotice } from '../../components/privacy';
import { Button, Card, EmptyState, LoadError, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { feeMoney } from '../fees/shared';
import { AdmitDialog } from './AdmitDialog';
import { Pager, SearchBox, StudentBadge, useBatches, useCourses, useEdu, useEducation, type StudentStatus } from './shared';

interface Row {
  id: string;
  number: number;
  name: string;
  status: StudentStatus;
  guardianName: string;
  phone: string | null;
  courses: { course: string; batch: string | null }[];
  due: number | null;
}
const TABS = [
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'left', label: 'Left' },
  { value: 'all', label: 'All' },
] as const;

export function StudentsPage() {
  const { home, currency, teacher, manage } = useEducation();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<(typeof TABS)[number]['value']>('active');
  const [filter, setFilter] = useState({ q: '', courseId: '', batchId: params.get('batch') ?? '' });
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const courses = useCourses().data?.courses ?? [];
  const batches = useBatches().data?.batches ?? [];
  const search = new URLSearchParams({ status, page: String(page) });
  for (const [k, v] of Object.entries(filter)) if (v) search.set(k, v);
  const q = useEdu<{ students: Row[]; total: number; pages: number }>(`/students?${search}`);
  const change = (c: Partial<typeof filter>) => (setFilter({ ...filter, ...c }), setPage(1));
  const filtered = Object.values(filter).some(Boolean) || status !== 'active';

  return (
    <>
      <PageHeader
        title={tr('Students')}
        actions={
          manage && (
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" />{' '}{tr('Add student')}
            </Button>
          )
        }
      />
      {manage && <ConsentNotice />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {!teacher && (
          <div className="max-w-full min-w-0">
            <Tabs label={tr('Student status')} tabs={TABS.map((x) => ({ value: x.value, label: tr(x.label) }))} value={status} onChange={(v) => (setStatus(v), setPage(1))} />
          </div>
        )}
        <SearchBox placeholder={teacher ? tr('Search name') : tr('Search name or number')} onSearch={(text) => change({ q: text })} />
        <Select className="w-auto" aria-label={tr('Course')} value={filter.courseId} onChange={(e) => change({ courseId: e.target.value, batchId: '' })}>
          <option value="">{tr('All courses')}</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select className="w-auto" aria-label={tr('Batch')} value={filter.batchId} onChange={(e) => change({ batchId: e.target.value })}>
          <option value="">{tr('All batches')}</option>
          {batches
            .filter((b) => !filter.courseId || b.course.id === filter.courseId)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </Select>
      </div>
      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the students')} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {!q.data.students.length ? (
            <EmptyState icon={<GraduationCap className="size-5" />} title={filtered ? tr('No students match') : tr('No students yet')}>
              {filtered ? tr('Try another filter.') : teacher ? tr('Students of your batches appear here.') : tr('Admit an enquiry, or add the students you already have.')}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {q.data.students.map((s) => (
                <li key={s.id}>
                  <Link to={`${home}/education/students/${s.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-slate-50">
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">
                        {s.name} <span className="font-normal text-slate-500">#{s.number}</span>
                      </span>
                      <span className="block truncate text-xs text-slate-500">{[s.guardianName, s.phone && formatPhone(s.phone)].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="min-w-0 basis-40 truncate text-xs text-slate-600">{s.courses.map((c) => `${c.course}${c.batch ? `, ${c.batch}` : ''}`).join('; ') || tr('No running course')}</span>
                    {!!s.due && <span className="text-xs font-medium text-amber-700">{tr('{amount} to pay', { amount: feeMoney(s.due, currency) })}</span>}
                    {s.status !== 'active' && <StudentBadge status={s.status} />}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <Pager page={page} pages={q.data?.pages ?? 1} onPage={setPage} />
      {adding && <AdmitDialog target={{ kind: 'new' }} onClose={() => setAdding(false)} />}
    </>
  );
}
