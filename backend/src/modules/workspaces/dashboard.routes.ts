import { Router } from 'express';
import type { Types } from 'mongoose';
import { requirePermission } from '../../middleware/workspace.js';
import { logger } from '../../lib/logger.js';
import { Appointment } from '../appointments/appointment.model.js';
import { getEntitlements } from '../billing/billing.service.js';
import { Campaign } from '../campaigns/campaign.model.js';
import { Contact } from '../contacts/contact.model.js';
import { ApiKey, WebhookEndpoint } from '../developer/developer.model.js';
import { Flow } from '../flows/flow.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { GoogleAccount, SheetCampaign } from '../integrations/sheets.model.js';
import { Message } from '../messages/message.model.js';
import { outboundStats } from '../messages/outboundStats.js';
import { ReminderRecord, ReminderSend, ReminderSetup } from '../reminders/reminder.model.js';
import { AutoReply } from '../autoreplies/autoReply.model.js';
import { can, type Role } from '../roles.js';
import { MessageTemplate } from '../templates/template.model.js';
import { credentialsOf, getConnection, markConnectionAuthError } from '../whatsapp/connection.service.js';
import { ProviderError, type AccountHealth } from '../whatsapp/provider/types.js';
import { RmIntegration } from '../rmdialer/rm.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { whatsappProvider } from '../whatsapp/provider/index.js';
import { TIER_LIMIT } from '../whatsapp/overview.routes.js';
import { dashboardSummary } from './dashboardSummary.js';

const DAY = 86_400_000;

/** Templates a WhatsApp Business Account can hold: 250 until the business is verified, then 6,000. */
const templateQuota = (verification: string | null) => (verification === 'verified' ? 6_000 : 250);

/** Start of today in the workspace's timezone. */
function startOfToday(timeZone: string): Date {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, Number(p.value)])) as Record<string, number>;
  return new Date(now.getTime() - ((parts.hour! * 60 + parts.minute!) * 60 + parts.second!) * 1000 - now.getMilliseconds());
}

/** Dashboard date filter: today, or the last 7, 30 or 90 days. */
export const RANGES = { today: 1, '7d': 7, '30d': 30, '90d': 90 } as const;
export type RangeKey = keyof typeof RANGES;

/** Start of the range and of the equally long period before it. */
function windowOf(range: RangeKey, timeZone: string) {
  const now = Date.now();
  const since = range === 'today' ? startOfToday(timeZone) : new Date(now - RANGES[range] * DAY);
  const length = now - since.getTime();
  return { since, prevSince: new Date(since.getTime() - length) };
}

async function overview(workspaceId: Types.ObjectId, timeZone: string, range: RangeKey) {
  const now = Date.now();
  const { since, prevSince } = windowOf(range, timeZone);
  const [contacts, conversationsToday, conversationsWeek, out, activeFlows, campaignsRunning, openChats] = await Promise.all([
    Contact.countDocuments({ workspaceId }),
    Conversation.countDocuments({ workspaceId, lastMessageAt: { $gte: startOfToday(timeZone) } }),
    Conversation.countDocuments({ workspaceId, lastMessageAt: { $gte: since } }),
    // Same counting as Analytics: every attempt is "sent", failures included.
    outboundStats(workspaceId, since),
    Flow.countDocuments({ workspaceId, status: 'active' }),
    Campaign.countDocuments({ workspaceId, status: { $in: ['running', 'scheduled'] } }),
    // Open chats: customers inside the 24-hour window, as in the inbox.
    Conversation.countDocuments({ workspaceId, lastInboundAt: { $gte: new Date(now - DAY) } }),
  ]);
  // The period before, for "vs the period before".
  const [prevOut, newContacts, prevNewContacts, activeCustomers, optedOut, activeReminders, remindersDue, received, keywordTriggers, stageRows] = await Promise.all([
    outboundStats(workspaceId, prevSince, since),
    Contact.countDocuments({ workspaceId, createdAt: { $gte: since } }),
    Contact.countDocuments({ workspaceId, createdAt: { $gte: prevSince, $lt: since } }),
    Contact.countDocuments({ workspaceId, lastInboundAt: { $gte: since } }),
    Contact.countDocuments({ workspaceId, 'consent.status': 'opted_out' }),
    ReminderSetup.countDocuments({ workspaceId, status: 'active' }),
    ReminderRecord.countDocuments({ workspaceId, status: 'active', nextRunAt: { $gte: new Date(now), $lte: new Date(now + 7 * DAY) } }),
    Message.countDocuments({ workspaceId, direction: 'inbound', createdAt: { $gte: since } }),
    AutoReply.countDocuments({ workspaceId, active: true }),
    Contact.aggregate<{ _id: string | null; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$lifecycleStage', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
  ]);
  return {
    range,
    since,
    contacts,
    newContacts,
    conversationsToday,
    conversationsWeek,
    openChats,
    messages: { sent: out.attempted, delivered: out.delivered, read: out.read, failed: out.failed, pending: out.pending, deliveryRate: out.deliveryRate, received, prevSent: prevOut.attempted },
    customers: { total: contacts, new: newContacts, prevNew: prevNewContacts, active: activeCustomers, optedOut, stages: stageRows.map((r) => ({ stage: r._id ?? 'none', count: r.n })) },
    activeFlows,
    campaignsRunning,
    activeReminders,
    remindersDue,
    keywordTriggers,
  };
}

/** Sent and received per day over the range (at least 7 days), in the workspace timezone. */
async function trend(workspaceId: Types.ObjectId, timezone: string, days = 14) {
  const now = Date.now();
  const rows = await Message.aggregate<{ _id: { day: string; direction: string }; n: number }>([
    { $match: { workspaceId, createdAt: { $gte: new Date(now - days * DAY) } } },
    { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone } }, direction: '$direction' }, n: { $sum: 1 } } },
  ]);
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return Array.from({ length: days }, (_, i) => {
    const day = fmt.format(new Date(now - (days - 1 - i) * DAY));
    const of = (direction: string) => rows.find((r) => r._id.day === day && r._id.direction === direction)?.n ?? 0;
    return { day, sent: of('outbound'), received: of('inbound') };
  });
}

