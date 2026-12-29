import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlarmClock, ArrowDown, Blocks, CalendarCheck, CalendarClock, CalendarPlus, CheckCheck, CheckCircle2, Circle, Clock, Eye, FileText, IndianRupee, Megaphone, MessageSquare, PhoneCall, Plus, RefreshCw, Send, Sheet, Sparkles, TriangleAlert, UserPlus, Webhook, Workflow, Zap, type LucideIcon } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Link } from 'react-router';
import { openAssistant } from '../components/AssistantPanel';
import { Bars, ChartCard, CountUp, Donut, MetricCard } from '../components/charts';
import { Skeleton, StatusBadge } from '../components/feedback';
import { MirrorChart } from '../components/MirrorChart';
import { PageHeader } from '../components/PageHeader';
import { Ticks, type TickStatus } from '../components/Ticks';
import { STAGE_TONE, initials, relativeTime } from '../components/crm';
import { Alert, Button, Card, Input, LoadError, cn, errorMessage, segment } from '../components/ui';
import { api, type DashboardData, type DashboardRange, type DashboardSummary, type JourneyCard } from '../lib/api';
import { brandName } from '../lib/branding';
import { useStages } from '../lib/hooks';
import { formatDate } from '../lib/options';
import { useWorkspace } from '../layouts/workspaceContext';
import { Popover } from './audience/shared';
import { CostColumns } from './reports/MetaChargesReport';
import { LABELS } from './reports/pricingShared';
import { categorySlices, moneyIn, rangeText } from './reports/spend';

const num = (n: number) => n.toLocaleString('en-IN');
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');
/** "PENDING_REVIEW" -> "Pending review" */
const words = (v: string | null | undefined) => (v ? v.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : 'Not available');

const TIER_LABEL: Record<string, string> = { TIER_50: '50', TIER_250: '250', TIER_1K: '1K', TIER_10K: '10K', TIER_100K: '100K', TIER_UNLIMITED: 'Unlimited' };
const QUALITY: Record<string, { label: string; dot: string; text: string; badge: string; help: string }> = {
  GREEN: { label: 'High', dot: 'bg-emerald-500', text: 'text-emerald-700', badge: 'border-emerald-200 bg-emerald-50 text-emerald-700', help: 'Customers are responding well to your messages.' },
  YELLOW: { label: 'Medium', dot: 'bg-amber-500', text: 'text-amber-700', badge: 'border-amber-200 bg-amber-50 text-amber-700', help: 'Some customers are blocking or reporting messages. Review recent broadcasts.' },
  RED: { label: 'Low', dot: 'bg-red-500', text: 'text-red-700', badge: 'border-red-200 bg-red-50 text-red-700', help: 'Many customers are blocking or reporting messages. Your limit may be reduced.' },
};
/** Meta statuses mapped onto the shared badge colours. */
const REVIEW_BADGE: Record<string, string> = {
  verified: 'approved',
  APPROVED: 'approved',
  AVAILABLE_WITHOUT_REVIEW: 'approved',
  CONNECTED: 'connected',
  AVAILABLE: 'active',
  pending: 'pending',
  PENDING: 'pending',
  PENDING_REVIEW: 'pending',
  LIMITED: 'pending',
  not_verified: 'draft',
  NONE: 'draft',
  rejected: 'rejected',
  REJECTED: 'rejected',
  DECLINED: 'rejected',
  BLOCKED: 'failed',
  BANNED: 'failed',
  RESTRICTED: 'failed',
  FLAGGED: 'pending',
  DISCONNECTED: 'disconnected',
};
const reviewBadge = (value: string | null | undefined) => (value ? <StatusBadge status={REVIEW_BADGE[value] ?? 'draft'} label={words(value)} /> : <span className="text-slate-400">Not available</span>);

const CONNECTOR_ICON: Record<string, LucideIcon> = { google_sheets: Sheet, webhooks: Webhook, meta_ads: Megaphone, crm: Blocks };
const ACTIVITY_ICON: Record<DashboardData['activity'][number]['kind'], LucideIcon> = { chat: MessageSquare, campaign: Megaphone, template: FileText, reminder: CalendarClock, appointment: CalendarCheck };
const ACTIVITY_STATUS: Record<string, string> = { in_appeal: 'pending', pending_deletion: 'failed', disabled: 'failed' };
const ACTIVITY_WORD: Record<string, string> = { queued: 'Pending', submitted: 'Sent' };

const RANGE_LABEL: Record<DashboardRange, { short: string; period: string; before: string }> = {
  today: { short: 'Today', period: 'today', before: 'yesterday' },
  '7d': { short: '7 days', period: 'in the last 7 days', before: 'the 7 days before' },
  '30d': { short: '30 days', period: 'in the last 30 days', before: 'the 30 days before' },
  '90d': { short: '90 days', period: 'in the last 90 days', before: 'the 90 days before' },
};

/** "12% more than the 7 days before" */
function change(now: number, before: number, range: DashboardRange): string {
  const was = RANGE_LABEL[range].before;
  if (!before) return now ? `None ${was}` : `None ${RANGE_LABEL[range].period}`;
  const diff = Math.round(((now - before) / before) * 100);
  return diff === 0 ? `Same as ${was}` : `${Math.abs(diff)}% ${diff > 0 ? 'more' : 'fewer'} than ${was}`;
}

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

