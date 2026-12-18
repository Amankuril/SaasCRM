import { Router } from 'express';
import { z } from 'zod';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { User } from '../auth/user.model.js';
import { AuditLog } from './auditLog.model.js';

/** Audit filter groups: which action prefixes each one covers. */
export const AUDIT_CATEGORIES = {
  whatsapp: /^whatsapp\./,
  templates: /^template\./,
  flows: /^(flow|auto_reply|sequence|reminders?|form|ai)\./,
  campaigns: /^(campaign|contact_list)\./,
  team: /^(member|invitation)\./,
  contacts: /^(contacts?|conversation)\./,
  settings: /^(workspace|billing|api_key|webhook|fbads|admin|rmdialer)\./,
} as const;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const querySchema = z.object({
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  category: z.enum(Object.keys(AUDIT_CATEGORIES) as [keyof typeof AUDIT_CATEGORIES, ...(keyof typeof AUDIT_CATEGORIES)[]]).optional(),
  q: z.string().trim().max(100).optional(),
});

/** Mounted at /api/workspaces/:workspaceId/audit-logs (workspace already loaded). */
export const auditRouter = Router({ mergeParams: true });

auditRouter.get('/', requirePermission('audit:read'), async (req, res) => {
  const { before, limit, category, q } = parse(querySchema, req.query);
  // Search matches the action text ("template submitted") or the person who did it.
  let actorMatch: unknown[] = [];
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    const people = await User.find({ $or: [{ name: re }, { email: re }] }).select('_id').limit(200).lean();
    actorMatch = people.map((u) => u._id);
  }
  const actionFilters = [
    ...(category ? [{ action: AUDIT_CATEGORIES[category] }] : []),
    ...(q ? [{ $or: [{ action: new RegExp(q.split(/\s+/).map(escapeRegex).join('[._ ]'), 'i') }, { 'metadata.name': new RegExp(escapeRegex(q), 'i') }, { actorUserId: { $in: actorMatch } }] }] : []),
  ];
  const filter = {
    workspaceId: req.workspace!._id,
    ...(before ? { _id: { $lt: objectId(before, 'Cursor') } } : {}),
    ...(actionFilters.length ? { $and: actionFilters } : {}),
  };
  const rows = await AuditLog.find(filter).sort({ _id: -1 }).limit(limit + 1).lean();
  const page = rows.slice(0, limit);

  const actorIds = [...new Set(page.map((r) => r.actorUserId?.toString()).filter(Boolean))];
  const actors = await User.find({ _id: { $in: actorIds } }).lean();
  const actorById = new Map(actors.map((u) => [u._id.toString(), { name: u.name, email: u.email }]));

  res.json({
    items: page.map((r) => ({
      id: r._id.toString(),
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      metadata: r.metadata ?? {},
      actor: r.actorUserId ? (actorById.get(r.actorUserId.toString()) ?? null) : null,
      createdAt: r.createdAt,
    })),
    nextCursor: rows.length > limit ? page.at(-1)!._id.toString() : null,
  });
});
