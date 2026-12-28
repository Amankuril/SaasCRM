import { randomBytes, timingSafeEqual } from 'node:crypto';
import express, { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { encryptSecret } from '../../lib/crypto.js';
import { csvCell } from '../../lib/csv.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { enqueue } from '../../jobs/queue.js';
import { requirePermission } from '../../middleware/workspace.js';
import { can, type Role } from '../roles.js';
import { audit } from '../audit/audit.service.js';
import { activeAccount, recordingLink, startCall } from '../calling/call.service.js';
import { assertWithinLimit } from '../billing/billing.service.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { User } from '../auth/user.model.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { findOrCreateContact, moveToAudience, normalizePhone } from '../contacts/contact.service.js';
import { Message } from '../messages/message.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { buildDailySummary, setLeadStatus } from './rm.automation.js';
import { testToken } from './rm.client.js';
import { refreshNextFollowup } from './rm.ingest.js';
import {
  DEFAULT_RM_STATUSES,
  RM_EVENTS,
  RULE_TRIGGERS,
  RmBranch,
  RmCall,
  RmEmployee,
  RmEvent,
  RmIntegration,
  RmPaidClient,
  RmPush,
  RmRecording,
  RmRemark,
  RmRule,
  RmRuleRun,
  RmStatusChange,
  RmTransfer,
  type RmEventName,
  type RmIntegrationDoc,
} from './rm.model.js';
import { queueLeadPush, ringStaffPhone, sendToWebhook } from './rm.push.js';
import { listSimple } from './rm.client.js';
import { tokenOf } from './rm.sync.js';
import { upsertBranches, upsertEmployees } from './rm.ingest.js';

const DAY = 86_400_000;
const IST = 330 * 60_000;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------
// Public receiver: RMDialer Post Data -> /api/webhooks/rmdialer/:workspaceId/:event?s=SECRET
// Mounted before the JSON parser. Stores the raw body and answers 200 at once
// (RMDialer pauses an event after 10 failures and does not follow redirects).
// ---------------------------------------------------------------------------

export const rmWebhookRouter = Router();

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function parseBody(req: Request): unknown {
  if (req.method === 'GET') {
    const { s: _s, ...rest } = req.query as Record<string, unknown>;
    return rest;
  }
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!raw.trim()) {
    const { s: _s, ...rest } = req.query as Record<string, unknown>;
    return rest;
  }
  try {
    return JSON.parse(raw);
  } catch {
    if (/^[^=&\s]+=/.test(raw)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of new URLSearchParams(raw)) {
        // Form fields sometimes carry JSON (e.g. data={...}).
        try {
          out[k] = /^[[{]/.test(v) ? JSON.parse(v) : v;
        } catch {
          out[k] = v;
        }
      }
      return out;
    }
    return { raw };
  }
}

rmWebhookRouter.all('/rmdialer/:workspaceId/:event', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  if (!['GET', 'POST', 'PUT'].includes(req.method)) {
    res.status(405).json({ ok: false });
    return;
  }
  const event = req.params.event as RmEventName;
  if (!Types.ObjectId.isValid(req.params.workspaceId) || !(RM_EVENTS as readonly string[]).includes(event)) throw notFound();
  const workspaceId = new Types.ObjectId(req.params.workspaceId);
  const integration = await RmIntegration.findOne({ workspaceId });
  const given = String(req.query.s ?? req.get('x-zeta-secret') ?? req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '');
  if (!integration || !given || !sameSecret(given, integration.webhookSecret)) {
    res.status(401).json({ ok: false, error: 'Invalid secret.' });
    return;
  }
  const headers: Record<string, string> = {};
  for (const h of ['content-type', 'user-agent', 'x-request-id', 'x-forwarded-for']) if (req.get(h)) headers[h] = req.get(h)!;
  const stored = await RmEvent.create({ workspaceId, event, method: req.method, headers, body: parseBody(req) });
  await RmIntegration.updateOne({ _id: integration._id, workspaceId }, { $set: { lastEventAt: new Date(), ...(integration.status === 'setup' ? { status: 'connected' } : {}) } });
  if (integration.status !== 'paused') await enqueue('rm.event', { workspaceId: String(workspaceId), eventId: String(stored._id) }, { jobId: `rm-event-${stored._id}` });
  res.status(200).json({ ok: true });
});

// ---------------------------------------------------------------------------
// Workspace routes: /api/workspaces/:workspaceId/rmdialer
// ---------------------------------------------------------------------------

export const rmRouter = Router({ mergeParams: true });
const view = requirePermission('calling:view');
const manage = requirePermission('calling:manage');
const send = requirePermission('messages:send');

/** Agents only see leads assigned to them and their own calls (their mapped RMDialer employee ids). */
export async function callerScope(req: Request): Promise<string[] | null> {
  const role = req.membership!.role as Role;
  if (can(role, 'conversations:view_all')) return null;
  const mine = await RmEmployee.find({ workspaceId: req.workspace!._id, userId: req.user!._id }).select('rmUserId').lean();
  return mine.map((e) => e.rmUserId);
}

async function integrationOf(req: Request): Promise<RmIntegrationDoc | null> {
  return RmIntegration.findOne({ workspaceId: req.workspace!._id });
}

function webhookUrls(workspaceId: string, secret: string): { event: string; label: string; url: string }[] {
  const labels: Record<RmEventName, string> = {
    'calls-synced': 'Calls synced',
    'recording-uploaded': 'Call recording uploaded',
    'lead-added': 'Lead added',
    'lead-edited': 'Lead edited',
    'assigned-lead-called': 'Assigned lead called',
    'remark-added': 'Remark added',
    'lead-transferred': 'Lead transferred',
    'followup-scheduled': 'Follow-up scheduled',
    'followup-changed': 'Follow-up changed',
    'paid-client-added': 'Paid client added',
    'paid-client-edited': 'Paid client edited',
  };
  const base = env.PUBLIC_API_URL.replace(/\/$/, '');
  return RM_EVENTS.map((e) => ({ event: e, label: labels[e], url: `${base}/api/webhooks/rmdialer/${workspaceId}/${e}?s=${secret}` }));
}

function publicIntegration(i: RmIntegrationDoc | null, workspaceId: string) {
  return {
    configured: !!i,
    status: i?.status ?? 'setup',
    hasApiToken: !!i?.apiTokenEnc,
    hasClickToCallKey: !!i?.clickToCallKeyEnc,
    hasCustomWebhookUrl: !!i?.customWebhookUrlEnc,
    lastError: i?.lastError ?? null,
    lastErrorAt: i?.lastErrorAt ?? null,
    lastEventAt: i?.lastEventAt ?? null,
    lastFullSyncAt: i?.lastFullSyncAt ?? null,
    lastDeltaSyncAt: i?.lastDeltaSyncAt ?? null,
    syncRunning: i?.syncRunning ?? false,
    syncState: i?.syncState ?? [],
    healthAlertAt: i?.healthAlertAt ?? null,
    statuses: i?.statuses ?? DEFAULT_RM_STATUSES,
    lineLabels: i?.lineLabels ?? { sim0: 'Clinic number', sim1: 'Ads number', adsSim: '1' },
    workingHours: i?.workingHours ?? { start: '09:00', end: '20:00', days: [1, 2, 3, 4, 5, 6] },
    links: i?.links ?? { map: '', review: '', doctor: '' },
    pushNewLeads: i?.pushNewLeads ?? true,
    pushStatusChanges: i?.pushStatusChanges ?? true,
    speedToLeadMinutes: i?.speedToLeadMinutes ?? 5,
    dailySummary: i?.dailySummary ?? { enabled: false, phone: '', templateId: null, hour: 20 },
    webhookUrls: i ? webhookUrls(workspaceId, i.webhookSecret) : [],
    bookingLink: `${env.APP_URL.replace(/\/$/, '')}/book/${workspaceId}`,
  };
}

/** Sync health for the badge: connected / webhook paused / token error / plan expired. */
function health(i: RmIntegrationDoc | null): { state: 'setup' | 'connected' | 'webhook_paused' | 'token_error' | 'plan_expired' | 'paused'; detail: string | null } {
  if (!i || i.status === 'setup') return { state: 'setup', detail: 'RMDialer is not connected.' };
  if (i.status === 'paused') return { state: 'paused', detail: 'Sync is paused in Settings.' };
  if (i.status === 'error') return { state: /expired|plan/i.test(i.lastError ?? '') ? 'plan_expired' : 'token_error', detail: i.lastError ?? null };
  if (i.healthAlertAt && (!i.lastEventAt || i.healthAlertAt > i.lastEventAt)) return { state: 'webhook_paused', detail: 'No live updates from RMDialer for a while. Open RMDialer → Post Data and press Resume on paused events.' };
  return { state: 'connected', detail: null };
}

rmRouter.get('/settings', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [i, branches, employees, members, templates] = await Promise.all([
    integrationOf(req),
    RmBranch.find({ workspaceId }).sort({ name: 1 }).lean(),
    RmEmployee.find({ workspaceId }).sort({ name: 1 }).lean(),
    WorkspaceMember.find({ workspaceId }).lean(),
    MessageTemplate.find({ workspaceId, status: 'APPROVED', notSyncedSince: null }).select('name language').sort({ name: 1 }).lean(),
  ]);
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) } }).select('name email').lean();
  const canManage = can(req.membership!.role as Role, 'calling:manage');
  const pub = publicIntegration(i, String(workspaceId));
  res.json({
    integration: canManage ? pub : { ...pub, webhookUrls: [] },
    health: health(i),
    branches: branches.map((b) => ({ id: b.rmBranchId, name: b.name })),
    employees: employees.map((e) => ({ id: String(e._id), rmUserId: e.rmUserId, name: e.name, mobile: e.mobile, branchId: e.rmBranchId, userId: e.userId ? String(e.userId) : null })),
    members: users.map((u) => ({ id: String(u._id), name: u.name, email: u.email })),
    templates: templates.map((t) => ({ id: String(t._id), name: t.name, language: t.language })),
  });
});

