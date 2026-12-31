import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { env, isProd } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { generateOpaqueToken, hashToken } from '../../lib/tokens.js';
import { assertNotInMaintenance, platformSettings } from '../admin/admin.service.js';
import { encodeState, exchangeLoginCode, googleLoginUrl, googleOAuthConfigured, GOOGLE_REDIRECT_PATH, type OAuthState } from '../integrations/googleSheets.js';
import { CODE_TTL_MINUTES, hashLoginCode, hashPassword, newLoginCode } from './auth.service.js';
import { LoginChallenge } from './loginChallenge.model.js';
import { User } from './user.model.js';

/**
 * "Continue with Google" on the login and sign-up pages. Google has already
 * checked the email, so no emailed code is needed. The callback leaves a
 * pre-verified login challenge, and the browser finishes through
 * /auth/login/verify, which still handles "logged in on another browser".
 */

const NONCE_COOKIE = 'zc_gl';
const nonceCookie = { httpOnly: true, secure: isProd, sameSite: 'lax' as const, path: GOOGLE_REDIRECT_PATH, maxAge: 10 * 60_000 };

/** Only app paths, never another site. */
const safeNext = (v: unknown) => (typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\') && v.length <= 500 ? v : undefined);

export function startGoogleLogin(req: Request, res: Response) {
  if (!googleOAuthConfigured()) return res.redirect(`${env.APP_URL}/login?google=unavailable`);
  const nonce = randomBytes(16).toString('base64url');
  res.cookie(NONCE_COOKIE, nonce, nonceCookie);
  const state = encodeState({ workspaceId: '', userId: '', campaignId: '', purpose: 'login', nonce, next: safeNext(req.query.next) });
  res.redirect(googleLoginUrl(state));
}

export async function googleLoginCallback(state: OAuthState, req: Request, res: Response) {
  const query = state.next ? `?next=${encodeURIComponent(state.next)}` : '';
  const fail = (reason: string) => res.redirect(`${env.APP_URL}/login?google=${reason}${state.next ? `&next=${encodeURIComponent(state.next)}` : ''}`);
  const cookie: unknown = req.cookies?.[NONCE_COOKIE];
  res.clearCookie(NONCE_COOKIE, { ...nonceCookie, maxAge: undefined });
  const nonceOk = typeof cookie === 'string' && !!state.nonce && cookie.length === state.nonce.length && timingSafeEqual(Buffer.from(cookie), Buffer.from(state.nonce));
  if (!nonceOk) return fail('expired');
  if (req.query.error || !req.query.code) return fail('denied');

  try {
    const google = await exchangeLoginCode(String(req.query.code));
    if (!google.emailVerified) return fail('unverified');
    let user = await User.findOne({ email: google.email });
    if (!user) {
      if (!(await platformSettings()).signupsEnabled) return fail('signups_off');
      // No password yet: a random one nobody knows. "Forgot password" can set a real one.
      user = await User.create({
        name: (google.name ?? google.email.split('@')[0]!).slice(0, 100),
        email: google.email,
        passwordHash: await hashPassword(generateOpaqueToken()),
        emailVerifiedAt: new Date(),
      });
    }
    if (user.status !== 'active') return fail('disabled');
    try {
      await assertNotInMaintenance(user.isPlatformAdmin);
    } catch (err) {
      if (err instanceof AppError) return fail('maintenance');
      throw err;
    }
    const challengeToken = generateOpaqueToken();
    const tokenHash = hashToken(challengeToken);
    await LoginChallenge.create({
      userId: user._id,
      tokenHash,
      // Never sent; the challenge starts verified.
      codeHash: hashLoginCode(newLoginCode(), tokenHash),
      expiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60_000),
      verifiedAt: new Date(),
      twoFactor: Boolean(user.twoFactor?.enabledAt),
      userAgent: req.get('user-agent')?.slice(0, 300) ?? null,
      ip: req.ip ?? null,
    });
    // In the fragment, so it stays out of server and proxy logs.
    return res.redirect(`${env.APP_URL}/login${query}#google=${challengeToken}`);
  } catch (err) {
    logger.warn({ err }, 'Google login callback failed');
    return fail('failed');
  }
}
