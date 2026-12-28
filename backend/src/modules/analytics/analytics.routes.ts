import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { csvCell } from '../../lib/csv.js';
import { badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { AiUsage } from '../ai/ai.model.js';
import { User } from '../auth/user.model.js';
import { Campaign } from '../campaigns/campaign.model.js';
import { campaignStats } from '../campaigns/campaign.service.js';
import { IN_AUDIENCE, Contact } from '../contacts/contact.model.js';
import { Flow, FlowExecution } from '../flows/flow.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { Message } from '../messages/message.model.js';
import { summarizeOutbound } from '../messages/outboundStats.js';
import { addDays, daysBetween, isRealDate, localDate, zonedToUtc } from '../reminders/schedule.js';
import { ConversationCycle } from './analytics.model.js';
import { buildAnalyticsDetails, type Period } from './details.service.js';

const MAX_DAYS = 365;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.').refine(isRealDate, 'Not a real date.');
const querySchema = z.object({ days: z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Use 7, 30 or 90.').default(30), from: day.optional(), to: day.optional() });

/** Whole local days: from/to when given, else the last `days` days including today. */
function readPeriod(raw: unknown, timezone: string): Period & { days: number } {
  const q = parse(querySchema, raw);
  const to = q.to ?? localDate(new Date(), timezone);
  const from = q.from ?? addDays(to, 1 - q.days);
  if (from > to) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { from: ['The start date must be on or before the end date.'] });
  const days = daysBetween(from, to) + 1;
  if (days > MAX_DAYS) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { from: [`Choose at most ${MAX_DAYS} days.`] });
  return { from, to, days, since: zonedToUtc(from, '00:00', timezone), until: zonedToUtc(addDays(to, 1), '00:00', timezone) };
}

function stats(values: number[]) {
  if (!values.length) return { count: 0, avgMs: null, medianMs: null };
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    count: values.length,
    avgMs: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    medianMs: sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2),
  };
}

/**
 * Workspace reports, computed from stored rows (messages, cycles, executions,
 * AI usage, campaign recipients), never from client-side counters.
 */