const settingsSchema = z.object({
  apiToken: z.string().trim().max(500).nullable().optional(),
  clickToCallKey: z.string().trim().max(500).nullable().optional(),
  customWebhookUrl: z.string().trim().url('Paste the full https:// link from RMDialer.').max(2000).nullable().optional().or(z.literal('').transform(() => null)),
  statuses: z.array(z.object({ name: z.string().trim().min(1).max(60), color: z.string().max(20) })).max(60).optional(),
  lineLabels: z.object({ sim0: z.string().trim().max(40), sim1: z.string().trim().max(40), adsSim: z.enum(['0', '1', 'none']) }).optional(),
  workingHours: z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(0).max(6)).max(7) }).optional(),
  links: z.object({ map: z.string().trim().max(500), review: z.string().trim().max(500), doctor: z.string().trim().max(100) }).optional(),
  pushNewLeads: z.boolean().optional(),
  pushStatusChanges: z.boolean().optional(),
  speedToLeadMinutes: z.number().int().min(1).max(240).optional(),
  dailySummary: z.object({ enabled: z.boolean(), phone: z.string().trim().max(30), templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable(), hour: z.number().int().min(0).max(23) }).optional(),
  paused: z.boolean().optional(),
});

export async function ensureIntegration(req: Request): Promise<RmIntegrationDoc> {
  const workspaceId = req.workspace!._id;
  const existing = await RmIntegration.findOne({ workspaceId });
  if (existing) return existing;
  try {
    return await RmIntegration.create({ workspaceId, webhookSecret: randomBytes(24).toString('base64url'), connectedBy: req.user!._id });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return (await RmIntegration.findOne({ workspaceId }))!;
    throw err;
  }
}

rmRouter.put('/settings', manage, async (req, res) => {
  const body = parse(settingsSchema, req.body);
  const i = await ensureIntegration(req);
  const set: Record<string, unknown> = {};
  const changed: string[] = [];
  if (body.apiToken !== undefined) {
    set.apiTokenEnc = body.apiToken ? encryptSecret(body.apiToken) : null;
    changed.push('api token');
    if (body.apiToken) {
      // Check it now, so a wrong token is reported on save.
      try {
        await testToken(body.apiToken);
        set.status = 'connected';
        set.lastError = null;
      } catch (err) {
        throw new AppError(422, (err as AppError).code ?? 'RM_TOKEN_INVALID', (err as Error).message);
      }
    }
  }
  if (body.clickToCallKey !== undefined) {
    set.clickToCallKeyEnc = body.clickToCallKey ? encryptSecret(body.clickToCallKey) : null;
    changed.push('click-to-call key');
  }
  if (body.customWebhookUrl !== undefined) {
    if (body.customWebhookUrl && !/^https:\/\//.test(body.customWebhookUrl) && !env.ALLOW_PRIVATE_OUTBOUND_URLS) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { customWebhookUrl: ['Use the https:// link from RMDialer.'] });
    set.customWebhookUrlEnc = body.customWebhookUrl ? encryptSecret(body.customWebhookUrl) : null;
    changed.push('custom webhook');
  }
  for (const k of ['statuses', 'lineLabels', 'workingHours', 'links', 'pushNewLeads', 'pushStatusChanges', 'speedToLeadMinutes'] as const) {
    if (body[k] !== undefined) set[k] = body[k];
  }
  if (body.dailySummary) set.dailySummary = { ...body.dailySummary, lastSentOn: i.dailySummary?.lastSentOn ?? null };
  if (body.paused !== undefined) set.status = body.paused ? 'paused' : i.apiTokenEnc || set.apiTokenEnc ? 'connected' : 'setup';
  await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: set });
  if (changed.length) await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.settings_updated', metadata: { changed } });
  const fresh = await integrationOf(req);
  // First token: start the full import.
  if (body.apiToken && !i.lastFullSyncAt) await enqueue('rm.sync', { workspaceId: String(req.workspace!._id), mode: 'full' }, { jobId: `rm-full-${req.workspace!._id}-${Date.now()}` });
  res.json({ integration: publicIntegration(fresh, String(req.workspace!._id)), health: health(fresh) });
});

rmRouter.post('/settings/rotate-secret', manage, async (req, res) => {
  const i = await ensureIntegration(req);
  await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: { webhookSecret: randomBytes(24).toString('base64url') } });
  await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.secret_rotated' });
  const fresh = await integrationOf(req);
  res.json({ integration: publicIntegration(fresh, String(req.workspace!._id)) });
});

rmRouter.post('/test-connection', manage, async (req, res) => {
  const i = await integrationOf(req);
  const token = i ? tokenOf(i) : null;
  if (!i || !token) throw conflict('RM_NO_TOKEN', 'Paste the RMDialer API token first.');
  try {
    const info = await testToken(token);
    await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: { status: i.status === 'paused' ? 'paused' : 'connected', lastError: null } });
    await listSimple(token, 'branches').then((rows) => upsertBranches(i.workspaceId, rows)).catch(() => undefined);
    await listSimple(token, 'employees').then((rows) => upsertEmployees(i.workspaceId, rows)).catch(() => undefined);
    res.json({ ok: true, leads: info.total, message: `Connected. RMDialer has ${info.total ?? 'some'} lead(s).` });
  } catch (err) {
    await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: { status: 'error', lastError: (err as Error).message, lastErrorAt: new Date() } });
    throw new AppError(422, (err as AppError).code ?? 'RM_API_ERROR', (err as Error).message);
  }
});

rmRouter.post('/sync', manage, async (req, res) => {
  const { mode } = parse(z.object({ mode: z.enum(['full', 'delta']).default('delta') }), req.body);
  const i = await integrationOf(req);
  if (!i || !tokenOf(i)) throw conflict('RM_NO_TOKEN', 'Paste the RMDialer API token first.');
  if (i.syncRunning) throw conflict('RM_SYNC_RUNNING', 'A sync is already running. It will finish on its own.');
  await enqueue('rm.sync', { workspaceId: String(req.workspace!._id), mode }, { jobId: `rm-${mode}-${req.workspace!._id}-${Date.now()}` });
  res.status(202).json({ queued: true });
});

rmRouter.put('/employees/:id', manage, async (req, res) => {
  const { userId } = parse(z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/).nullable() }), req.body);
  const workspaceId = req.workspace!._id;
  if (userId && !(await WorkspaceMember.exists({ workspaceId, userId }))) throw badRequest('VALIDATION_ERROR', 'That person is not in this workspace.');
  const r = await RmEmployee.updateOne({ _id: objectId(req.params.id, 'Employee'), workspaceId }, { $set: { userId } });
  if (!r.matchedCount) throw notFound('Employee not found.');
  res.json({ ok: true });
});

rmRouter.post('/test-push', manage, async (req, res) => {
  const i = await integrationOf(req);
  if (!i?.customWebhookUrlEnc) throw conflict('RM_NO_WEBHOOK', 'Paste the RMDialer Custom Webhook URL first.');
  const payload = { name: 'Zeta Connect test lead', phone: '919999999999', phone_e164: '+919999999999', email: '', status: 'New', source: 'Zeta Connect', lead_note: 'Test lead from Zeta Connect settings. You can delete it.' };
  const r = await sendToWebhook(i, payload).catch((err: Error) => ({ httpStatus: 0, body: err.message, result: null }));
  await RmPush.create({ workspaceId: req.workspace!._id, kind: 'test', payload, status: r.httpStatus >= 200 && r.httpStatus < 300 ? 'sent' : 'failed', httpStatus: r.httpStatus || null, response: r.body, result: r.result, attempts: 1 });
  res.json({ ok: r.httpStatus >= 200 && r.httpStatus < 300, httpStatus: r.httpStatus, result: r.result, response: r.body.slice(0, 300) });
});

rmRouter.get('/delivery-log', manage, async (req, res) => {
  const { kind, failed } = parse(z.object({ kind: z.enum(['in', 'out']).default('in'), failed: z.coerce.boolean().default(false) }), req.query);
  const workspaceId = req.workspace!._id;
  if (kind === 'in') {
    const items = await RmEvent.find({ workspaceId, ...(failed ? { status: 'failed' } : {}) }).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ items: items.map((e) => ({ id: String(e._id), event: e.event, status: e.status, result: e.result, error: e.error, at: e.createdAt, body: e.body })) });
    return;
  }
  const items = await RmPush.find({ workspaceId, ...(failed ? { status: 'failed' } : {}) }).sort({ createdAt: -1 }).limit(200).lean();
  res.json({ items: items.map((p) => ({ id: String(p._id), kind: p.kind, status: p.status, httpStatus: p.httpStatus, result: p.result, response: p.response, attempts: p.attempts, at: p.createdAt, payload: p.payload })) });
});

rmRouter.post('/delivery-log/:id/retry', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const id = objectId(req.params.id, 'Event');
  const ev = await RmEvent.findOne({ _id: id, workspaceId });
  if (ev) {
    await RmEvent.updateOne({ _id: id, workspaceId }, { $set: { status: 'received', error: null } });
    await enqueue('rm.event', { workspaceId: String(workspaceId), eventId: String(id) }, { jobId: `rm-event-${id}-${Date.now()}` });
    res.json({ ok: true });
    return;
  }
  const push = await RmPush.findOne({ _id: id, workspaceId });
  if (!push) throw notFound();
  await RmPush.updateOne({ _id: id, workspaceId }, { $set: { status: 'pending', attempts: 0 } });
  await enqueue('rm.push', { workspaceId: String(workspaceId), pushId: String(id) }, { jobId: `rm-push-${id}-${Date.now()}` });
  res.json({ ok: true });
});

// ---- date ranges (India days) ----

