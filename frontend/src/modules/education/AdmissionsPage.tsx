import { useMutation } from '@tanstack/react-query';
import { CalendarClock, GraduationCap, Plus, Settings2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { STAGE_TONE } from '../../components/crm';
import { useToast } from '../../components/feedback';
import { Badge, Button, Card, EmptyState, LinkButton, LoadError, PageHeader, Select, Spinner, Tabs, cn, segment } from '../../components/ui';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { EditStagesDialog } from '../../pages/audience/shared';
import { AdmitDialog } from './AdmitDialog';
import { EnquiryDialog, LostDialog, NewEnquiryDialog } from './EnquiryDialog';
import { INTERESTS, INTEREST_TONE, Pager, SOURCES, SearchBox, useCourses, useEdu, useEducation, useStaff, whenLabel, type Enquiry, type Stage } from './shared';

type Column = Stage & { count: number; enquiries: Enquiry[] };

/** Ready-made lists. `stage` ones appear only when the pipeline has that stage. */
const LISTS: { key: string; label: string; stage?: string; interest?: string; list?: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'not_contacted', label: 'New', list: 'not_contacted' },
  { key: 'contacted', label: 'Contacted', stage: 'contacted' },
  { key: 'interested', label: 'Interested', stage: 'interested' },
  { key: 'not_interested', label: 'Not interested', interest: 'not_interested' },
  { key: 'follow_up', label: 'Follow-up pending', list: 'follow_up' },
  { key: 'demo_scheduled', label: 'Demo scheduled', list: 'demo_scheduled' },
  { key: 'demo_completed', label: 'Demo completed', list: 'demo_completed' },
  { key: 'applications', label: 'Applications', list: 'applications' },
  { key: 'admitted', label: 'Admission confirmed', stage: 'admitted' },
  { key: 'lost', label: 'Lost', stage: 'lost' },
  { key: 'duplicates', label: 'Duplicates', list: 'duplicates' },
  { key: 'archived', label: 'Archived', list: 'archived' },
];

