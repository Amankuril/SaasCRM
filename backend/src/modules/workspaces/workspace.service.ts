import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { permissionsFor, type Role } from '../roles.js';
import type { UserDoc } from '../auth/user.model.js';
import { WorkspaceMember, type MemberDoc } from './member.model.js';
import { Subscription } from '../billing/billing.model.js';
import { getPlan, startSubscription } from '../billing/billing.service.js';
import { CustomRole } from './customRole.model.js';
import { type InstituteMode, type Panel, Workspace, toPublicWorkspace, type WorkspaceDoc } from './workspace.model.js';

export interface CreateWorkspaceInput {
  name: string;
  timezone: string;
  country: string;
  currency: string;
  panel?: Panel;
  industry?: string | null;
  /** Education: coaching institute or school. */
  mode?: InstituteMode;
}

/** All workspaces the user belongs to, with their role in each. */
export async function listUserWorkspaces(userId: Types.ObjectId) {
  // Deliberate cross-tenant read: this user's own memberships across workspaces.
  const memberships = await WorkspaceMember.find({ userId }).setOptions({ skipTenantScope: true }).lean();
  const workspaces = await Workspace.find({ _id: { $in: memberships.map((m) => m.workspaceId) } }).sort({ name: 1 });
  const byWorkspace = new Map(memberships.map((m) => [m.workspaceId.toString(), m]));
  const subs = new Map((await Subscription.find({ workspaceId: { $in: workspaces.map((w) => w._id) } }).select('workspaceId planCode status').lean()).map((s) => [s.workspaceId.toString(), s]));
  const names = new Map(await Promise.all([...new Set([...subs.values()].map((s) => s.planCode))].map(async (code) => [code, (await getPlan(code)).name] as const)));
  return workspaces.map((ws) => {
    const m = byWorkspace.get(ws.id as string)!;
    const sub = subs.get(ws.id as string);
    return { ...toPublicWorkspace(ws), role: m.role as Role, lastUsedAt: m.lastUsedAt ?? null, plan: sub ? { name: names.get(sub.planCode) ?? sub.planCode, status: sub.status } : null };
  });
}

export async function createWorkspace(user: UserDoc, input: CreateWorkspaceInput): Promise<WorkspaceDoc> {
  const { mode, ...fields } = input;
  // A new institute starts in the new design. Those from before it keep the earlier one until they switch.
  const institute = input.panel === 'education' ? { institute: { newUi: true, ...(mode ? { mode } : {}) } } : {};
  const workspace = await Workspace.create({ ...fields, ...institute, slug: await uniqueSlug(input.name), createdBy: user._id });
  try {
    await WorkspaceMember.create({ workspaceId: workspace._id, userId: user._id, role: 'owner' });
    await startSubscription(workspace._id, user._id);
  } catch (err) {
    // No transaction (works on standalone MongoDB too): undo the workspace if the owner row fails.
    await WorkspaceMember.deleteOne({ workspaceId: workspace._id, userId: user._id });
    await Workspace.deleteOne({ _id: workspace._id });
    throw err;
  }
  return workspace;
}

export async function workspaceContext(workspace: WorkspaceDoc, membership: MemberDoc) {
  const role = membership.role as Role;
  const custom = membership.customRoleId ? await CustomRole.findOne({ _id: membership.customRoleId, workspaceId: workspace._id }).select('name').lean() : null;
  return {
    workspace: toPublicWorkspace(workspace),
    membership: { id: membership.id as string, role, roleName: custom?.name ?? null, permissions: permissionsFor(membership), branchIds: (membership.branchIds ?? []).map(String) },
  };
}

async function uniqueSlug(name: string): Promise<string> {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'workspace';
  for (;;) {
    const slug = `${base}-${randomBytes(3).toString('hex')}`;
    if (!(await Workspace.exists({ slug }))) return slug;
  }
}