const rangeSchema = z.object({
  range: z.enum(['today', 'yesterday', '7d', '30d', 'month', 'all', 'custom']).default('today'),
  from: z.string().optional(),
  to: z.string().optional(),
});

function istDayStart(d: Date): Date {
  const ist = new Date(d.getTime() + IST);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST);
}

function resolveRange(q: z.infer<typeof rangeSchema>, now = new Date()): { from: Date | null; to: Date } {
  const today = istDayStart(now);
  switch (q.range) {
    case 'today':
      return { from: today, to: now };
    case 'yesterday':
      return { from: new Date(today.getTime() - DAY), to: today };
    case '7d':
      return { from: new Date(today.getTime() - 6 * DAY), to: now };
    case '30d':
      return { from: new Date(today.getTime() - 29 * DAY), to: now };
    case 'month': {
      const ist = new Date(now.getTime() + IST);
      return { from: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST), to: now };
    }
    case 'all':
      return { from: null, to: now };
    default: {
      const from = q.from ? new Date(`${q.from.slice(0, 10)}T00:00:00+05:30`) : today;
      const to = q.to ? new Date(new Date(`${q.to.slice(0, 10)}T00:00:00+05:30`).getTime() + DAY) : now;
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw badRequest('VALIDATION_ERROR', 'Pick valid dates.');
      return { from, to };
    }
  }
}

const between = (field: string, r: { from: Date | null; to: Date }) => ({ [field]: { ...(r.from ? { $gte: r.from } : {}), $lt: r.to } });

async function callStats(workspaceId: Types.ObjectId, match: Record<string, unknown>) {
  const [s] = await RmCall.aggregate<{ total: number; connected: number; missed: number; talk: number; numbers: string[] }>([
    { $match: { workspaceId, ...match } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        connected: { $sum: { $cond: ['$connected', 1, 0] } },
        missed: { $sum: { $cond: [{ $in: ['$callType', ['missed', 'rejected']] }, 1, 0] } },
        talk: { $sum: '$durationSeconds' },
        numbers: { $addToSet: '$phoneE164' },
      },
    },
  ]);
  return { total: s?.total ?? 0, connected: s?.connected ?? 0, missed: s?.missed ?? 0, talkSeconds: s?.talk ?? 0, contacts: s?.numbers?.filter(Boolean).length ?? 0 };
}

function contactName(c: { name?: string | null; profileName?: string | null; phoneE164: string } | null | undefined) {
  return c ? c.name || c.profileName || c.phoneE164 : null;
}

rmRouter.get('/dashboard', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const callScope = mine ? { 'employee.id': { $in: mine } } : {};
  const leadScope = mine ? { 'rm.assignedTo.id': { $in: mine } } : {};
  const now = new Date();
  const today = istDayStart(now);
  const yStart = new Date(today.getTime() - DAY);
  const yNow = new Date(now.getTime() - DAY);
  const [i, t, y, newLeads, newLeadsY, followupsDue, apptsToday, missed, latest, byHour, byLine] = await Promise.all([
    integrationOf(req),
    callStats(workspaceId, { ...callScope, callAt: { $gte: today, $lte: now } }),
    callStats(workspaceId, { ...callScope, callAt: { $gte: yStart, $lte: yNow } }),
    Contact.countDocuments({ workspaceId, rm: { $ne: null }, ...leadScope, createdAt: { $gte: today } }),
    Contact.countDocuments({ workspaceId, rm: { $ne: null }, ...leadScope, createdAt: { $gte: yStart, $lte: yNow } }),
    FollowUp.countDocuments({ workspaceId, status: 'open', dueAt: { $lt: new Date(today.getTime() + DAY) } }),
    Appointment.countDocuments({ workspaceId, startAt: { $gte: today, $lt: new Date(today.getTime() + DAY) }, status: { $nin: ['cancelled'] } }),
    RmCall.find({ workspaceId, ...callScope, callType: { $in: ['missed', 'rejected'] }, callAt: { $gte: new Date(now.getTime() - 2 * DAY) } }).sort({ callAt: -1 }).limit(200).lean(),
    RmCall.find({ workspaceId, ...callScope }).sort({ callAt: -1 }).limit(15).lean(),
    RmCall.aggregate<{ _id: number; n: number }>([
      { $match: { workspaceId, ...callScope, callAt: { $gte: today, $lte: now } } },
      { $group: { _id: { $hour: { date: '$callAt', timezone: 'Asia/Kolkata' } }, n: { $sum: 1 } } },
    ]),
    RmCall.aggregate<{ _id: string | null; n: number; missed: number }>([
      { $match: { workspaceId, ...callScope, callAt: { $gte: today, $lte: now } } },
      { $group: { _id: '$lineLabel', n: { $sum: 1 }, missed: { $sum: { $cond: [{ $in: ['$callType', ['missed', 'rejected']] }, 1, 0] } } } },
    ]),
  ]);
  // Missed calls nobody called back yet (one row per number, latest first).
  const seen = new Set<string>();
  const pending: typeof missed = [];
  for (const m of missed) {
    if (!m.phoneE164 || seen.has(m.phoneE164)) continue;
    seen.add(m.phoneE164);
    const back = await RmCall.exists({ workspaceId, phoneE164: m.phoneE164, callAt: { $gt: m.callAt }, $or: [{ callType: 'outgoing' }, { connected: true }] });
    if (!back) pending.push(m);
    if (pending.length >= 20) break;
  }
  const waSent = await Message.find({ workspaceId, direction: 'outbound', contactId: { $in: pending.map((p) => p.contactId).filter(Boolean) }, createdAt: { $gte: new Date(now.getTime() - 2 * DAY) } }).distinct('contactId');
  const sentSet = new Set(waSent.map(String));
  const contacts = await Contact.find({ workspaceId, _id: { $in: [...pending, ...latest].map((c) => c.contactId).filter(Boolean) } }).select('name profileName phoneE164 rm.status').lean();
  const cById = new Map(contacts.map((c) => [String(c._id), c]));
  res.json({
    health: health(i),
    kpis: {
      contacts: { value: t.contacts, prev: y.contacts },
      calls: { value: t.total, prev: y.total },
      connected: { value: t.connected, prev: y.connected },
      missed: { value: t.missed, prev: y.missed },
      talkSeconds: { value: t.talkSeconds, prev: y.talkSeconds },
      newLeads: { value: newLeads, prev: newLeadsY },
      followupsDue,
      appointmentsToday: apptsToday,
    },
    missedNotCalledBack: pending.map((m) => ({
      id: String(m._id),
      contactId: m.contactId ? String(m.contactId) : null,
      name: contactName(m.contactId ? cById.get(String(m.contactId)) : null) ?? m.contactName ?? m.phoneE164,
      phone: m.phoneE164,
      callAt: m.callAt,
      line: m.lineLabel,
      whatsappSent: m.contactId ? sentSet.has(String(m.contactId)) : false,
    })),
    byHour: Array.from({ length: 24 }, (_, h) => ({ hour: h, calls: byHour.find((b) => b._id === h)?.n ?? 0 })),
    byLine: byLine.map((b) => ({ line: b._id ?? 'Unknown', calls: b.n, missed: b.missed })),
    latest: latest.map((c) => serializeCall(c, c.contactId ? cById.get(String(c.contactId)) : null)),
  });
});

interface CallRow {
  _id: unknown;
  contactId?: unknown;
  rmCallId: string;
  callType: string;
  callAt: Date;
  durationSeconds: number;
  connected: boolean;
  phoneE164?: string | null;
  contactName?: string | null;
  lineLabel?: string | null;
  simSlot?: string | null;
  employee?: { name?: string | null } | null;
  recordingUrl?: string | null;
  leadStatus?: string | null;
  via?: string | null;
  channel?: string | null;
  isAdsLine?: boolean | null;
  outcome?: string | null;
  outcomeNote?: string | null;
  voice?: { state?: string | null } | null;
}
function serializeCall(c: CallRow, contact?: { name?: string | null; profileName?: string | null; phoneE164: string; rm?: { status?: string | null } | null } | null) {
  return {
    id: String(c._id),
    rmCallId: c.rmCallId,
    contactId: c.contactId ? String(c.contactId) : null,
    name: contactName(contact) ?? c.contactName ?? c.phoneE164,
    phone: c.phoneE164,
    type: c.callType,
    at: c.callAt,
    duration: c.durationSeconds,
    connected: c.connected,
    line: c.lineLabel,
    ads: c.isAdsLine,
    sim: c.simSlot,
    employee: c.employee?.name ?? null,
    hasRecording: !!c.recordingUrl,
    status: contact?.rm?.status ?? c.leadStatus ?? null,
    via: c.via,
    channel: c.channel,
    state: c.voice?.state ?? null,
    outcome: c.outcome ?? null,
    outcomeNote: c.outcomeNote ?? null,
  };
}

const callListSchema = rangeSchema.extend({
  type: z.string().optional(),
  minDuration: z.coerce.number().int().min(0).optional(),
  channel: z.string().optional(),
  employee: z.string().optional(),
  via: z.string().optional(),
  recording: z.enum(['yes', 'no']).optional(),
  leadType: z.enum(['lead', 'not_lead', 'lost', 'missed']).optional(),
  status: z.string().optional(),
  line: z.string().optional(),
  outcome: z.string().max(40).optional(),
  unique: z.coerce.boolean().default(false),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  format: z.enum(['json', 'csv']).default('json'),
});

