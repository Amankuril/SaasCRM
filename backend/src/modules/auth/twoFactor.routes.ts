import { Router, type Request } from 'express';
import { z } from 'zod';
import { badRequest, conflict, forbidden } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { assertNotLocked, clearFailedLogins, recordFailedLogin, verifyPassword } from './auth.service.js';
import { GRACE_DAYS, assertMayRemove, auditTwoFactor, beginSetup, confirmSetup, removeTwoFactor, replaceRecoveryCodes, twoFactorState } from './twoFactor.service.js';
import { User } from './user.model.js';

/** The signed-in person's authenticator app, at /api/auth/me/two-factor. */
export const twoFactorRouter = Router();
twoFactorRouter.use(requireAuth);

/** An open session is not enough to change how the account is protected. */
async function checkPassword(req: Request): Promise<void> {
  const { password } = parse(z.object({ password: z.string().min(1, 'Enter your password.').max(128) }), req.body);
  const user = (await User.findById(req.user!._id).select('+passwordHash'))!;
  await assertNotLocked('app', user.email);
  if (!(await verifyPassword(password, user.passwordHash))) {
    if ((await recordFailedLogin('app', user.email)) === 0) await assertNotLocked('app', user.email);
    throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { password: ['That is not your password.'] });
  }
  await clearFailedLogins('app', user.email);
}

twoFactorRouter.get('/', async (req, res) => {
  res.json(await twoFactorState(req.user!));
});

/** The secret goes only to the signed-in browser, which draws the QR code itself. */
twoFactorRouter.post('/setup', async (req, res) => {
  await checkPassword(req);
  res.set('Cache-Control', 'no-store').json(await beginSetup(req.user!));
});

twoFactorRouter.post('/confirm', async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().regex(/^\d{3}\s?\d{3}$/, 'Enter the 6-digit code.') }), req.body);
  const recoveryCodes = await confirmSetup(req.user!, code);
  await auditTwoFactor(req, req.user!, 'on');
  res.set('Cache-Control', 'no-store').json({ recoveryCodes });
});

twoFactorRouter.post('/recovery-codes', async (req, res) => {
  await checkPassword(req);
  const recoveryCodes = await replaceRecoveryCodes(req.user!);
  await auditTwoFactor(req, req.user!, 'recovery_codes');
  res.set('Cache-Control', 'no-store').json({ recoveryCodes });
});

twoFactorRouter.post('/disable', async (req, res) => {
  await checkPassword(req);
  await assertMayRemove(req.user!);
  if (await removeTwoFactor(req.user!)) await auditTwoFactor(req, req.user!, 'off');
  res.json(await twoFactorState(req.user!));
});

/** The rule of one business, at /api/workspaces/:workspaceId/security. */
export const workspaceSecurityRouter = Router({ mergeParams: true });

async function view(req: Request) {
  const workspace = req.workspace!;
  const members = await WorkspaceMember.find({ workspaceId: workspace._id, role: { $in: ['owner', 'admin'] } }).select('userId role').lean();
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) } }).select('name twoFactor.enabledAt').lean();
  return {
    required: Boolean(workspace.twoFactorSince),
    since: workspace.twoFactorSince ?? null,
    graceDays: GRACE_DAYS,
    people: members.map((m) => {
      const u = users.find((x) => x._id.equals(m.userId));
      return { id: String(m.userId), name: u?.name ?? 'Member', role: m.role, on: Boolean(u?.twoFactor?.enabledAt) };
    }),
  };
}

workspaceSecurityRouter.get('/', requirePermission('workspace:update'), async (req, res) => {
  res.json(await view(req));
});

workspaceSecurityRouter.put('/', requirePermission('workspace:update'), async (req, res) => {
  if (req.membership!.role !== 'owner') throw forbidden('Only an owner can change this.');
  const { required } = parse(z.object({ required: z.boolean() }), req.body);
  const workspace = req.workspace!;
  // The person who turns it on has tried it, and can always get in and turn it off again.
  if (required && !req.supportAccess && !req.user!.twoFactor?.enabledAt) throw conflict('TWO_FACTOR_OFF', 'Turn on the authenticator app for yourself first.');
  if (required !== Boolean(workspace.twoFactorSince)) {
    workspace.twoFactorSince = required ? new Date() : null;
    await workspace.save();
    await audit(req, { workspaceId: workspace._id, action: `workspace.two_factor_${required ? 'required' : 'optional'}` });
  }
  res.json(await view(req));
});
