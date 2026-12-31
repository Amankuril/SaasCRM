import type { RequestHandler } from 'express';
import { AppError, forbidden, notFound } from '../lib/errors.js';
import { objectId } from '../lib/validate.js';
import { assertAccess } from '../modules/billing/billing.service.js';
import { twoFactorDeadline } from '../modules/auth/twoFactor.service.js';
import { can, reaches, type Permission, type Role } from '../modules/roles.js';
import { WorkspaceMember } from '../modules/workspaces/member.model.js';
import { Workspace, type Panel } from '../modules/workspaces/workspace.model.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Resolves `:workspaceId` through the signed-in user's membership. A user who is not a
 * member gets 404 (not 403) so workspace ids cannot be probed.
 */
export const loadWorkspace: RequestHandler = async (req, _res, next) => {
  const workspaceId = objectId(req.params.workspaceId, 'Workspace');

  let membership = await WorkspaceMember.findOne({ workspaceId, userId: req.user!._id });
  // Support access: a platform admin who is not a member acts as an (unsaved) owner. Every
  // change they make is still audited under their own account, flagged `supportAccess`.
  const support = !membership && req.user!.isPlatformAdmin;
  if (support) membership = new WorkspaceMember({ workspaceId, userId: req.user!._id, role: 'owner' });
  if (!membership) throw notFound('Workspace not found.');

  const workspace = await Workspace.findById(workspaceId);
  if (!workspace) throw notFound('Workspace not found.');

  // Suspended workspaces stay readable (export, history) but cannot change anything,
  // except for platform admins fixing things on the customer's behalf.
  if (workspace.status === 'suspended' && !READ_METHODS.has(req.method) && !req.user!.isPlatformAdmin) {
    throw new AppError(403, 'WORKSPACE_SUSPENDED', 'This workspace is suspended. Contact support to restore access.');
  }

  // Setting it up is part of the person's own account, so nobody is ever shut out for good.
  const deadline = support ? null : twoFactorDeadline(workspace, membership, req.user!);
  if (deadline && deadline.getTime() <= Date.now()) {
    throw new AppError(403, 'TWO_FACTOR_SETUP_REQUIRED', `${workspace.name} asks owners and admins to log in with an authenticator app. Set it up to continue.`);
  }

  req.workspace = workspace;
  req.membership = membership;
  req.supportAccess = support;
  next();
};

/** The industry modules exist only in their own panel. */
export function requirePanel(...panels: Panel[]): RequestHandler {
  return (req, _res, next) => {
    if (!panels.includes((req.workspace!.panel ?? 'general') as Panel)) throw forbidden('This is not part of your panel.', 'WRONG_PANEL');
    next();
  };
}

/** Without an active plan, records stay readable but nothing can be added or changed. */
export const requirePlanForChanges: RequestHandler = async (req, _res, next) => {
  if (!READ_METHODS.has(req.method)) await assertAccess(req.workspace!._id);
  next();
};

/** Teachers, doctors and accountants reach only their part of the API. */
export const limitRoleArea: RequestHandler = (req, _res, next) => {
  if (!reaches(req.membership!.role as Role, req.path)) throw forbidden();
  next();
};

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.membership || !can(req.membership.role as Role, permission)) throw forbidden();
    next();
  };
}