rmRouter.get('/calls', view, async (req, res) => {
  const q = parse(callListSchema, req.query);
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const filter: Record<string, unknown> = { workspaceId, ...between('callAt', resolveRange(q)) };
  if (mine) filter['employee.id'] = { $in: mine };
  if (q.type) filter.callType = { $in: q.type.split(',') };
  if (q.minDuration) filter.durationSeconds = { $gt: q.minDuration };
  if (q.channel) filter.channel = q.channel;
  if (q.employee) filter['employee.id'] = mine ? { $in: mine.filter((m) => m === q.employee) } : q.employee;
  if (q.via) filter.via = q.via;
  if (q.line) filter.lineLabel = q.line;
  if (q.recording) filter.recordingUrl = q.recording === 'yes' ? { $ne: null } : null;
  if (q.leadType === 'lead') filter.contactId = { $ne: null };
  if (q.leadType === 'not_lead') filter.contactId = null;
  if (q.leadType === 'lost') filter.lostLead = true;
  if (q.leadType === 'missed') filter.missedLead = true;
  if (q.status) filter.leadStatus = q.status;
  if (q.outcome) filter.outcome = q.outcome === 'none' ? null : q.outcome;
  if (q.q) {
    const digits = q.q.replace(/\D/g, '');
    filter.$or = [{ contactName: { $regex: escapeRegex(q.q), $options: 'i' } }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])];
  }
  if (q.format === 'csv' && !can(req.membership!.role as Role, 'contacts:export')) throw new AppError(403, 'FORBIDDEN', 'Your role cannot export.');
  const limit = q.format === 'csv' ? 20_000 : q.limit;
  const skip = q.format === 'csv' ? 0 : (q.page - 1) * q.limit;
  let items;
  let total: number;
  if (q.unique) {
    const agg = await RmCall.aggregate([{ $match: filter }, { $sort: { callAt: -1 } }, { $group: { _id: '$phoneE164', doc: { $first: '$$ROOT' } } }, { $replaceRoot: { newRoot: '$doc' } }, { $sort: { callAt: -1 } }, { $facet: { items: [{ $skip: skip }, { $limit: limit }], total: [{ $count: 'n' }] } }]);
    items = agg[0]?.items ?? [];
    total = agg[0]?.total?.[0]?.n ?? 0;
  } else {
    [items, total] = await Promise.all([RmCall.find(filter).sort({ callAt: -1 }).skip(skip).limit(limit).lean(), RmCall.countDocuments(filter)]);
  }
  const contacts = await Contact.find({ workspaceId, _id: { $in: (items as CallRow[]).map((c) => c.contactId).filter(Boolean) } }).select('name profileName phoneE164 rm.status').lean();
  const byId = new Map(contacts.map((c) => [String(c._id), c]));
  const rows = (items as CallRow[]).map((c) => serializeCall(c, c.contactId ? byId.get(String(c.contactId)) : null));
  if (q.format === 'csv') {
    const header = ['Name', 'Phone', 'Type', 'Time', 'Duration (s)', 'Connected', 'Employee', 'Line', 'Status', 'Outcome', 'Note', 'Recording'];
    const lines = rows.map((r: ReturnType<typeof serializeCall>) => [r.name, r.phone, r.type, new Date(r.at).toISOString(), r.duration, r.connected ? 'yes' : 'no', r.employee, r.line, r.status, r.outcome, r.outcomeNote, r.hasRecording ? 'yes' : 'no'].map(csvCell).join(','));
    res.type('text/csv').attachment('call-logs.csv').send([header.join(','), ...lines].join('\n'));
    return;
  }
  res.json({ items: rows, total, page: q.page, limit: q.limit });
});

// ---- leads ----

const leadListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.string().optional(),
  source: z.string().optional(),
  employee: z.string().optional(),
  branch: z.string().optional(),
  called: z.enum(['yes', 'no']).optional(),
  followup: z.enum(['due', 'overdue', 'none']).optional(),
  recording: z.enum(['yes']).optional(),
  product: z.string().optional(),
  range: rangeSchema.shape.range.default('all'),
  from: z.string().optional(),
  to: z.string().optional(),
  sort: z.enum(['newest', 'last_call', 'next_followup', 'name']).default('newest'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  format: z.enum(['json', 'csv']).default('json'),
});

async function leadFilter(req: Request, q: z.infer<typeof leadListSchema>): Promise<Record<string, unknown>> {
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const filter: Record<string, unknown> = { workspaceId, rm: { $ne: null } };
  const and: Record<string, unknown>[] = [];
  if (mine) filter['rm.assignedTo.id'] = { $in: mine };
  if (q.status) filter['rm.status'] = q.status === '__none' ? { $in: [null, '', 'No status'] } : { $in: q.status.split('|') };
  if (q.source) filter['rm.source'] = q.source;
  if (q.employee) and.push({ 'rm.assignedTo.id': q.employee });
  if (q.branch) filter['rm.branchId'] = q.branch;
  if (q.product) filter['rm.products'] = q.product;
  if (q.called) filter['rm.called'] = q.called === 'yes' ? true : { $ne: true };
  if (q.followup === 'due') filter['rm.nextFollowupAt'] = { $ne: null, $lte: new Date(istDayStart(new Date()).getTime() + DAY) };
  if (q.followup === 'overdue') filter['rm.nextFollowupAt'] = { $ne: null, $lt: new Date() };
  if (q.followup === 'none') filter['rm.nextFollowupAt'] = null;
  if (q.recording) filter._id = { $in: await RmRecording.distinct('contactId', { workspaceId, contactId: { $ne: null } }) };
  if (q.range !== 'all') Object.assign(filter, between('createdAt', resolveRange({ range: q.range, from: q.from, to: q.to })));
  if (q.q) {
    const rx = { $regex: escapeRegex(q.q), $options: 'i' };
    const digits = q.q.replace(/\D/g, '');
    and.push({ $or: [{ name: rx }, { profileName: rx }, { email: rx }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] });
  }
  if (and.length) filter.$and = and;
  return filter;
}

function serializeLead(c: ContactDoc | (Record<string, unknown> & { _id: unknown })) {
  const x = c as unknown as ContactDoc;
  const rm = x.rm;
  return {
    id: String(x._id),
    name: x.name || x.profileName || x.phoneE164,
    phone: x.phoneE164,
    email: x.email ?? null,
    status: rm?.status ?? null,
    source: rm?.source ?? x.source ?? null,
    subSource: rm?.subSource ?? null,
    assignedTo: rm?.assignedTo?.name ?? null,
    assignedToId: rm?.assignedTo?.id ?? null,
    branchId: rm?.branchId ?? null,
    callCount: rm?.callCount ?? 0,
    talkSeconds: rm?.talkSeconds ?? 0,
    lastCallAt: rm?.lastCallAt ?? null,
    nextFollowupAt: rm?.nextFollowupAt ?? null,
    latestRemark: rm?.latestRemark ?? null,
    called: rm?.called ?? false,
    dealValue: rm?.dealValue ?? null,
    products: rm?.products ?? [],
    origin: rm?.origin ?? null,
    leadScore: leadScore(x),
    dnd: rm?.dnd ?? false,
    callConsent: rm?.callConsent ?? 'unknown',
    recordingConsent: rm?.recordingConsent ?? 'unknown',
    lastOutcome: rm?.lastOutcome ?? null,
    inAudience: !x.callingOnly,
    createdAt: x.createdAt,
  };
}

/** Hot leads first: connected talk time, calls, status, recent replies and ad source. */
export function leadScore(c: ContactDoc): number {
  const rm = c.rm;
  if (!rm) return 0;
  let s = 0;
  s += Math.min(30, Math.round((rm.talkSeconds ?? 0) / 20));
  s += Math.min(15, (rm.callCount ?? 0) * 3);
  const st = (rm.status ?? '').toLowerCase();
  if (['interested', 'qualified', 'negotiation', 'proposal sent', 'clinic', 'won'].includes(st)) s += 30;
  if (['follow-up', 'contacted'].includes(st)) s += 15;
  if (['lost', 'not interested'].includes(st)) s -= 30;
  if (c.lastInboundAt && Date.now() - c.lastInboundAt.getTime() < 7 * DAY) s += 15;
  if (/ad|facebook|instagram|google/i.test(`${rm.source ?? ''} ${rm.subSource ?? ''}`)) s += 10;
  return Math.max(0, Math.min(100, s));
}

rmRouter.get('/leads', view, async (req, res) => {
  const q = parse(leadListSchema, req.query);
  const filter = await leadFilter(req, q);
  const sort: Record<string, 1 | -1> = q.sort === 'last_call' ? { 'rm.lastCallAt': -1 } : q.sort === 'next_followup' ? { 'rm.nextFollowupAt': 1 } : q.sort === 'name' ? { name: 1 } : { createdAt: -1 };
  if (q.format === 'csv') {
    if (!can(req.membership!.role as Role, 'contacts:export')) throw new AppError(403, 'FORBIDDEN', 'Your role cannot export.');
    const items = await Contact.find(filter).sort(sort).limit(50_000);
    const header = ['Name', 'Phone', 'Email', 'Status', 'Source', 'Assigned to', 'Calls', 'Last call', 'Next follow-up', 'Latest remark', 'Created'];
    const lines = items.map((c) => {
      const l = serializeLead(c);
      return [l.name, l.phone, l.email, l.status, l.source, l.assignedTo, l.callCount, l.lastCallAt?.toISOString(), l.nextFollowupAt?.toISOString(), l.latestRemark, l.createdAt.toISOString()].map(csvCell).join(',');
    });
    await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.leads_exported', metadata: { count: items.length } });
    res.type('text/csv').attachment('leads.csv').send([header.join(','), ...lines].join('\n'));
    return;
  }
  const { status: _s, ...forCounts } = filter;
  const [items, total, counts, kpi] = await Promise.all([
    Contact.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit),
    Contact.countDocuments(filter),
    Contact.aggregate<{ _id: string | null; n: number }>([{ $match: { ...forCounts, workspaceId: req.workspace!._id } }, { $group: { _id: '$rm.status', n: { $sum: 1 } } }]),
    Contact.aggregate<{ leads: number; called: number; connected: number; due: number }>([
      { $match: { ...filter, workspaceId: req.workspace!._id } },
      {
        $group: {
          _id: null,
          leads: { $sum: 1 },
          called: { $sum: { $cond: ['$rm.called', 1, 0] } },
          connected: { $sum: { $cond: [{ $gt: ['$rm.talkSeconds', 0] }, 1, 0] } },
          due: { $sum: { $cond: [{ $and: [{ $ne: ['$rm.nextFollowupAt', null] }, { $lte: ['$rm.nextFollowupAt', new Date(istDayStart(new Date()).getTime() + DAY)] }] }, 1, 0] } },
        },
      },
    ]),
  ]);
  res.json({ items: items.map(serializeLead), total, page: q.page, limit: q.limit, statusCounts: counts.map((c) => ({ status: c._id ?? 'No status', count: c.n })), kpis: kpi[0] ?? { leads: 0, called: 0, connected: 0, due: 0 } });
});

