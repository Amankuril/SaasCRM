import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { Message } from '../messages/message.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { Appointment } from './appointment.model.js';
import { ReminderLog, STEP_KINDS, type ReminderFlowDoc } from './reminderFlow.model.js';
import { reminderFlowOf, upcomingReminders } from './reminderFlow.service.js';

const DAY = 86_400_000;
const shape = (flow: ReminderFlowDoc) => ({
  active: flow.active,
  steps: flow.steps.map((s) => ({ key: s.key, kind: s.kind, minutes: s.minutes, enabled: s.enabled, templateId: s.templateId ? String(s.templateId) : null, text: s.text })),
});

const stepSchema = z.object({
  key: z.string().regex(/^[a-z0-9]{1,20}$/),
  kind: z.enum(STEP_KINDS),
  minutes: z.number().int().min(0).max(30 * 24 * 60),
  enabled: z.boolean(),
  templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable(),
  text: z.string().trim().max(900),
});
const flowSchema = z.object({ active: z.boolean(), steps: z.array(stepSchema).min(3).max(11) });

/** Mounted at /api/workspaces/:workspaceId/reminder-flow. */
export const reminderFlowRouter = Router({ mergeParams: true });

reminderFlowRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const since = new Date(Date.now() - 30 * DAY);
  const [flow, logs, answers] = await Promise.all([
    reminderFlowOf(workspaceId),
    ReminderLog.find({ workspaceId, createdAt: { $gte: since } }).select('status messageId').limit(20_000).lean(),
    Appointment.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, updatedAt: { $gte: since }, reply: { $ne: null } } }, { $group: { _id: '$reply', n: { $sum: 1 } } }]),
  ]);
  const byStatus = await Message.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, _id: { $in: logs.map((l) => l.messageId).filter(Boolean) } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const n = (...keys: string[]) => byStatus.filter((s) => keys.includes(s._id)).reduce((sum, s) => sum + s.n, 0);
  const failed = n('failed');
  res.json({
    flow: shape(flow),
    stats: {
      sent: n('submitted', 'sent', 'delivered', 'read', 'queued'),
      delivered: n('delivered', 'read'),
      failed: failed + logs.filter((l) => l.status === 'failed').length,
      skipped: logs.filter((l) => l.status === 'skipped').length,
      confirmed: answers.find((a) => a._id === 'confirmed')?.n ?? 0,
    },
  });
});

reminderFlowRouter.put('/', requirePermission('calling:manage'), async (req, res) => {
  const input = parse(flowSchema, req.body);
  const workspaceId = req.workspace!._id;
  const details: Record<string, string[]> = {};
  for (const kind of ['booked', 'rescheduled', 'cancelled'] as const) if (input.steps.filter((s) => s.kind === kind).length !== 1) details.steps = [`Keep exactly one "${kind}" step.`];
  if (new Set(input.steps.map((s) => s.key)).size !== input.steps.length) details.steps = ['Two steps have the same key.'];
  const seen = new Set<number>();
  input.steps.forEach((s, i) => {
    if (s.kind !== 'before') return;
    if (s.minutes < 10) details[`steps.${i}.minutes`] = ['Choose at least 10 minutes before.'];
    else if (seen.has(s.minutes)) details[`steps.${i}.minutes`] = ['Another reminder already goes out at this time.'];
    seen.add(s.minutes);
  });
  const ids = input.steps.map((s) => s.templateId).filter((x): x is string => !!x);
  const known = new Set((await MessageTemplate.find({ _id: { $in: ids }, workspaceId }).select('_id').lean()).map((t) => String(t._id)));
  input.steps.forEach((s, i) => {
    if (s.templateId && !known.has(s.templateId)) details[`steps.${i}.templateId`] = ['This template no longer exists. Choose another.'];
  });
  if (Object.keys(details).length) throw badRequest('VALIDATION_ERROR', Object.values(details)[0]![0]!, details);
  const flow = await reminderFlowOf(workspaceId);
  flow.set({ active: input.active, steps: input.steps.map((s) => (s.kind === 'before' ? s : { ...s, minutes: 0 })) });
  await flow.save();
  await audit(req, { workspaceId, action: 'reminder_flow.updated', metadata: { active: flow.active, steps: flow.steps.filter((s) => s.enabled).length } });
  res.json({ flow: shape(flow) });
});

const names = async (workspaceId: ReminderFlowDoc['workspaceId'], ids: unknown[]) =>
  new Map((await Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164').lean()).map((c) => [String(c._id), { id: String(c._id), name: c.name || c.profileName || c.phoneE164, phone: c.phoneE164 }]));

/** What was sent, delivered, failed or left out, newest first. */
reminderFlowRouter.get('/log', requirePermission('workspace:read'), async (req, res) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) }), req.query);
  const workspaceId = req.workspace!._id;
  const [logs, total] = await Promise.all([ReminderLog.find({ workspaceId }).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(), ReminderLog.countDocuments({ workspaceId })]);
  const [contacts, messages] = await Promise.all([
    names(workspaceId, logs.map((l) => l.contactId)),
    Message.find({ workspaceId, _id: { $in: logs.map((l) => l.messageId).filter(Boolean) } }).select('status error').lean(),
  ]);
  const message = new Map(messages.map((m) => [String(m._id), m]));
  res.json({
    items: logs.map((l) => {
      const m = l.messageId ? message.get(String(l.messageId)) : null;
      return {
        id: String(l._id),
        contact: contacts.get(String(l.contactId)) ?? null,
        kind: l.kind,
        minutes: l.minutes,
        service: l.service,
        startAt: l.startAt,
        at: l.createdAt,
        status: l.status === 'queued' ? (m?.status ?? 'queued') : l.status,
        reason: l.reason || (m?.error as { message?: string } | null | undefined)?.message || '',
      };
    }),
    total,
    pages: Math.max(1, Math.ceil(total / q.limit)),
  });
});

reminderFlowRouter.get('/upcoming', requirePermission('workspace:read'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const next = await upcomingReminders(workspaceId);
  const contacts = await names(workspaceId, next.map((x) => x.appointment.contactId));
  res.json({ items: next.map((x) => ({ appointmentId: x.appointment.id as string, contact: contacts.get(String(x.appointment.contactId)) ?? null, service: x.appointment.service, startAt: x.appointment.startAt, minutes: x.minutes, at: x.at })) });
});
