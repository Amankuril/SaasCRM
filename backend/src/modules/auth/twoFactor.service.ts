import { randomInt } from 'node:crypto';
import type { Request } from 'express';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { AppError, badRequest, conflict, unauthorized } from '../../lib/errors.js';
import { hashToken } from '../../lib/tokens.js';
import { branding } from '../admin/admin.service.js';
import { audit } from '../audit/audit.service.js';
import type { Role } from '../roles.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { LoginChallenge, LoginThrottle, type LoginChallengeDoc } from './loginChallenge.model.js';
import { matchStep, newSecret, otpauthUri } from './totp.js';
import { User, type UserDoc } from './user.model.js';

const SETUP_MINUTES = 30;
const MAX_TRIES = 5;
const LOCK_MINUTES = 15;
const RECOVERY_CODES = 10;
// Without letters and digits that look alike.
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

const wrongCode = () => badRequest('INVALID_CODE', 'That code is not right. Wait for the next code in the app and try again.');
const recoveryHash = (code: string) => hashToken(`recovery:${code.toLowerCase().replace(/[^a-z0-9]/g, '')}`);

/** 10 characters of a 31-letter alphabet, about 50 bits, so a plain hash is enough. */
function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => {
    const c = Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}
const stored = (codes: string[]) => codes.map((c) => ({ hash: recoveryHash(c), usedAt: null }));

const triesKey = (user: UserDoc) => `2fa:${user.id as string}`;

/**
 * Counts a try before the code is looked at, so many requests at once cannot each get a free guess.
 * The count belongs to the account: a new login does not start it again.
 */