const newLeadSchema = z.object({
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(5).max(30),
  email: z.string().trim().email().max(254).optional().or(z.literal('')),
  source: z.string().trim().max(60).default('Zeta Connect'),
  status: z.string().trim().max(60).default('New'),
  note: z.string().trim().max(2000).optional(),
  assignedTo: z.string().max(60).optional(),
});

/** The caller a lead goes to, or null to unassign. */
async function assignee(workspaceId: Types.ObjectId, id: string | null | undefined): Promise<{ id: string; name: string } | null> {
  if (!id) return null;
  const e = await RmEmployee.findOne({ workspaceId, rmUserId: id }).lean();
  if (!e) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { assignedTo: ['Choose a caller from the list.'] });
  return { id: e.rmUserId, name: e.name };
}

async function assignLead(workspaceId: Types.ObjectId, contact: ContactDoc, to: { id: string; name: string } | null): Promise<void> {
  if ((contact.rm?.assignedTo?.id ?? null) === (to?.id ?? null)) return;
  await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { 'rm.assignedTo': to } });
  await RmTransfer.create({ workspaceId, contactId: contact._id, fromName: contact.rm?.assignedTo?.name ?? null, toName: to?.name ?? 'Nobody' });
}

rmRouter.post('/leads', requirePermission('contacts:manage'), async (req, res) => {
  const body = parse(newLeadSchema, req.body);
  const workspaceId = req.workspace!._id;
  const phone = normalizePhone(body.phone, req.workspace!.country ?? 'IN');
  if (!phone) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { phone: ['Enter a valid phone number.'] });
  // Agents only see their own leads, so one they add is theirs.
  const mine = await callerScope(req);
  const to = await assignee(workspaceId, body.assignedTo || mine?.[0]);
  await ensureIntegration(req);
  if (!(await Contact.exists({ workspaceId, phoneE164: phone }))) await assertWithinLimit(workspaceId, 'contacts', await Contact.countDocuments({ workspaceId }));
  const contact = await findOrCreateContact(workspaceId, phone, 'calling');
  const set: Record<string, unknown> = { name: body.name };
  if (body.email) set.email = body.email.toLowerCase();
  if (!contact.rm) set.rm = { origin: 'zeta', status: body.status, source: body.source, note: body.note ?? null, assignedTo: to, products: [], extra: {} };
  await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: set });
  const pushed = await queueLeadPush(workspaceId, contact._id, 'create');
  const fresh = await Contact.findOne({ _id: contact._id, workspaceId });
  res.status(201).json({ lead: serializeLead(fresh!), pushed });
});

async function loadLead(req: Request): Promise<ContactDoc> {
  const workspaceId = req.workspace!._id;
  const contact = await Contact.findOne({ _id: objectId(req.params.contactId, 'Lead'), workspaceId });
  if (!contact) throw notFound('Lead not found.');
  const mine = await callerScope(req);
  if (mine && !(contact.rm?.assignedTo?.id && mine.includes(contact.rm.assignedTo.id))) throw notFound('Lead not found.');
  return contact;
}

rmRouter.get('/leads/:contactId', view, async (req, res) => {
  const contact = await loadLead(req);
  const workspaceId = req.workspace!._id;
  const contactId = contact._id;
  const [calls, remarks, statuses, followups, messages, appts, transfers, paid, recordings, runs] = await Promise.all([
    RmCall.find({ workspaceId, $or: [{ contactId }, { phoneE164: contact.phoneE164 }] }).sort({ callAt: -1 }).limit(200).lean(),
    RmRemark.find({ workspaceId, contactId }).sort({ at: -1 }).limit(200).lean(),
    RmStatusChange.find({ workspaceId, contactId }).sort({ at: -1 }).limit(200).lean(),
    FollowUp.find({ workspaceId, contactId }).sort({ dueAt: -1 }).limit(100).lean(),
    Message.find({ workspaceId, contactId }).sort({ createdAt: -1 }).limit(100).select('direction type content status createdAt').lean(),
    Appointment.find({ workspaceId, contactId }).sort({ startAt: -1 }).limit(50).lean(),
    RmTransfer.find({ workspaceId, contactId }).sort({ at: -1 }).limit(50).lean(),
    RmPaidClient.find({ workspaceId, contactId }).lean(),
    RmRecording.find({ workspaceId, contactId }).select('rmCallId rmRecordingId').lean(),
    RmRuleRun.find({ workspaceId, contactId }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  const recByCall = new Map(recordings.filter((r) => r.rmCallId).map((r) => [r.rmCallId, String(r._id)]));
  type Item = { kind: string; at: Date; title: string; detail?: string | null; meta?: Record<string, unknown> };
  const timeline: Item[] = [
    ...calls.map((c) => ({ kind: 'call', at: c.callAt, title: `${c.callType} call${c.connected ? ` · ${Math.round(c.durationSeconds / 60)}m ${c.durationSeconds % 60}s` : ''}`, detail: [c.employee?.name, c.lineLabel, c.outcome?.replace(/_/g, ' '), c.outcomeNote].filter(Boolean).join(' · ') || null, meta: { callId: String(c._id), type: c.callType, recordingId: recByCall.get(c.rmCallId) ?? null, hasRecording: !!c.recordingUrl } })),
    ...remarks.map((r) => ({ kind: 'remark', at: r.at, title: r.text, detail: [r.writtenBy?.name, r.source === 'zeta' ? 'Zeta Connect' : 'RMDialer'].filter(Boolean).join(' · ') })),
    ...statuses.map((s) => ({ kind: 'status', at: s.at, title: `${s.from ?? 'No status'} → ${s.to ?? 'No status'}`, detail: [s.by, s.source === 'rmdialer' ? 'RMDialer' : s.source === 'zeta' ? 'Zeta Connect' : s.source].filter(Boolean).join(' · ') })),
    ...followups.map((f) => ({ kind: 'followup', at: f.dueAt, title: `Follow-up${f.status === 'done' ? ' (done)' : ''}`, detail: f.note || null, meta: { followupId: String(f._id), done: f.status === 'done' } })),
    ...messages.map((m) => ({ kind: 'whatsapp', at: m.createdAt, title: m.direction === 'inbound' ? `Reply: ${String((m.content as { text?: string })?.text ?? m.type).slice(0, 140)}` : `WhatsApp ${m.type === 'template' ? `template ${String((m.content as { template?: { name?: string } })?.template?.name ?? '')}` : 'message'}`, detail: m.direction === 'outbound' ? m.status : null })),
    ...appts.map((a) => ({ kind: 'appointment', at: a.startAt, title: `Appointment: ${a.service}`, detail: a.status })),
    ...transfers.map((t) => ({ kind: 'transfer', at: t.at, title: `Transferred${t.fromName ? ` from ${t.fromName}` : ''}${t.toName ? ` to ${t.toName}` : ''}` })),
    ...runs.map((r) => ({ kind: 'automation', at: r.createdAt, title: `Automation: ${r.detail ?? r.result}`, detail: r.result })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const upcoming = appts.filter((a) => a.startAt > new Date() && !['cancelled', 'no_show'].includes(a.status)).sort((a, b) => a.startAt.getTime() - b.startAt.getTime())[0];
  res.json({
    lead: serializeLead(contact),
    fields: {
      ...(contact.rm ? { interest: contact.rm.interest, budget: contact.rm.budget, company: contact.rm.company, city: contact.rm.city, note: contact.rm.note, expectedCloseDate: contact.rm.expectedCloseDate, dialerOutcome: contact.rm.dialerOutcome, rmLeadId: contact.rm.leadId } : {}),
      custom: contact.rm?.extra ?? {},
    },
    stats: { calls: calls.length, talkSeconds: calls.reduce((s, c) => s + c.durationSeconds, 0), lastCallAt: calls[0]?.callAt ?? null },
    upcomingAppointment: upcoming ? { id: String(upcoming._id), service: upcoming.service, startAt: upcoming.startAt, status: upcoming.status } : null,
    paidClients: paid.map((p) => ({ package: p.packageName, finalAmount: p.finalAmount, paidAmount: p.paidAmount, status: p.status, expiryDate: p.expiryDate })),
    timeline,
  });
});

rmRouter.patch('/leads/:contactId', requirePermission('contacts:manage'), async (req, res) => {
  const body = parse(z.object({ status: z.string().trim().min(1).max(60).optional(), excluded: z.boolean().optional(), dnd: z.boolean().optional(), callConsent: z.enum(['unknown', 'granted', 'refused']).optional(), recordingConsent: z.enum(['unknown', 'granted', 'refused']).optional(), assignedTo: z.string().max(60).nullable().optional() }), req.body);
  const contact = await loadLead(req);
  const flags = Object.fromEntries((['dnd', 'callConsent', 'recordingConsent'] as const).filter((k) => body[k] !== undefined).map((k) => [`rm.${k}`, body[k]]));
  if (contact.rm && Object.keys(flags).length) await Contact.updateOne({ _id: contact._id, workspaceId: req.workspace!._id }, { $set: flags });
  if (body.assignedTo !== undefined) {
    if (!can(req.membership!.role as Role, 'conversations:assign')) throw new AppError(403, 'FORBIDDEN', 'Your role cannot assign leads.');
    await assignLead(req.workspace!._id, contact, await assignee(req.workspace!._id, body.assignedTo));
  }
  if (body.status) await setLeadStatus(req.workspace!._id, contact, body.status, 'zeta', req.user!.name);
  if (body.excluded !== undefined) await Contact.updateOne({ _id: contact._id, workspaceId: req.workspace!._id }, { $set: { 'rm.excluded': body.excluded } });
  const fresh = await Contact.findOne({ _id: contact._id, workspaceId: req.workspace!._id });
  res.json({ lead: serializeLead(fresh!) });
});

rmRouter.post('/leads/:contactId/remarks', requirePermission('contacts:manage'), async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(2000) }), req.body);
  const contact = await loadLead(req);
  const workspaceId = req.workspace!._id;
  await RmRemark.create({ workspaceId, contactId: contact._id, text, userId: req.user!._id, writtenBy: { id: String(req.user!._id), name: req.user!.name }, source: 'zeta', at: new Date() });
  await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { 'rm.latestRemark': text, 'rm.lastInteractionAt': new Date() }, $inc: { 'rm.remarkCount': 1 } });
  const pushed = await queueLeadPush(workspaceId, contact._id, contact.rm?.leadId ? 'update' : 'create', { remark: text });
  res.status(201).json({ ok: true, pushed });
});

