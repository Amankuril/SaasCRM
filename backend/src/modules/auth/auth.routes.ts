import { Router, type CookieOptions, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env, isProd, isTest } from '../../config/env.js';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../../lib/errors.js';
import { getMailer, loginCodeEmail } from '../../lib/mailer.js';
import { generateOpaqueToken, hashToken } from '../../lib/tokens.js';
import { emailSchema, parse, passwordSchema } from '../../lib/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import { assertNotInMaintenance, branding, platformSettings } from '../admin/admin.service.js';
import { listUserWorkspaces } from '../workspaces/workspace.service.js';
import {
  CODE_MAX_ATTEMPTS,
  CODE_MAX_SENDS,
  CODE_RESEND_SECONDS,
  CODE_TTL_MINUTES,
  appSessions,
  assertNotLocked,
  clearFailedLogins,
  closeAppSession,
  codeMatches,
  describeDevice,
  hashLoginCode,
  maskEmail,
  newLoginCode,
  recordFailedLogin,
  hashPassword,
  revokeSessionByToken,
  rotateSession,
  startSession,
  toPublicDevice,
  verifyPassword,
  type IssuedTokens,
} from './auth.service.js';
import { LoginChallenge, PasswordReset, SignupChallenge, type LoginChallengeDoc, type SignupChallengeDoc } from './loginChallenge.model.js';
import { Session } from './session.model.js';
import { startGoogleLogin } from './googleLogin.js';
import { accountRouter } from './account.routes.js';
import { twoFactorRouter } from './twoFactor.routes.js';
import { passSecondFactor } from './twoFactor.service.js';
import { googleOAuthConfigured } from '../integrations/googleSheets.js';
import { User, toPublicUser, type UserDoc } from './user.model.js';

export const REFRESH_COOKIE = 'zc_rt';

const refreshCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'strict',
  path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
};

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  handler: (req, res) => {
    res.status(429).json({
      error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.', request_id: req.id },
    });
  },
});

// Every page load and open tab refreshes its token, and an office shares one IP, so this must not
// use up the login budget. The cookie is a long random value: guessing it is not a risk here.
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1000,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  handler: (req, res) => {
    res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a few minutes.', request_id: req.id } });
  },
});

// The Super Admin portal gets a tighter budget per IP.
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => isTest,
  handler: (req, res) => {
    res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait 15 minutes.', request_id: req.id } });
  },
});

const signupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(100),
  email: emailSchema,
  password: passwordSchema,
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
  // `admin`: the Super Admin login (/admin/login) only accepts platform admins.
  portal: z.enum(['app', 'admin']).default('app'),
});

export const authRouter = Router();

/** Public: what the login/sign-up pages need to know before the user tries. */
authRouter.get('/status', async (_req, res) => {
  const s = await platformSettings();
  res.json({ signupsEnabled: s.signupsEnabled, googleLogin: googleOAuthConfigured(), maintenance: { active: s.maintenanceMode, message: s.maintenanceMessage || null } });
});

/** "Continue with Google": off to Google's account picker. */
authRouter.get('/google', authLimiter, startGoogleLogin);

/** Signed-in: the platform-wide banner set from the Super Admin panel. */
authRouter.get('/announcement', requireAuth, async (_req, res) => {
  const a = (await platformSettings()).announcement;
  res.json({ announcement: a?.active && a.text ? { text: a.text, tone: a.tone } : null });
});

/**
 * Sign-up, step 1: checks the details and emails a code. The account is created
 * by /signup/verify once the code is right (OTP_BYPASS_EMAILS skip the code).
 */
