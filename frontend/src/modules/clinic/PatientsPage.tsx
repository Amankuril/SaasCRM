import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, Search, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { initials } from '../../components/crm';
import { SkeletonRows } from '../../components/feedback';
import { Badge, Button, Card, EmptyState, Input, LoadError, PageHeader, cn } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { dayLabel } from '../fees/shared';
import { PatientForm } from './dialogs';
import { DoctorNotLinked, aboutPatient, useClinic, type Patient } from './shared';

export function PatientsPage() {
  const { base, key, home, manage, front } = useClinic();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const params = new URLSearchParams({ q, page: String(page), archived: String(archived) }).toString();
  const list = useQuery({ queryKey: key('patients', params), queryFn: () => api.get<{ patients: Patient[]; total: number; pages: number; linked: boolean }>(`${base}/patients?${params}`), placeholderData: keepPreviousData });
  return (
    <>
      <PageHeader
        title={tr('Patients')}
        actions={
          manage && (
            <Button onClick={() => setAdding(true)}>
              <Plus className="size-4" />{' '}{tr('New patient')}
            </Button>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" aria-hidden />
          <Input type="search" className="w-full pl-9" aria-label={tr('Search patients')} placeholder={tr('Name, phone or patient number')} value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
        </div>
        {front && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={archived} onChange={(e) => (setArchived(e.target.checked), setPage(1))} />{' '}{tr('Archived')}
          </label>
        )}
      </div>
      {list.data && !list.data.linked ? (
        <DoctorNotLinked />
      ) : (
        <Card className={cn('overflow-hidden transition-opacity', list.isPlaceholderData && 'opacity-60')}>
          {list.isPending ? (
            <SkeletonRows />
          ) : list.error ? (
            <LoadError error={list.error} what={tr('patients')} onRetry={() => void list.refetch()} />
          ) : !list.data.patients.length ? (
            <EmptyState icon={<UsersRound className="size-5" />} title={q ? tr('No patient matches') : archived ? tr('No archived patients') : tr('No patients yet')}>
              {!q && !archived && (manage ? tr('Add the first one, or make a patient from a lead.') : tr('Patients show up here once they have a visit.'))}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {list.data.patients.map((p) => (
                <li key={p.id}>
                  <Link to={`${home}/practice/patients/${p.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-700" aria-hidden>
                      {initials(p.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                      <span className="block truncate text-xs text-slate-500">{[tr('No. {number}', { number: p.number }), formatPhone(p.phone), aboutPatient(p)].filter(Boolean).join(' · ')}</span>
                    </span>
                    {front && !p.consent?.given && <Badge tone="amber">{tr('No consent')}</Badge>}
                    {p.lastVisit && <span className="hidden shrink-0 text-xs text-slate-500 sm:block">{tr('Last visit {date}', { date: dayLabel(p.lastVisit) })}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {(list.data?.pages ?? 1) > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm text-slate-600">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {tr('Back')}
          </Button>
          {tr('Page {page} of {pages}', { page, pages: list.data!.pages })}
          <Button variant="secondary" disabled={page >= list.data!.pages} onClick={() => setPage(page + 1)}>
            {tr('Next')}
          </Button>
        </div>
      )}
      {adding && <PatientForm onClose={() => setAdding(false)} onSaved={(p) => navigate(`${home}/practice/patients/${p.id}`)} />}
    </>
  );
}