rmRouter.post('/leads/:contactId/followups', requirePermission('contacts:manage'), async (req, res) => {
  const body = parse(z.object({ dueAt: z.string().datetime({ offset: true }), note: z.string().trim().max(1000).default('') }), req.body);
  const contact = await loadLead(req);
  const workspaceId = req.workspace!._id;
  await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: new Date(body.dueAt), note: body.note, assigneeId: req.user!._id, createdBy: req.user!._id, source: 'zeta' });
  await refreshNextFollowup(workspaceId, contact._id);
  res.status(201).json({ ok: true });
});

rmRouter.post('/leads/:contactId/push', requirePermission('contacts:manage'), async (req, res) => {
  const contact = await loadLead(req);
  const pushed = await queueLeadPush(req.workspace!._id, contact._id, contact.rm?.leadId ? 'update' : 'create', { status: contact.rm?.status ?? null });
  if (!pushed) throw conflict('RM_PUSH_OFF', 'Add the Custom Webhook URL in Calling → Settings (and turn on pushing) first.');
  res.json({ ok: true });
});

rmRouter.post('/leads/bulk', requirePermission('contacts:manage'), async (req, res) => {
  const body = parse(z.object({ ids: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(500), action: z.enum(['status', 'push', 'exclude', 'assign', 'audience', 'dnd']), status: z.string().trim().max(60).optional(), assignedTo: z.string().max(60).nullable().optional() }), req.body);
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const contacts = await Contact.find({ workspaceId, _id: { $in: body.ids.map((i) => new Types.ObjectId(i)) }, ...(mine ? { 'rm.assignedTo.id': { $in: mine } } : {}) });
  if (body.action === 'audience') {
    res.json({ updated: await moveToAudience(workspaceId, contacts.map((c) => c._id)) });
    return;
  }
  if (body.action === 'assign' && !can(req.membership!.role as Role, 'conversations:assign')) throw new AppError(403, 'FORBIDDEN', 'Your role cannot assign leads.');
  const to = body.action === 'assign' ? await assignee(workspaceId, body.assignedTo) : null;
  let n = 0;
  for (const c of contacts) {
    if (body.action === 'assign') await assignLead(workspaceId, c, to);
    else if (body.action === 'dnd') await Contact.updateOne({ _id: c._id, workspaceId }, { $set: { 'rm.dnd': true } });
    else if (body.action === 'status' && body.status) await setLeadStatus(workspaceId, c, body.status, 'zeta', req.user!.name);
    else if (body.action === 'push') await queueLeadPush(workspaceId, c._id, c.rm?.leadId ? 'update' : 'create', { status: c.rm?.status ?? null });
    else if (body.action === 'exclude') await Contact.updateOne({ _id: c._id, workspaceId }, { $set: { 'rm.excluded': true } });
    n++;
  }
  res.json({ updated: n });
});

rmRouter.post('/call', send, async (req, res) => {
  const body = parse(z.object({ contactId: z.string().regex(/^[a-f0-9]{24}$/).optional(), number: z.string().trim().min(5).max(30).optional() }), req.body);
  const workspaceId = req.workspace!._id;
  let number = body.number ?? null;
  let contact: ContactDoc | null = null;
  if (body.contactId) {
    contact = await Contact.findOne({ _id: new Types.ObjectId(body.contactId), workspaceId });
    if (!contact) throw notFound('Lead not found.');
    number = contact.phoneE164;
  }
  if (!number) throw badRequest('VALIDATION_ERROR', 'Choose a number to call.');
  // RMDialer rings the phone only while the chosen calling company has no keys here.
  const viaRm = !(await activeAccount(workspaceId)) && !!(await RmIntegration.exists({ workspaceId, clickToCallKeyEnc: { $ne: null } }));
  if (!viaRm) {
    const phone = normalizePhone(number, req.workspace!.country ?? 'IN');
    if (!phone) throw badRequest('VALIDATION_ERROR', 'Enter a valid phone number.');
    contact ??= await Contact.findOne({ workspaceId, phoneE164: phone });
    const call = await startCall(req.workspace!, req.user!, contact, phone);
    res.status(201).json({ callId: String(call._id), message: 'Ringing your phone. Pick up and we connect the customer.' });
    return;
  }
  if (contact?.rm?.dnd) throw conflict('CALL_DND', 'This person is marked "Do not call".');
  if (contact?.rm?.callConsent === 'refused') throw conflict('CALL_NO_CONSENT', 'This person said no to calls.');
  const r = await ringStaffPhone(req.workspace!._id, number);
  res.json(r);
});

// ---- follow-ups ----

rmRouter.get('/followups', view, async (req, res) => {
  const q = parse(z.object({ bucket: z.enum(['overdue', 'today', 'upcoming', 'done']).default('today'), q: z.string().trim().max(100).optional(), employee: z.string().optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const now = new Date();
  const today = istDayStart(now);
  const tomorrow = new Date(today.getTime() + DAY);
  const buckets: Record<string, Record<string, unknown>> = {
    overdue: { status: 'open', dueAt: { $lt: now } },
    today: { status: 'open', dueAt: { $gte: now, $lt: tomorrow } },
    upcoming: { status: 'open', dueAt: { $gte: tomorrow } },
    done: { status: 'done' },
  };
  const mine = await callerScope(req);
  const base: Record<string, unknown> = { workspaceId };
  if (mine) base.$or = [{ assigneeId: req.user!._id }, { contactId: { $in: await Contact.distinct('_id', { workspaceId, 'rm.assignedTo.id': { $in: mine } }) } }];
  if (q.employee) base.assigneeId = new Types.ObjectId(q.employee);
  if (q.q) {
    const rx = { $regex: escapeRegex(q.q), $options: 'i' };
    const digits = q.q.replace(/\D/g, '');
    base.contactId = { $in: await Contact.distinct('_id', { workspaceId, $or: [{ name: rx }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] }) };
  }
  const [items, counts] = await Promise.all([
    FollowUp.find({ ...base, ...buckets[q.bucket] }).sort({ dueAt: q.bucket === 'done' ? -1 : 1 }).skip((q.page - 1) * 50).limit(50).lean(),
    Promise.all(Object.entries(buckets).map(async ([k, f]) => [k, await FollowUp.countDocuments({ ...base, ...f })] as const)),
  ]);
  const [contacts, users] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: items.map((f) => f.contactId) } }).select('name profileName phoneE164 rm.status').lean(),
    User.find({ _id: { $in: items.map((f) => f.assigneeId).filter(Boolean) } }).select('name').lean(),
  ]);
  const cById = new Map(contacts.map((c) => [String(c._id), c]));
  const uById = new Map(users.map((u) => [String(u._id), u.name]));
  res.json({
    counts: Object.fromEntries(counts),
    items: items.map((f) => {
      const c = cById.get(String(f.contactId));
      return { id: String(f._id), contactId: String(f.contactId), name: contactName(c) ?? '', phone: c?.phoneE164 ?? null, status: c?.rm?.status ?? null, dueAt: f.dueAt, note: f.note, owner: f.assigneeId ? (uById.get(String(f.assigneeId)) ?? null) : (f.rmCreatedBy ?? null), done: f.status === 'done', source: f.source ?? 'zeta' };
    }),
  });
});

rmRouter.patch('/followups/:id', requirePermission('contacts:manage'), async (req, res) => {
  const { done } = parse(z.object({ done: z.boolean() }), req.body);
  const workspaceId = req.workspace!._id;
  const f = await FollowUp.findOne({ _id: objectId(req.params.id, 'Follow-up'), workspaceId });
  if (!f) throw notFound('Follow-up not found.');
  await FollowUp.updateOne({ _id: f._id, workspaceId }, { $set: { status: done ? 'done' : 'open', completedAt: done ? new Date() : null } });
  await refreshNextFollowup(workspaceId, f.contactId);
  // RMDialer has no follow-up write API: tell it through a remark on the lead.
  if (done) await queueLeadPush(workspaceId, f.contactId, 'update', { remark: `Follow-up done in Zeta Connect${f.note ? `: ${f.note}` : ''}` });
  res.json({ ok: true });
});

// ---- recordings ----

