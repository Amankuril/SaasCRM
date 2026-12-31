import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { AdminAction } from '../src/modules/admin/admin.model.js';
import { AuditLog } from '../src/modules/audit/auditLog.model.js';
import { codeAt, fromBase32, matchStep, stepAt, toBase32 } from '../src/modules/auth/totp.js';
import { Session } from '../src/modules/auth/session.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { LoginThrottle } from '../src/modules/auth/loginChallenge.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

let mail: MailMessage[];
beforeEach(() => {
  mail = [];
  setMailer({ send: async (m) => void mail.push(m) });
});
afterEach(() => {
  setMailer(undefined);
  vi.restoreAllMocks();
});

const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const tf = '/api/auth/me/two-factor';
const password = 'password123';
/** Codes of different steps: `next` moves on, as a used step cannot be used again. */
const code = (secret: string, next = 0) => codeAt(fromBase32(secret), stepAt(Date.now()) + next);
const verify = (body: object) => api().post('/api/auth/login/verify').send(body);
const login = async (u: TestUser, portal?: string) => (await api().post('/api/auth/login').send({ email: u.email, password, portal }).expect(200)).body as { otpRequired: boolean; challengeToken: string };

async function turnOn(u: TestUser): Promise<{ secret: string; recovery: string[] }> {
  const { secret } = (await api().post(`${tf}/setup`).set(as(u)).send({ password }).expect(200)).body;
  const { recoveryCodes } = (await api().post(`${tf}/confirm`).set(as(u)).send({ code: code(secret, -1) }).expect(200)).body;
  return { secret, recovery: recoveryCodes };
}

describe('one-time codes', () => {
  it('match the test vectors of RFC 6238 and RFC 4226', () => {
    const seed = (n: number) => Buffer.from('1234567890'.repeat(7).slice(0, n));
    const table: [number, string, string, string][] = [
      [59, '94287082', '46119246', '90693936'],
      [1111111109, '07081804', '68084774', '25091201'],
      [1111111111, '14050471', '67062674', '99943326'],
      [1234567890, '89005924', '91819424', '93441116'],
      [2000000000, '69279037', '90698825', '38618901'],
      [20000000000, '65353130', '77737706', '47863826'],
    ];
    for (const [t, sha1, sha256, sha512] of table) {
      const step = stepAt(t * 1000);
      expect([codeAt(seed(20), step, 8), codeAt(seed(32), step, 8, 'sha256'), codeAt(seed(64), step, 8, 'sha512')]).toEqual([sha1, sha256, sha512]);
    }
    expect([0, 1, 2, 9].map((n) => codeAt(seed(20), n))).toEqual(['755224', '287082', '359152', '520489']);
    expect(toBase32(seed(20))).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(fromBase32('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').equals(seed(20))).toBe(true);
  });

  it('allow one step of clock drift and no more', () => {
    const secret = toBase32(Buffer.from('12345678901234567890'));
    const now = 1_700_000_000_000;
    const at = (d: number) => matchStep(secret, codeAt(fromBase32(secret), stepAt(now) + d), now);
    expect([at(-2), at(-1), at(0), at(1), at(2)]).toEqual([null, stepAt(now) - 1, stepAt(now), stepAt(now) + 1, null]);
  });
});

