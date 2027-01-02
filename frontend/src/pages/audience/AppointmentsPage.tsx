import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpDown, BellRing, CalendarCheck, CalendarDays, CalendarFold, CalendarPlus, CalendarRange, CheckCircle2, ChevronLeft, ChevronRight, ConciergeBell, Download, MoreHorizontal, RefreshCw, Search, Settings2, Table2, XCircle } from 'lucide-react';
import { useDeferredValue, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { confirmThen } from '../../components/confirm';
import { DayWeekCalendar, addDays, startOfDay, startOfWeek } from './DayWeekCalendar';
import { PageHeader } from '../../components/PageHeader';
import { Alert, Button, LinkButton, EmptyState, Input, Select, Spinner, cn, errorMessage, segment } from '../../components/ui';
import { api, type Appointment, type AppointmentSource, type AppointmentStatus } from '../../lib/api';
import { useWorkspace } from '../../layouts/workspaceContext';
import { AppointmentDialog } from './AppointmentDialog';
import { SOURCE_LABEL, STATUS } from './appointmentStatus';
import { Popover, avatarTone, initials } from './shared';
import { formatPhone } from '../../lib/phone';

type DateRange = 'all' | 'upcoming' | 'today' | 'week' | 'month' | 'past';
const RANGE_LABEL: Record<DateRange, string> = { all: 'All dates', upcoming: 'Upcoming', today: 'Today', week: 'This week', month: 'This month', past: 'Past' };

function rangeBounds(range: DateRange): { from?: string; to?: string } {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  switch (range) {
    case 'upcoming':
      return { from: now.toISOString() };
    case 'past':
      return { to: now.toISOString() };
    case 'today':
      return { from: start.toISOString(), to: new Date(start.getTime() + day - 1).toISOString() };
    case 'week': {
      const monday = new Date(start.getTime() - ((start.getDay() + 6) % 7) * day);
      return { from: monday.toISOString(), to: new Date(monday.getTime() + 7 * day - 1).toISOString() };
    }
    case 'month':
      return { from: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(), to: new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, -1).toISOString() };
    default:
      return {};
  }
}

const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

type View = 'day' | 'week' | 'calendar' | 'table';
const VIEW_KEY = 'zc.appointments.view';
/** The calendar first: a week on a laptop, a day on a phone. */
function savedView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'day' || v === 'week' || v === 'calendar' || v === 'table') return v;
  } catch {
    /* fall through */
  }
  return window.matchMedia('(min-width: 768px)').matches ? 'week' : 'day';
}

