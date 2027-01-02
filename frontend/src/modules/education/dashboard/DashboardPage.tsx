import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Download, EyeOff, GraduationCap, GripVertical, LayoutDashboard, Plus, Upload } from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router';
import { Skeleton, useToast } from '../../../components/feedback';
import { Button, Card, EmptyState, LinkButton, LoadError, PageHeader, Select, cn } from '../../../components/ui';
import { inMenu, menuOf } from '../../../layouts/nav';
import { useWorkspace } from '../../../layouts/workspaceContext';
import { api } from '../../../lib/api';
import { t as tr } from '../../../lib/i18n';
import { SetupStrip } from '../SetupPage';
import { useBatches, useCourses, useEducation } from '../shared';
import { RangePicker, useRange } from './range';
import { CARDS, PANELS, arrange, type CardKey, type DashboardData, type PanelKey } from './types';
import { KpiCard, PANEL_INFO, WhatsAppStrip, cardInfo } from './widgets';

/** The institute at a glance. Everyone gets the parts of their role, for the days, branch and batch they choose. */
export function InstituteDashboard() {
  const { can } = useWorkspace();
  const { home } = useEducation();
  // Agents and analysts work in the shared tools only.
  return can('students:view') ? <Dashboard /> : <Navigate to={`${home}/overview`} replace />;
}

type Layout = { order: string[]; hidden: string[] };

