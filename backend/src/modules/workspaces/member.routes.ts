import { Router } from 'express';
import { z } from 'zod';
import { conflict, forbidden, notFound, badRequest } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { User } from '../auth/user.model.js';
import { ROLES, can, canAssignRole, mayGrant, permissionsFor, rolesFor, type Role } from '../roles.js';
import type { Panel } from './workspace.model.js';
import { WorkspaceMember } from './member.model.js';
import { CustomRole, checkBranches, customRoleFor } from './customRole.model.js';

const idSchema = z.string().regex(/^[a-f0-9]{24}$/, 'Choose one from the list.');
/** customRoleId: the role is then the one it is based on. */
const updateRoleSchema = z.object({ role: z.enum(ROLES).optional(), customRoleId: idSchema.nullable().optional(), branchIds: z.array(idSchema).max(100).optional() }).refine((v) => v.role || v.customRoleId || v.branchIds, 'Nothing to update.');

/** Mounted at /api/workspaces/:workspaceId/members (workspace already loaded). */
export const memberRouter = Router({ mergeParams: true });

memberRouter.get('/', requirePermission('members:read'), async (req, res) => {
  const members = await WorkspaceMember.find({ workspaceId: req.workspace!._id }).sort({ joinedAt: 1 }).lean();
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) } }).lean();
  const userById = new Map(users.map((u) => [u._id.toString(), u]));
  const custom = new Map((await CustomRole.find({ workspaceId: req.workspace!._id }).select('name').lean()).map((r) => [String(r._id), r.name]));

  res.json({
    members: members.map((m) => {
      const user = userById.get(m.userId.toString());
      return {
        id: m._id.toString(),
        userId: m.userId.toString(),
        name: user?.name ?? 'Unknown user',
        email: user?.email ?? null,
        role: m.role,
        customRole: m.customRoleId ? { id: String(m.customRoleId), name: custom.get(String(m.customRoleId)) ?? 'Custom role' } : null,
        branchIds: (m.branchIds ?? []).map(String),
        joinedAt: m.joinedAt,
      };
    }),
  });
});

memberRouter.patch('/:memberId', requirePermission('members:manage'), async (req, res) => {
  const input = parse(updateRoleSchema, req.body);
  const actorRole = req.membership!.role as Role;
  const target = await findMember(req.workspace!._id, req.params.memberId);

  if (target.userId.equals(req.user!._id)) throw badRequest('CANNOT_CHANGE_OWN_ROLE', 'You cannot change your own role.');
  const custom = input.customRoleId ? await customRoleFor(req.workspace!._id, input.customRoleId) : null;
  const newRole = (custom?.baseRole ?? input.role ?? target.role) as Role;
  if (input.branchIds) await checkBranches(req.workspace!._id, input.branchIds);
  if (target.role === 'owner' && actorRole !== 'owner') throw forbidden('Only an owner can change another owner.');
  if (!rolesFor((req.workspace!.panel ?? 'general') as Panel).includes(newRole)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { role: ['This role is not part of this panel.'] });
  if (!canAssignRole(actorRole, newRole) || !mayGrant(req.membership!, custom ? custom.permissions : permissionsFor(newRole))) throw forbidden('You cannot assign this role.');
  if (target.role === 'owner' && newRole !== 'owner') await assertNotLastOwner(req.workspace!._id);

  const previousRole = target.role;
  target.role = newRole;
  // Choosing a built-in role takes the custom one away; changing only the branches keeps it.
  if (custom || input.role) target.set({ customRoleId: custom?._id ?? null, allowed: custom ? [...custom.permissions] : null });
  if (input.branchIds) target.set('branchIds', newRole === 'owner' ? [] : input.branchIds);
  await target.save();
  await audit(req, {
    workspaceId: req.workspace!._id,
    action: 'member.role_changed',
    targetType: 'member',
    targetId: target.id,
    metadata: { userId: target.userId.toString(), from: previousRole, to: newRole, ...(custom ? { customRole: custom.name } : {}), ...(input.branchIds ? { branches: input.branchIds.length } : {}) },
  });
  res.json({ member: { id: target.id, role: target.role } });
});

memberRouter.delete('/:memberId', async (req, res) => {
  const actorRole = req.membership!.role as Role;
  const target = await findMember(req.workspace!._id, req.params.memberId);
  const leaving = target.userId.equals(req.user!._id);

  if (!leaving) {
    if (!can(req.membership!, 'members:manage')) throw forbidden();
    if (target.role === 'owner' && actorRole !== 'owner') throw forbidden('Only an owner can remove another owner.');
  }
  if (target.role === 'owner') await assertNotLastOwner(req.workspace!._id);

  await WorkspaceMember.deleteOne({ _id: target._id, workspaceId: req.workspace!._id });
  await audit(req, {
    workspaceId: req.workspace!._id,
    action: leaving ? 'member.left' : 'member.removed',
    targetType: 'member',
    targetId: target.id,
    metadata: { userId: target.userId.toString(), role: target.role },
  });
  res.status(204).end();
});

async function findMember(workspaceId: unknown, memberId: unknown) {
  const member = await WorkspaceMember.findOne({ _id: objectId(memberId, 'Member'), workspaceId });
  if (!member) throw notFound('Member not found.');
  return member;
}

async function assertNotLastOwner(workspaceId: unknown) {
  const owners = await WorkspaceMember.countDocuments({ workspaceId, role: 'owner' });
  if (owners <= 1) throw conflict('LAST_OWNER', 'A workspace must keep at least one owner. Make someone else an owner first.');
}