describe('setting up', () => {
  it('needs the password, a right code, and stores nothing readable', async () => {
    const u = await signup();
    const wrong = await api().post(`${tf}/setup`).set(as(u)).send({ password: 'nope' }).expect(400);
    expect(wrong.body.error.details.password).toBeTruthy();
    const { secret, uri } = (await api().post(`${tf}/setup`).set(as(u)).send({ password }).expect(200)).body;
    expect(uri).toMatch(/^otpauth:\/\/totp\//);
    expect(uri).toContain(secret);
    // Not on until a code proves that the app has it.
    expect((await login(u)).otpRequired).toBe(true);
    await api().post(`${tf}/confirm`).set(as(u)).send({ code: code(secret, 5) }).expect(400);
    const { recoveryCodes } = (await api().post(`${tf}/confirm`).set(as(u)).send({ code: code(secret) }).expect(200)).body;
    expect(new Set(recoveryCodes).size).toBe(10);

    const raw = JSON.stringify(await User.collection.findOne({ email: u.email }));
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain(recoveryCodes[0]);
    // Open sessions keep working, and only a yes or no reaches the browser.
    const me = await api().get('/api/auth/me').set(as(u)).expect(200);
    expect(me.body.user.twoFactor).toBe(true);
    expect((await api().get(tf).set(as(u)).expect(200)).body).toMatchObject({ enabled: true, recoveryLeft: 10, requiredBy: [] });
    await api().post('/api/auth/refresh').set('Cookie', u.cookie).expect(200);
  });

  it('turns off only with the password', async () => {
    const u = await signup();
    await turnOn(u);
    await api().post(`${tf}/disable`).set(as(u)).send({}).expect(400);
    await api().post(`${tf}/disable`).set(as(u)).send({ password: 'nope' }).expect(400);
    expect((await api().post(`${tf}/disable`).set(as(u)).send({ password }).expect(200)).body.enabled).toBe(false);
    expect((await login(u)).otpRequired).toBe(true);
    await api().post(`${tf}/recovery-codes`).set(as(u)).send({ password }).expect(409);
  });
});

describe('every way to log in', () => {
  it('password: asks for the app code instead of an emailed one', async () => {
    const u = await signup();
    const { secret } = await turnOn(u);
    const { otpRequired, challengeToken } = await login(u);
    expect(otpRequired).toBe(false);
    expect(mail).toHaveLength(0);
    const ask = await verify({ challengeToken }).expect(409);
    expect(ask.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect(ask.headers['set-cookie']).toBeUndefined();
    expect((await verify({ challengeToken, appCode: code(secret, 5) }).expect(400)).body.error.code).toBe('INVALID_CODE');
    const ok = await verify({ challengeToken, appCode: code(secret) }).expect(200);
    expect(ok.body.accessToken).toBeTruthy();
    await verify({ challengeToken, appCode: code(secret, 1) }).expect(401);
  });

  it('emailed code: a login that was waiting when it was turned on needs both', async () => {
    const u = await signup();
    const { challengeToken } = await login(u);
    const mailed = /\b(\d{6})\b/.exec(mail.at(-1)!.text)![1]!;
    const { secret } = await turnOn(u);
    expect((await verify({ challengeToken, code: mailed }).expect(409)).body.error.code).toBe('TWO_FACTOR_REQUIRED');
    await verify({ challengeToken, code: mailed, appCode: code(secret) }).expect(200);
  });

  it('accounts that skip the emailed code still need the app code', async () => {
    const u = await signup();
    const { secret } = await turnOn(u);
    env.OTP_BYPASS_EMAILS.add(u.email);
    try {
      const { challengeToken } = await login(u);
      await verify({ challengeToken }).expect(409);
      await verify({ challengeToken, appCode: code(secret) }).expect(200);
    } finally {
      env.OTP_BYPASS_EMAILS.delete(u.email);
    }
  });

  it('Google', async () => {
    const saved = { GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET };
    Object.assign(env, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'secret' });
    try {
      const u = await signup({ email: 'priya@gmail.com' });
      const { secret } = await turnOn(u);
      const claims = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'cid', sub: 'g', email: u.email, email_verified: true, name: 'P' })).toString('base64url');
      const real = globalThis.fetch;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => (String(i).startsWith('https://oauth2.googleapis.com/token') ? new Response(JSON.stringify({ access_token: 'x', id_token: `e30.${claims}.s` })) : real(i, o)));
      const start = await api().get('/api/auth/google').expect(302);
      const cookie = (start.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('zc_gl='))!.split(';')[0]!;
      const back = await api().get(`/api/integrations/google/callback?code=abc&state=${encodeURIComponent(new URL(start.headers.location as string).searchParams.get('state')!)}`).set('Cookie', cookie).expect(302);
      const challengeToken = /#google=([\w-]+)/.exec(back.headers.location as string)![1];
      await verify({ challengeToken }).expect(409);
      await verify({ challengeToken, appCode: code(secret) }).expect(200);
    } finally {
      Object.assign(env, saved);
    }
  });

  it('Super Admin', async () => {
    const u = await signup();
    await User.updateOne({ email: u.email }, { isPlatformAdmin: true });
    const { secret } = await turnOn(u);
    const step = await login(u, 'admin');
    expect(step).toEqual({ otpRequired: false, challengeToken: expect.any(String) });
    await verify({ challengeToken: step.challengeToken }).expect(409);
    const ok = await verify({ challengeToken: step.challengeToken, appCode: code(secret) }).expect(200);
    expect(await Session.findOne({ userId: u.id }).sort({ _id: -1 }).lean()).toMatchObject({ portal: 'admin' });
    await api().get('/api/admin/workspaces').set('Authorization', `Bearer ${ok.body.accessToken}`).expect(200);
  });

  it('a new password from the reset email does not get past it', async () => {
    const u = await signup();
    await turnOn(u);
    const { challengeToken } = (await api().post('/api/auth/password/forgot').send({ email: u.email }).expect(200)).body;
    const mailed = /\b(\d{6})\b/.exec(mail.at(-1)!.text)![1]!;
    await api().post('/api/auth/password/reset').send({ challengeToken, code: mailed, password: 'newpassword1' });
    const r = await api().post('/api/auth/login').send({ email: u.email, password: 'newpassword1' }).expect(200);
    await verify({ challengeToken: r.body.challengeToken }).expect(409);
  });
});