function Dashboard() {
  const { workspace, membership } = useWorkspace();
  const { base, home, tz, key, branchId, exporter, manage, importer, teacher } = useEducation();
  const client = useQueryClient();
  const toast = useToast();
  const [range, setRange] = useRange();
  const [courseId, setCourseId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [draft, setDraft] = useState<Layout | null>(null);
  const courses = useCourses().data?.courses.filter((c) => c.active) ?? [];
  const batches = useBatches().data?.batches.filter((b) => !courseId || b.course.id === courseId) ?? [];

  const filter = new URLSearchParams({ from: range.from, to: range.to });
  for (const [k, v] of Object.entries({ branchId, courseId, batchId })) if (v) filter.set(k, v);
  const path = `/dashboard?${filter}`;
  const q = useQuery({ queryKey: key(path), queryFn: () => api.get<DashboardData>(`${base}${path}`), placeholderData: keepPreviousData, refetchInterval: 60_000 });

  const save = useMutation({
    meta: { done: tr('Your dashboard is saved') },
    mutationFn: (layout: Layout) => api.put<{ layout: Layout }>(`${base}/dashboard/layout`, layout),
    onSuccess: ({ layout }) => {
      client.setQueryData<DashboardData>(key(path), (d) => d && { ...d, layout });
      void client.invalidateQueries({ queryKey: key(), predicate: (x) => String(x.queryKey[2]).startsWith('/dashboard') });
      setDraft(null);
    },
    onError: toast.error,
  });
  const download = useMutation({ mutationFn: () => api.download(`${base}/dashboard/export?${filter}`, `dashboard-${range.from}-to-${range.to}.xlsx`), onError: toast.error });

  const d = q.data;
  const layout = draft ?? d?.layout ?? { order: [], hidden: [] };
  const today = range.key === 'today';
  // Cards of things this role may not see are left out, not shown as empty.
  const infos = d ? new Map(CARDS.map((k) => [k, cardInfo(k, d, range.label, today)])) : null;
  const cards = infos ? arrange(CARDS, layout.order, membership.role).filter((k) => infos.get(k)!.value !== undefined && !(infos.get(k)!.value === null && ['teachers', 'staff', 'pending_fees', 'pending_admissions'].includes(k))) : [];
  const panels = d ? arrange(PANELS, layout.order, membership.role).filter((k) => PANEL_INFO[k].has(d)) : [];
  const hidden = new Set(layout.hidden);
  const reach = new Set(menuOf(workspace).flatMap((g) => g.items.filter((i) => inMenu(i, membership.role, membership.permissions)).flatMap((i) => [i.to, ...(i.also ?? [])])));
  const opens = (to?: string) => !!to && reach.has(to.split('?')[0]!);

  const change = (next: Partial<Layout>) => setDraft({ order: [...cards, ...panels], hidden: layout.hidden, ...next });
  const place = <K extends string>(list: K[], k: K, before: K) => {
    const rest = list.filter((x) => x !== k);
    const at = list.indexOf(k) < list.indexOf(before) ? rest.indexOf(before) + 1 : rest.indexOf(before);
    return [...rest.slice(0, at), k, ...rest.slice(at)];
  };
  const put = (k: string, target: string) => {
    if (k === target) return;
    if ((cards as string[]).includes(k) && (cards as string[]).includes(target)) change({ order: [...place(cards, k as CardKey, target as CardKey), ...panels] });
    else if ((panels as string[]).includes(k) && (panels as string[]).includes(target)) change({ order: [...cards, ...place(panels, k as PanelKey, target as PanelKey)] });
  };
  const step = (list: string[], k: string, by: number) => {
    const seen = list.filter((x) => !hidden.has(x));
    const target = seen[seen.indexOf(k) + by];
    if (target) put(k, target);
  };
  const tools = (list: string[], k: string, name: string) => draft && { name, onLeft: () => step(list, k, -1), onRight: () => step(list, k, 1), onHide: () => change({ hidden: [...hidden, k] }), onDrop: (from: string) => put(from, k), id: k };

  // A new institute gets a way to start, not a page of zeros.
  const fresh = d && !courseId && !batchId && !branchId && d.status.students === 0 && !d.status.pendingAdmissions && !d.monthly.some((m) => m.enquiries || m.admissions || m.collected);

  return (
    <>
      <PageHeader
        title={tr('Dashboard')}
        description={new Date(`${range.to}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}
        actions={
          d &&
          !fresh &&
          (draft ? (
            <>
              <Button variant="ghost" onClick={() => setDraft({ order: [], hidden: [] })}>
                {tr('Standard layout')}
              </Button>
              <Button variant="secondary" onClick={() => setDraft(null)}>
                {tr('Cancel')}
              </Button>
              <Button loading={save.isPending} onClick={() => save.mutate(draft)}>
                {tr('Save layout')}
              </Button>
            </>
          ) : (
            <>
              {exporter && (
                <Button variant="secondary" loading={download.isPending} onClick={() => download.mutate()}>
                  <Download className="size-4" /> {tr('Export')}
                </Button>
              )}
              <Button variant="secondary" onClick={() => setDraft({ order: [...cards, ...panels], hidden: layout.hidden })}>
                <LayoutDashboard className="size-4" /> {tr('Arrange')}
              </Button>
            </>
          ))
        }
      />
      <SetupStrip />
      {!fresh && (
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <RangePicker value={range} onChange={setRange} />
          <div className="flex gap-2 xl:ml-auto">
            <Select className="h-9 w-auto max-w-44" aria-label={tr('Course')} value={courseId} onChange={(e) => (setCourseId(e.target.value), setBatchId(''))}>
              <option value="">{tr('All courses')}</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select className="h-9 w-auto max-w-44" aria-label={tr('Batch')} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
              <option value="">{tr('All batches')}</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
        </div>
      )}

      {q.isPending ? (
        <Loading />
      ) : !d ? (
        <LoadError error={q.error} what={tr('the dashboard')} onRetry={() => void q.refetch()} />
      ) : fresh ? (
        <Card>
          <EmptyState icon={<GraduationCap className="size-5" />} title={teacher ? tr('No students in your batches yet') : tr('Welcome! Let us bring in your institute')}>
            {teacher ? tr('Your classes appear here as soon as students join your batches.') : tr('Add your first student or lead, or upload a file with everyone you already have. The dashboard fills itself from then on.')}
            {manage && (
              <span className="flex flex-wrap justify-center gap-2">
                <LinkButton variant="primary" to={`${home}/education/students?new=1`}>
                  <Plus className="size-4" /> {tr('Add student')}
                </LinkButton>
                <LinkButton to={`${home}/education/admissions?new=1`}>
                  <Plus className="size-4" /> {tr('Add lead')}
                </LinkButton>
                {importer && (
                  <LinkButton to={`${home}/education/imports`}>
                    <Upload className="size-4" /> {tr('Bulk upload')}
                  </LinkButton>
                )}
              </span>
            )}
          </EmptyState>
        </Card>
      ) : (
        <div className={cn('space-y-4 transition-opacity', q.isPlaceholderData && 'opacity-60')} aria-busy={q.isPlaceholderData}>
          {q.error && <p className="text-sm text-red-700">{tr('These numbers could not be refreshed. Trying again in a minute.')}</p>}
          {draft && <HiddenTray items={[...cards.map((k) => [k, infos!.get(k)!.label] as const), ...panels.map((k) => [k, tr(PANEL_INFO[k].title)] as const)].filter(([k]) => hidden.has(k))} onAdd={(k) => change({ hidden: layout.hidden.filter((x) => x !== k) })} />}
          <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4 min-[1250px]:grid-cols-6 sm:gap-4">
            {cards
              .filter((k) => !hidden.has(k))
              .map((k) => (
                <Movable key={k} tools={tools(cards, k, infos!.get(k)!.label)}>
                  <KpiCard info={infos!.get(k)!} home={home} still={!!draft} canOpen={opens(infos!.get(k)!.to)} />
                </Movable>
              ))}
          </div>
          <div className="grid grid-flow-dense grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {panels
              .filter((k) => !hidden.has(k))
              .map((k) => {
                const info = PANEL_INFO[k];
                const props = { d, home, tz, label: range.label };
                const note = info.note?.(props);
                return (
                  <Movable key={k} tools={tools(panels, k, tr(info.title))} className={cn('min-w-0', k === 'whatsapp' ? 'col-span-full' : info.wide && 'md:col-span-2')}>
                    {k === 'whatsapp' ? (
                      <WhatsAppStrip d={d} home={home} label={range.label} />
                    ) : (
                      <section aria-label={tr(info.title)} className="flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-surface p-4 shadow-card sm:p-5">
                        <div className="mb-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <h2 className="text-[15px] font-semibold text-ink">{tr(info.title)}</h2>
                            {note && <p className="text-xs text-slate-500">{note}</p>}
                          </div>
                          {info.link && opens(info.link.to) && !draft && (
                            <Link to={`${home}/${info.link.to}`} className="shrink-0 text-sm font-medium text-brand-700 hover:underline">
                              {tr(info.link.label)}
                            </Link>
                          )}
                        </div>
                        <info.Body {...props} />
                      </section>
                    )}
                  </Movable>
                );
              })}
          </div>
        </div>
      )}
    </>
  );
}

interface Tools {
  id: string;
  name: string;
  onLeft: () => void;
  onRight: () => void;
  onHide: () => void;
  onDrop: (from: string) => void;
}
/** While arranging, a card can be dragged; the buttons do the same by keyboard and on a phone. */
function Movable({ tools, className, children }: { tools: Tools | null; className?: string; children: ReactNode }) {
  const [over, setOver] = useState(false);
  if (!tools) return <div className={className}>{children}</div>;
  const button = 'grid size-7 place-items-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-ink';
  return (
    <div
      className={cn('relative cursor-grab rounded-2xl ring-2 ring-offset-2 ring-offset-canvas', over ? 'ring-brand-600' : 'ring-slate-300', className)}
      draggable
      onDragStart={(e: DragEvent) => e.dataTransfer.setData('text/zc-card', tools.id)}
      onDragOver={(e) => e.dataTransfer.types.includes('text/zc-card') && (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        tools.onDrop(e.dataTransfer.getData('text/zc-card'));
      }}
    >
      <div className="pointer-events-none h-full" inert>
        {children}
      </div>
      <div className="absolute top-1.5 right-1.5 flex items-center rounded-lg border border-slate-200 bg-surface p-0.5 shadow-card">
        <GripVertical className="size-4 text-slate-400" aria-hidden />
        <button type="button" className={button} onClick={tools.onLeft} aria-label={tr('Move {name} earlier', { name: tools.name })}>
          <ArrowLeft className="size-4" />
        </button>
        <button type="button" className={button} onClick={tools.onRight} aria-label={tr('Move {name} later', { name: tools.name })}>
          <ArrowRight className="size-4" />
        </button>
        <button type="button" className={button} onClick={tools.onHide} aria-label={tr('Hide {name}', { name: tools.name })}>
          <EyeOff className="size-4" />
        </button>
      </div>
    </div>
  );
}

function HiddenTray({ items, onAdd }: { items: (readonly [string, string])[]; onAdd: (key: string) => void }) {
  return (
    <Card className="border-dashed p-4">
      <p className="text-sm text-slate-600">{items.length ? tr('Hidden. Press one to add it again:') : tr('Drag a card to move it, or use its buttons. Hidden cards wait here.')}</p>
      {items.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {items.map(([k, name]) => (
            <Button key={k} variant="secondary" onClick={() => onAdd(k)}>
              <Plus className="size-4" /> {name}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}

function Loading() {
  return (
    <div className="space-y-4" role="status" aria-label={tr('Loading…')}>
      <div className="grid grid-cols-2 gap-4 min-[900px]:grid-cols-4 min-[1250px]:grid-cols-6">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="h-32 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-72 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