/** Appointments booked by customers (AI assistant, flows) or added by the team. */
export function AppointmentsPage() {
  const { workspace, can } = useWorkspace();
  const queryClient = useQueryClient();
  const editable = can('contacts:manage') && workspace.status !== 'suspended';
  const [q, setQ] = useState('');
  const deferredQ = useDeferredValue(q.trim());
  const [source, setSource] = useState('');
  const [range, setRange] = useState<DateRange>('all');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [view, setView] = useState<View>(savedView);
  const show = (v: View) => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* per-browser preference only */
    }
  };
  const [date, setDate] = useState(() => new Date());
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  // "New appointment" on the dashboard opens the booking steps right away.
  const [link, setLink] = useSearchParams();
  const [editing, setEditing] = useState<Appointment | 'new' | null>(link.get('new') && editable ? 'new' : null);
  useEffect(() => {
    if (link.has('new')) setLink({}, { replace: true });
  }, [link, setLink]);
  const [newAt, setNewAt] = useState<Date | null>(null);
  const [rangeAnchor, setRangeAnchor] = useState<HTMLButtonElement | null>(null);
  const [rangeOpen, setRangeOpen] = useState(false);

  const params = new URLSearchParams({ sort, limit: '500' });
  if (deferredQ) params.set('q', deferredQ);
  if (source) params.set('source', source);
  // The calendars show their own day, week or month; the table follows the date filter.
  const bounds =
    view === 'calendar'
      ? { from: new Date(month.getFullYear(), month.getMonth(), 1).toISOString(), to: new Date(month.getFullYear(), month.getMonth() + 1, 1, 0, 0, 0, -1).toISOString() }
      : view === 'day'
        ? { from: startOfDay(date).toISOString(), to: new Date(addDays(startOfDay(date), 1).getTime() - 1).toISOString() }
        : view === 'week'
          ? { from: startOfWeek(date).toISOString(), to: new Date(addDays(startOfWeek(date), 7).getTime() - 1).toISOString() }
          : rangeBounds(range);
  if (bounds.from) params.set('from', bounds.from);
  if (bounds.to) params.set('to', bounds.to);
  const list = useQuery({
    queryKey: ['appointments', workspace.id, params.toString()],
    queryFn: () => api.get<{ appointments: Appointment[]; total: number; stats: { upcoming: number; doneThisMonth: number; cancelled: number } }>(`/workspaces/${workspace.id}/appointments?${params}`),
    placeholderData: keepPreviousData,
  });
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['appointments', workspace.id] });
  const setStatus = useMutation({ meta: { done: 'Saved' }, mutationFn: (p: { id: string; status: AppointmentStatus }) => api.patch(`/workspaces/${workspace.id}/appointments/${p.id}`, { status: p.status }), onSuccess: invalidate });
  const remove = useMutation({ meta: { done: 'Deleted' }, mutationFn: (id: string) => api.delete(`/workspaces/${workspace.id}/appointments/${id}`), onSuccess: invalidate });
  const exportCsv = useMutation({ mutationFn: () => api.download(`/workspaces/${workspace.id}/appointments/export?${params}`, 'appointments.csv') });
  const stats = list.data?.stats;
  const items = list.data?.appointments ?? [];
  const error = list.error ?? setStatus.error ?? remove.error ?? exportCsv.error;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 sm:px-6">
      <PageHeader
        title="Appointments"
        description="Book, move and cancel. Bookings from WhatsApp, the booking page and your team are all here."
        actions={
          <>
            {can('calling:manage') && (
              <LinkButton to={`/w/${workspace.id}/audience/appointments/setup`}>
                <Settings2 className="size-4" /> Booking setup
              </LinkButton>
            )}
            <LinkButton to={`/w/${workspace.id}/audience/appointments/desk`}>
              <ConciergeBell className="size-4" /> Front desk
            </LinkButton>
            <LinkButton to={`/w/${workspace.id}/reminder-flow`}>
              <BellRing className="size-4" /> Reminders
            </LinkButton>
            {editable && (
              <Button onClick={() => (setNewAt(null), setEditing('new'))}>
                <CalendarPlus className="size-4" /> New appointment
              </Button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-3 overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-card">
        <Stat icon={<CalendarDays className="size-5" />} tone="bg-sky-50 text-sky-600" label="Coming up" value={stats?.upcoming} />
        <Stat icon={<CheckCircle2 className="size-5" />} tone="bg-emerald-50 text-emerald-700" label="Done this month" value={stats?.doneThisMonth} />
        <Stat icon={<XCircle className="size-5" />} tone="bg-red-50 text-red-500" label="Cancelled" value={stats?.cancelled} />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-slate-400" />
          <Input aria-label="Search appointments" placeholder="Search by name, phone, or service" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
        </div>
        <div className="w-40">
          <Select aria-label="Source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {(Object.keys(SOURCE_LABEL) as AppointmentSource[]).map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s]}
              </option>
            ))}
          </Select>
        </div>
        {view === 'table' && (
          <>
            <Button ref={setRangeAnchor} variant="secondary" onClick={() => setRangeOpen(!rangeOpen)}>
              <CalendarDays className="size-4" /> {RANGE_LABEL[range]}
            </Button>
            <Popover anchor={rangeAnchor} open={rangeOpen} onClose={() => setRangeOpen(false)} width={170}>
              {(Object.keys(RANGE_LABEL) as DateRange[]).map((r) => (
                <button key={r} type="button" onClick={() => (setRange(r), setRangeOpen(false))} className={cn('flex w-full rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-slate-50', range === r && 'font-medium text-ink')}>
                  {RANGE_LABEL[r]}
                </button>
              ))}
            </Popover>
            <Button variant="secondary" onClick={() => setSort(sort === 'newest' ? 'oldest' : 'newest')}>
              <ArrowUpDown className="size-4" /> Date ({sort === 'newest' ? 'newest first' : 'oldest first'})
            </Button>
          </>
        )}
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <div className="inline-flex rounded-xl border border-slate-200 bg-surface p-1">
            {(
              [
                ['day', 'Day', CalendarDays],
                ['week', 'Week', CalendarRange],
                ['calendar', 'Month', CalendarFold],
                ['table', 'List', Table2],
              ] as const
            ).map(([v, label, Icon]) => (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => show(v)} className={cn('inline-flex items-center gap-1.5 px-3 py-1.5 text-sm', segment(view === v))}>
                <Icon className="size-4" /> {label}
              </button>
            ))}
          </div>
          <Button variant="secondary" onClick={() => exportCsv.mutate()} loading={exportCsv.isPending} disabled={!items.length}>
            {!exportCsv.isPending && <Download className="size-4" />} Export
          </Button>
          <Button variant="secondary" onClick={invalidate}>
            <RefreshCw className={cn('size-4', list.isFetching && 'animate-spin')} /> Refresh
          </Button>
        </div>
      </div>

      {error != null && (
        <div className="mt-3">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}

      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="Status colours">
        {(Object.keys(STATUS) as AppointmentStatus[]).map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span className={cn('size-2.5 rounded-full', STATUS[s].dot)} aria-hidden /> {STATUS[s].label}
          </li>
        ))}
      </ul>

      {view === 'calendar' ? (
        <MonthCalendar month={month} onMonth={setMonth} items={items} onOpen={(a) => setEditing(a)} onDay={editable ? (d) => (setNewAt(d), setEditing('new')) : undefined} />
      ) : view !== 'table' ? (
        <DayWeekCalendar mode={view} date={date} onDate={setDate} items={items} tone={(a) => STATUS[a.status].tone} onOpen={setEditing} onSlot={editable ? (d) => (setNewAt(d), setEditing('new')) : undefined} />
      ) : (
        <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Service</th>
                  <th className="px-4 py-3 font-medium">Date &amp; Time</th>
                  <th className="px-4 py-3 font-medium">Source</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              {!list.isPending && items.length > 0 && (
                <tbody className="divide-y divide-slate-100">
                  {items.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold', avatarTone(a.id))}>{initials(a.contact?.name ?? '?')}</span>
                          <div>
                            <button type="button" onClick={() => setEditing(a)} className="text-left font-medium text-ink hover:underline">
                              {a.contact?.name ?? 'Deleted customer'}
                            </button>
                            <p className="text-xs tabular-nums text-slate-500">{formatPhone(a.contact?.phone)}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {a.service}
                        {a.doctor && <span className="text-slate-500"> with {a.doctor.name}</span>}
                        <span className="block text-xs text-slate-400">{a.durationMinutes} min</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700">{dateTime(a.startAt)}</td>
                      <td className="px-4 py-3 text-slate-600">{SOURCE_LABEL[a.source]}</td>
                      <td className="px-4 py-3">
                        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', STATUS[a.status].tone)}>{STATUS[a.status].label}</span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end">
                          <RowActions
                            appointment={a}
                            editable={editable}
                            onEdit={() => setEditing(a)}
                            onStatus={(status) => setStatus.mutate({ id: a.id, status })}
                            onDelete={() => confirmThen('Delete this appointment?', () => remove.mutate(a.id))}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {list.isPending ? (
            <Spinner />
          ) : (
            items.length === 0 && (
              <EmptyState icon={<CalendarCheck className="size-5" />} title={deferredQ || source || range !== 'all' ? 'No appointments match' : 'No appointments yet'}>
                {deferredQ || source || range !== 'all' ? 'Try another filter.' : 'Appointments booked by customers through your AI assistant, or added by your team, will appear here.'}
              </EmptyState>
            )
          )}
        </div>
      )}

      {editing && <AppointmentDialog appointment={editing === 'new' ? null : editing} defaultAt={newAt} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Stat({ icon, tone, label, value }: { icon: ReactNode; tone: string; label: string; value?: number }) {
  return (
    <div className="flex flex-col gap-2 border-r border-slate-200 p-3.5 last:border-r-0 sm:flex-row sm:items-center sm:gap-4 sm:p-5">
      <span className={cn('w-fit rounded-xl p-2.5', tone)}>{icon}</span>
      <div>
        <p className="text-sm text-slate-500">{label}</p>
        <p className="text-2xl font-semibold text-ink">{value ?? '—'}</p>
      </div>
    </div>
  );
}

function RowActions({ appointment: a, editable, onEdit, onStatus, onDelete }: { appointment: Appointment; editable: boolean; onEdit: () => void; onStatus: (s: AppointmentStatus) => void; onDelete: () => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const item = (label: string, onClick: () => void, danger = false) => (
    <button type="button" onClick={() => (setOpen(false), onClick())} className={cn('flex w-full rounded-lg px-2.5 py-1.5 text-left text-sm', danger ? 'text-red-600 hover:bg-red-50' : 'hover:bg-slate-50')}>
      {label}
    </button>
  );
  return (
    <>
      <button ref={setAnchor} type="button" onClick={() => setOpen(!open)} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Appointment actions">
        <MoreHorizontal className="size-4" />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} width={180} align="right">
        {item(editable ? 'Open or reschedule' : 'Open', onEdit)}
        {editable && a.status !== 'completed' && a.status !== 'cancelled' && item('Mark as done', () => onStatus('completed'))}
        {editable && a.status === 'scheduled' && item('Mark no-show', () => onStatus('no_show'))}
        {editable && a.status !== 'scheduled' && a.status !== 'cancelled' && item('Reopen', () => onStatus('scheduled'))}
        {editable && a.status !== 'cancelled' && item('Cancel', () => confirmThen('Cancel this appointment? The customer will not get further reminders.', () => onStatus('cancelled'), 'Yes, cancel it'), true)}
        {editable && item('Delete', onDelete, true)}
      </Popover>
    </>
  );
}

export function MonthCalendar({ month, onMonth, items, onOpen, onDay }: { month: Date; onMonth: (d: Date) => void; items: Appointment[]; onOpen: (a: Appointment) => void; onDay?: (d: Date) => void }) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7; // weeks start on Monday
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - offset + i));
  const todayKey = new Date().toDateString();
  const byDay = new Map<string, Appointment[]>();
  for (const a of items) {
    const key = new Date(a.startAt).toDateString();
    byDay.set(key, [...(byDay.get(key) ?? []), a]);
  }
  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-card">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <Button variant="ghost" onClick={() => onMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
          <ChevronLeft className="size-4" />
        </Button>
        <p className="font-semibold text-ink">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</p>
        <Button variant="ghost" onClick={() => onMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
          <ChevronRight className="size-4" />
        </Button>
      </div>
      <div className="grid grid-cols-7 border-b border-slate-200 bg-slate-50 text-center text-xs font-medium text-slate-500">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="py-2">
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const inMonth = d.getMonth() === month.getMonth();
          const list = (byDay.get(d.toDateString()) ?? []).sort((a, b) => a.startAt.localeCompare(b.startAt));
          return (
            <div
              key={d.toISOString()}
              onDoubleClick={() => onDay?.(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 10))}
              className={cn('min-h-24 border-r border-b border-slate-100 p-1.5 text-xs [&:nth-child(7n)]:border-r-0', !inMonth && 'bg-slate-50/60 text-slate-400')}
              title={onDay ? 'Double-click to book' : undefined}
            >
              <p className={cn('mb-1 flex size-6 items-center justify-center rounded-full', d.toDateString() === todayKey && 'bg-slate-900 font-semibold text-white')}>{d.getDate()}</p>
              <div className="space-y-0.5">
                {list.slice(0, 3).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onOpen(a)}
                    className={cn('block w-full truncate rounded px-1.5 py-0.5 text-left ring-1 ring-inset', STATUS[a.status].tone)}
                    title={`${a.service} · ${a.contact?.name ?? ''}`}
                  >
                    {new Date(a.startAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} {a.contact?.name ?? a.service}
                  </button>
                ))}
                {list.length > 3 && <p className="px-1 text-slate-500">+{list.length - 3} more</p>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