authRouter.post('/signup', authLimiter, async (req, res) => {
  const body = parse(signupSchema, req.body);
  if (!(await platformSettings()).signupsEnabled) throw forbidden('New sign-ups are paused right now. Please try again later.', 'SIGNUPS_DISABLED');
  if (await User.exists({ email: body.email })) {
    throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');
  }
  const passwordHash = await hashPassword(body.password);
  if (env.OTP_BYPASS_EMAILS.has(body.email)) {
    const user = await User.create({ name: body.name, email: body.email, passwordHash, lastLoginAt: new Date() });
    return void sendTokens(res.status(201), await startSession(user, req), toPublicUser(user));
  }

  const challengeToken = generateOpaqueToken();
  const tokenHash = hashToken(challengeToken);
  const code = newLoginCode();
  const challenge = await SignupChallenge.create({
    tokenHash,
    codeHash: hashLoginCode(code, tokenHash),
    name: body.name,
    email: body.email,
    passwordHash,
    expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
    userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
    ip: req.ip ?? null,
  });
  await sendSignupCode(challenge, code).catch(async (err) => {
    await SignupChallenge.deleteOne({ _id: challenge._id });
    throw err;
  });
  res.json({ otpRequired: true, challengeToken, email: maskEmail(body.email), expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

async function sendSignupCode(challenge: SignupChallengeDoc, code: string) {
  await getMailer().send(loginCodeEmail(challenge.email, challenge.name, code, CODE_TTL_MINUTES, describeDevice(challenge.userAgent), await branding(), 'signup'));
}

async function findSignupChallenge(token: unknown) {
  const challenge = typeof token === 'string' && token ? await SignupChallenge.findOne({ tokenHash: hashToken(token) }) : null;
  if (!challenge || challenge.usedAt || challenge.expiresAt.getTime() <= Date.now() || challenge.attempts >= CODE_MAX_ATTEMPTS) {
    throw unauthorized('This code has expired. Please sign up again.', 'CHALLENGE_EXPIRED');
  }
  return challenge;
}

authRouter.post('/signup/verify', authLimiter, async (req, res) => {
  const body = parse(z.object({ challengeToken: z.string().min(1).max(200), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.') }), req.body);
  const challenge = await findSignupChallenge(body.challengeToken);
  if (!codeMatches(body.code, challenge.tokenHash, challenge.codeHash)) {
    challenge.attempts += 1;
    await challenge.save();
    const left = CODE_MAX_ATTEMPTS - challenge.attempts;
    if (left <= 0) throw unauthorized('Too many wrong codes. Please sign up again.', 'CHALLENGE_EXPIRED');
    throw badRequest('INVALID_CODE', `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.`);
  }
  if (!(await platformSettings()).signupsEnabled) throw forbidden('New sign-ups are paused right now. Please try again later.', 'SIGNUPS_DISABLED');
  // Two sign-ups for one email can both be waiting; the first one verified wins.
  if (await User.exists({ email: challenge.email })) throw conflict('EMAIL_TAKEN', 'An account with this email already exists. Please log in.');
  challenge.usedAt = new Date();
  await challenge.save();
  const now = new Date();
  const user = await User.create({ name: challenge.name, email: challenge.email, passwordHash: challenge.passwordHash, emailVerifiedAt: now, lastLoginAt: now });
  await SignupChallenge.deleteMany({ email: challenge.email, _id: { $ne: challenge._id } });
  sendTokens(res.status(201), await startSession(user, req), toPublicUser(user));
});

authRouter.post('/signup/resend', authLimiter, async (req, res) => {
  const { challengeToken } = parse(z.object({ challengeToken: z.string().min(1).max(200) }), req.body);
  const challenge = await findSignupChallenge(challengeToken);
  const wait = CODE_RESEND_SECONDS - Math.floor((Date.now() - challenge.lastSentAt.getTime()) / 1000);
  if (wait > 0) throw new AppError(429, 'RESEND_TOO_SOON', `You can ask for a new code in ${wait} seconds.`);
  if (challenge.sends >= CODE_MAX_SENDS) throw new AppError(429, 'TOO_MANY_CODES', 'Too many codes sent. Please try again later.');
  const code = newLoginCode();
  challenge.set({ codeHash: hashLoginCode(code, challenge.tokenHash), attempts: 0, sends: challenge.sends + 1, lastSentAt: new Date(), expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000) });
  await challenge.save();
  await sendSignupCode(challenge, code);
  res.json({ email: maskEmail(challenge.email), expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

authRouter.post('/login', authLimiter, async (req, res, next) => {
  const body = parse(loginSchema, req.body);
  if (body.portal === 'admin') return void adminLimiter(req, res, () => void adminLogin(req, res, body).catch(next));
  await assertNotLocked('app', body.email);
  const user = await User.findOne({ email: body.email }).select('+passwordHash');
  const valid = await verifyPassword(body.password, user?.passwordHash);
  if (!user || !valid) return wrongPassword('app', body.email);
  if (user.status !== 'active') throw unauthorized('Your account has been disabled.', 'ACCOUNT_INACTIVE');
  await assertNotInMaintenance(user.isPlatformAdmin);
  await clearFailedLogins('app', body.email);

  // Step 2: a code goes to the account's email; the session starts once it is entered.
  const challengeToken = generateOpaqueToken();
  const tokenHash = hashToken(challengeToken);
  const code = newLoginCode();
  // OTP_BYPASS_EMAILS, and accounts with an authenticator app: the challenge starts verified and no
  // code is sent; the browser goes straight to /login/verify, which asks for the app's code and
  // applies the device limit.
  const twoFactor = Boolean(user.twoFactor?.enabledAt);
  const bypass = twoFactor || env.OTP_BYPASS_EMAILS.has(user.email);
  const challenge = await LoginChallenge.create({
    userId: user._id,
    tokenHash,
    codeHash: hashLoginCode(code, tokenHash),
    expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
    verifiedAt: bypass ? new Date() : null,
    twoFactor,
    userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
    ip: req.ip ?? null,
  });
  if (bypass) return void res.json({ otpRequired: false, challengeToken });
  await sendCode(user, challenge, code).catch(async (err) => {
    await LoginChallenge.deleteOne({ _id: challenge._id });
    throw err;
  });
  res.json({ otpRequired: true, challengeToken, email: maskEmail(user.email), expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

/** Super Admin portal: password, then the authenticator app if the account has one. Stricter lockout. */
async function adminLogin(req: Request, res: Response, body: z.infer<typeof loginSchema>) {
  await assertNotLocked('admin', body.email);
  const user = await User.findOne({ email: body.email }).select('+passwordHash');
  const valid = await verifyPassword(body.password, user?.passwordHash);
  if (!user || !valid) return wrongPassword('admin', body.email);
  if (user.status !== 'active') throw unauthorized('Your account has been disabled.', 'ACCOUNT_INACTIVE');
  // Checked after the password, so it reveals nothing to someone without it. No session is created.
  if (!user.isPlatformAdmin) throw forbidden('This account does not have Super Admin access.', 'NOT_PLATFORM_ADMIN');
  await clearFailedLogins('admin', body.email);
  if (user.twoFactor?.enabledAt) {
    const challengeToken = generateOpaqueToken();
    const tokenHash = hashToken(challengeToken);
    await LoginChallenge.create({
      userId: user._id,
      tokenHash,
      // Never sent; the challenge starts verified.
      codeHash: hashLoginCode(newLoginCode(), tokenHash),
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
      verifiedAt: new Date(),
      twoFactor: true,
      portal: 'admin',
      userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
      ip: req.ip ?? null,
    });
    return void res.json({ otpRequired: false, challengeToken });
  }
  user.lastLoginAt = new Date();
  await user.save();
  sendTokens(res, await startSession(user, req, 'admin'), toPublicUser(user));
}

async function wrongPassword(portal: 'app' | 'admin', email: string): Promise<never> {
  const left = await recordFailedLogin(portal, email);
  if (left === 0) await assertNotLocked(portal, email);
  const hint = left <= 2 ? ` ${left} attempt${left === 1 ? '' : 's'} left before a temporary lock.` : '';
  throw new AppError(401, 'INVALID_CREDENTIALS', `Incorrect email or password.${hint}`);
}

async function sendCode(user: UserDoc, challenge: LoginChallengeDoc, code: string) {
  await getMailer().send(loginCodeEmail(user.email, user.name, code, CODE_TTL_MINUTES, describeDevice(challenge.userAgent), await branding()));
}

async function findChallenge(token: unknown) {
  const challenge = typeof token === 'string' && token ? await LoginChallenge.findOne({ tokenHash: hashToken(token) }) : null;
  if (!challenge || challenge.usedAt || challenge.expiresAt.getTime() <= Date.now() || challenge.attempts >= CODE_MAX_ATTEMPTS) {
    throw unauthorized('This code has expired. Please log in again.', 'CHALLENGE_EXPIRED');
  }
  return challenge;
}

const verifySchema = z.object({
  challengeToken: z.string().min(1).max(200),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.').optional(),
  // From the authenticator app, or a recovery code.
  appCode: z.string().trim().min(6, 'Enter the code.').max(20).optional(),
  // Over the device limit: the device to log out to make room.
  removeSessionId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
});

authRouter.post('/login/verify', authLimiter, async (req, res) => {
  const body = parse(verifySchema, req.body);
  const challenge = await findChallenge(body.challengeToken);
  if (!challenge.verifiedAt) {
    if (!body.code) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { code: ['Enter the 6-digit code.'] });
    if (!codeMatches(body.code, challenge.tokenHash, challenge.codeHash)) {
      challenge.attempts += 1;
      await challenge.save();
      const left = CODE_MAX_ATTEMPTS - challenge.attempts;
      if (left <= 0) throw unauthorized('Too many wrong codes. Please log in again.', 'CHALLENGE_EXPIRED');
      throw badRequest('INVALID_CODE', `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.`);
    }
    challenge.verifiedAt = new Date();
    await challenge.save();
  }

  const user = await User.findById(challenge.userId);
  if (!user || user.status !== 'active') throw unauthorized('Your account has been disabled.', 'ACCOUNT_INACTIVE');
  await passSecondFactor(user, challenge, body.appCode);
  if (challenge.portal === 'admin') {
    if (!user.isPlatformAdmin) throw forbidden('This account does not have Super Admin access.', 'NOT_PLATFORM_ADMIN');
    challenge.usedAt = new Date();
    await challenge.save();
    user.lastLoginAt = new Date();
    await user.save();
    return void sendTokens(res, await startSession(user, req, 'admin'), toPublicUser(user));
  }
  // Logging in again in the same browser replaces its own session, so it never fills the limit.
  const cookie: unknown = req.cookies?.[REFRESH_COOKIE];
  if (typeof cookie === 'string' && cookie) await Session.updateOne({ tokenHash: hashToken(cookie), userId: user._id, portal: 'app', revokedAt: null }, { revokedAt: new Date(), revokedReason: 'logout' });
  if (body.removeSessionId) await closeAppSession(user._id, body.removeSessionId);
  const limit = (await platformSettings()).maxDevices;
  const open = await appSessions(user._id);
  if (open.length >= limit) {
    throw new AppError(409, 'DEVICE_LIMIT', `This account is already logged in on ${open.length} devices, and the limit is ${limit}. Log one out to continue.`, {
      limit,
      devices: open.map((s) => toPublicDevice(s)),
    });
  }

  challenge.usedAt = new Date();
  await challenge.save();
  user.lastLoginAt = new Date();
  user.emailVerifiedAt ??= new Date();
  await user.save();
  sendTokens(res, await startSession(user, req, 'app'), toPublicUser(user));
});

authRouter.post('/login/resend', authLimiter, async (req, res) => {
  const { challengeToken } = parse(z.object({ challengeToken: z.string().min(1).max(200) }), req.body);
  const challenge = await findChallenge(challengeToken);
  if (challenge.verifiedAt) throw conflict('ALREADY_VERIFIED', 'The code was already accepted.');
  const wait = CODE_RESEND_SECONDS - Math.floor((Date.now() - challenge.lastSentAt.getTime()) / 1000);
  if (wait > 0) throw new AppError(429, 'RESEND_TOO_SOON', `You can ask for a new code in ${wait} seconds.`);
  if (challenge.sends >= CODE_MAX_SENDS) throw new AppError(429, 'TOO_MANY_CODES', 'Too many codes sent. Please log in again later.');
  const user = await User.findById(challenge.userId);
  if (!user) throw unauthorized('This code has expired. Please log in again.', 'CHALLENGE_EXPIRED');
  const code = newLoginCode();
  challenge.set({ codeHash: hashLoginCode(code, challenge.tokenHash), attempts: 0, sends: challenge.sends + 1, lastSentAt: new Date(), expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000) });
  await challenge.save();
  await sendCode(user, challenge, code);
  res.json({ email: maskEmail(user.email), expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

// ---- Forgot password ----

/**
 * Step 1: emails a reset code. The reply is the same whether or not the email
 * has an account, so it can't be used to find out who is registered.
 */
authRouter.post('/password/forgot', authLimiter, async (req, res) => {
  const { email } = parse(z.object({ email: emailSchema }), req.body);
  const user = await User.findOne({ email });
  const usable = user && user.status === 'active' ? user : null;
  const challengeToken = generateOpaqueToken();
  const tokenHash = hashToken(challengeToken);
  const code = newLoginCode();
  const reset = await PasswordReset.create({
    userId: usable?._id ?? null,
    tokenHash,
    codeHash: hashLoginCode(code, tokenHash),
    expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
    userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
    ip: req.ip ?? null,
  });
  if (usable) {
    await sendResetCode(usable, reset.userAgent, code).catch(async (err) => {
      await PasswordReset.deleteOne({ _id: reset._id });
      throw err;
    });
  }
  res.json({ otpRequired: true, challengeToken, email: maskEmail(email), expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

async function sendResetCode(user: UserDoc, userAgent: string | null | undefined, code: string) {
  await getMailer().send(loginCodeEmail(user.email, user.name, code, CODE_TTL_MINUTES, describeDevice(userAgent), await branding(), 'reset'));
}

async function findReset(token: unknown) {
  const reset = typeof token === 'string' && token ? await PasswordReset.findOne({ tokenHash: hashToken(token) }) : null;
  if (!reset || reset.usedAt || reset.expiresAt.getTime() <= Date.now() || reset.attempts >= CODE_MAX_ATTEMPTS) {
    throw unauthorized('This code has expired. Please ask for a new one.', 'CHALLENGE_EXPIRED');
  }
  return reset;
}

/** Step 2: the code and the new password. Every open session is signed out. */
authRouter.post('/password/reset', authLimiter, async (req, res) => {
  const body = parse(
    z.object({ challengeToken: z.string().min(1).max(200), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code.'), password: passwordSchema }),
    req.body,
  );
  const reset = await findReset(body.challengeToken);
  // No account: the code can never match, so it fails exactly like a wrong code.
  if (!reset.userId || !codeMatches(body.code, reset.tokenHash, reset.codeHash)) {
    reset.attempts += 1;
    await reset.save();
    const left = CODE_MAX_ATTEMPTS - reset.attempts;
    if (left <= 0) throw unauthorized('Too many wrong codes. Please ask for a new one.', 'CHALLENGE_EXPIRED');
    throw badRequest('INVALID_CODE', `That code is not right. ${left} attempt${left === 1 ? '' : 's'} left.`);
  }
  const user = await User.findById(reset.userId);
  if (!user || user.status !== 'active') throw unauthorized('This code has expired. Please ask for a new one.', 'CHALLENGE_EXPIRED');
  reset.usedAt = new Date();
  await reset.save();
  user.passwordHash = await hashPassword(body.password);
  user.emailVerifiedAt ??= new Date();
  await user.save();
  await PasswordReset.updateMany({ userId: user._id, usedAt: null }, { usedAt: new Date() });
  await Session.updateMany({ userId: user._id, revokedAt: null }, { revokedAt: new Date(), revokedReason: 'logout' });
  await clearFailedLogins('app', user.email);
  res.json({ email: user.email });
});

authRouter.post('/password/resend', authLimiter, async (req, res) => {
  const { challengeToken } = parse(z.object({ challengeToken: z.string().min(1).max(200) }), req.body);
  const reset = await findReset(challengeToken);
  const wait = CODE_RESEND_SECONDS - Math.floor((Date.now() - reset.lastSentAt.getTime()) / 1000);
  if (wait > 0) throw new AppError(429, 'RESEND_TOO_SOON', `You can ask for a new code in ${wait} seconds.`);
  if (reset.sends >= CODE_MAX_SENDS) throw new AppError(429, 'TOO_MANY_CODES', 'Too many codes sent. Please try again later.');
  const code = newLoginCode();
  reset.set({ codeHash: hashLoginCode(code, reset.tokenHash), attempts: 0, sends: reset.sends + 1, lastSentAt: new Date(), expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000) });
  await reset.save();
  const user = reset.userId ? await User.findById(reset.userId) : null;
  if (user) await sendResetCode(user, reset.userAgent, code);
  res.json({ expiresInSeconds: CODE_TTL_MINUTES * 60, resendInSeconds: CODE_RESEND_SECONDS });
});

/** Settings > Active devices: where this account is logged in. */
authRouter.get('/sessions', requireAuth, async (req, res) => {
  const [sessions, settings] = await Promise.all([appSessions(req.user!._id), platformSettings()]);
  res.json({ limit: settings.maxDevices, devices: sessions.map((s) => toPublicDevice(s, req.sessionId)) });
});

authRouter.delete('/sessions/:sessionId', requireAuth, async (req, res) => {
  const id = String(req.params.sessionId);
  if (id === req.sessionId) throw badRequest('CURRENT_DEVICE', 'This is the device you are using. Use "Log out" instead.');
  if (!(await closeAppSession(req.user!._id, id))) throw notFound('That device is already logged out.');
  res.status(204).end();
});

/** Open tabs check in every minute: keeps "last active" fresh and learns if the device was logged out. */
authRouter.post('/heartbeat', requireAuth, async (req, res) => {
  await Session.updateOne({ _id: req.sessionId, revokedAt: null }, { lastSeenAt: new Date() });
  res.status(204).end();
});

authRouter.post('/refresh', refreshLimiter, async (req, res) => {
  const token: unknown = req.cookies?.[REFRESH_COOKIE];
  if (typeof token !== 'string' || !token) throw unauthorized('Please log in.', 'REFRESH_MISSING');

  const tokens = await rotateSession(token, req.get('user-agent')).catch((err) => {
    res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions, maxAge: undefined });
    throw err;
  });
  const user = await User.findById(tokens.userId);
  if (!user || user.status !== 'active') throw unauthorized('Your account is not active.', 'ACCOUNT_INACTIVE');
  sendTokens(res, tokens, toPublicUser(user));
});

authRouter.post('/logout', async (req, res) => {
  const token: unknown = req.cookies?.[REFRESH_COOKIE];
  if (typeof token === 'string' && token) await revokeSessionByToken(token);
  res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions, maxAge: undefined });
  res.status(204).end();
});

authRouter.get('/me', requireAuth, async (req, res) => {
  res.json({ user: toPublicUser(req.user!), workspaces: await listUserWorkspaces(req.user!._id) });
});

authRouter.use('/me/two-factor', twoFactorRouter);
authRouter.use('/me', accountRouter);

function sendTokens(res: Response, tokens: IssuedTokens, user: ReturnType<typeof toPublicUser>) {
  if (tokens.refreshToken) res.cookie(REFRESH_COOKIE, tokens.refreshToken, refreshCookieOptions);
  res.json({ user, accessToken: tokens.accessToken });
}