type Activity = { id: string; kind: 'chat' | 'campaign' | 'template' | 'reminder'; title: string; detail: string; status: string | null; path: string; at: Date };

/** The latest things that happened across the workspace. */
async function recentActivity(workspaceId: Types.ObjectId, viewAllChats: boolean): Promise<Activity[]> {
  const [chats, campaigns, templates, reminders] = await Promise.all([
    viewAllChats ? Conversation.find({ workspaceId, lastMessageAt: { $ne: null } }).sort({ lastMessageAt: -1 }).limit(5).lean() : [],
    Campaign.find({ workspaceId, status: { $ne: 'draft' } }).sort({ updatedAt: -1 }).limit(3).select('name status updatedAt').lean(),
    MessageTemplate.find({ workspaceId, statusUpdatedAt: { $ne: null } }).sort({ statusUpdatedAt: -1 }).limit(3).select('name status statusUpdatedAt').lean(),
    ReminderSend.find({ workspaceId, status: { $in: ['sent', 'failed'] } }).sort({ updatedAt: -1 }).limit(3).lean(),
  ]);
  const contacts = new Map((await Contact.find({ workspaceId, _id: { $in: chats.map((c) => c.contactId) } }).select('name profileName phoneE164').lean()).map((c) => [c._id.toString(), c]));
  const items: Activity[] = [
    ...chats.map((c): Activity => {
      const contact = contacts.get(c.contactId.toString());
      return { id: `chat-${c._id.toString()}`, kind: 'chat', title: contact?.name ?? contact?.profileName ?? contact?.phoneE164 ?? 'Chat', detail: c.lastMessagePreview ?? '', status: null, path: `inbox?c=${c._id.toString()}`, at: c.lastMessageAt! };
    }),
    ...campaigns.map((c): Activity => ({ id: `campaign-${c._id.toString()}`, kind: 'campaign', title: c.name, detail: 'Broadcast', status: c.status, path: `broadcast/campaigns/${c._id.toString()}`, at: c.updatedAt })),
    ...templates.map((t): Activity => ({ id: `template-${t._id.toString()}`, kind: 'template', title: t.name, detail: 'Template', status: t.status.toLowerCase(), path: 'templates', at: t.statusUpdatedAt! })),
    ...reminders.map((r): Activity => ({ id: `reminder-${r._id.toString()}`, kind: 'reminder', title: r.name || r.phoneE164, detail: 'Date reminder', status: r.status, path: `reminders/${r.setupId.toString()}?tab=log`, at: r.updatedAt })),
  ];
  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 7);
}

/** Mounted at /api/workspaces/:workspaceId/dashboard (workspace already loaded). */
export const dashboardRouter = Router({ mergeParams: true });

dashboardRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const workspace = req.workspace!;
  const range: RangeKey = String(req.query.range) in RANGES ? (String(req.query.range) as RangeKey) : '7d';
  const workspaceId = workspace._id;
  const conn = await getConnection(workspaceId, true);

  // Live status from Meta. A failure never breaks the dashboard: the widgets show the error and the last saved values.
  let health: AccountHealth | null = null;
  let metaError: string | null = null;
  if (conn) {
    try {
      health = await whatsappProvider().getAccountHealth(credentialsOf(conn));
      conn.set({ displayPhoneNumber: health.displayPhoneNumber, verifiedName: health.verifiedName, qualityRating: health.qualityRating, messagingLimitTier: health.messagingLimitTier, lastSyncAt: new Date() });
      await conn.save();
    } catch (err) {
      // A rejected token means the connection is gone: record why and tell the owners (once).
      if (err instanceof ProviderError && err.kind === 'auth' && conn.status !== 'error') await markConnectionAuthError(conn, err.message);
      metaError = err instanceof ProviderError ? (err.kind === 'auth' ? 'WhatsApp rejected the saved access token. Reconnect the number on the WhatsApp page.' : `Meta could not be reached: ${err.message}`) : 'Meta could not be reached. Showing the last saved values.';
      if (!(err instanceof ProviderError)) logger.warn({ err, workspaceId: workspaceId.toString() }, 'Dashboard health check failed');
    }
  }

  const dayAgo = new Date(Date.now() - DAY);
  const [days, activity, stats, entitlements, usedContacts, templates, googleAccounts, sheetAutomations, webhooks, apiKeys] = await Promise.all([
    trend(workspaceId, workspace.timezone || 'UTC', Math.max(7, RANGES[range])),
    recentActivity(workspaceId, can(req.membership!.role as Role, 'conversations:view_all')),
    overview(workspaceId, workspace.timezone || 'UTC', range),
    getEntitlements(workspaceId),
    // Business-initiated conversations: distinct customers sent a template in the last 24 hours.
    Message.distinct('contactId', { workspaceId, direction: 'outbound', type: 'template', status: { $ne: 'failed' }, createdAt: { $gte: dayAgo } }),
    MessageTemplate.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    GoogleAccount.countDocuments({ workspaceId }),
    SheetCampaign.countDocuments({ workspaceId, status: 'active' }),
    WebhookEndpoint.countDocuments({ workspaceId, status: 'active' }),
    ApiKey.countDocuments({ workspaceId, revokedAt: null }),
  ]);

  const tier = health?.messagingLimitTier ?? conn?.messagingLimitTier ?? null;
  const limit = tier && tier in TIER_LIMIT ? TIER_LIMIT[tier]! : null;
  const unlimited = tier === 'TIER_UNLIMITED';
  const templateCount = (status?: string) => templates.filter((t) => !status || t._id === status).reduce((n, t) => n + t.n, 0);
  const verification = health?.businessVerification ?? null;

  res.json({
    generatedAt: new Date(),
    overview: stats,
    trend: days,
    activity,
    profile: {
      businessName: workspace.name,
      logoUrl: health?.profilePictureUrl ?? null,
      displayName: health?.verifiedName ?? conn?.verifiedName ?? null,
      phoneNumber: health?.displayPhoneNumber ?? conn?.displayPhoneNumber ?? null,
      plan: { name: entitlements.plan.name, status: entitlements.subscription.status, renewsAt: entitlements.subscription.currentPeriodEnd, trialEndsAt: entitlements.subscription.trialEndsAt },
    },
    waba: conn
      ? {
          // Pending: connected but the number isn't registered / approved for sending yet.
          status: conn.status === 'error' ? 'disconnected' : !conn.registeredAt && conn.connectedVia === 'embedded_signup' ? 'pending' : health?.phoneStatus === 'PENDING' ? 'pending' : 'connected',
          wabaId: conn.wabaId,
          wabaName: health?.wabaName ?? null,
          businessVerification: verification,
          accountReview: health?.accountReview ?? null,
          displayNameStatus: health?.nameStatus ?? null,
          lastError: conn.lastError,
          lastSyncAt: conn.lastSyncAt,
        }
      : null,
    health: conn
      ? {
          qualityRating: health?.qualityRating ?? conn.qualityRating ?? null,
          phoneStatus: health?.phoneStatus ?? null,
          canSendMessage: health?.canSendMessage ?? null,
          messagesWebhookMissing: health?.messagesWebhookMissing ?? false,
          issues: health?.issues ?? [],
          lastWebhookAt: conn.lastWebhookAt,
        }
      : null,
    limits: {
      tier,
      limit,
      unlimited,
      used: usedContacts.length,
      remaining: unlimited || limit === null ? null : Math.max(0, limit - usedContacts.length),
      templates: { total: templateCount(), approved: templateCount('APPROVED'), pending: templateCount('PENDING'), rejected: templateCount('REJECTED'), quota: templateQuota(verification) },
    },
    connectors: [
      { key: 'google_sheets', name: 'Google Sheets', connected: googleAccounts > 0, detail: googleAccounts > 0 ? `${googleAccounts} account(s) · ${sheetAutomations} active automation(s)` : 'Send messages from new sheet rows', path: 'integrations' },
      { key: 'webhooks', name: 'Webhooks', connected: webhooks > 0, detail: webhooks > 0 ? `${webhooks} active endpoint(s)` : 'Push events to your own systems', path: 'developer' },
      { key: 'meta_ads', name: 'Meta Ads', connected: false, detail: 'Click-to-WhatsApp ad leads are tracked under Flow Builder → Ads', path: 'flows?tab=ads' },
      { key: 'crm', name: 'CRM / API', connected: apiKeys > 0, detail: apiKeys > 0 ? `${apiKeys} API key(s) in use` : 'Sync contacts and messages with your CRM over the API', path: 'developer' },
    ],
    metaError,
  });
});

