import { Router, type Request } from 'express';
import { z } from 'zod';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Invitation } from '../invitations/invitation.model.js';
import { ALL_PERMISSIONS, ROLES, can, mayGrant, permissionsFor, rolesFor, type Permission, type Role } from '../roles.js';
import { CustomRole, type CustomRoleDoc } from './customRole.model.js';
import { WorkspaceMember } from './member.model.js';
import type { Panel } from './workspace.model.js';

/** Mounted at /api/workspaces/:workspaceId/roles. */
export const roleRouter = Router({ mergeParams: true });

const serialize = (r: CustomRoleDoc, members: number) => ({ id: r.id as string, name: r.name, baseRole: r.baseRole as Role, permissions: permissionsFor({ role: r.baseRole, allowed: r.permissions }), members });
const available = (req: Request) => rolesFor((req.workspace!.panel ?? 'general') as Panel);

roleRouter.get('/', requirePermission('members:read'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [roles, used] = await Promise.all([CustomRole.find({ workspaceId }).sort({ name: 1 }), WorkspaceMember.aggregate<{ _id: unknown; n: number }>([{ $match: { workspaceId, customRoleId: { $ne: null } } }, { $group: { _id: '$customRoleId', n: { $sum: 1 } } }])]);
  const count = new Map(used.map((u) => [String(u._id), u.n]));
  res.json({ builtIn: available(req).map((role) => ({ role, permissions: permissionsFor(role) })), custom: roles.map((r) => serialize(r, count.get(r.id as string) ?? 0)) });
});

const permission = z.string().refine((p): p is Permission => (ALL_PERMISSIONS as string[]).includes(p), 'Unknown permission.');
const roleSchema = z.object({ name: z.string().trim().min(2, 'Enter a name.').max(60), baseRole: z.enum(ROLES).refine((r) => r !== 'owner', 'The owner role cannot be changed.'), permissions: z.array(permission).max(200) });

/** A custom role can only take permissions away from the built-in role, and nobody can hand out what they do not hold. */
function check(req: Request, input: z.infer<typeof roleSchema>) {
  if (!available(req).includes(input.baseRole)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { baseRole: ['This role is not part of this panel.'] });
  const extra = input.permissions.filter((p) => !can(input.baseRole, p));
  if (extra.length) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { permissions: ['A custom role cannot have more rights than the role it is based on.'] });
  if (!mayGrant(req.membership!, input.permissions)) throw forbidden('You cannot give a permission you do not have.');
}
const nameTaken = (err: unknown): never => {
  if ((err as { code?: number }).code === 11000) throw conflict('ROLE_EXISTS', 'There is already a role with this name.');
  throw err;
};
async function load(req: Request) {
  const role = await CustomRole.findOne({ _id: objectId(req.params.roleId, 'Role'), workspaceId: req.workspace!._id });
  if (!role) throw notFound('Role not found.');
  return role;
}

roleRouter.post('/', requirePermission('members:manage'), async (req, res) => {
  const input = parse(roleSchema, req.body);
  check(req, input);
  const role = (await CustomRole.create({ ...input, workspaceId: req.workspace!._id }).catch(nameTaken)) as CustomRoleDoc;
  await audit(req, { workspaceId: role.workspaceId, action: 'role.created', targetType: 'role', targetId: role.id as string, metadata: { name: role.name, baseRole: role.baseRole, permissions: input.permissions } });
  res.status(201).json({ role: serialize(role, 0) });
});

roleRouter.put('/:roleId', requirePermission('members:manage'), async (req, res) => {
  const input = parse(roleSchema, req.body);
  check(req, input);
  const role = await load(req);
  const own = req.membership!.customRoleId;
  if (own && role._id.equals(own)) throw forbidden('You cannot change your own role.');
  const before = [...role.permissions];
  role.set(input);
  await role.save().catch(nameTaken);
  // Counts from the next request of everybody who has it.
  const r = await WorkspaceMember.updateMany({ workspaceId: role.workspaceId, customRoleId: role._id }, { $set: { role: input.baseRole, allowed: input.permissions } });
  await audit(req, { workspaceId: role.workspaceId, action: 'role.updated', targetType: 'role', targetId: role.id as string, metadata: { name: role.name, before, after: input.permissions } });
  res.json({ role: serialize(role, r.matchedCount) });
});

roleRouter.delete('/:roleId', requirePermission('members:manage'), async (req, res) => {
  const role = await load(req);
  const where = { workspaceId: role.workspaceId, customRoleId: role._id };
  if (await WorkspaceMember.exists(where)) throw conflict('ROLE_IN_USE', 'Give the people with this role another one first.');
  if (await Invitation.exists({ ...where, acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } })) throw conflict('ROLE_IN_USE', 'An open invitation uses this role. Cancel it first.');
  await CustomRole.deleteOne({ _id: role._id, workspaceId: role.workspaceId });
  await audit(req, { workspaceId: role.workspaceId, action: 'role.deleted', targetType: 'role', targetId: role.id as string, metadata: { name: role.name } });
  res.status(204).end();
});
