import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { PlatformSettings } from '../src/modules/admin/admin.model.js';
import { clearPlatformSettingsCache } from '../src/modules/admin/admin.service.js';
import { LoginChallenge } from '../src/modules/auth/loginChallenge.model.js';
import { Session } from '../src/modules/auth/session.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { api, refreshCookie, signup } from './helpers.js';

let mail: MailMessage[];
beforeEach(() => {
  mail = [];
  setMailer({ send: async (m) => void mail.push(m) });
});
afterEach(() => setMailer(undefined));

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0';
const lastCode = () => /\b(\d{6})\b/.exec(mail.at(-1)!.text)![1]!;

async function passwordStep(email: string, ua = CHROME) {
  const res = await api().post('/api/auth/login').set('User-Agent', ua).send({ email, password: 'password123' }).expect(200);
  return res.body as { otpRequired: boolean; challengeToken: string; email: string };
}
const verify = (body: object, ua = CHROME) => api().post('/api/auth/login/verify').set('User-Agent', ua).send(body);

describe('business login with an emailed code', () => {
  it('skips the code for OTP_BYPASS_EMAILS but still checks the password and other sessions', async () => {
    const user = await signup({ email: 'owner@example.com' });
    env.OTP_BYPASS_EMAILS.add('owner@example.com');
    try {
      await api().post('/api/auth/login').send({ email: 'OWNER@example.com', password: 'wrong-pass' }).expect(401);
      const step = await passwordStep('Owner@Example.com');
      expect(step).toEqual({ otpRequired: false, challengeToken: expect.any(String) });
      expect(mail).toHaveLength(0);

      // The signup session stays open next to this one.
      const ok = await verify({ challengeToken: step.challengeToken }).expect(200);
      expect(ok.body.user.email).toBe(user.email);
    } finally {
      env.OTP_BYPASS_EMAILS.delete('owner@example.com');
    }
  });

  it('emails a code after the password and only starts a session once it is entered', async () => {
    const user = await signup({ email: 'otp@example.com' });

    const step = await passwordStep(user.email);
    expect(step).toMatchObject({ otpRequired: true, email: 'ot**@example.com' });
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to: 'otp@example.com', subject: expect.stringMatching(/^\d{6} is your Connect CRM login code$/) });
    expect(mail[0]!.text).toContain('Chrome on Windows');
    // Nothing secret is stored in the clear.
    const stored = await LoginChallenge.findOne().lean();
    expect(JSON.stringify(stored)).not.toContain(lastCode());

    const wrong = await verify({ challengeToken: step.challengeToken, code: lastCode() === '000000' ? '111111' : '000000' }).expect(400);
    expect(wrong.body.error).toMatchObject({ code: 'INVALID_CODE', message: 'That code is not right. 4 attempts left.' });
    await verify({ challengeToken: 'forged', code: lastCode() }).expect(401);

    const ok = await verify({ challengeToken: step.challengeToken, code: lastCode() }).expect(200);
    expect(ok.body.accessToken).toEqual(expect.any(String));
    expect(refreshCookie(ok.headers)).toMatch(/^zc_rt=/);
    expect((await User.findById(user.id))!.emailVerifiedAt).toBeInstanceOf(Date);
    // A challenge works once.
    expect((await verify({ challengeToken: step.challengeToken, code: lastCode() }).expect(401)).body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('locks the challenge after 5 wrong codes and limits resends', async () => {
    const user = await signup();
    const step = await passwordStep(user.email);
    const bad = lastCode() === '123456' ? '654321' : '123456';
    for (let i = 0; i < 4; i++) await verify({ challengeToken: step.challengeToken, code: bad }).expect(400);
    expect((await verify({ challengeToken: step.challengeToken, code: bad }).expect(401)).body.error.code).toBe('CHALLENGE_EXPIRED');
    await verify({ challengeToken: step.challengeToken, code: lastCode() }).expect(401);

    const again = await passwordStep(user.email);
    expect((await api().post('/api/auth/login/resend').send({ challengeToken: again.challengeToken }).expect(429)).body.error.code).toBe('RESEND_TOO_SOON');
    await LoginChallenge.updateMany({}, { lastSentAt: new Date(Date.now() - 60_000) });
    const first = lastCode();
    await api().post('/api/auth/login/resend').send({ challengeToken: again.challengeToken }).expect(200);
    expect(mail).toHaveLength(3);
    // Only the newest code works (unless the two happen to match).
    if (first !== lastCode()) await verify({ challengeToken: again.challengeToken, code: first }).expect(400);
  });

  const login = async (email: string, ua: string, extra: object = {}) => {
    const step = await passwordStep(email, ua);
    return { step, res: await verify({ challengeToken: step.challengeToken, code: lastCode(), ...extra }, ua) };
  };
  const me = (token: string) => api().get('/api/auth/me').set('Authorization', `Bearer ${token}`);

  it('keeps two devices logged in and asks which one to remove for a third', async () => {
    const first = await signup({ email: 'devices@example.com' });
    const second = (await login(first.email, FIREFOX)).res;
    expect(second.status).toBe(200);
    // The second login did not touch the first device.
    await me(first.token).expect(200);
    await me(second.body.accessToken).expect(200);

    const { step, res } = await login(first.email, CHROME);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'DEVICE_LIMIT', details: { limit: 2, devices: [{ device: 'Firefox on Linux' }, { device: 'an unknown browser' }] } });
    // Someone else's session id does not make room.
    const stranger = await signup();
    const strangerSession = (await Session.findOne({ userId: stranger.id }))!;
    await verify({ challengeToken: step.challengeToken, removeSessionId: strangerSession.id }).expect(409);
    await me(stranger.token).expect(200);

    // The code was already accepted, so only the choice is needed.
    const third = await verify({ challengeToken: step.challengeToken, removeSessionId: res.body.error.details.devices[1].id }).expect(200);
    await me(third.body.accessToken).expect(200);
    await me(second.body.accessToken).expect(200);
    expect((await me(first.token).expect(401)).body.error.code).toBe('SESSION_REPLACED');
    expect((await api().post('/api/auth/refresh').set('Cookie', first.cookie).expect(401)).body.error.code).toBe('SESSION_REPLACED');
  });

  it('logging in again in the same browser does not use up a second place', async () => {
    const user = await signup({ email: 'again@example.com' });
    const step = await passwordStep(user.email);
    await api().post('/api/auth/login/verify').set('Cookie', user.cookie).send({ challengeToken: step.challengeToken, code: lastCode() }).expect(200);
    expect(await Session.countDocuments({ userId: user.id, revokedAt: null })).toBe(1);
  });

  it('follows the limit from the platform settings', async () => {
    await PlatformSettings.updateOne({ key: 'platform' }, { maxDevices: 3 }, { upsert: true });
    clearPlatformSettingsCache();
    try {
      const user = await signup({ email: 'three@example.com' });
      expect((await login(user.email, FIREFOX)).res.status).toBe(200);
      expect((await login(user.email, CHROME)).res.status).toBe(200);
      expect((await login(user.email, CHROME)).res.status).toBe(409);
    } finally {
      await PlatformSettings.updateOne({ key: 'platform' }, { maxDevices: 2 });
      clearPlatformSettingsCache();
    }
  });

  it('lists the devices and logs one out', async () => {
    const user = await signup({ email: 'list@example.com' });
    const other = (await login(user.email, FIREFOX)).res.body.accessToken as string;
    const auth = { Authorization: `Bearer ${user.token}` };
    const { limit, devices } = (await api().get('/api/auth/sessions').set(auth).expect(200)).body as { limit: number; devices: { id: string; device: string; current: boolean }[] };
    expect(limit).toBe(2);
    expect(devices.map((d) => [d.device, d.current])).toEqual(expect.arrayContaining([['Firefox on Linux', false], ['an unknown browser', true]]));
    const stranger = await signup();
    const target = devices.find((d) => !d.current)!.id;
    await api().delete(`/api/auth/sessions/${target}`).set('Authorization', `Bearer ${stranger.token}`).expect(404);
    await api().delete(`/api/auth/sessions/${devices.find((d) => d.current)!.id}`).set(auth).expect(400);
    await api().delete(`/api/auth/sessions/${target}`).set(auth).expect(204);
    expect((await me(other).expect(401)).body.error.code).toBe('SESSION_REPLACED');
    await me(user.token).expect(200);
  });
});