export async function buildAnalytics(workspaceId: Types.ObjectId, timezone: string, { from, days, since, until }: Period & { days: number }) {
  const range = { $gte: since, $lt: until };

  const [messageRows, dailyRows, contactsTotal, contactsNew, openNow, pendingNow, unassignedOpen, cycles, liveReplies, workloadRows] = await Promise.all([
    Message.aggregate<{ _id: { direction: string; status: string }; n: number }>([
      { $match: { workspaceId, createdAt: range } },
      { $group: { _id: { direction: '$direction', status: '$status' }, n: { $sum: 1 } } },
    ]),
    Message.aggregate<{ _id: { day: string; direction: string }; n: number }>([
      { $match: { workspaceId, createdAt: range } },
      { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } }, direction: '$direction' }, n: { $sum: 1 } } },
    ]),
    Contact.countDocuments({ workspaceId, ...IN_AUDIENCE }),
    Contact.countDocuments({ workspaceId, ...IN_AUDIENCE, createdAt: range }),
    Conversation.countDocuments({ workspaceId, status: 'open' }),
    Conversation.countDocuments({ workspaceId, status: 'pending' }),
    Conversation.countDocuments({ workspaceId, status: 'open', assigneeId: null }),
    ConversationCycle.find({ workspaceId, resolvedAt: range }).lean(),
    // Still-open conversations that already got their first reply in the range.
    Conversation.find({ workspaceId, status: { $ne: 'resolved' }, firstReplyAt: range }).select('openedAt firstReplyAt assigneeId').lean(),
    Conversation.aggregate<{ _id: Types.ObjectId | null; open: number }>([
      { $match: { workspaceId, status: { $in: ['open', 'pending'] } } },
      { $group: { _id: '$assigneeId', open: { $sum: 1 } } },
    ]),
  ]);

  // ---- messages ----
  const outbound = { total: 0, queued: 0, submitted: 0, sent: 0, delivered: 0, read: 0, failed: 0 } as Record<string, number>;
  let inbound = 0;
  for (const r of messageRows) {
    if (r._id.direction === 'inbound') inbound += r.n;
    else {
      outbound.total! += r.n;
      outbound[r._id.status] = (outbound[r._id.status] ?? 0) + r.n;
    }
  }
  const { total: _total, ...byStatus } = outbound;
  const out = summarizeOutbound(byStatus);
  const keys = Array.from({ length: days }, (_, i) => addDays(from, i));
  const byDay = new Map(keys.map((k) => [k, { day: k, inbound: 0, outbound: 0 }]));
  for (const r of dailyRows) {
    const row = byDay.get(r._id.day);
    if (row) row[r._id.direction === 'inbound' ? 'inbound' : 'outbound'] += r.n;
  }

  // ---- inbox ----
  const firstResponses = [
    ...cycles.filter((c) => c.firstReplyAt).map((c) => ({ assignee: c.assigneeId?.toString() ?? null, ms: c.firstReplyAt!.getTime() - c.openedAt.getTime() })),
    ...liveReplies.map((c) => ({ assignee: c.assigneeId?.toString() ?? null, ms: c.firstReplyAt!.getTime() - c.openedAt!.getTime() })),
  ].filter((r) => r.ms >= 0);
  const resolutions = cycles.map((c) => ({ assignee: c.assigneeId?.toString() ?? null, ms: c.resolvedAt.getTime() - c.openedAt.getTime() })).filter((r) => r.ms >= 0);

  const agentIds = new Set<string>([...workloadRows.map((w) => w._id?.toString()), ...resolutions.map((r) => r.assignee)].filter((v): v is string => !!v));
  const users = await User.find({ _id: { $in: [...agentIds] } }).select('name').lean();
  const agents = users
    .map((u) => {
      const id = u._id.toString();
      return {
        userId: id,
        name: u.name,
        open: workloadRows.find((w) => w._id?.toString() === id)?.open ?? 0,
        resolved: resolutions.filter((r) => r.assignee === id).length,
        firstResponse: stats(firstResponses.filter((r) => r.assignee === id).map((r) => r.ms)),
      };
    })
    .sort((a, b) => b.resolved - a.resolved || b.open - a.open);

  // ---- campaigns ----
  const campaigns = await Campaign.find({ workspaceId, launchedAt: range }).sort({ launchedAt: -1 }).limit(10).lean();
  const cStats = await campaignStats(workspaceId, campaigns.map((c) => c._id));

  // ---- automation ----
  const [execRows, dropRows] = await Promise.all([
    FlowExecution.aggregate<{ _id: { flowId: Types.ObjectId; status: string }; n: number; goals: number }>([
      { $match: { workspaceId, createdAt: range } },
      { $group: { _id: { flowId: '$flowId', status: '$status' }, n: { $sum: 1 }, goals: { $sum: { $cond: [{ $ifNull: ['$goal', false] }, 1, 0] } } } },
    ]),
    // Where runs stopped without finishing: the step they were on.
    FlowExecution.aggregate<{ _id: { flowId: Types.ObjectId; nodeId: string; status: string }; n: number }>([
      { $match: { workspaceId, createdAt: range, status: { $in: ['failed', 'exited'] } } },
      { $group: { _id: { flowId: '$flowId', nodeId: '$currentNodeId', status: '$status' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 50 },
    ]),
  ]);
  const flowIds = [...new Set(execRows.map((r) => r._id.flowId.toString()))];
  const flows = await Flow.find({ workspaceId, _id: { $in: flowIds } }).select('name draftGraph').lean();
  const automation = flows
    .map((f) => {
      const id = f._id.toString();
      const rows = execRows.filter((r) => r._id.flowId.toString() === id);
      const count = (s: string) => rows.filter((r) => r._id.status === s).reduce((a, r) => a + r.n, 0);
      const nodes = ((f.draftGraph as { nodes?: { id: string; type: string; data?: { text?: string; question?: string } }[] })?.nodes ?? []);
      return {
        flowId: id,
        name: f.name,
        started: rows.reduce((a, r) => a + r.n, 0),
        completed: count('completed'),
        active: count('running') + count('waiting'),
        exited: count('exited'),
        failed: count('failed'),
        goals: rows.reduce((a, r) => a + r.goals, 0),
        dropOffs: dropRows
          .filter((d) => d._id.flowId.toString() === id)
          .slice(0, 3)
          .map((d) => {
            const node = nodes.find((n) => n.id === d._id.nodeId);
            return { nodeId: d._id.nodeId, type: node?.type ?? 'unknown', label: node?.data?.question ?? node?.data?.text ?? null, status: d._id.status, count: d.n };
          }),
      };
    })
    .sort((a, b) => b.started - a.started);

  // ---- AI ----
  const aiRows = await AiUsage.aggregate<{ _id: string; n: number; latency: number; inTok: number; outTok: number }>([
    { $match: { workspaceId, createdAt: range, purpose: { $ne: 'test' } } },
    { $group: { _id: '$outcome', n: { $sum: 1 }, latency: { $sum: '$latencyMs' }, inTok: { $sum: '$inputTokens' }, outTok: { $sum: '$outputTokens' } } },
  ]);
  const aiTotal = aiRows.reduce((a, r) => a + r.n, 0);
  const aiBy = (o: string) => aiRows.find((r) => r._id === o)?.n ?? 0;
  const answeredLatency = aiRows.find((r) => r._id === 'answered');

  return {
    range: { days, since, until, timezone },
    contacts: { total: contactsTotal, new: contactsNew },
    messages: {
      inbound,
      outbound,
      deliveryRate: out.deliveryRate,
      readRate: out.readRate,
      failureRate: out.failureRate,
      daily: [...byDay.values()],
    },
    inbox: {
      openNow,
      pendingNow,
      unassignedOpen,
      resolved: cycles.length,
      firstResponse: stats(firstResponses.map((r) => r.ms)),
      resolution: stats(resolutions.map((r) => r.ms)),
      agents,
    },
    campaigns: campaigns.map((c) => {
      const s = cStats.get(c._id.toString()) ?? {};
      return {
        id: c._id.toString(),
        name: c.name,
        status: c.status,
        launchedAt: c.launchedAt,
        total: s.total ?? 0,
        delivered: (s.delivered ?? 0) + (s.read ?? 0),
        read: s.read ?? 0,
        replied: s.replied ?? 0,
        failed: s.failed ?? 0,
        skipped: s.skipped ?? 0,
      };
    }),
    automation,
    ai: {
      total: aiTotal,
      answered: aiBy('answered'),
      handedOff: aiBy('handoff') + aiBy('escalated') + aiBy('capped'),
      errors: aiBy('error'),
      resolvedRate: aiTotal ? aiBy('answered') / aiTotal : null,
      avgLatencyMs: answeredLatency?.n ? Math.round(answeredLatency.latency / answeredLatency.n) : null,
      inputTokens: aiRows.reduce((a, r) => a + r.inTok, 0),
      outputTokens: aiRows.reduce((a, r) => a + r.outTok, 0),
    },
  };
}

/** Mounted at /api/workspaces/:workspaceId/analytics (workspace already loaded). */
export const analyticsRouter = Router({ mergeParams: true });

analyticsRouter.get('/', requirePermission('conversations:view_all'), async (req, res) => {
  const ws = req.workspace!;
  res.json(await buildAnalytics(ws._id, ws.timezone, readPeriod(req.query, ws.timezone)));
});

/** Leads, calls, appointments, failure reasons and cost per result. */
analyticsRouter.get('/details', requirePermission('conversations:view_all'), async (req, res) => {
  const ws = req.workspace!;
  res.json(await buildAnalyticsDetails(ws, readPeriod(req.query, ws.timezone)));
});

/** Everything on the page as one CSV file, one section per table. */
analyticsRouter.get('/export', requirePermission('conversations:view_all'), async (req, res) => {
  const ws = req.workspace!;
  const p = readPeriod(req.query, ws.timezone);
  const [a, d] = await Promise.all([buildAnalytics(ws._id, ws.timezone, p), buildAnalyticsDetails(ws, p)]);
  const cost = `Cost (${d.currency ?? 'account currency'})`;
  const section = (title: string, head: string[], rows: unknown[][]) => [[title], head, ...rows, []];
  const out = summarizeOutbound(Object.fromEntries(Object.entries(a.messages.outbound).filter(([k]) => k !== 'total')));
  const lines: unknown[][] = [
    ['Analytics', `${p.from} to ${p.to}`, `Timezone ${ws.timezone}`],
    [],
    ...section('Messages', ['Measure', 'Count'], [['Sent', out.attempted], ['Delivered', out.delivered], ['Read', out.read], ['Failed', out.failed], ['Received', a.messages.inbound], ['Customers messaged', d.customers.messaged], ['Customers who replied', d.customers.replied]]),
    ...section('Messages per day', ['Day', 'Sent', 'Received'], a.messages.daily.map((x) => [x.day, x.outbound, x.inbound])),
    ...section('Failed messages', ['Reason', 'Code', 'Count'], d.failures.map((f) => [f.reason, f.code, f.count])),
    ...section('Campaigns', ['Campaign', 'Recipients', 'Delivered', 'Read', 'Replied', 'Failed', cost], a.campaigns.map((c) => [c.name, c.total - c.skipped, c.delivered, c.read, c.replied, c.failed, d.campaignCosts[c.id] ?? ''])),
    ...section('Templates', ['Template', 'Sent', 'Delivered', 'Read', 'Failed', cost], d.templates.map((t) => [t.name, t.sent, t.delivered, t.read, t.failed, t.cost ?? ''])),
    ...section('Lead funnel', ['Step', 'Leads'], d.leads.funnel.map((f) => [f.step, f.value])),
    ...section('Lead sources', ['Source', 'Leads', 'Won'], d.leads.bySource.map((x) => [x.source, x.leads, x.won])),
    ...(d.calls ? section('Calls per agent', ['Agent', 'Calls', 'Connected', 'Missed', 'Talk time (seconds)'], d.calls.agents.map((x) => [x.name, x.calls, x.connected, x.missed, x.talkSeconds])) : []),
    ...section('Appointments', ['Status', 'Count'], [['Open', d.appointments.open], ['Completed', d.appointments.completed], ['Cancelled', d.appointments.cancelled], ['No show', d.appointments.noShow]]),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="analytics-${p.from}-to-${p.to}.csv"`);
  res.send(`\uFEFF${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`);
});
