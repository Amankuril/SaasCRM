import { useMutation } from '@tanstack/react-query';
import { ArrowUpRight, Download, GraduationCap, Plus, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { initials } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { ConsentNotice } from '../../components/privacy';
import { Button, Card, EmptyState, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { feeMoney } from '../fees/shared';
import { AdmitDialog } from './AdmitDialog';
import { PromoteDialog } from './StudentDialogs';
import { Pager, SearchBox, StudentBadge, useBatches, useCourses, useEdu, useEducation, type StudentStatus } from './shared';

interface Row {
  id: string;
  number: number;
  name: string;
  status: StudentStatus;
  guardianName: string;
  rollNo?: string;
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
type Status = StudentStatus | 'all' | 'new' | 'archived';
const MORE: { value: Status; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'new', label: 'New (30 days)' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'completed', label: 'Completed' },
  { value: 'left', label: 'Left' },
  { value: 'transferred', label: 'Transferred' },
  { value: 'dropout', label: 'Dropped out' },
  { value: 'all', label: 'All' },
  { value: 'archived', label: 'Archived' },
];

export function StudentsPage() {
  const { base, home, currency, teacher, manage, modern, branchId, importer, exporter, batches: promoter } = useEducation();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const tabs: readonly { value: Status; label: string }[] = modern ? MORE : TABS;
  const [status, setStatus] = useState<Status>(tabs.find((x) => x.value === params.get('status'))?.value ?? 'active');
  const [sort, setSort] = useState('name');
  const [promoting, setPromoting] = useState(false);
  const [filter, setFilter] = useState({ q: '', courseId: '', batchId: params.get('batch') ?? '' });
  const [page, setPage] = useState(1);
  const adding = params.get('new') === '1';
  const setAdding = (on: boolean) => setParams((p) => (on ? p.set('new', '1') : p.delete('new'), p), { replace: !on });
  const courses = useCourses().data?.courses ?? [];
  const batches = useBatches().data?.batches ?? [];
  const search = new URLSearchParams({ status, page: String(page) });
  for (const [k, v] of Object.entries({ ...filter, branchId, sort: modern ? sort : '' })) if (v) search.set(k, v);
  const download = useMutation({ mutationFn: () => api.download(`${base}/students/export?${search}`, 'students.xlsx'), onError: toast.error });
  const q = useEdu<{ students: Row[]; total: number; pages: number }>(`/students?${search}`);
  const change = (c: Partial<typeof filter>) => (setFilter({ ...filter, ...c }), setPage(1));
  const filtered = Object.values(filter).some(Boolean) || status !== 'active' || !!branchId;

  return (
    <>
      <PageHeader
        title={tr('Students')}
        actions={
          <>
            {modern && promoter && (
              <Button variant="secondary" onClick={() => setPromoting(true)}>
                <ArrowUpRight className="size-4" /> {tr('Promote')}
              </Button>
            )}
            {modern && exporter && (
              <Button variant="secondary" loading={download.isPending} onClick={() => download.mutate()}>
                <Download className="size-4" /> {tr('Export')}
              </Button>
            )}
            {modern && importer && (
              <LinkButton to={`${home}/education/imports?kind=students`}>
                <Upload className="size-4" /> {tr('Bulk upload')}
              </LinkButton>
            )}
            {manage && (
              <Button onClick={() => setAdding(true)}>
                <Plus className="size-4" />{' '}{tr('Add student')}
              </Button>
            )}
          </>
        }
      />
      {manage && <ConsentNotice />}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {!teacher && (
          <div className="max-w-full min-w-0">
            <Tabs label={tr('Student status')} tabs={tabs.map((x) => ({ value: x.value, label: tr(x.label) }))} value={status} onChange={(v) => (setStatus(v), setPage(1))} />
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
        {modern && (
          <Select className="w-auto" aria-label={tr('Order')} value={sort} onChange={(e) => (setSort(e.target.value), setPage(1))}>
            <option value="name">{tr('By name')}</option>
            <option value="number">{tr('By number')}</option>
            <option value="newest">{tr('Newest first')}</option>
          </Select>
        )}
        {modern && q.data && <span className="ml-auto text-sm text-slate-500">{tr('{n} students', { n: q.data.total.toLocaleString('en-IN') })}</span>}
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
                    {modern && (
                      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600" aria-hidden>
                        {initials(s.name)}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 basis-48">
                      <span className="block truncate text-sm font-medium text-ink">
                        {s.name} <span className="font-normal text-slate-500">#{s.number}</span>
                      </span>
                      <span className="block truncate text-xs text-slate-500">{[s.rollNo && tr('Roll no. {n}', { n: s.rollNo }), s.guardianName, s.phone && formatPhone(s.phone)].filter(Boolean).join(' · ')}</span>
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
      {adding && manage && <AdmitDialog target={{ kind: 'new' }} onClose={() => setAdding(false)} />}
      {promoting && <PromoteDialog from={filter.batchId} onClose={() => setPromoting(false)} />}
    </>
  );
}