export function DashboardPage() {
  const { workspace, can } = useWorkspace();
  const { user } = useAuth();
  const base = `/w/${workspace.id}`;
  const [range, setRange] = useState<DashboardRange>('7d');
  // Always fresh: fetched again every time the dashboard opens.
  const query = useQuery({
    queryKey: ['dashboard', workspace.id, range],
    queryFn: () => api.get<DashboardData>(`/workspaces/${workspace.id}/dashboard?range=${range}&appointments=1`),
    staleTime: 0,
    refetchOnMount: 'always',
    placeholderData: keepPreviousData,
  });
  const summary = useQuery({
    queryKey: ['dashboard', workspace.id, 'summary', range],
    queryFn: () => api.get<DashboardSummary>(`/workspaces/${workspace.id}/dashboard/summary?range=${range}`),
    staleTime: 0,
    refetchOnMount: 'always',
    placeholderData: keepPreviousData,
  });
  const [newAnchor, setNewAnchor] = useState<HTMLButtonElement | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const x = summary.data;
  const d = query.data;
  const o = d?.overview;
  const live = o ? o.activeFlows + o.activeReminders + o.keywordTriggers + o.campaignsRunning : 0;
  const r = RANGE_LABEL[range];
  const quality = QUALITY[d?.health?.qualityRating ?? ''];

  const quick: { label: string; icon: LucideIcon; to: string; show: boolean }[] = [
    { label: 'New appointment', icon: CalendarPlus, to: `${base}/audience/appointments?new=1`, show: can('contacts:manage') },
    { label: 'New broadcast', icon: Megaphone, to: `${base}/broadcast/campaigns/new`, show: can('campaigns:manage') },
    { label: 'Open inbox', icon: MessageSquare, to: `${base}/inbox`, show: true },
    { label: 'New template', icon: FileText, to: `${base}/templates/new`, show: can('templates:manage') },
    { label: 'Add contacts', icon: UserPlus, to: `${base}/audience`, show: can('contacts:manage') },
    { label: 'Build a flow', icon: Workflow, to: `${base}/flows`, show: can('flows:manage') },
  ];

  return (
    <>
      <PageHeader
        title="Dashboard"
        description={`${greeting()}${user?.name ? `, ${user.name.split(' ')[0]}` : ''}. ${d ? `Updated ${formatDate(d.generatedAt, true)}.` : 'Today at a glance.'}`}
        actions={
          <>
            <div className="inline-flex rounded-xl bg-slate-200/60 p-1 text-sm" role="tablist" aria-label="Date range">
              {(Object.keys(RANGE_LABEL) as DashboardRange[]).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={range === k} onClick={() => setRange(k)} className={cn('px-2.5 py-1 sm:px-3', segment(range === k))}>
                  {RANGE_LABEL[k].short}
                </button>
              ))}
            </div>
            <Button
              variant="secondary"
              aria-label="Refresh"
              data-tip="Refresh"
              loading={query.isFetching || summary.isFetching}
              onClick={() => {
                void query.refetch();
                void summary.refetch();
              }}
            >
              {!query.isFetching && !summary.isFetching && <RefreshCw className="size-4" />}
            </Button>
            <Button ref={setNewAnchor} aria-haspopup="menu" aria-expanded={newOpen} onClick={() => setNewOpen(!newOpen)}>
              <Plus className="size-4" /> New
            </Button>
            <Popover anchor={newAnchor} open={newOpen} onClose={() => setNewOpen(false)} width={210} align="right">
              {quick
                .filter((q) => q.show)
                .map((q) => (
                  <Link key={q.label} to={q.to} onClick={() => setNewOpen(false)} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-100 hover:text-ink">
                    <q.icon className="size-4 text-slate-500" strokeWidth={1.75} /> {q.label}
                  </Link>
                ))}
            </Popover>
          </>
        }
      />

      {query.error != null && d && (
        <div className="mb-4">
          <Alert>The dashboard could not be refreshed ({errorMessage(query.error)}), so the numbers below are from {formatDate(d.generatedAt, true)}.</Alert>
        </div>
      )}
      {d?.metaError && (
        <div className="mb-4">
          <Alert>
            <strong className="font-medium">WhatsApp account data could not be refreshed.</strong> {d.metaError} The account details below are the last saved values.
          </Alert>
        </div>
      )}

      {d?.health?.messagesWebhookMissing && (
        <div className="mb-4">
          <Alert>
            <strong className="font-medium">Incoming messages are not reaching your inbox.</strong> Meta says the app is not subscribed to the message webhook, so messages customers send to this number will not show up here. In the Meta app, open WhatsApp
            &gt; Configuration &gt; Webhook fields and subscribe to <strong className="font-medium">messages</strong>, or contact support.
          </Alert>
        </div>
      )}

      {!d || !o ? (
        query.error != null ? (
          <Card>
            <LoadError error={query.error} what="the dashboard" onRetry={() => void query.refetch()} />
          </Card>
        ) : (
          <DashboardSkeleton />
        )
      ) : (
        <div className={cn('space-y-6 transition-opacity', query.isPlaceholderData && 'opacity-60')}>
          {!d.waba && <SetupCard base={base} contacts={o.contacts} canConnect={can('provider:manage')} />}

          <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
            <MetricCard icon={Send} tone="sky" dot="bg-sky-500" label="Messages" value={o.messages.sent} hint={change(o.messages.sent, o.messages.prevSent, range)} to={can('conversations:view_all') ? `${base}/analytics` : `${base}/inbox`} />
            <MetricCard icon={UserPlus} tone="green" dot="bg-emerald-500" label="New leads" value={o.customers.new} hint={change(o.customers.new, o.customers.prevNew, range)} to={`${base}/audience`} />
            <MetricCard
              icon={PhoneCall}
              tone="amber"
              dot="bg-amber-500"
              label="Calls"
              loading={summary.isPending}
              value={x?.calls?.total ?? null}
              hint={x?.calls ? `${num(x.calls.connected)} connected, ${num(x.calls.missed)} missed` : x ? 'Connect the calling app to count calls' : 'Could not be loaded'}
              to={can('calling:view') ? `${base}/calling` : undefined}
            />
            <MetricCard
              icon={CalendarCheck}
              tone="red"
              dot="bg-red-500"
              label="Appointments"
              loading={summary.isPending}
              value={x?.booked.total ?? null}
              hint={x ? `Booked ${r.period}, ${num(x.appointments.count)} today` : 'Could not be loaded'}
              to={`${base}/audience/appointments`}
            />
          </section>

          {summary.error != null && (
            <Alert>
              Calls, spend and today&apos;s lists could not be loaded: {errorMessage(summary.error)}{' '}
              <button type="button" onClick={() => void summary.refetch()} className="font-medium underline">
                Try again
              </button>
            </Alert>
          )}

          {x ? <Journey x={x} base={base} timezone={workspace.timezone} period={r.period} /> : summary.isPending && <Skeleton className="h-72 w-full rounded-2xl" />}
          <ActivityTable items={d.activity} base={base} />

          <section aria-label="Delivery and spend" className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
            <MetricCard icon={CheckCheck} tone="green" label="Delivered" value={o.messages.delivered} hint={o.messages.sent ? `${pct(o.messages.delivered, o.messages.sent)} of sent${o.messages.failed ? `, ${num(o.messages.failed)} failed` : ''}` : `Nothing sent ${r.period}`} />
            <MetricCard icon={Eye} tone="sky" label="Read" value={o.messages.read} hint={o.messages.sent ? `${pct(o.messages.read, o.messages.sent)} of sent` : `Nothing sent ${r.period}`} />
            <MetricCard
              icon={IndianRupee}
              tone="amber"
              label="Spend today"
              loading={summary.isPending}
              value={x?.spend?.costAvailable ? x.spend.today : null}
              format={moneyIn(x?.spend?.currency)}
              hint={spendHint(x, can('conversations:view_all'))}
              to={can('conversations:view_all') ? `${base}/reports/message-pricing` : undefined}
            />
          </section>

          <SummaryCharts d={d} x={x} range={range} loading={summary.isPending} canSpend={can('conversations:view_all')} />
          {x ? <TodayLists x={x} base={base} timezone={workspace.timezone} /> : summary.isPending && <Skeleton className="h-56 w-full rounded-2xl" />}
          <AskCard />

          <h2 className="pt-2 text-lg font-medium text-ink">More details</h2>
          {d.waba && d.health && (
            <section aria-label="WhatsApp account" className="grid grid-cols-1 gap-6 xl:grid-cols-3">
              <Card className="p-5 xl:col-span-2">
                <div className="flex flex-wrap items-center gap-4">
                  {d.profile.logoUrl ? (
                    <img src={d.profile.logoUrl} alt="" className="size-14 rounded-full border border-slate-200 object-cover" />
                  ) : (
                    <span className="flex size-14 items-center justify-center rounded-full bg-brand-100 text-lg font-medium text-brand-700">{d.profile.businessName.slice(0, 2).toUpperCase()}</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-medium text-ink">{d.profile.displayName ?? d.profile.businessName}</p>
                    <p className="truncate text-sm text-slate-500 tabular-nums">{d.profile.phoneNumber ?? 'Number not available'}</p>
                  </div>
                  <span className={cn('inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-medium', quality ? quality.badge : 'border-slate-200 text-slate-500')} title={quality?.help ?? 'Meta rates a number once it has sent enough messages.'}>
                    <span className={cn('size-2 rounded-full', quality?.dot ?? 'bg-slate-300')} />
                    Quality: {quality?.label ?? 'Not rated yet'}
                  </span>
                  <StatusBadge status={d.waba.status} label={d.waba.status === 'connected' ? 'Connected' : d.waba.status === 'pending' ? 'Pending' : 'Disconnected'} />
                  <WidgetLink to={`${base}/whatsapp`}>Manage</WidgetLink>
                </div>
                {d.waba.status === 'disconnected' && d.waba.lastError && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{d.waba.lastError}</p>}
                <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-sm sm:grid-cols-3 lg:grid-cols-5">
                  <StatusCell label="Sending">{reviewBadge(d.health.canSendMessage)}</StatusCell>
                  <StatusCell label="Number">{reviewBadge(d.health.phoneStatus)}</StatusCell>
                  <StatusCell label="Display name">{reviewBadge(d.waba.displayNameStatus)}</StatusCell>
                  <StatusCell label="Business verification">{reviewBadge(d.waba.businessVerification)}</StatusCell>
                  <StatusCell label="Account review">{reviewBadge(d.waba.accountReview)}</StatusCell>
                </dl>
                <p className="mt-3 truncate text-xs text-slate-500">
                  WABA {d.waba.wabaName ? `${d.waba.wabaName} · ` : ''}
                  <span className="font-mono">{d.waba.wabaId}</span>
                  {d.waba.lastSyncAt && ` · checked with Meta ${relativeTime(d.waba.lastSyncAt)}`}
                </p>
              </Card>

              <Card className="flex flex-col p-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="text-base font-medium text-ink">Health</h2>
                  <Button variant="ghost" loading={query.isFetching} onClick={() => void query.refetch()} aria-label="Refresh health">
                    {!query.isFetching && <RefreshCw className="size-4" strokeWidth={1.5} />} Refresh
                  </Button>
                </div>
                {d.health.issues.length === 0 ? (
                  <p className="flex items-center gap-2 text-sm text-emerald-700">
                    <CheckCircle2 className="size-4" /> No issues reported by Meta.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {d.health.issues.map((issue, i) => (
                      <li key={i} className="flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} />
                        <span>
                          <strong className="font-medium">{issue.entity}:</strong> {issue.message}
                          {issue.solution && <span className="block text-amber-800">{issue.solution}</span>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-auto pt-4">
                  <p className="text-sm font-medium text-ink">
                    Broadcast limit: {d.limits.tier ? (TIER_LABEL[d.limits.tier] ?? words(d.limits.tier)) : 'Unknown'} <span className="font-normal text-slate-500">customers / 24h</span>
                  </p>
                  <Meter
                    label="Broadcast limit used in the last 24 hours"
                    used={d.limits.used}
                    limit={d.limits.unlimited ? null : d.limits.limit}
                    caption={d.limits.unlimited ? `${num(d.limits.used)} used, no limit` : d.limits.limit === null ? `${num(d.limits.used)} used` : `${num(d.limits.used)} used · ${num(d.limits.remaining ?? 0)} left`}
                  />
                  <p className="mt-1 text-xs text-slate-500">{d.health.lastWebhookAt ? `Last event from WhatsApp ${relativeTime(d.health.lastWebhookAt)}` : 'No events received from WhatsApp yet'}</p>
                </div>
              </Card>
            </section>
          )}

          <section aria-label="Now" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <MetricCard icon={MessageSquare} tone="sky" label="Replies received" value={o.messages.received} hint={`${num(o.conversationsWeek)} chats active ${r.period}`} to={`${base}/inbox?v=all`} />
            <MetricCard icon={Clock} tone="amber" label="Open chats" value={o.openChats} hint="Inside the 24-hour window" to={`${base}/inbox`} />
            <MetricCard icon={Zap} tone="violet" label="Automations live" value={live} hint={live ? automations(o) : 'No flows, reminders or triggers are on'} to={`${base}/flows`} />
          </section>

          <div className="grid grid-cols-1 items-stretch gap-6 xl:grid-cols-3">
            <Widget title={`Delivery, ${r.short.toLowerCase()}`} action={o.messages.failed > 0 && can('conversations:view_all') ? <WidgetLink to={`${base}/analytics`}>See failures</WidgetLink> : undefined}>
              {o.messages.sent === 0 && o.messages.failed === 0 ? <EmptyWidget icon={Send} text={`Nothing sent ${r.period}.`} /> : <DeliveryLadder m={o.messages} />}
            </Widget>
          <Widget title="Customers" className="xl:col-span-2" action={<WidgetLink to={`${base}/audience`}>Open audience</WidgetLink>}>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <MiniStat label="Total contacts" value={num(o.customers.total)} />
              <MiniStat label="New contacts" value={num(o.customers.new)} hint={change(o.customers.new, o.customers.prevNew, range)} />
              <MiniStat label="Messaged you" value={num(o.customers.active)} hint={r.period.replace(/^in the /, '').replace(/^./, (c) => c.toUpperCase())} />
              <MiniStat label="Opted out" value={num(o.customers.optedOut)} tone={o.customers.optedOut ? 'text-red-600' : undefined} />
            </div>
            {o.customers.total > 0 && <StageBars stages={o.customers.stages} total={o.customers.total} />}
          </Widget>
          </div>

          <div className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 xl:grid-cols-3">
            <Widget title="Templates" action={<WidgetLink to={`${base}/templates`}>Open</WidgetLink>}>
              <p className="text-2xl leading-8 font-medium text-ink tabular-nums">
                {num(d.limits.templates.approved)} <span className="text-sm font-normal text-slate-500">approved</span>
              </p>
              <Rows>
                <Row label="In review">{num(d.limits.templates.pending)}</Row>
                <Row label="Rejected">{num(d.limits.templates.rejected)}</Row>
                <Row label="Meta quota">
                  {num(d.limits.templates.total)} of {num(d.limits.templates.quota)}
                </Row>
              </Rows>
            </Widget>
            <Widget title="Automations" action={<WidgetLink to={`${base}/reminders`}>Date reminders</WidgetLink>}>
              <p className="text-2xl leading-8 font-medium text-ink tabular-nums">
                {num(o.remindersDue)} <span className="text-sm font-normal text-slate-500">reminders due in 7 days</span>
              </p>
              <Rows>
                <Row label="Live reminders">{num(o.activeReminders)}</Row>
                <Row label="Live flows">{num(o.activeFlows)}</Row>
                <Row label="Keyword triggers">{num(o.keywordTriggers)}</Row>
                <Row label="Broadcasts running or scheduled">{num(o.campaignsRunning)}</Row>
              </Rows>
            </Widget>
            <Widget title="Plan" action={<WidgetLink to={`${base}/billing`}>Billing</WidgetLink>}>
              <p className="flex items-center gap-3 text-2xl leading-8 font-medium text-ink">
                {d.profile.plan.name}
                <StatusBadge status={d.profile.plan.status === 'expired' ? 'failed' : d.profile.plan.status} label={d.profile.plan.status === 'trialing' ? 'Trial' : words(d.profile.plan.status)} />
              </p>
              <Rows>
                <Row label={d.profile.plan.status === 'trialing' ? 'Trial ends' : 'Renews or ends'}>{formatDate(d.profile.plan.trialEndsAt ?? d.profile.plan.renewsAt)}</Row>
                <Row label="Business">{d.profile.businessName}</Row>
                {can('workspace:update') && (
                  <Row label="Profile">
                    <WidgetLink to={`${base}/settings`}>Edit</WidgetLink>
                  </Row>
                )}
              </Rows>
            </Widget>
          </div>

          <Widget title="Connectors" action={<WidgetLink to={`${base}/integrations`}>All integrations</WidgetLink>}>
            <ul className="grid grid-cols-1 gap-x-8 gap-y-1 md:grid-cols-2">
              {d.connectors.map((c) => {
                const Icon = CONNECTOR_ICON[c.key] ?? Blocks;
                return (
                  <li key={c.key} className="flex min-w-0 items-center gap-3 py-2">
                    <Icon className="size-[18px] shrink-0 text-slate-500" strokeWidth={1.5} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">{c.name}</p>
                      <p className="truncate text-sm text-slate-500" title={c.detail}>
                        {c.detail}
                      </p>
                    </div>
                    {c.connected && <StatusBadge status="connected" />}
                    <WidgetLink to={`${base}/${c.path}`}>{c.connected ? 'Manage' : 'Set up'}</WidgetLink>
                  </li>
                );
              })}
            </ul>
          </Widget>
        </div>
      )}
    </>
  );
}

const StatusCell = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="mb-1 truncate text-xs text-slate-500">{label}</dt>
    <dd>{children}</dd>
  </div>
);

function MiniStat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-4 py-3">
      <p className="text-sm text-slate-500">{label}</p>
      <p className={cn('mt-1 text-2xl leading-8 font-medium text-ink tabular-nums', tone)}>{value}</p>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Contacts per lifecycle stage, as one stacked bar with a legend. */
function StageBars({ stages, total }: { stages: { stage: string; count: number }[]; total: number }) {
  const { workspace } = useWorkspace();
  const defs = useStages(workspace.id);
  const info = (key: string) => defs.data?.find((s) => s.key === key);
  const rows = stages.slice(0, 6);
  return (
    <div className="mt-5">
      <p className="mb-2 text-sm font-medium text-ink">By lifecycle stage</p>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100">
        {rows.map((s) => (
          <div key={s.stage} className={cn('h-full', STAGE_TONE[info(s.stage)?.color ?? 'gray'].dot)} style={{ width: `${(s.count / total) * 100}%` }} title={`${info(s.stage)?.name ?? 'No stage'}: ${s.count}`} />
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
        {rows.map((s) => (
          <li key={s.stage} className="flex items-center gap-2">
            <span className={cn('size-2 rounded-full', STAGE_TONE[info(s.stage)?.color ?? 'gray'].dot)} />
            <span className="text-slate-600">{info(s.stage)?.name ?? (s.stage === 'none' ? 'No stage' : words(s.stage))}</span>
            <span className="font-medium text-ink tabular-nums">{num(s.count)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EmptyWidget({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
      <span className="rounded-full bg-slate-100 p-3 text-slate-400">
        <Icon className="size-5" strokeWidth={1.5} />
      </span>
      <p className="max-w-xs text-sm text-slate-500">{text}</p>
    </div>
  );
}

function automations(o: DashboardData['overview']): string {
  const part = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  return [...part(o.activeFlows, 'flow'), ...part(o.activeReminders, 'reminder'), ...part(o.keywordTriggers, 'keyword trigger'), ...part(o.campaignsRunning, 'broadcast')].join(', ');
}

function spendHint(x: DashboardSummary | undefined, allowed: boolean): string {
  if (!x) return 'Could not be loaded';
  if (!allowed) return 'Only managers can see spend';
  if (!x.spend) return 'Connect WhatsApp to see spend';
  if (!x.spend.costAvailable) return 'Meta sends no cost for this account';
  return `${moneyIn(x.spend.currency)(x.spend.yesterday)} yesterday, charged by Meta`;
}

function SummaryCharts({ d, x, range, loading, canSpend }: { d: DashboardData; x?: DashboardSummary; range: DashboardRange; loading: boolean; canSpend: boolean }) {
  const spend = x?.spend;
  const money = moneyIn(spend?.currency);
  const first = d.trend[0]?.day;
  const last = d.trend.at(-1)?.day;
  const days = first && last ? rangeText(first, last) : undefined;
  const spendDays = spend?.series.length ? rangeText(spend.series[0]!.date, spend.series.at(-1)!.date) : days;
  const noSpend = !canSpend ? 'Only managers can see spend.' : !spend ? (x ? 'Connect WhatsApp to see what Meta charges.' : 'Could not be loaded.') : !spend.costAvailable ? 'Meta sends no cost for this account.' : spend.total <= 0 ? 'Meta charged nothing in this period.' : null;
  const leadRange = x ? rangeText(x.range.from, x.range.to) : RANGE_LABEL[range].short;
  return (
    <>
      <div className="grid grid-cols-1 items-stretch gap-6 xl:grid-cols-3">
        <ChartCard title="Messages" unit="Messages per day" range={days} className="xl:col-span-2" empty={d.trend.every((t) => !t.sent && !t.received) && 'No messages yet in this period.'}>
          <MirrorChart days={d.trend} />
        </ChartCard>
        <ChartCard title="Lead funnel" unit="New leads and how far they got" range={leadRange} empty={!loading && (!x ? 'Could not be loaded.' : x.leads.total === 0 ? 'No new leads in this period.' : null)}>
          {x ? <Bars share rows={x.leads.funnel.map((f) => ({ key: f.step, label: f.step, value: f.value }))} /> : <Skeleton className="h-56 w-full" />}
        </ChartCard>
      </div>
      <div className="grid grid-cols-1 items-stretch gap-6 xl:grid-cols-3">
        <ChartCard title="Spend" unit={`Charged by Meta per day${spend?.currency ? `, in ${spend.currency}` : ''}`} range={spendDays} className="xl:col-span-2" empty={!loading && noSpend}>
          {spend ? <CostColumns series={spend.series} money={money} format={LABELS.daily.format} column="Day" /> : <Skeleton className="h-56 w-full" />}
        </ChartCard>
        <ChartCard title="Spend by category" unit="Share of the Meta charges" range={spendDays} empty={!loading && noSpend}>
          {spend ? <Donut slices={categorySlices(spend.byCategory)} format={money} centerLabel="Total" /> : <Skeleton className="mx-auto size-44 rounded-full" />}
        </ChartCard>
      </div>
    </>
  );
}

function TodayLists({ x, base, timezone }: { x: DashboardSummary; base: string; timezone: string }) {
  const time = (at: string) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: timezone });
  const day = (at: string) => new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: timezone });
  const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: timezone });
  return (
    <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-3">
      <TodayList
        title="Today's appointments"
        count={x.appointments.count}
        all={`${base}/audience/appointments`}
        empty="No appointments today."
        rows={x.appointments.items.map((a) => ({ id: a.id, to: `${base}/contacts/${a.contactId}`, title: a.name, detail: a.service, side: time(a.startAt) }))}
      />
      <TodayList
        title="Unread chats"
        count={x.unread.count}
        all={`${base}/inbox`}
        empty="Every chat has been read."
        rows={x.unread.items.map((c) => ({ id: c.id, to: `${base}/inbox?c=${c.id}`, title: c.name, detail: c.preview ?? 'New message', side: relativeTime(c.at), badge: c.unread }))}
      />
      <TodayList
        title="Pending follow-ups"
        count={x.followUps.count}
        all={`${base}/audience/follow-ups`}
        empty="Nothing to follow up today."
        rows={x.followUps.items.map((f) => ({ id: f.id, to: `${base}/contacts/${f.contactId}`, title: f.name, detail: f.note || 'Follow-up', side: day(f.dueAt) === today ? time(f.dueAt) : day(f.dueAt), late: new Date(f.dueAt) < new Date() }))}
      />
    </div>
  );
}

function TodayList({ title, count, all, empty, rows }: { title: string; count: number; all: string; empty: string; rows: { id: string; to: string; title: string; detail: string; side: string; badge?: number; late?: boolean }[] }) {
  return (
    <Widget title={`${title}${count ? ` (${num(count)})` : ''}`} action={<WidgetLink to={all}>See all</WidgetLink>}>
      {rows.length === 0 ? (
        <p className="flex flex-1 items-center justify-center py-8 text-sm text-slate-500">{empty}</p>
      ) : (
        <ul className="-mx-5 -mb-5 divide-y divide-slate-100 border-t border-slate-100">
          {rows.map((row) => (
            <li key={row.id}>
              <Link to={row.to} className="flex items-center gap-3 px-5 py-2.5 text-sm transition-colors hover:bg-slate-50">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xs font-medium text-brand-700">{initials(row.title)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{row.title}</span>
                  <span className="block truncate text-slate-500">{row.detail}</span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1 text-xs tabular-nums">
                  <span className={row.late ? 'text-red-600' : 'text-slate-500'}>{row.late ? `Late, ${row.side}` : row.side}</span>
                  {row.badge ? <span className="rounded-full bg-brand-600 px-1.5 text-white">{row.badge}</span> : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

const COLUMNS = [
  { key: 'enquiries', title: 'New enquiry', icon: UserPlus, tone: 'bg-sky-600', bar: 'bg-sky-500', path: 'audience' },
  { key: 'followUps', title: 'In follow-up', icon: AlarmClock, tone: 'bg-amber-600', bar: 'bg-amber-500', path: 'audience/follow-ups' },
  { key: 'booked', title: 'Booked', icon: CalendarCheck, tone: 'bg-emerald-600', bar: 'bg-emerald-500', path: 'audience/appointments' },
] as const;

/** Where customers are now, left to right. Cards open the customer. */
function Journey({ x, base, timezone, period }: { x: DashboardSummary; base: string; timezone: string; period: string }) {
  const when = (at: string) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: timezone });
  const line = (key: (typeof COLUMNS)[number]['key'], c: JourneyCard) => (key === 'enquiries' ? `Came in ${when(c.at)}` : key === 'followUps' ? `${new Date(c.at) < new Date() ? 'Was due' : 'Due'} ${when(c.at)}` : `${when(c.at)}, ${c.service}`);
  const empty = { enquiries: `No new enquiries ${period}.`, followUps: 'No open follow-ups.', booked: 'No upcoming appointments.' };
  return (
    <section aria-label="Customer journey">
      <h2 className="mb-3 text-base font-medium text-ink">Customer journey</h2>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto_1fr_auto_1fr] lg:gap-0">
        {COLUMNS.map((c, i) => {
          const col = x.journey[c.key];
          return (
            <Fragment key={c.key}>
              {i > 0 && (
                <div className="flex items-center justify-center" aria-hidden>
                  <svg className="hidden h-6 w-10 lg:block" viewBox="0 0 40 24" fill="none">
                    <path d="M2 12 C14 4 24 20 35 12" className="flow-wire stroke-slate-400" strokeWidth="2" strokeDasharray="5 5" />
                    <path d="M31 7 L37 12 L31 17" className="stroke-slate-400" strokeWidth="2" />
                  </svg>
                  <ArrowDown className="size-4 text-slate-400 lg:hidden" />
                </div>
              )}
              <div className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-slate-200/40 p-3">
                <div className="mb-3 flex items-center gap-2.5 px-1">
                  <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-white shadow-key', c.tone)}>
                    <c.icon className="size-4" strokeWidth={1.75} />
                  </span>
                  <h3 className="flex-1 text-sm font-semibold text-ink">{c.title}</h3>
                  <span className="text-lg font-semibold text-ink">
                    <CountUp value={col.count} />
                  </span>
                </div>
                {col.items.length === 0 ? (
                  <p className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-slate-300 px-3 py-8 text-center text-sm text-slate-500">{empty[c.key]}</p>
                ) : (
                  <ul className="space-y-2">
                    {col.items.map((card) => (
                      <li key={card.contactId}>
                        <Link to={`${base}/contacts/${card.contactId}`} className="relative flex items-center gap-3 overflow-hidden rounded-xl border border-slate-200 bg-surface py-2.5 pr-3 pl-4 shadow-card transition duration-200 hover:-translate-y-0.5 hover:shadow-card-lift">
                          <span className={cn('absolute inset-y-2 left-0 w-1 rounded-r-full', c.bar)} aria-hidden />
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-medium text-slate-700">{initials(card.name)}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-ink">{card.name}</span>
                            <span className="block truncate text-xs text-slate-500">{line(c.key, card)}</span>
                          </span>
                          {card.status && <StatusBadge status={card.status} />}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {col.count > col.items.length && (
                  <Link to={`${base}/${c.path}`} className="mt-2 rounded-lg px-1 py-1 text-sm font-medium text-slate-600 hover:text-ink hover:underline">
                    See all {num(col.count)}
                  </Link>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

const KIND_LABEL: Record<DashboardData['activity'][number]['kind'], string> = { chat: 'Chat', campaign: 'Broadcast', template: 'Template', reminder: 'Date reminder', appointment: 'Appointment' };

function ActivityTable({ items, base }: { items: DashboardData['activity']; base: string }) {
  return (
    <Card className="overflow-hidden">
      <h2 className="px-5 py-4 text-base font-medium text-ink">Recent activity</h2>
      {items.length === 0 ? (
        <EmptyWidget icon={CalendarClock} text="Chats, broadcasts, appointments and reminders show up here as they happen." />
      ) : (
        <table className="w-full table-fixed text-sm">
          <thead className="border-y border-slate-200 bg-slate-50 text-left text-slate-600">
            <tr>
              <th className="px-5 py-2.5 font-medium">Name</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">Details</th>
              <th className="hidden w-36 px-4 py-2.5 font-medium lg:table-cell">Type</th>
              <th className="w-32 px-4 py-2.5 font-medium">Status</th>
              <th className="w-20 px-5 py-2.5 text-right font-medium sm:w-24">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((a) => {
              const Icon = ACTIVITY_ICON[a.kind] ?? MessageSquare;
              return (
                <tr key={a.id} className="relative transition-colors hover:bg-slate-50">
                  <td className="px-5 py-3">
                    <Link to={`${base}/${a.path}`} className="flex items-center gap-2.5 font-medium text-ink after:absolute after:inset-0">
                      <Icon className="size-4 shrink-0 text-slate-500" strokeWidth={1.75} />
                      <span className="truncate">{a.title}</span>
                    </Link>
                  </td>
                  <td className="hidden truncate px-4 py-3 text-slate-600 md:table-cell">{a.detail}</td>
                  <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{KIND_LABEL[a.kind]}</td>
                  <td className="px-4 py-3">{a.status && <StatusBadge status={ACTIVITY_STATUS[a.status] ?? a.status} label={ACTIVITY_WORD[a.status] ?? words(a.status)} />}</td>
                  <td className="px-5 py-3 text-right text-xs whitespace-nowrap text-slate-500 tabular-nums">{relativeTime(a.at)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function AskCard() {
  const [q, setQ] = useState('');
  return (
    <Card className="p-4 sm:p-5">
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          openAssistant(q.trim() || undefined);
          setQ('');
        }}
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
          <Sparkles className="size-[18px]" strokeWidth={1.75} />
        </span>
        <label htmlFor="ask-assistant" className="text-sm font-medium text-ink">
          Help assistant
        </label>
        <Input id="ask-assistant" className="w-full min-w-0 sm:w-auto sm:flex-1" maxLength={500} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Ask how to do something in ${brandName()}, for example: template kaise banaye?`} />
        <Button type="submit">Ask</Button>
      </form>
    </Card>
  );
}

/** Sent (every attempt, failed included), delivered, read: the same ticks people know from WhatsApp, each as a share of what was sent. */
function DeliveryLadder({ m }: { m: DashboardData['overview']['messages'] }) {
  const steps: { status: TickStatus; label: string; value: number }[] = [
    { status: 'sent', label: 'Sent', value: m.sent },
    { status: 'delivered', label: 'Delivered', value: m.delivered },
    { status: 'read', label: 'Read', value: m.read },
  ];
  return (
    <div className="flex flex-1 flex-col justify-between gap-5">
      {steps.map((s) => (
        <div key={s.status}>
          <div className="flex items-center gap-2.5">
            <Ticks status={s.status} />
            <span className="text-sm text-slate-600">{s.label}</span>
            <span className="ml-auto text-xl leading-7 font-medium text-ink tabular-nums">{num(s.value)}</span>
            <span className="w-11 text-right text-sm text-slate-500 tabular-nums">{s.status === 'sent' ? '' : pct(s.value, m.sent)}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
            <div className={cn('h-full rounded-full', s.status === 'read' ? 'bg-read' : s.status === 'delivered' ? 'bg-slate-500' : 'bg-slate-400')} style={{ width: `${m.sent ? (s.value / m.sent) * 100 : 0}%` }} />
          </div>
        </div>
      ))}
      <dl className="flex justify-between gap-4 border-t border-slate-200 pt-4 text-sm">
        <div className="flex items-center gap-2">
          <Ticks status="failed" className={m.failed ? '' : 'opacity-40'} />
          <dt className={m.failed ? 'text-red-600' : 'text-slate-500'}>Failed</dt>
          <dd className={cn('font-medium tabular-nums', m.failed ? 'text-red-600' : 'text-ink')}>
            {num(m.failed)}
            {m.failed > 0 && <span className="ml-1 font-normal">({pct(m.failed, m.sent)})</span>}
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <dt className="text-slate-500">Received</dt>
          <dd className="font-medium text-ink tabular-nums">{num(m.received)}</dd>
        </div>
      </dl>
    </div>
  );
}

function Widget({ title, action, className, children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Card className={cn('flex min-w-0 flex-col p-5', className)}>
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-base font-medium text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

const WidgetLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="shrink-0 text-sm font-medium text-brand-700 hover:underline">
    {children}
  </Link>
);

const Rows = ({ children }: { children: ReactNode }) => <dl className="mt-4 space-y-2.5 text-sm">{children}</dl>;
const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center justify-between gap-3">
    <dt className="shrink-0 text-slate-500">{label}</dt>
    <dd className="min-w-0 text-right break-words text-slate-800 tabular-nums">{children}</dd>
  </div>
);

function Meter({ label, used, limit, caption }: { label: string; used: number; limit: number | null; caption: string }) {
  const ratio = limit ? Math.min(1, used / limit) : 0;
  return (
    <div className="mt-3">
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" role="meter" aria-label={label} aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit ?? undefined}>
        {limit !== null && <div className={cn('h-full rounded-full', ratio >= 1 ? 'bg-red-500' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-brand-600')} style={{ width: `${Math.max(ratio * 100, used > 0 ? 2 : 0)}%` }} />}
      </div>
      <p className="mt-1.5 text-sm text-slate-600">{caption}</p>
    </div>
  );
}

function SetupCard({ base, contacts, canConnect }: { base: string; contacts: number; canConnect: boolean }) {
  const step = (done: boolean, title: string, description: string, action?: ReactNode) => (
    <li className="flex items-start gap-3 px-5 py-3.5">
      {done ? <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" /> : <Circle className="mt-0.5 size-5 text-slate-300" />}
      <div className="min-w-0 flex-1">
        <p className={done ? 'text-sm font-medium text-slate-500 line-through' : 'text-sm font-medium text-slate-800'}>{title}</p>
        <p className="mt-0.5 text-sm text-slate-500">{description}</p>
      </div>
      {action}
    </li>
  );
  const done = 1 + (contacts > 0 ? 1 : 0);
  return (
    <Card className="overflow-hidden border-brand-200">
      <div className="flex flex-wrap items-center gap-4 border-b border-brand-100 bg-brand-50 px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-ink">Finish setting up</h2>
          <p className="mt-0.5 text-sm text-slate-600">Connect your WhatsApp Business number to start messaging customers.</p>
          <div className="mt-3 flex items-center gap-3">
            <div className="h-2 w-48 max-w-full overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuemin={0} aria-valuemax={3} aria-valuenow={done} aria-label="Setup progress">
              <div className="h-full rounded-full bg-brand-600" style={{ width: `${(done / 3) * 100}%` }} />
            </div>
            <span className="text-sm font-medium text-slate-700 tabular-nums">{done} of 3 done</span>
          </div>
        </div>
        {canConnect && (
          <Link to={`${base}/whatsapp`} className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-700">
            Connect WhatsApp
          </Link>
        )}
      </div>
      <ul className="divide-y divide-slate-100">
        {step(true, 'Create your workspace', 'Business details, timezone and currency.')}
        {step(false, 'Connect your WhatsApp Business number', 'Link the number your customers already message.')}
        {step(contacts > 0, 'Import your contacts', contacts > 0 ? `${contacts} contact(s) in this workspace.` : 'Upload a CSV of customers with tags and consent.', contacts === 0 ? <WidgetLink to={`${base}/audience`}>Import</WidgetLink> : undefined)}
      </ul>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Card key={i} className="space-y-3 p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-16" />
            <Skeleton className="h-4 w-32" />
          </Card>
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="space-y-4 p-5 xl:col-span-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-[320px] w-full" />
        </Card>
        <Card className="space-y-4 p-5">
          <Skeleton className="h-5 w-32" />
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </Card>
      </div>
    </div>
  );
}