/** Calls, spend, lead funnel and today's lists; loaded next to the main dashboard so neither waits for the other. */
dashboardRouter.get('/summary', requirePermission('workspace:read'), async (req, res) => {
  const range: RangeKey = String(req.query.range) in RANGES ? (String(req.query.range) as RangeKey) : '7d';
  res.json(await dashboardSummary(req, RANGES[range]));
});

/** Things that need attention, for the bell in the top bar. Derived live, nothing is stored. */
dashboardRouter.get('/notifications', requirePermission('workspace:read'), async (req, res) => {
  const workspace = req.workspace!;
  const workspaceId = workspace._id;
  const now = new Date();
  const week = new Date(now.getTime() - 7 * DAY);
  const [conn, e, unassigned, waiting, failedCampaigns, rejectedTemplates, failedReminders, appointments] = await Promise.all([
    getConnection(workspaceId),
    getEntitlements(workspaceId),
    Conversation.countDocuments({ workspaceId, status: { $ne: 'resolved' }, assigneeId: null, unreadCount: { $gt: 0 } }),
    Conversation.countDocuments({ workspaceId, status: { $ne: 'resolved' }, awaitingHuman: true }),
    Campaign.find({ workspaceId, status: 'failed', updatedAt: { $gte: week } }).sort({ updatedAt: -1 }).limit(3).select('name updatedAt').lean(),
    MessageTemplate.find({ workspaceId, status: 'REJECTED', updatedAt: { $gte: week } }).sort({ updatedAt: -1 }).limit(3).select('name updatedAt').lean(),
    ReminderSend.countDocuments({ workspaceId, status: 'failed', updatedAt: { $gte: week } }),
    Appointment.countDocuments({ workspaceId, status: { $in: ['scheduled', 'confirmed'] }, startAt: { $gte: now, $lte: new Date(now.getTime() + DAY) } }),
  ]);

  const items: { id: string; tone: 'red' | 'amber' | 'blue'; title: string; detail: string; path: string; at: Date | null }[] = [];
  const s = e.subscription;
  if (!conn) items.push({ id: 'wa-none', tone: 'amber', title: 'Connect your WhatsApp number', detail: 'Messages cannot be sent or received until a number is connected.', path: 'whatsapp', at: null });
  else if (conn.status === 'error') items.push({ id: 'wa-error', tone: 'red', title: 'WhatsApp is disconnected', detail: conn.lastError ?? 'Reconnect the number to resume messaging.', path: 'whatsapp', at: conn.updatedAt });
  else if (conn.qualityRating === 'RED' || conn.qualityRating === 'YELLOW') {
    items.push({ id: `wa-quality-${conn.qualityRating}`, tone: conn.qualityRating === 'RED' ? 'red' : 'amber', title: `Quality rating is ${conn.qualityRating === 'RED' ? 'low' : 'medium'}`, detail: 'Customers are blocking or reporting your messages. Review recent broadcasts.', path: '', at: conn.lastSyncAt ?? null });
  }
  if (conn?.status === 'connected' && conn.templateSync?.lastError) {
    items.push({ id: `template-sync-${conn.templateSync.lastErrorCode ?? 'error'}`, tone: 'amber', title: 'Template statuses could not be refreshed', detail: conn.templateSync.lastError, path: 'templates', at: conn.templateSync.lastAttemptAt ?? null });
  }
  if (failedReminders > 0) items.push({ id: `reminders-failed-${failedReminders}`, tone: 'amber', title: `${failedReminders} date reminder(s) failed this week`, detail: 'Open Date reminders to see the reason and send again.', path: 'reminders', at: null });
  if (!e.access) items.push({ id: `plan-${s.status}`, tone: 'red', title: 'Subscription inactive', detail: 'Sending, broadcasts and automations are paused. Choose a plan to resume.', path: 'billing', at: s.endedAt ?? null });
  else if (s.status === 'past_due') items.push({ id: 'plan-past-due', tone: 'amber', title: 'Payment failed', detail: 'Update your payment to keep the plan active.', path: 'billing', at: null });
  else if (s.status === 'trialing' && s.trialEndsAt && s.trialEndsAt.getTime() - now.getTime() < 5 * DAY) {
    items.push({ id: 'plan-trial', tone: 'amber', title: `Trial ends in ${Math.max(0, Math.ceil((s.trialEndsAt.getTime() - now.getTime()) / DAY))} day(s)`, detail: 'Choose a plan to keep sending.', path: 'billing', at: null });
  }
  if (waiting > 0) items.push({ id: `chats-waiting-${waiting}`, tone: 'red', title: `${waiting} chat(s) waiting for a human`, detail: 'A flow or the AI agent handed these over to your team.', path: 'inbox?v=waiting', at: null });
  if (unassigned > 0) items.push({ id: `chats-unassigned-${unassigned}`, tone: 'blue', title: `${unassigned} unassigned chat(s) with new messages`, detail: 'Nobody has picked these up yet.', path: 'inbox?v=unassigned', at: null });
  for (const c of failedCampaigns) items.push({ id: `campaign-${c._id.toString()}`, tone: 'red', title: `Broadcast failed: ${c.name}`, detail: 'Open the broadcast to see why and retry.', path: `broadcast/campaigns/${c._id.toString()}`, at: c.updatedAt });
  for (const t of rejectedTemplates) items.push({ id: `template-${t._id.toString()}`, tone: 'amber', title: `Template rejected: ${t.name}`, detail: 'Meta did not approve this template. Edit and resubmit it.', path: 'templates', at: t.updatedAt });
  if (appointments > 0) items.push({ id: `appointments-${appointments}`, tone: 'blue', title: `${appointments} appointment(s) in the next 24 hours`, detail: 'See who is coming in.', path: 'flows?tab=appointments', at: null });

  // Calling (RMDialer): sync health, overdue follow-ups, new leads nobody called.
  const rm = await RmIntegration.findOne({ workspaceId }).lean();
  if (rm && rm.status !== 'setup' && rm.status !== 'paused') {
    if (rm.status === 'error') {
      const expired = /expired|plan/i.test(rm.lastError ?? '');
      items.push({ id: `rm-${expired ? 'plan' : 'token'}`, tone: 'red', title: expired ? 'RMDialer plan expired' : 'RMDialer token stopped working', detail: rm.lastError ?? 'Open Calling → Settings and paste a fresh API token.', path: 'calling/settings', at: rm.lastErrorAt ?? null });
    } else if (rm.healthAlertAt && (!rm.lastEventAt || rm.healthAlertAt > rm.lastEventAt)) {
      items.push({ id: `rm-webhook-${rm.healthAlertAt.getTime()}`, tone: 'amber', title: 'No live call updates from RMDialer', detail: 'In RMDialer → Post Data, press Resume on any paused event. We keep catching up every night.', path: 'calling/settings', at: rm.healthAlertAt });
    }
    const [overdue, uncalled] = await Promise.all([
      FollowUp.countDocuments({ workspaceId, status: 'open', dueAt: { $lt: now } }),
      Contact.countDocuments({ workspaceId, 'rm.origin': { $ne: null }, 'rm.callCount': { $in: [0, null] }, 'rm.excluded': { $ne: true }, createdAt: { $gte: new Date(now.getTime() - DAY), $lt: new Date(now.getTime() - (rm.speedToLeadMinutes ?? 5) * 60_000) } }),
    ]);
    if (overdue > 0) items.push({ id: `rm-overdue-${overdue}`, tone: 'amber', title: `${overdue} follow-up(s) overdue`, detail: 'Call these leads back.', path: 'calling/followups?bucket=overdue', at: null });
    if (uncalled > 0) items.push({ id: `rm-uncalled-${uncalled}`, tone: 'red', title: `${uncalled} new lead(s) not called yet`, detail: `Nobody called them within ${rm.speedToLeadMinutes ?? 5} minutes.`, path: 'calling/leads?called=no&range=today', at: null });
  }

  res.json({ notifications: items });
});
