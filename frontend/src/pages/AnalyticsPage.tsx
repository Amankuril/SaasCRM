import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarCheck, CalendarX, CheckCheck, Download, Eye, IndianRupee, Percent, PhoneCall, PhoneIncoming, PhoneMissed, Printer, Reply, Send, Timer, TriangleAlert, Trophy, UserPlus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Bars, ChartCard, MetricCard, num } from '../components/charts';
import { DatePicker } from '../components/DateTimePicker';
import { TrendChart } from '../components/TrendChart';
import { Alert, Button, Card, Field, LoadError, PageHeader, Spinner, cn, errorMessage } from '../components/ui';
import { api, type Analytics, type AnalyticsDetails, type DurationStats } from '../lib/api';
import { formatDate } from '../lib/options';
import { useWorkspace } from '../layouts/workspaceContext';
import { MAX_DAYS, shiftDay, spanDays, todayIn } from './reports/pricingShared';
import { moneyIn, rangeText } from './reports/spend';

/** A share the server worked out. */
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);

export function duration(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = ms / 3_600_000;
  if (h < 48) return `${h.toFixed(h < 10 ? 1 : 0)}h`;
  return `${Math.round(h / 24)}d`;
}

type Preset = '7' | '30' | '90' | 'custom';

export function AnalyticsPage() {
  const { workspace } = useWorkspace();
  const today = todayIn(workspace.timezone);
  const [preset, setPreset] = useState<Preset>('30');
  const [custom, setCustom] = useState({ from: shiftDay(today, -29), to: today });
  const { from, to } = preset === 'custom' ? custom : { from: shiftDay(today, 1 - Number(preset)), to: today };
  const invalid = !from || !to ? 'Pick both dates.' : from > to ? 'The start date must be on or before the end date.' : spanDays(from, to) > MAX_DAYS ? `Choose at most ${MAX_DAYS} days.` : null;
  const path = `/workspaces/${workspace.id}/analytics`;
  const range = `from=${from}&to=${to}`;
  const query = useQuery({ queryKey: ['analytics', workspace.id, from, to], queryFn: () => api.get<Analytics>(`${path}?${range}`), enabled: !invalid });
  const details = useQuery({ queryKey: ['analytics', workspace.id, 'details', from, to], queryFn: () => api.get<AnalyticsDetails>(`${path}/details?${range}`), enabled: !invalid });
  const csv = useMutation({ mutationFn: () => api.download(`${path}/export?${range}`, `analytics-${from}-to-${to}.csv`) });
  const ready = !!query.data && !!details.data;

  return (
    <>
      <PageHeader
        title="Analytics"
        description={`Messages, campaigns, leads, calls and appointments${invalid ? '' : `, ${rangeText(from, to)}`}`}
        actions={
          <div className="no-print flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg bg-slate-200/60 p-0.5 text-sm" role="group" aria-label="Date range">
              {(['7', '30', '90', 'custom'] as const).map((d) => (
                <button key={d} type="button" onClick={() => setPreset(d)} aria-pressed={preset === d} className={cn('rounded-md px-3 py-1.5 font-medium', preset === d ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-500')}>
                  {d === 'custom' ? 'Dates' : `${d} days`}
                </button>
              ))}
            </div>
            <Button variant="secondary" onClick={() => csv.mutate()} loading={csv.isPending} disabled={!ready}>
              {!csv.isPending && <Download className="size-4" strokeWidth={1.5} />} CSV
            </Button>
            <Button variant="secondary" onClick={printLight} disabled={!ready}>
              <Printer className="size-4" strokeWidth={1.5} /> PDF
            </Button>
          </div>
        }
      />
      {preset === 'custom' && (
        <Card className="no-print mb-6 flex flex-wrap items-end gap-3 p-4">
          <div className="w-44">
            <Field label="From" htmlFor="an-from">
              <DatePicker id="an-from" value={custom.from} max={custom.to || today} onChange={(v) => setCustom({ ...custom, from: v })} />
            </Field>
          </div>
          <div className="w-44">
            <Field label="To" htmlFor="an-to">
              <DatePicker id="an-to" value={custom.to} min={custom.from} max={today} onChange={(v) => setCustom({ ...custom, to: v })} />
            </Field>
          </div>
          {invalid && <p className="w-full text-xs text-red-600">{invalid}</p>}
        </Card>
      )}
      {csv.error != null && (
        <div className="mb-4">
          <Alert>{errorMessage(csv.error)}</Alert>
        </div>
      )}
      {invalid ? null : query.error || details.error ? (
        <LoadError
          error={query.error ?? details.error}
          onRetry={() => {
            void query.refetch();
            void details.refetch();
          }}
        />
      ) : !query.data || !details.data ? (
        <Spinner />
      ) : (
        <Report data={query.data} details={details.data} range={rangeText(from, to)} />
      )}
    </>
  );
}

/** The browser's print window saves the page as PDF. Paper is white, so dark themes switch for the print. */
function printLight() {
  const root = document.documentElement;
  const theme = root.dataset.theme;
  root.dataset.theme = 'light';
  window.addEventListener('afterprint', () => (root.dataset.theme = theme), { once: true });
  window.print();
}

const talkTime = (seconds: number) => (seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`);
const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '—');

function Report({ data: a, details: d, range }: { data: Analytics; details: AnalyticsDetails; range: string }) {
  const { workspace } = useWorkspace();
  const sent = a.messages.outbound.total ?? 0;
  const failed = a.messages.outbound.failed ?? 0;
  const read = a.messages.outbound.read ?? 0;
  const delivered = (a.messages.outbound.delivered ?? 0) + read;
  const money = moneyIn(d.currency);
  const cost = (v: number | null | undefined) => (d.spend === null || v == null ? '—' : money(v));
  const campaignCost = (id: string) => (d.spend === null ? null : (d.campaignCosts[id] ?? 0));
  return (
    <div className="space-y-8">
      <Section title="Messages">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
          <MetricCard icon={Send} tone="green" label="Sent" value={sent} hint={`${num(a.messages.inbound)} received`} />
          <MetricCard icon={CheckCheck} tone="sky" label="Delivered" value={delivered} hint={`${share(delivered, sent)} of sent`} />
          <MetricCard icon={Eye} tone="indigo" label="Read" value={read} hint={`${share(read, delivered)} of delivered`} />
          <MetricCard icon={Reply} tone="violet" label="Customers who replied" value={d.customers.replied} hint={`${share(d.customers.replied, d.customers.messaged)} of ${num(d.customers.messaged)} messaged`} />
          <MetricCard icon={TriangleAlert} tone="red" label="Failed" value={failed} hint={`${share(failed, sent)} of sent`} />
          <MetricCard icon={IndianRupee} tone="pink" label="Spend" value={d.spend} format={money} hint={d.spend === null ? 'Meta sends no cost for this account' : 'Charged by Meta'} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <ChartCard title="Messages per day" unit="Number of messages" range={range} className="lg:col-span-2" empty={sent + a.messages.inbound === 0 && 'No messages in this period.'}>
            <TrendChart
              title="Messages per day"
              days={a.messages.daily.map((x) => x.day)}
              series={[
                { key: 'outbound', label: 'Sent', color: 'var(--chart-1)', values: a.messages.daily.map((x) => x.outbound) },
                { key: 'inbound', label: 'Received', color: 'var(--chart-2)', values: a.messages.daily.map((x) => x.inbound) },
              ]}
            />
          </ChartCard>
          <ChartCard title="Why messages failed" unit="Number of messages, reason given by WhatsApp" range={range} empty={d.failures.length === 0 && 'No failed messages in this period.'}>
            <Bars rows={d.failures.map((f) => ({ key: `${f.code}-${f.reason}`, label: f.reason, value: f.count, note: f.code ? `code ${f.code}` : undefined }))} />
          </ChartCard>
        </div>
      </Section>

      <Section title="Campaigns and templates">
        <ChartCard title="Read rate by campaign" unit="Percent of delivered messages that were read" range={range} empty={a.campaigns.every((c) => c.delivered === 0) && 'No campaign messages were delivered in this period.'}>
          <Bars
            rows={a.campaigns
              .filter((c) => c.delivered > 0)
              .slice(0, 8)
              .map((c) => ({ key: c.id, label: c.name, value: Math.round((c.read / c.delivered) * 100), note: `${num(c.read)} of ${num(c.delivered)}` }))}
            format={(n) => `${n}%`}
          />
        </ChartCard>
        {a.campaigns.length > 0 && (
          <Table head={['Campaign', 'Launched', 'Recipients', 'Delivered', 'Read', 'Replied', 'Failed', 'Cost', 'Cost per reply']}>
            {a.campaigns.map((c) => {
              const spent = campaignCost(c.id);
              return (
                <tr key={c.id}>
                  <td className="px-4 py-2">
                    <Link to={`/w/${workspace.id}/broadcast/campaigns/${c.id}`} className="font-medium text-slate-800 hover:underline">
                      {c.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2 text-xs whitespace-nowrap text-slate-500">{formatDate(c.launchedAt)}</td>
                  <Num>{num(c.total - c.skipped)}</Num>
                  <Num>{num(c.delivered)}</Num>
                  <Num>{num(c.read)}</Num>
                  <Num>{num(c.replied)}</Num>
                  <Num>{num(c.failed)}</Num>
                  <Num>{cost(spent)}</Num>
                  <Num>{c.replied && spent ? cost(spent / c.replied) : '—'}</Num>
                </tr>
              );
            })}
          </Table>
        )}
        {d.templates.length === 0 ? (
          <Empty>No template messages in this period.</Empty>
        ) : (
          <Table head={['Template', 'Sent', 'Delivered', 'Read', 'Read rate', 'Failed', 'Cost', 'Cost per read']}>
            {d.templates.map((t) => (
              <tr key={t.id}>
                <td className="px-4 py-2 font-medium text-slate-800">{t.name}</td>
                <Num>{num(t.sent)}</Num>
                <Num>{num(t.delivered)}</Num>
                <Num>{num(t.read)}</Num>
                <Num>{share(t.read, t.delivered)}</Num>
                <Num>{num(t.failed)}</Num>
                <Num>{cost(t.cost)}</Num>
                <Num>{cost(t.costPerRead)}</Num>
              </tr>
            ))}
          </Table>
        )}
        <p className="text-xs text-slate-500">Costs per campaign and template are worked out from Meta&apos;s average price for that day and country.</p>
      </Section>

      <Section title="Leads">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <MetricCard icon={UserPlus} tone="violet" label="New leads" value={d.leads.total} hint={`${num(a.contacts.total)} customers in total`} />
          <MetricCard icon={Trophy} tone="green" label="Won" value={d.leads.won} hint="New leads that became paying customers" />
          <MetricCard icon={Percent} tone="sky" label="Conversion" value={d.leads.conversion === null ? null : Math.round(d.leads.conversion * 100)} format={(n) => `${n}%`} hint="Won, of the new leads in this period" />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Lead funnel" unit="Number of new leads" range={range} empty={d.leads.total === 0 && 'No new leads in this period.'}>
            <Bars share rows={d.leads.funnel.map((f) => ({ key: f.step, label: f.step, value: f.value }))} />
          </ChartCard>
          <ChartCard title="Where leads come from" unit="Number of new leads" range={range} empty={d.leads.total === 0 && 'No new leads in this period.'}>
            <Bars rows={d.leads.bySource.slice(0, 8).map((x) => ({ key: x.source, label: x.source, value: x.leads, note: `${x.won} won` }))} />
          </ChartCard>
        </div>
      </Section>

      <Section title="Calls">
        {!d.calls ? (
          <Empty>No calls yet. They appear here once the calling app is connected under Calling.</Empty>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricCard icon={PhoneCall} tone="amber" label="Calls" value={d.calls.total} hint="Incoming and outgoing" />
              <MetricCard icon={PhoneIncoming} tone="green" label="Connected" value={d.calls.connected} hint={`${share(d.calls.connected, d.calls.total)} of calls`} />
              <MetricCard icon={PhoneMissed} tone="red" label="Missed" value={d.calls.missed} hint={`${share(d.calls.missed, d.calls.total)} of calls`} />
              <MetricCard icon={Timer} tone="indigo" label="Average call" value={d.calls.connected ? Math.round(d.calls.talkSeconds / d.calls.connected) : null} format={(n) => talkTime(Math.round(n))} hint={`${talkTime(d.calls.talkSeconds)} talked in total`} />
            </div>
            <ChartCard title="Calls per day" unit="Number of calls" range={range} empty={d.calls.total === 0 && 'No calls in this period.'}>
              <TrendChart
                title="Calls per day"
                days={d.calls.daily.map((x) => x.day)}
                series={[
                  { key: 'connected', label: 'Connected', color: 'var(--chart-1)', values: d.calls.daily.map((x) => x.connected) },
                  { key: 'missed', label: 'Missed', color: 'var(--chart-5)', values: d.calls.daily.map((x) => x.missed) },
                ]}
              />
            </ChartCard>
            {d.calls.agents.length > 0 && (
              <Table head={['Agent', 'Calls', 'Connected', 'Missed', 'Talk time']}>
                {d.calls.agents.map((x) => (
                  <tr key={x.id}>
                    <td className="px-4 py-2 font-medium text-slate-800">{x.name}</td>
                    <Num>{num(x.calls)}</Num>
                    <Num>{num(x.connected)}</Num>
                    <Num>{num(x.missed)}</Num>
                    <Num>{talkTime(x.talkSeconds)}</Num>
                  </tr>
                ))}
              </Table>
            )}
          </>
        )}
      </Section>

      <Section title="Appointments and orders">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricCard icon={CalendarCheck} tone="sky" label="Appointments" value={d.appointments.total} hint={`${num(d.appointments.open)} still open`} />
          <MetricCard icon={CheckCheck} tone="green" label="Completed" value={d.appointments.completed} hint={`${share(d.appointments.completed, d.appointments.total)} of appointments`} />
          <MetricCard icon={CalendarX} tone="amber" label="Cancelled" value={d.appointments.cancelled} hint={`${share(d.appointments.cancelled, d.appointments.total)} of appointments`} />
          <MetricCard icon={TriangleAlert} tone="red" label="No show" value={d.appointments.noShow} hint={`${share(d.appointments.noShow, d.appointments.total)} of appointments`} />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <ChartCard title="Appointments per day" unit="Number of appointments, without cancelled ones" range={range} className="lg:col-span-2" empty={d.appointments.daily.every((x) => x.count === 0) && 'No appointments in this period.'}>
            <TrendChart title="Appointments per day" days={d.appointments.daily.map((x) => x.day)} series={[{ key: 'count', label: 'Appointments', color: 'var(--chart-2)', values: d.appointments.daily.map((x) => x.count) }]} />
          </ChartCard>
          <ChartCard title="Orders" unit={`Number of orders, without cancelled ones${d.orders.sales.length ? ` · Sales ${d.orders.sales.join(' + ')}` : ''}`} range={range} empty={!d.orders.total && 'No orders in this period.'}>
            <TrendChart title="Orders per day" days={d.orders.daily.map((x) => x.day)} series={[{ key: 'count', label: 'Orders', color: 'var(--chart-1)', values: d.orders.daily.map((x) => x.count) }]} />
          </ChartCard>
        </div>
      </Section>

      <Section title="Team inbox">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Open now" value={a.inbox.openNow} hint={`${a.inbox.unassignedOpen} unassigned`} />
          <Stat label="Pending" value={a.inbox.pendingNow} />
          <Stat label="Resolved" value={a.inbox.resolved} />
          <Stat label="First response" value={duration(a.inbox.firstResponse.medianMs)} hint={timing(a.inbox.firstResponse)} />
          <Stat label="Resolution time" value={duration(a.inbox.resolution.medianMs)} hint={timing(a.inbox.resolution)} />
        </div>
        {a.inbox.agents.length > 0 && (
          <Table head={['Teammate', 'Open now', 'Resolved', 'First response (median)']}>
            {a.inbox.agents.map((ag) => (
              <tr key={ag.userId}>
                <td className="px-4 py-2 font-medium text-slate-800">{ag.name}</td>
                <Num>{ag.open}</Num>
                <Num>{ag.resolved}</Num>
                <Num>{duration(ag.firstResponse.medianMs)}</Num>
              </tr>
            ))}
          </Table>
        )}
        <p className="text-xs text-slate-400">First response: time from a conversation opening to a teammate&apos;s first reply (bots and broadcasts don&apos;t count).</p>
      </Section>

      <Section title="Automations">
        {a.automation.length === 0 ? (
          <Empty>No flow runs in this period.</Empty>
        ) : (
          <Table head={['Flow', 'Started', 'Completed', 'In progress', 'Exited', 'Failed', 'Goals', 'Where runs stop']}>
            {a.automation.map((f) => (
              <tr key={f.flowId}>
                <td className="px-4 py-2">
                  <Link to={`/w/${workspace.id}/flows/${f.flowId}`} className="font-medium text-slate-800 hover:underline">
                    {f.name}
                  </Link>
                </td>
                <Num>{f.started}</Num>
                <Num>{f.completed}</Num>
                <Num>{f.active}</Num>
                <Num>{f.exited}</Num>
                <Num>{f.failed}</Num>
                <Num>{f.goals}</Num>
                <td className="px-4 py-2 text-xs text-slate-500">
                  {f.dropOffs.length === 0
                    ? '—'
                    : f.dropOffs.map((d) => (
                        <p key={`${d.nodeId}-${d.status}`} className="truncate" title={d.label ?? undefined}>
                          {d.count}× {d.status} at {d.label ? `"${d.label.slice(0, 30)}"` : d.type}
                        </p>
                      ))}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Section>

      <Section title="AI agent">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="AI answers attempted" value={a.ai.total} />
          <Stat label="Resolved by AI" value={pct(a.ai.resolvedRate)} hint={`${a.ai.answered} answered`} />
          <Stat label="Handed to team" value={a.ai.handedOff} />
          <Stat label="Errors / fallbacks" value={a.ai.errors} />
          <Stat label="Avg answer time" value={a.ai.avgLatencyMs === null ? '—' : `${(a.ai.avgLatencyMs / 1000).toFixed(1)}s`} hint={`${((a.ai.inputTokens + a.ai.outputTokens) / 1000).toFixed(1)}k tokens`} />
        </div>
      </Section>
    </div>
  );
}

function timing(s: DurationStats) {
  return s.count ? `avg ${duration(s.avgMs)} · ${s.count} conversation(s)` : 'no data yet';
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value, hint, bad = false }: { label: string; value: ReactNode; hint?: string; bad?: boolean }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-surface p-4 shadow-card">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${bad ? 'text-red-600' : 'text-ink'}`}>{value}</p>
      {hint && <p className={`mt-0.5 text-[11px] ${bad ? 'text-red-600' : 'text-slate-500'}`}>{hint}</p>}
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={h} className={cn('px-4 py-2 font-medium whitespace-nowrap', i > 0 && 'text-right', h === 'Where runs stop' && 'text-left', h === 'Launched' && 'text-left')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </Card>
  );
}

function Num({ children }: { children: ReactNode }) {
  return <td className="px-4 py-2 text-right text-slate-700 tabular-nums">{children}</td>;
}

function Empty({ children }: { children: ReactNode }) {
  return <Card className="p-6 text-center text-sm text-slate-500">{children}</Card>;
}