describe('codes', () => {
  it('work once, also when two logins race', async () => {
    const u = await signup();
    const { secret } = await turnOn(u);
    const [a, b] = [await login(u), await login(u)];
    const c = code(secret);
    const both = await Promise.all([a, b].map((x) => verify({ challengeToken: x.challengeToken, appCode: c })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    await verify({ challengeToken: (await login(u)).challengeToken, appCode: c }).expect(400);
  });

  it('recovery codes work once each, however they are typed, and can be replaced', async () => {
    const u = await signup();
    const { recovery } = await turnOn(u);
    const first = await Session.findOne({ userId: u.id }).lean();
    // Log the other devices out first: this is not about the device limit.
    const enter = async (c: string) => {
      await Session.updateMany({ userId: u.id, _id: { $ne: first!._id } }, { revokedAt: new Date() });
      return (await verify({ challengeToken: (await login(u)).challengeToken, appCode: c })).status;
    };
    expect(await enter(recovery[0]!.toUpperCase().replace('-', ' '))).toBe(200);
    expect(await enter(recovery[0]!)).toBe(400);
    expect((await api().get(tf).set(as(u))).body.recoveryLeft).toBe(9);
    await api().post(`${tf}/recovery-codes`).set(as(u)).send({ password: 'nope' }).expect(400);
    const fresh = (await api().post(`${tf}/recovery-codes`).set(as(u)).send({ password }).expect(200)).body.recoveryCodes as string[];
    expect(await enter(recovery[1]!)).toBe(400);
    expect(await enter(fresh[0]!)).toBe(200);
  });

  it('lock after five wrong tries across logins, and open again later', async () => {
    const u = await signup();
    const { secret } = await turnOn(u);
    for (let i = 0; i < 5; i++) await verify({ challengeToken: (await login(u)).challengeToken, appCode: code(secret, 5) }).expect(400);
    const { challengeToken } = await login(u);
    expect((await verify({ challengeToken, appCode: code(secret) }).expect(429)).body.error.code).toBe('LOGIN_LOCKED');
    await LoginThrottle.updateMany({ key: /^2fa:/ }, { $set: { lockedUntil: new Date(Date.now() - 1000) } });
    await verify({ challengeToken, appCode: code(secret) }).expect(200);
  });
});

describe('required for owners and admins', () => {
  let owner: TestUser;
  let admin: TestUser;
  let agent: TestUser;
  let ws: string;
  const rule = (required: boolean, u = owner) => api().put(`/api/workspaces/${ws}/security`).set(as(u)).send({ required });
  beforeEach(async () => {
    [owner, admin, agent] = [await signup(), await signup(), await signup()];
    ws = (await createWorkspace(owner)).id;
    await addMember(owner, ws, admin, 'admin');
    await addMember(owner, ws, agent, 'agent');
  });

  it('is off by default, only for an owner to set, and only after trying it', async () => {
    expect((await api().get(`/api/workspaces/${ws}`).set(as(owner))).body.twoFactorDeadline).toBeNull();
    await rule(true, admin).expect(403);
    await api().get(`/api/workspaces/${ws}/security`).set(as(agent)).expect(403);
    expect((await rule(true).expect(409)).body.error.code).toBe('TWO_FACTOR_OFF');
    await turnOn(owner);
    const view = (await rule(true).expect(200)).body;
    expect(view.required).toBe(true);
    expect(view.people.map((p: { on: boolean }) => p.on).sort()).toEqual([false, true]);
  });

  it('warns first, then asks for the setup, and never touches other roles or locks everybody out', async () => {
    await turnOn(owner);
    await rule(true).expect(200);
    const during = await api().get(`/api/workspaces/${ws}`).set(as(admin)).expect(200);
    expect(new Date(during.body.twoFactorDeadline).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    // Workspace dates are cached nowhere: 8 days later the grace is over.
    const old = new Date(Date.now() - 8 * 86_400_000);
    await Workspace.updateOne({ _id: ws }, { twoFactorSince: old });
    // A new admin gets the days from when they joined.
    await api().get(`/api/workspaces/${ws}/contacts`).set(as(admin)).expect(200);
    const { WorkspaceMember } = await import('../src/modules/workspaces/member.model.js');
    await WorkspaceMember.collection.updateMany({}, { $set: { joinedAt: old } });
    expect((await api().get(`/api/workspaces/${ws}/contacts`).set(as(admin)).expect(403)).body.error.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
    await api().get(`/api/workspaces/${ws}/contacts`).set(as(agent)).expect(200);
    await api().get(`/api/workspaces/${ws}/contacts`).set(as(owner)).expect(200);

    // The way back in is always open.
    await turnOn(admin);
    await api().get(`/api/workspaces/${ws}/contacts`).set(as(admin)).expect(200);
    expect((await api().post(`${tf}/disable`).set(as(admin)).send({ password }).expect(409)).body.error.code).toBe('TWO_FACTOR_REQUIRED_BY_BUSINESS');
    await rule(false).expect(200);
    await api().post(`${tf}/disable`).set(as(admin)).send({ password }).expect(200);
    const actions = await AuditLog.distinct('action', { workspaceId: ws });
    expect(actions).toEqual(expect.arrayContaining(['workspace.two_factor_required', 'workspace.two_factor_optional', 'member.two_factor_on', 'member.two_factor_off']));
  });

  it('platform admin can reset it for someone else, on record', async () => {
    const root = await signup();
    await User.updateOne({ email: root.email }, { isPlatformAdmin: true });
    await turnOn(owner);
    await api().post(`/api/admin/users/${owner.id}/two-factor/reset`).set(as(admin)).expect(403);
    await api().post(`/api/admin/users/${root.id}/two-factor/reset`).set(as(root)).expect(400);
    await api().post(`/api/admin/users/${owner.id}/two-factor/reset`).set(as(root)).expect(204);
    expect((await login(owner)).otpRequired).toBe(true);
    expect(await AdminAction.exists({ action: 'admin.user_two_factor_reset' })).toBeTruthy();
    expect(await AuditLog.exists({ workspaceId: ws, action: 'member.two_factor_reset' })).toBeTruthy();
  });
});
