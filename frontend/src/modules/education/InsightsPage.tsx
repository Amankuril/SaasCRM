import { useMutation } from '@tanstack/react-query';
import { ChevronDown, ShieldCheck, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, Card, EmptyState, LoadError, PageHeader, Select, Spinner, Tabs, cn, errorMessage } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { feeMoney } from '../fees/shared';
import { Pager, SearchBox, useBatches, useEdu, useEducation } from './shared';

type Level = 'high' | 'watch' | 'fine' | 'unknown';
interface Reason {
  key: 'attendance' | 'attendance_fall' | 'marks' | 'marks_fall' | 'homework';
  value: number;
  before?: number;
  of?: number;
}
interface Insight {
  id: string;
  name: string;
  number: number;
  batches: string[];
  level: Level;
  reasons: Reason[];
  attendance: number | null;
  marks: number | null;
  overdue: number | null;
}
const LEVEL = { high: ['Needs help now', 'red'], watch: ['Worth a look', 'amber'], fine: ['Doing fine', 'green'], unknown: ['Too little data', 'gray'] } as const;
const reasonText = (r: Reason): string => {
  const v = { value: r.value, before: r.before ?? 0, of: r.of ?? 0 };
  return {
    attendance: tr('{value}% attendance in 30 days', v),
    attendance_fall: tr('Attendance fell from {before}% to {value}%', v),
    marks: tr('{value}% on average in the last {of} tests', v),
    marks_fall: tr('Marks fell from {before}% to {value}%', v),
    homework: tr('{value} of {of} homeworks not handed in', v),
  }[r.key];
};
type Filter = 'risk' | Level;

/** Students who may need help, by fixed rules from the records. The AI only words what could be done. */
export function InsightsPage() {
  const { branchId } = useEducation();
  const batches = useBatches().data?.batches ?? [];
  const [level, setLevel] = useState<Filter>('risk');
  const [batchId, setBatch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = new URLSearchParams({ level, page: String(page), ...(q ? { q } : {}), ...(batchId ? { batchId } : {}), ...(branchId ? { branchId } : {}) });
  const list = useEdu<{ levels: Record<Level, number>; students: Insight[]; total: number; pages: number }>(`/insights?${search}`);
  const n = list.data?.levels;
  return (
    <>
      <PageHeader title={tr('Student insights')} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs
          label={tr('Level')}
          value={level}
          onChange={(v) => (setLevel(v), setPage(1))}
          tabs={[{ value: 'risk' as Filter, label: tr('Need attention'), count: n && n.high + n.watch }, ...(Object.keys(LEVEL) as Level[]).map((k) => ({ value: k as Filter, label: tr(LEVEL[k][0]), count: n?.[k] }))]}
        />
        <Select className="w-auto max-w-full" aria-label={tr('Batch')} value={batchId} onChange={(e) => (setBatch(e.target.value), setPage(1))}>
          <option value="">{tr('All batches')}</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
        <SearchBox placeholder={tr('Name or admission number')} onSearch={(t) => (setQ(t), setPage(1))} />
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <LoadError error={list.error} what={tr('the insights')} onRetry={() => void list.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          {list.data.students.length ? (
            <ul className="divide-y divide-slate-100">
              {list.data.students.map((s) => (
                <Row key={s.id} s={s} />
              ))}
            </ul>
          ) : (
            <EmptyState icon={<ShieldCheck className="size-5" />} title={q ? tr('No student matches') : level === 'risk' || level === 'high' || level === 'watch' ? tr('Nobody needs attention now') : tr('No students here')} />
          )}
        </Card>
      )}
      <Pager page={page} pages={list.data?.pages ?? 1} onPage={setPage} />
      <details className="group mt-4 text-sm text-slate-600">
        <summary className="inline-flex cursor-pointer items-center gap-1 font-medium text-slate-700">
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" /> {tr('How is this worked out?')}
        </summary>
        <p className="mt-2 max-w-3xl">{tr('Attendance under 75% in the last 30 days, test marks under 50%, a fall of 15 points or more, and half of the homework missing each count. Students with fewer than 5 marked classes and hardly any tests are not judged. Late fees are shown, but never counted.')}</p>
      </details>
    </>
  );
}

function Row({ s }: { s: Insight }) {
  const { base, home, currency } = useEducation();
  const advice = useMutation({ mutationFn: () => api.post<{ summary: string; steps: string[] }>(`${base}/insights/${s.id}/advice`) });
  const [label, tone] = LEVEL[s.level];
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="min-w-0 flex-1 basis-52">
          <Link to={`${home}/education/students/${s.id}`} className="block truncate text-sm font-medium text-ink hover:underline">
            {s.name}
          </Link>
          <span className="block truncate text-xs text-slate-500">{[`#${s.number}`, ...s.batches].join(' · ')}</span>
        </span>
        <Badge tone={tone}>{tr(label)}</Badge>
        {s.reasons.length > 0 && (
          <Button variant="secondary" loading={advice.isPending} onClick={() => advice.mutate()}>
            <Sparkles className="size-4" /> {tr('Suggest steps')}
          </Button>
        )}
      </div>
      <p className={cn('mt-1 text-sm', s.reasons.length ? 'text-slate-700' : 'text-slate-500')}>
        {[...(s.reasons.length ? s.reasons.map(reasonText) : [s.attendance !== null && tr('{value}% attendance in 30 days', { value: s.attendance }), s.marks !== null && tr('{value}% in tests', { value: s.marks })]), s.overdue ? tr('{amount} late by more than 30 days', { amount: feeMoney(s.overdue, currency) }) : ''].filter(Boolean).join(' · ')}
      </p>
      {advice.error != null && (
        <div className="mt-2">
          <Alert>{errorMessage(advice.error)}</Alert>
        </div>
      )}
      {advice.data && (
        <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm" role="status">
          <p className="text-ink">{advice.data.summary}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
            {advice.data.steps.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">{tr('Written by AI from the numbers above, without the name. Please decide yourself.')}</p>
        </div>
      )}
    </li>
  );
}