async function takeTry(user: UserDoc): Promise<void> {
  const key = triesKey(user);
  const take = () => LoginThrottle.findOneAndUpdate({ key }, { $inc: { failures: 1 }, $set: { lastFailureAt: new Date() } }, { upsert: true, new: true });
  let t = await take().catch((err: { code?: number }) => {
    if (err.code === 11000) return take();
    throw err;
  });
  if (t.lockedUntil && t.lockedUntil.getTime() <= Date.now()) {
    // The lock is over: count from one again. Only one request makes this change.
    await LoginThrottle.updateOne({ key, lockedUntil: t.lockedUntil }, { $set: { failures: 0, lockedUntil: null } });
    t = await take();
  }
  if (t.failures <= MAX_TRIES) return;
  if (!t.lockedUntil) await LoginThrottle.updateOne({ key, lockedUntil: null }, { $set: { lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } });
  const minutes = t.lockedUntil ? Math.max(1, Math.ceil((t.lockedUntil.getTime() - Date.now()) / 60_000)) : LOCK_MINUTES;
  throw new AppError(429, 'LOGIN_LOCKED', `Too many wrong codes. For your security, try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
}
const clearTries = (user: UserDoc) => LoginThrottle.deleteOne({ key: triesKey(user) });

/** Checks and uses up a code of the app, or a recovery code. */
async function useCode(user: UserDoc, code: string): Promise<boolean> {
  const full = await User.findById(user._id).select('+twoFactor.secretEnc');
  const secret = full?.twoFactor?.enabledAt ? full.twoFactor.secretEnc : null;
  if (!secret) return false;
  const digits = code.replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const step = matchStep(decryptSecret(secret), digits);
    if (step === null) return false;
    // Written in the same step as it is checked: a repeated code finds nothing to change.
    const claimed = await User.updateOne({ _id: user._id, 'twoFactor.secretEnc': secret, $or: [{ 'twoFactor.lastStep': null }, { 'twoFactor.lastStep': { $lt: step } }] }, { $set: { 'twoFactor.lastStep': step } });
    return claimed.modifiedCount === 1;
  }
  const claimed = await User.updateOne({ _id: user._id, 'twoFactor.recovery': { $elemMatch: { hash: recoveryHash(code), usedAt: null } } }, { $set: { 'twoFactor.recovery.$.usedAt': new Date() } });
  return claimed.modifiedCount === 1;
}

/** The last step of every login (password, emailed code, Google, Super Admin). Does nothing for accounts without an app. */
export async function passSecondFactor(user: UserDoc, challenge: LoginChallengeDoc, code: string | undefined): Promise<void> {
  if (challenge.twoFactorAt) return;
  if (!user.twoFactor?.enabledAt) {
    // It was turned off while this login was waiting. That login skipped the emailed code, so it starts again.
    if (challenge.twoFactor) throw unauthorized('This login has expired. Please log in again.', 'CHALLENGE_EXPIRED');
    return;
  }
  if (!code) throw new AppError(409, 'TWO_FACTOR_REQUIRED', 'Enter the code from your authenticator app.');
  await takeTry(user);
  if (!(await useCode(user, code))) throw wrongCode();
  await clearTries(user);
  challenge.twoFactorAt = new Date();
  await challenge.save();
}

// ---- Setting it up ----

export async function twoFactorState(user: UserDoc) {
  const full = await User.findById(user._id).select('+twoFactor.recovery');
  const on = full?.twoFactor?.enabledAt ?? null;
  return { enabled: Boolean(on), enabledAt: on, recoveryLeft: on ? (full?.twoFactor?.recovery ?? []).filter((r) => !r.usedAt).length : 0, requiredBy: await requiringWorkspaces(user) };
}

/** A new secret to scan. The one in use, if any, keeps working until the new one is confirmed. */
export async function beginSetup(user: UserDoc) {
  const secret = newSecret();
  await User.updateOne({ _id: user._id }, { $set: { 'twoFactor.pendingEnc': encryptSecret(secret), 'twoFactor.pendingAt': new Date() } });
  return { secret, uri: otpauthUri(secret, (await branding()).appName, user.email) };
}

export async function confirmSetup(user: UserDoc, code: string): Promise<string[]> {
  const full = await User.findById(user._id).select('+twoFactor.pendingEnc +twoFactor.pendingAt');
  const { pendingEnc, pendingAt } = full?.twoFactor ?? {};
  if (!pendingEnc || !pendingAt || Date.now() - pendingAt.getTime() > SETUP_MINUTES * 60_000) throw conflict('SETUP_EXPIRED', 'This setup has expired. Start again.');
  await takeTry(user);
  const step = matchStep(decryptSecret(pendingEnc), code.replace(/\s/g, ''));
  if (step === null) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { code: ['That code is not right. Check that the time on your phone is set automatically.'] });
  const codes = newRecoveryCodes();
  // lastStep: the code typed here cannot be used again to log in.
  const saved = await User.updateOne(
    { _id: user._id, 'twoFactor.pendingEnc': pendingEnc },
    { $set: { 'twoFactor.enabledAt': new Date(), 'twoFactor.secretEnc': pendingEnc, 'twoFactor.lastStep': step, 'twoFactor.recovery': stored(codes) }, $unset: { 'twoFactor.pendingEnc': 1, 'twoFactor.pendingAt': 1 } },
  );
  if (!saved.modifiedCount) throw conflict('SETUP_EXPIRED', 'This setup has expired. Start again.');
  await clearTries(user);
  return codes;
}

export async function replaceRecoveryCodes(user: UserDoc): Promise<string[]> {
  const codes = newRecoveryCodes();
  const saved = await User.updateOne({ _id: user._id, 'twoFactor.enabledAt': { $ne: null } }, { $set: { 'twoFactor.recovery': stored(codes) } });
  if (!saved.modifiedCount) throw conflict('TWO_FACTOR_OFF', 'Turn on the authenticator app first.');
  return codes;
}

export async function removeTwoFactor(user: UserDoc): Promise<boolean> {
  const { modifiedCount } = await User.updateOne({ _id: user._id, 'twoFactor.enabledAt': { $ne: null } }, { $set: { 'twoFactor.enabledAt': null }, $unset: { 'twoFactor.secretEnc': 1, 'twoFactor.pendingEnc': 1, 'twoFactor.pendingAt': 1, 'twoFactor.lastStep': 1, 'twoFactor.recovery': 1 } });
  await Promise.all([clearTries(user), LoginChallenge.deleteMany({ userId: user._id, twoFactor: true, usedAt: null })]);
  return modifiedCount > 0;
}

/** Notes the change in the activity log of every business where this person is an owner or admin. */
export async function auditTwoFactor(req: Request, user: UserDoc, action: 'on' | 'off' | 'reset' | 'recovery_codes'): Promise<void> {
  // Deliberate cross-tenant read: this person's own memberships.
  const members = await WorkspaceMember.find({ userId: user._id, role: { $in: ['owner', 'admin'] } }).setOptions({ skipTenantScope: true }).select('workspaceId').lean();
  for (const m of members) await audit(req, { workspaceId: m.workspaceId, action: `member.two_factor_${action}`, targetType: 'user', targetId: user.id as string, metadata: { name: user.name } });
}

// ---- "Required for owners and admins" ----

export const GRACE_DAYS = 7;
const mustHave = (role: Role) => role === 'owner' || role === 'admin';

/** Until when this member may work without an authenticator app; null = nothing is asked of them. */
export function twoFactorDeadline(workspace: { twoFactorSince?: Date | null }, member: { role: string; joinedAt?: Date | null }, user: UserDoc): Date | null {
  if (!workspace.twoFactorSince || !mustHave(member.role as Role) || user.twoFactor?.enabledAt) return null;
  const from = Math.max(workspace.twoFactorSince.getTime(), member.joinedAt?.getTime() ?? 0);
  return new Date(from + GRACE_DAYS * 86_400_000);
}

/** Businesses that will not let this person turn it off. */
async function requiringWorkspaces(user: UserDoc): Promise<string[]> {
  const members = await WorkspaceMember.find({ userId: user._id, role: { $in: ['owner', 'admin'] } }).setOptions({ skipTenantScope: true }).select('workspaceId').lean();
  const list = await Workspace.find({ _id: { $in: members.map((m) => m.workspaceId) }, twoFactorSince: { $ne: null } }).select('name').lean();
  return list.map((w) => w.name);
}
export async function assertMayRemove(user: UserDoc): Promise<void> {
  const names = await requiringWorkspaces(user);
  if (names.length) throw conflict('TWO_FACTOR_REQUIRED_BY_BUSINESS', `${names.join(', ')} requires an authenticator app for owners and admins. You can move it to another phone, but not turn it off.`);
}