rmRouter.get('/recordings', view, async (req, res) => {
  const q = parse(rangeSchema.extend({ employee: z.string().optional(), minDuration: z.coerce.number().int().min(0).optional(), q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1) }), { range: '30d', ...req.query });
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const filter: Record<string, unknown> = { workspaceId, ...between('recordedAt', resolveRange(q)) };
  if (mine) filter['recordedBy.id'] = { $in: mine };
  if (q.employee) filter['recordedBy.id'] = q.employee;
  if (q.minDuration) filter.durationSeconds = { $gt: q.minDuration };
  if (q.q) {
    const digits = q.q.replace(/\D/g, '');
    if (digits.length >= 3) filter.phoneE164 = { $regex: digits };
  }
  const [items, total] = await Promise.all([RmRecording.find(filter).sort({ recordedAt: -1 }).skip((q.page - 1) * 50).limit(50).lean(), RmRecording.countDocuments(filter)]);
  const contacts = await Contact.find({ workspaceId, _id: { $in: items.map((r) => r.contactId).filter(Boolean) } }).select('name profileName phoneE164').lean();
  const cById = new Map(contacts.map((c) => [String(c._id), c]));
  res.json({
    total,
    items: items.map((r) => ({ id: String(r._id), contactId: r.contactId ? String(r.contactId) : null, name: contactName(r.contactId ? cById.get(String(r.contactId)) : null) ?? r.phoneE164, phone: r.phoneE164, duration: r.durationSeconds, recordedAt: r.recordedAt, employee: r.recordedBy?.name ?? null, fileName: r.fileName })),
  });
});

/** Recording link for the in-browser player; every play is logged. */
rmRouter.get('/recordings/:id/url', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const id = objectId(req.params.id, 'Recording');
  let url: string | null = null;
  const rec = await RmRecording.findOne({ _id: id, workspaceId }).lean();
  const mine = await callerScope(req);
  if (rec && mine && !mine.includes(rec.recordedBy?.id ?? '')) throw notFound('Recording not found.');
  const call = await RmCall.findOne({ workspaceId, ...(rec ? { rmCallId: rec.rmCallId } : { _id: id }) }).select('recordingUrl voice employee').lean();
  if (!rec && mine && !mine.includes(call?.employee?.id ?? '')) throw notFound('Recording not found.');
  url = rec?.recordingUrl ?? call?.recordingUrl ?? null;
  if (!url) throw notFound('Recording not found.');
  if (!/^https?:\/\//.test(url)) throw notFound('Recording link is not usable.');
  // Exotel and Twilio files need the account's keys, so they are played through our server.
  if (call?.voice) url = recordingLink(String(call._id));
  await audit(req, { workspaceId, action: 'rmdialer.recording_played', targetType: 'recording', targetId: String(id) });
  res.json({ url });
});

// ---- reports ----

rmRouter.get('/reports', view, async (req, res) => {
  const q = parse(rangeSchema, { range: '30d', ...req.query });
  const r = resolveRange(q);
  const workspaceId = req.workspace!._id;
  const mine = await callerScope(req);
  const callMatch: Record<string, unknown> = { workspaceId, ...between('callAt', r), ...(mine ? { 'employee.id': { $in: mine } } : {}) };
  const leadMatch: Record<string, unknown> = { workspaceId, rm: { $ne: null }, ...between('createdAt', r), ...(mine ? { 'rm.assignedTo.id': { $in: mine } } : {}) };
  const now = new Date();
  const [calls, leads, worked, rung, connectedLeads, won, apptBooked, visited, byStatus, bySource, byLine, byBranch, aging, leaderboard, firstResponse] = await Promise.all([
    callStats(workspaceId, between('callAt', r)),
    Contact.countDocuments(leadMatch),
    RmCall.distinct('contactId', { ...callMatch, contactId: { $ne: null } }).then((x) => x.length),
    Contact.countDocuments({ ...leadMatch, 'rm.callCount': { $gt: 0 } }),
    Contact.countDocuments({ ...leadMatch, 'rm.talkSeconds': { $gt: 0 } }),
    Contact.countDocuments({ ...leadMatch, 'rm.status': { $in: ['Won', 'Clinic'] } }),
    Appointment.distinct('contactId', { workspaceId, ...between('createdAt', r) }).then((x) => x.length),
    Appointment.distinct('contactId', { workspaceId, status: 'completed', ...between('startAt', r) }).then((x) => x.length),
    Contact.aggregate<{ _id: string | null; n: number }>([{ $match: leadMatch }, { $group: { _id: '$rm.status', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Contact.aggregate<{ _id: string | null; n: number; won: number }>([{ $match: leadMatch }, { $group: { _id: { $ifNull: ['$rm.subSource', '$rm.source'] }, n: { $sum: 1 }, won: { $sum: { $cond: [{ $in: ['$rm.status', ['Won', 'Clinic']] }, 1, 0] } } } }, { $sort: { n: -1 } }, { $limit: 20 }]),
    RmCall.aggregate<{ _id: string | null; n: number; connected: number; missed: number }>([{ $match: callMatch }, { $group: { _id: '$lineLabel', n: { $sum: 1 }, connected: { $sum: { $cond: ['$connected', 1, 0] } }, missed: { $sum: { $cond: [{ $in: ['$callType', ['missed', 'rejected']] }, 1, 0] } } } }]),
    Contact.aggregate<{ _id: string | null; n: number }>([{ $match: leadMatch }, { $group: { _id: '$rm.branchId', n: { $sum: 1 } } }]),
    Contact.aggregate<{ _id: string; n: number }>([
      { $match: { workspaceId, rm: { $ne: null }, ...(mine ? { 'rm.assignedTo.id': { $in: mine } } : {}) } },
      {
        $project: {
          bucket: {
            $switch: {
              branches: [
                { case: { $or: [{ $eq: ['$rm.lastCallAt', null] }, { $not: ['$rm.lastCallAt'] }] }, then: 'never' },
                { case: { $gte: ['$rm.lastCallAt', new Date(now.getTime() - DAY)] }, then: '24h' },
                { case: { $gte: ['$rm.lastCallAt', new Date(now.getTime() - 7 * DAY)] }, then: '1-7d' },
              ],
              default: 'older',
            },
          },
        },
      },
      { $group: { _id: '$bucket', n: { $sum: 1 } } },
    ]),
    RmCall.aggregate<{ _id: { id: string; name: string }; calls: number; connected: number; talk: number; leads: string[] }>([
      { $match: { ...callMatch, 'employee.id': { $ne: null } } },
      { $group: { _id: { id: '$employee.id', name: '$employee.name' }, calls: { $sum: 1 }, connected: { $sum: { $cond: ['$connected', 1, 0] } }, talk: { $sum: '$durationSeconds' }, leads: { $addToSet: '$contactId' } } },
      { $sort: { calls: -1 } },
    ]),
    // Response time to new leads: minutes from lead created to its first outgoing call.
    Contact.aggregate<{ avg: number | null; n: number }>([
      { $match: { ...leadMatch } },
      { $lookup: { from: 'rmcalls', let: { cid: '$_id' }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ['$contactId', '$$cid'] }, { $eq: ['$callType', 'outgoing'] }] } } }, { $sort: { callAt: 1 } }, { $limit: 1 }], as: 'first' } },
      { $unwind: '$first' },
      { $project: { mins: { $divide: [{ $subtract: ['$first.callAt', '$createdAt'] }, 60_000] } } },
      { $match: { mins: { $gte: 0 } } },
      { $group: { _id: null, avg: { $avg: '$mins' }, n: { $sum: 1 } } },
    ]),
  ]);
  const outcomes = await RmCall.aggregate<{ _id: string; n: number }>([{ $match: { ...callMatch, outcome: { $ne: null } } }, { $group: { _id: '$outcome', n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
  const remarkCounts = await RmRemark.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, ...between('at', r) } }, { $group: { _id: '$writtenBy.id', n: { $sum: 1 } } }]);
  const apptByUser = await Appointment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, ...between('createdAt', r), createdBy: { $ne: null } } }, { $group: { _id: '$createdBy', n: { $sum: 1 } } }]);
  const emps = await RmEmployee.find({ workspaceId }).lean();
  const branches = await RmBranch.find({ workspaceId }).lean();
  const followDone = await FollowUp.aggregate<{ _id: Types.ObjectId | null; done: number; overdue: number }>([
    { $match: { workspaceId } },
    { $group: { _id: '$assigneeId', done: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'done'] }, { $gte: ['$completedAt', r.from ?? new Date(0)] }] }, 1, 0] } }, overdue: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'open'] }, { $lt: ['$dueAt', now] }] }, 1, 0] } } } },
  ]);
  const board = leaderboard.map((l) => {
    const emp = emps.find((e) => e.rmUserId === l._id.id);
    const uid = emp?.userId ? String(emp.userId) : null;
    const fd = uid ? followDone.find((f) => String(f._id) === uid) : null;
    const remarks = remarkCounts.find((x) => x._id === l._id.id)?.n ?? 0;
    const appts = uid ? (apptByUser.find((a) => String(a._id) === uid)?.n ?? 0) : 0;
    const leadsWorked = l.leads.filter(Boolean).length;
    return {
      id: l._id.id,
      name: l._id.name,
      calls: l.calls,
      connected: l.connected,
      connectRate: l.calls ? l.connected / l.calls : 0,
      talkSeconds: l.talk,
      leadsWorked,
      remarks,
      followupsDone: fd?.done ?? 0,
      followupsOverdue: fd?.overdue ?? 0,
      appointments: appts,
      score: Math.round(l.connected * 2 + l.talk / 60 + leadsWorked + remarks + (fd?.done ?? 0) * 2 + appts * 5 - (fd?.overdue ?? 0)),
    };
  });
  res.json({
    range: { from: r.from, to: r.to },
    overview: { leads, calls: calls.total, connected: calls.connected, connectRate: calls.total ? calls.connected / calls.total : null, talkSeconds: calls.talkSeconds, avgTalkSeconds: calls.connected ? Math.round(calls.talkSeconds / calls.connected) : 0, leadsWorked: worked, won, conversion: leads ? won / leads : null },
    funnel: [
      { step: 'Leads', value: leads },
      { step: 'Rung', value: rung },
      { step: 'Connected', value: connectedLeads },
      { step: 'Appointment booked', value: apptBooked },
      { step: 'Visited', value: visited },
      { step: 'Won', value: won },
    ],
    byStatus: byStatus.map((s) => ({ status: s._id ?? 'No status', count: s.n })),
    bySource: bySource.map((s) => ({ source: s._id ?? 'Unknown', count: s.n, won: s.won })),
    byOutcome: outcomes.map((o) => ({ outcome: o._id, count: o.n })),
    byLine: byLine.map((l) => ({ line: l._id ?? 'Unknown', calls: l.n, connected: l.connected, missed: l.missed })),
    byBranch: byBranch.map((b) => ({ branch: branches.find((x) => x.rmBranchId === b._id)?.name ?? (b._id ? `Branch ${b._id}` : 'No branch'), count: b.n })),
    aging: ['24h', '1-7d', 'older', 'never'].map((k) => ({ bucket: k, count: aging.find((a) => a._id === k)?.n ?? 0 })),
    responseMinutes: firstResponse[0]?.avg != null ? Math.round(firstResponse[0].avg) : null,
    leaderboard: board.sort((a, b) => b.score - a.score),
  });
});