describe('failed password lockout', () => {
  it('locks business logins after 5 wrong passwords, warning as it gets close', async () => {
    const user = await signup({ email: 'lock@example.com' });
    const tryWrong = () => api().post('/api/auth/login').send({ email: user.email, password: 'nope-nope' });
    for (let i = 0; i < 3; i++) expect((await tryWrong()).body.error.message).toMatch(/^Incorrect email or password\.( \d attempts? left)?/);
    expect((await tryWrong()).body.error.message).toContain('1 attempt left');
    const locked = await tryWrong();
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('LOGIN_LOCKED');
    // Even the right password waits out the lock.
    expect((await api().post('/api/auth/login').send({ email: user.email, password: 'password123' })).body.error.code).toBe('LOGIN_LOCKED');
    expect(mail).toHaveLength(0);
  });

  it('locks the Super Admin portal after 3, separately from business logins', async () => {
    const admin = await signup({ email: 'boss@example.com' });
    await User.updateOne({ email: admin.email }, { isPlatformAdmin: true });
    const wrong = () => api().post('/api/auth/login').send({ email: admin.email, password: 'nope-nope', portal: 'admin' });
    await wrong().expect(401);
    await wrong().expect(401);
    expect((await wrong().expect(429)).body.error.code).toBe('LOGIN_LOCKED');
    await api().post('/api/auth/login').send({ email: admin.email, password: 'password123', portal: 'admin' }).expect(429);
    // Admin sign-in stays password-only and is not limited to one session.
    await api().post('/api/auth/login').send({ email: admin.email, password: 'password123' }).expect(200);
  });

  it('does not reveal unknown emails differently', async () => {
    const res = await api().post('/api/auth/login').send({ email: 'ghost@example.com', password: 'whatever1' });
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });
});