export function AdmissionsPage() {
  const { base, home, manage, batches, refresh, modern, branchId, importer } = useEducation();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const ready = (modern && LISTS.find((l) => l.key === params.get('list'))) || LISTS[0]!;
  const [view, setView] = useState<'board' | 'list'>(ready.key === 'all' ? 'board' : 'list');
  const [filter, setFilter] = useState({ q: '', source: '', courseId: '', owner: params.get('owner') ?? '', stage: '', interest: '' });
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const put = (change: Record<string, string | null>, replace = false) =>
    setParams(
      (p) => {
        for (const [k, v] of Object.entries(change)) if (v) p.set(k, v);
          else p.delete(k);
        return p;
      },
      { replace },
    );
  // In the address, so a link from the dashboard, the search or Quick add works while this page is open.
  const adding = params.get('new') === '1';
  const setAdding = (on: boolean) => put({ new: on ? '1' : null });
  const openId = params.get('id');
  const setOpenId = (id: string | null) => put({ id });
  const [ask, setAsk] = useState<{ what: 'admit' | 'lost'; enquiry: Enquiry } | null>(null);
  const [stagesOpen, setStagesOpen] = useState(false);
  const [dragging, setDragging] = useState<Enquiry | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const courses = useCourses().data?.courses ?? [];
  const counsellors = useStaff().data?.counsellors ?? [];

  const search = new URLSearchParams({ view, ...(view === 'list' ? { page: String(page) } : {}) });
  const wanted = { ...filter, branchId, ...(ready.stage ? { stage: ready.stage } : {}), ...(ready.interest ? { interest: ready.interest } : {}), list: ready.list ?? '' };
  for (const [k, v] of Object.entries(wanted)) if (v && (k !== 'stage' || view === 'list')) search.set(k, v);
  const q = useEdu<{ stages: Stage[]; columns?: Column[]; enquiries?: Enquiry[]; total?: number; pages?: number }>(`/enquiries?${search}`);
  const change = (c: Partial<typeof filter>) => (setFilter({ ...filter, ...c }), setPage(1));
  const key = search.toString();
  useEffect(() => setPicked(new Set()), [key]);
  const bulk = useMutation({
    mutationFn: (body: { action: 'assign' | 'stage' | 'archive' | 'restore'; ownerId?: string | null; stage?: string }) => api.post<{ changed: number; skipped: number }>(`${base}/enquiries/bulk`, { ids: [...picked], ...body }),
    onSuccess: (r) => {
      refresh();
      setPicked(new Set());
      const text = tr('{n} leads changed.', { n: r.changed });
      if (r.skipped) toast.info(`${text} ${tr('{n} were left as they are, because they are closed or already so.', { n: r.skipped })}`);
      else toast.success(text);
    },
    onError: toast.error,
  });

  const move = useMutation({ meta: { done: tr('Saved') }, mutationFn: ({ e, to }: { e: Enquiry; to: string }) => api.patch(`${base}/enquiries/${e.id}`, { stage: to }), onError: toast.error, onSettled: refresh });
  /** Admitted needs a course and a batch, Lost a reason; the other stages just move. */
  const moveTo = (e: Enquiry, to: string) => {
    if (e.stage === to || e.status === 'admitted') return;
    if (to === 'admitted') setAsk({ what: 'admit', enquiry: e });
    else if (to === 'lost') setAsk({ what: 'lost', enquiry: e });
    else move.mutate({ e, to });
  };
  const closeDialogs = () => {
    put({ new: null, id: null }, true);
  };
  const stages = q.data?.stages ?? [];
  const filtered = Object.values(filter).some(Boolean) || ready.key !== 'all' || !!branchId;
  const none = q.data && !filtered && (q.data.columns ? q.data.columns.every((c) => !c.count) : !q.data.total);

  return (
    <>
      <PageHeader
        title={modern ? tr('CRM & Admissions') : tr('Admissions')}
        actions={
          <>
            {modern && importer && (
              <LinkButton to={`${home}/education/imports?kind=leads`}>
                <Upload className="size-4" /> {tr('Bulk upload')}
              </LinkButton>
            )}
            {batches && (
              <Button variant="secondary" onClick={() => setStagesOpen(true)}>
                <Settings2 className="size-4" />{' '}{tr('Stages')}
              </Button>
            )}
            {manage && (
              <Button onClick={() => setAdding(true)}>
                <Plus className="size-4" />{' '}{modern ? tr('Add lead') : tr('New enquiry')}
              </Button>
            )}
          </>
        }
      />
      {modern && (
        <div className="mb-3">
          <Tabs
            label={tr('Lists')}
            value={ready.key}
            onChange={(k) => (put({ list: k === 'all' ? null : k }), setView(k === 'all' ? view : 'list'), change({ stage: '', interest: '' }))}
            tabs={LISTS.filter((l) => !l.stage || stages.some((s) => s.key === l.stage)).map((l) => ({ value: l.key, label: tr(l.label) }))}
          />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-xl bg-slate-200/60 p-1 text-sm" role="tablist" aria-label={tr('View')}>
          {(['board', 'list'] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={cn('px-3 py-1', segment(view === v))}>
              {v === 'board' ? tr('Board') : tr('List')}
            </button>
          ))}
        </div>
        <SearchBox placeholder={tr('Search name or number')} onSearch={(text) => change({ q: text })} />
        <Select className="w-auto" aria-label={tr('Course')} value={filter.courseId} onChange={(e) => change({ courseId: e.target.value })}>
          <option value="">{tr('All courses')}</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select className="w-auto" aria-label={tr('Source')} value={filter.source} onChange={(e) => change({ source: e.target.value })}>
          <option value="">{tr('All sources')}</option>
          {Object.entries(SOURCES).map(([k, label]) => (
            <option key={k} value={k}>
              {tr(label)}
            </option>
          ))}
        </Select>
        <Select className="w-auto" aria-label={tr('Owner')} value={filter.owner} onChange={(e) => change({ owner: e.target.value })}>
          <option value="">{tr('All owners')}</option>
          <option value="me">{tr('Mine')}</option>
          <option value="none">{tr('No owner')}</option>
          {counsellors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        {modern && !ready.interest && (
          <Select className="w-auto" aria-label={tr('Interest')} value={filter.interest} onChange={(e) => change({ interest: e.target.value })}>
            <option value="">{tr('Any interest')}</option>
            {Object.entries(INTERESTS).map(([k, label]) => (
              <option key={k} value={k}>
                {tr(label)}
              </option>
            ))}
          </Select>
        )}
        {view === 'list' && !ready.stage && (
          <Select className="w-auto" aria-label={tr('Stage')} value={filter.stage} onChange={(e) => change({ stage: e.target.value })}>
            <option value="">{tr('All stages')}</option>
            {stages.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      {picked.size > 0 && view === 'list' && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand-600 bg-surface px-4 py-2.5 shadow-card" role="region" aria-label={tr('Chosen leads')}>
          <span className="mr-2 text-sm font-medium text-ink">{tr('{n} chosen', { n: picked.size })}</span>
          {ready.key === 'archived' ? (
            <Button variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'restore' })}>
              {tr('Take out of the archive')}
            </Button>
          ) : (
            <>
              <Select className="w-auto" aria-label={tr('Give to')} value="" disabled={bulk.isPending} onChange={(e) => e.target.value && bulk.mutate({ action: 'assign', ownerId: e.target.value === 'none' ? null : e.target.value })}>
                <option value="">{tr('Give to…')}</option>
                <option value="none">{tr('No owner')}</option>
                {counsellors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select className="w-auto" aria-label={tr('Move to')} value="" disabled={bulk.isPending} onChange={(e) => e.target.value && bulk.mutate({ action: 'stage', stage: e.target.value })}>
                <option value="">{tr('Move to…')}</option>
                {stages
                  .filter((s) => s.key !== 'admitted' && s.key !== 'lost')
                  .map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.name}
                    </option>
                  ))}
              </Select>
              <Button variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'archive' })}>
                {tr('Archive')}
              </Button>
            </>
          )}
          <Button variant="ghost" onClick={() => setPicked(new Set())}>
            {tr('Cancel')}
          </Button>
        </div>
      )}

      {q.isPending ? (
        <Spinner />
      ) : q.error ? (
        <LoadError error={q.error} what={tr('the enquiries')} onRetry={() => void q.refetch()} />
      ) : none ? (
        <Card>
          <EmptyState icon={<GraduationCap className="size-5" />} title={tr('No enquiries yet')}>
            {tr('New WhatsApp chats, ad leads and form leads appear here on their own. Add walk-ins and phone calls yourself.')}
            {manage && <Button onClick={() => setAdding(true)}>{tr('New enquiry')}</Button>}
          </EmptyState>
        </Card>
      ) : q.data.columns ? (
        <div className="-mx-4 flex items-start gap-3 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0">
          {q.data.columns.map((col) => {
            const tone = STAGE_TONE[col.color] ?? STAGE_TONE.gray;
            return (
              <section
                key={col.key}
                aria-label={col.name}
                onDragOver={(e) => (e.preventDefault(), setOver(col.key))}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragging) moveTo(dragging, col.key);
                  setDragging(null);
                  setOver(null);
                }}
                className={cn('w-72 shrink-0 rounded-2xl border bg-slate-50', dragging && over === col.key ? 'border-brand-600 ring-2 ring-brand-600/20' : 'border-slate-200')}
              >
                <h2 className={cn('flex items-center gap-2 rounded-t-2xl px-3 py-2.5 text-sm font-semibold', tone.soft)}>
                  <span className={cn('size-2 rounded-full', tone.dot)} aria-hidden />
                  <span className="flex-1 truncate">{col.name}</span>
                  <span className="text-xs tabular-nums">{col.count}</span>
                </h2>
                <ul className="max-h-[65vh] space-y-2 overflow-y-auto p-2">
                  {col.enquiries.map((e) => (
                    <EnquiryCard key={e.id} e={e} stages={stages} editable={manage && e.status !== 'admitted'} onOpen={() => setOpenId(e.id)} onMove={(to) => moveTo(e, to)} onDrag={setDragging} />
                  ))}
                  {!col.count && <li className="py-6 text-center text-sm text-slate-500">{tr('Nobody here')}</li>}
                  {col.count > col.enquiries.length && (
                    <li>
                      <Button variant="ghost" className="w-full" onClick={() => (setView('list'), change({ stage: col.key }))}>
                        {tr('Show all {count}', { count: col.count })}
                      </Button>
                    </li>
                  )}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <Card className="overflow-hidden">
          {!q.data.enquiries?.length ? (
            <EmptyState title={tr('No enquiries match')}>{tr('Try another filter.')}</EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {modern && manage && (
                <li className="flex items-center gap-3 bg-slate-50 px-4 py-2 text-xs text-slate-600">
                  <label className="flex items-center gap-3">
                    <input type="checkbox" checked={q.data.enquiries.every((e) => picked.has(e.id))} onChange={(ev) => setPicked(ev.target.checked ? new Set(q.data.enquiries!.map((e) => e.id)) : new Set())} /> {tr('All on this page')}
                  </label>
                  <span className="ml-auto">{tr('{n} leads', { n: (q.data.total ?? 0).toLocaleString('en-IN') })}</span>
                </li>
              )}
              {q.data.enquiries.map((e) => {
                const stage = stages.find((s) => s.key === e.stage);
                return (
                  <li key={e.id} className="flex items-center">
                    {modern && manage && (
                      <input
                        type="checkbox"
                        className="ml-4 shrink-0"
                        aria-label={tr('Choose {name}', { name: e.name })}
                        checked={picked.has(e.id)}
                        onChange={(ev) => {
                          const next = new Set(picked);
                          if (ev.target.checked) next.add(e.id);
                          else next.delete(e.id);
                          setPicked(next);
                        }}
                      />
                    )}
                    <button type="button" onClick={() => setOpenId(e.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-slate-50">
                      <span className="min-w-0 flex-1 basis-48">
                        <span className="block truncate text-sm font-medium text-ink">{e.name}</span>
                        <span className="block text-xs text-slate-500">
                          {formatPhone(e.contact?.phone)} · {e.course?.name ?? tr('No course yet')}
                        </span>
                      </span>
                      {e.interest && <Badge tone={INTEREST_TONE[e.interest]}>{tr(INTERESTS[e.interest])}</Badge>}
                      <span className="hidden w-40 truncate text-xs text-slate-500 md:block">{tr(SOURCES[e.source])}</span>
                      <span className="hidden w-32 truncate text-xs text-slate-500 md:block">{e.owner?.name ?? tr('No owner')}</span>
                      <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', (STAGE_TONE[stage?.color ?? 'gray'] ?? STAGE_TONE.gray).soft)}>{stage?.name ?? e.stage}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}
      {view === 'list' && <Pager page={page} pages={q.data?.pages ?? 1} onPage={setPage} />}

      {adding && <NewEnquiryDialog onClose={closeDialogs} />}
      {openId && <EnquiryDialog id={openId} stages={stages} onClose={closeDialogs} />}
      {ask?.what === 'admit' && <AdmitDialog target={{ kind: 'enquiry', enquiry: ask.enquiry }} onClose={() => setAsk(null)} />}
      {ask?.what === 'lost' && <LostDialog enquiry={ask.enquiry} onClose={() => setAsk(null)} />}
      {stagesOpen && <EditStagesDialog onClose={() => (setStagesOpen(false), refresh())} />}
    </>
  );
}

function EnquiryCard({ e, stages, editable, onOpen, onMove, onDrag }: { e: Enquiry; stages: Stage[]; editable: boolean; onOpen: () => void; onMove: (to: string) => void; onDrag: (e: Enquiry | null) => void }) {
  const { tz } = useEducation();
  const late = !!e.nextAction && new Date(e.nextAction.dueAt) < new Date();
  return (
    <li draggable={editable} onDragStart={() => onDrag(e)} onDragEnd={() => onDrag(null)} className="rounded-xl border border-slate-200 bg-surface p-3 shadow-card">
      <button type="button" onClick={onOpen} className="block w-full text-left">
        <span className="block truncate text-sm font-medium text-ink">{e.name}</span>
        <span className="block truncate text-xs text-slate-500">{e.course?.name ?? tr('No course yet')}</span>
        <span className="mt-2 flex flex-wrap gap-1.5">
          <Badge>{tr(SOURCES[e.source])}</Badge>
          {e.interest && <Badge tone={INTEREST_TONE[e.interest]}>{tr(INTERESTS[e.interest])}</Badge>}
          {e.application && e.status === 'open' && <Badge tone={e.application.status === 'approved' ? 'green' : 'amber'}>{e.application.status === 'approved' ? tr('Application approved') : tr('Application')}</Badge>}
          {e.demo && e.status === 'open' && <Badge tone={e.demo.status === 'no_show' ? 'red' : 'blue'}>{e.demo.status === 'no_show' ? tr('Missed demo') : tr('Demo {date}', { date: whenLabel(e.demo.startAt, tz) })}</Badge>}
        </span>
        {e.nextAction && (
          <span className={cn('mt-2 flex items-center gap-1.5 text-xs', late ? 'font-medium text-red-600' : 'text-slate-600')}>
            <CalendarClock className="size-3.5 shrink-0" />
            <span className="truncate">
              {whenLabel(e.nextAction.dueAt, tz)} {e.nextAction.note}
            </span>
          </span>
        )}
        {e.status === 'lost' && e.lostReason && <span className="mt-2 block truncate text-xs text-slate-500">{e.lostReason}</span>}
        <span className="mt-2 block truncate text-xs text-slate-500">{e.owner?.name ?? tr('No owner')}</span>
      </button>
      {/* Dragging needs a mouse: on phones and by keyboard the stage is picked from a list. */}
      {editable && (
        <Select className="mt-2 text-xs" aria-label={tr('Move {name} to another stage', { name: e.name })} value="" onChange={(ev) => ev.target.value && onMove(ev.target.value)}>
          <option value="">{tr('Move to…')}</option>
          {stages
            .filter((s) => s.key !== e.stage)
            .map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
        </Select>
      )}
    </li>
  );
}