rmRouter.get('/team', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const today = istDayStart(new Date());
  const now = new Date();
  const [emps, calls, assigned, paid] = await Promise.all([
    RmEmployee.find({ workspaceId }).sort({ name: 1 }).lean(),
    RmCall.aggregate<{ _id: string; n: number; talk: number }>([{ $match: { workspaceId, callAt: { $gte: today } } }, { $group: { _id: '$employee.id', n: { $sum: 1 }, talk: { $sum: '$durationSeconds' } } }]),
    Contact.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, rm: { $ne: null } } }, { $group: { _id: '$rm.assignedTo.id', n: { $sum: 1 } } }]),
    RmPaidClient.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId } }, { $group: { _id: '$addedBy', n: { $sum: 1 } } }]),
  ]);
  const overdue = await FollowUp.aggregate<{ _id: Types.ObjectId | null; n: number }>([{ $match: { workspaceId, status: 'open', dueAt: { $lt: now } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]);
  const users = await User.find({ _id: { $in: emps.map((e) => e.userId).filter(Boolean) } }).select('name').lean();
  res.json({
    items: emps.map((e) => ({
      id: String(e._id),
      rmUserId: e.rmUserId,
      name: e.name,
      mobile: e.mobile,
      user: e.userId ? (users.find((u) => String(u._id) === String(e.userId))?.name ?? null) : null,
      leadsAssigned: assigned.find((a) => a._id === e.rmUserId)?.n ?? 0,
      callsToday: calls.find((c) => c._id === e.rmUserId)?.n ?? 0,
      talkSecondsToday: calls.find((c) => c._id === e.rmUserId)?.talk ?? 0,
      overdueFollowups: e.userId ? (overdue.find((o) => String(o._id) === String(e.userId))?.n ?? 0) : 0,
      paidClients: paid.find((p) => p._id === e.name || p._id === e.rmUserId)?.n ?? 0,
    })),
  });
});

rmRouter.get('/paid-clients', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const items = await RmPaidClient.find({ workspaceId }).sort({ updatedAt: -1 }).limit(1000).lean();
  const now = new Date();
  const active = items.filter((p) => !p.expiryDate || p.expiryDate > now);
  res.json({
    totals: {
      clients: items.length,
      active: active.length,
      pipeline: items.reduce((s, p) => s + Math.max(0, (p.finalAmount ?? 0) - (p.paidAmount ?? 0)), 0),
      collected: items.reduce((s, p) => s + (p.paidAmount ?? 0), 0),
    },
    items: items.map((p) => ({ id: String(p._id), contactId: p.contactId ? String(p.contactId) : null, name: p.name, phone: p.phoneE164, package: p.packageName, status: p.status, finalAmount: p.finalAmount, paidAmount: p.paidAmount, due: Math.max(0, (p.finalAmount ?? 0) - (p.paidAmount ?? 0)), expiryDate: p.expiryDate, addedBy: p.addedBy, renewalSoon: !!p.expiryDate && p.expiryDate > now && p.expiryDate.getTime() - now.getTime() < 15 * DAY })),
  });
});

// ---- automation rules ----

const ruleSchema = z.object({
  name: z.string().trim().min(1, 'Name the rule.').max(80),
  trigger: z.enum(RULE_TRIGGERS),
  conditions: z
    .object({
      line: z.enum(['any', 'clinic', 'ads']).default('any'),
      hours: z.enum(['any', 'inside', 'outside']).default('any'),
      minDurationSeconds: z.number().int().min(0).max(36_000).default(0),
      firstCallOnly: z.boolean().default(false),
      statuses: z.array(z.string().trim().max(60)).max(30).default([]),
      sources: z.array(z.string().trim().max(60)).max(30).default([]),
      attempts: z.number().int().min(1).max(20).default(3),
      days: z.number().int().min(1).max(1000).default(180),
    })
    .default({}),
  actions: z
    .object({
      templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable().default(null),
      params: z.array(z.string().max(300)).max(20).default([]),
      followupMinutes: z.number().int().min(0).max(60 * 24 * 30).nullable().default(null),
      followupNote: z.string().trim().max(300).default(''),
      setStatus: z.string().trim().max(60).nullable().default(null),
    })
    .default({}),
  cooldownMinutes: z.number().int().min(0).max(60 * 24 * 30).default(720),
  active: z.boolean().default(true),
  priority: z.number().int().min(0).max(100).default(0),
});

function serializeRule(r: Record<string, unknown> & { _id: unknown }) {
  const x = r as unknown as InstanceType<typeof RmRule>;
  return { id: String(x._id), name: x.name, trigger: x.trigger, conditions: x.conditions, actions: { ...x.actions, templateId: x.actions?.templateId ? String(x.actions.templateId) : null }, cooldownMinutes: x.cooldownMinutes, active: x.active, priority: x.priority, createdAt: x.createdAt };
}

rmRouter.get('/rules', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const rules = await RmRule.find({ workspaceId }).sort({ createdAt: 1 }).lean();
  const stats = await RmRuleRun.aggregate<{ _id: { rule: Types.ObjectId; result: string }; n: number }>([{ $match: { workspaceId, createdAt: { $gte: new Date(Date.now() - 30 * DAY) } } }, { $group: { _id: { rule: '$ruleId', result: '$result' }, n: { $sum: 1 } } }]);
  res.json({
    items: rules.map((r) => ({ ...serializeRule(r), runs30d: Object.fromEntries(stats.filter((s) => String(s._id.rule) === String(r._id)).map((s) => [s._id.result, s.n])) })),
  });
});

async function checkTemplate(workspaceId: Types.ObjectId, id: string | null) {
  if (!id) return;
  const t = await MessageTemplate.findOne({ _id: id, workspaceId }).select('status').lean();
  if (!t) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { 'actions.templateId': ['Template not found.'] });
}

rmRouter.post('/rules', manage, async (req, res) => {
  const body = parse(ruleSchema, req.body);
  await checkTemplate(req.workspace!._id, body.actions.templateId);
  const rule = await RmRule.create({ ...body, workspaceId: req.workspace!._id, createdBy: req.user!._id });
  await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.rule_created', targetType: 'rule', targetId: String(rule._id), metadata: { name: rule.name } });
  res.status(201).json({ rule: serializeRule(rule.toObject()) });
});

rmRouter.put('/rules/:id', manage, async (req, res) => {
  const body = parse(ruleSchema, req.body);
  await checkTemplate(req.workspace!._id, body.actions.templateId);
  const rule = await RmRule.findOneAndUpdate({ _id: objectId(req.params.id, 'Rule'), workspaceId: req.workspace!._id }, { $set: body }, { new: true });
  if (!rule) throw notFound('Rule not found.');
  await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.rule_updated', targetType: 'rule', targetId: String(rule._id), metadata: { name: rule.name } });
  res.json({ rule: serializeRule(rule.toObject()) });
});

rmRouter.delete('/rules/:id', manage, async (req, res) => {
  const rule = await RmRule.findOneAndDelete({ _id: objectId(req.params.id, 'Rule'), workspaceId: req.workspace!._id });
  if (!rule) throw notFound('Rule not found.');
  await audit(req, { workspaceId: req.workspace!._id, action: 'rmdialer.rule_deleted', targetType: 'rule', targetId: String(rule._id), metadata: { name: rule.name } });
  res.status(204).end();
});

rmRouter.get('/runs', view, async (req, res) => {
  const q = parse(z.object({ ruleId: z.string().regex(/^[a-f0-9]{24}$/).optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const runs = await RmRuleRun.find({ workspaceId, ...(q.ruleId ? { ruleId: new Types.ObjectId(q.ruleId) } : {}) }).sort({ createdAt: -1 }).limit(200).lean();
  const [rules, contacts] = await Promise.all([RmRule.find({ workspaceId }).select('name').lean(), Contact.find({ workspaceId, _id: { $in: runs.map((r) => r.contactId).filter(Boolean) } }).select('name profileName phoneE164').lean()]);
  res.json({
    items: runs.map((r) => ({ id: String(r._id), rule: rules.find((x) => String(x._id) === String(r.ruleId))?.name ?? 'Deleted rule', contactId: r.contactId ? String(r.contactId) : null, name: contactName(contacts.find((c) => String(c._id) === String(r.contactId))) ?? r.phoneE164, result: r.result, detail: r.detail, at: r.createdAt })),
  });
});

rmRouter.get('/summary-preview', view, async (req, res) => {
  const { lines } = await buildDailySummary(req.workspace!._id);
  res.json({ lines });
});
