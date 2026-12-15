import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { User } from '../src/modules/auth/user.model.js';
import { api, signup } from './helpers.js';

const saved = { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
let idToken: Record<string, unknown> = {};
const jwt = (p: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(p)).toString('base64url')}.sig`;

beforeEach(() => {
  Object.assign(env, { GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret' });
  idToken = { iss: 'https://accounts.google.com', aud: 'cid.apps.googleusercontent.com', sub: 'g-1', email: 'Priya@Gmail.com', email_verified: true, name: 'Priya S' };
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    String(input).startsWith('https://oauth2.googleapis.com/token')
      ? new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600, id_token: jwt(idToken) }), { status: 200 })
      : realFetch(input, init),
  );
});
afterEach(() => {
  Object.assign(env, { GOOGLE_CLIENT_ID: saved.id, GOOGLE_CLIENT_SECRET: saved.secret });
  vi.restoreAllMocks();
});

/** Start -> Google (skipped) -> callback, carrying the nonce cookie like a browser. */
async function googleRoundTrip(next?: string) {
  const start = await api().get(`/api/auth/google${next ? `?next=${encodeURIComponent(next)}` : ''}`).expect(302);
  const to = new URL(start.headers.location as string);
  expect(to.hostname).toBe('accounts.google.com');
  expect(to.searchParams.get('scope')).toBe('openid email profile');
  const cookie = (start.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('zc_gl='))!.split(';')[0]!;
  const back = await api().get(`/api/integrations/google/callback?code=abc&state=${encodeURIComponent(to.searchParams.get('state')!)}`).set('Cookie', cookie).expect(302);
  return back.headers.location as string;
}

const tokenOf = (location: string) => /#google=([\w-]+)/.exec(location)?.[1];

describe('sign in with Google', () => {
  it('creates a verified account for a new Google user and logs in without a code', async () => {
    const location = await googleRoundTrip('/invite/abc');
    expect(location).toContain('/login?next=%2Finvite%2Fabc#google=');
    const res = await api().post('/api/auth/login/verify').send({ challengeToken: tokenOf(location) }).expect(200);
    expect(res.body.user).toMatchObject({ email: 'priya@gmail.com', name: 'Priya S', emailVerified: true });
    expect(res.body.accessToken).toEqual(expect.any(String));
  });

  it('logs into an existing account with the same email', async () => {
    const existing = await signup({ email: 'priya@gmail.com' });
    const token = tokenOf(await googleRoundTrip());
    // Still signed in from sign-up: the usual "already logged in elsewhere" check applies.
    expect((await api().post('/api/auth/login/verify').send({ challengeToken: token })).body.error.code).toBe('SESSION_ACTIVE');
    const res = await api().post('/api/auth/login/verify').send({ challengeToken: token, force: true }).expect(200);
    expect(res.body.user.id).toBe(existing.id);
    expect(await User.countDocuments({ email: 'priya@gmail.com' })).toBe(1);
  });

  it('refuses unverified Google emails, a missing nonce cookie and disabled accounts', async () => {
    idToken.email_verified = false;
    expect(await googleRoundTrip()).toContain('/login?google=unverified');

    idToken.email_verified = true;
    const start = await api().get('/api/auth/google').expect(302);
    const state = new URL(start.headers.location as string).searchParams.get('state')!;
    const noCookie = await api().get(`/api/integrations/google/callback?code=abc&state=${encodeURIComponent(state)}`).expect(302);
    expect(noCookie.headers.location).toContain('/login?google=expired');

    await signup({ email: 'priya@gmail.com' });
    await User.updateOne({ email: 'priya@gmail.com' }, { status: 'disabled' });
    expect(await googleRoundTrip()).toContain('/login?google=disabled');
  });

  it('is advertised on /auth/status only when Google keys are set', async () => {
    expect((await api().get('/api/auth/status')).body.googleLogin).toBe(true);
    Object.assign(env, { GOOGLE_CLIENT_ID: undefined });
    expect((await api().get('/api/auth/status')).body.googleLogin).toBe(false);
  });
});
