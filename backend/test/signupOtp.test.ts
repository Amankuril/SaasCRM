import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { User } from '../src/modules/auth/user.model.js';
import { api } from './helpers.js';

let mail: MailMessage[] = [];
beforeEach(() => {
  mail = [];
  setMailer({ send: async (m) => void mail.push(m) });
});
afterEach(() => setMailer(undefined));

const codeOf = (m: MailMessage) => /\b(\d{6})\b/.exec(m.text)![1]!;
const body = { name: 'Neha', email: 'neha@example.com', password: 'password123' };

describe('sign-up email code', () => {
  it('creates the account only after the emailed code is entered', async () => {
    const start = await api().post('/api/auth/signup').send(body).expect(200);
    expect(start.body).toMatchObject({ otpRequired: true, email: 'ne**@example.com' });
    expect(start.body.accessToken).toBeUndefined();
    expect(await User.exists({ email: body.email })).toBeNull();
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toMatch(/verification code/);

    const wrong = await api().post('/api/auth/signup/verify').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!) === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('INVALID_CODE');

    const ok = await api().post('/api/auth/signup/verify').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!) }).expect(201);
    expect(ok.body.user).toMatchObject({ email: body.email, emailVerified: true });
    expect(ok.body.accessToken).toEqual(expect.any(String));

    // The challenge is single-use.
    const again = await api().post('/api/auth/signup/verify').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!) });
    expect(again.body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('rejects a taken email before sending a code, and when two sign-ups race', async () => {
    const a = await api().post('/api/auth/signup').send(body).expect(200);
    const b = await api().post('/api/auth/signup').send(body).expect(200);
    await api().post('/api/auth/signup/verify').send({ challengeToken: a.body.challengeToken, code: codeOf(mail[0]!) }).expect(201);
    const late = await api().post('/api/auth/signup/verify').send({ challengeToken: b.body.challengeToken, code: codeOf(mail[1]!) });
    expect(late.body.error.code).toMatch(/EMAIL_TAKEN|CHALLENGE_EXPIRED/);
    const taken = await api().post('/api/auth/signup').send(body);
    expect(taken.body.error.code).toBe('EMAIL_TAKEN');
    expect(mail).toHaveLength(2);
  });

  it('creates no pending sign-up when the email cannot be sent', async () => {
    setMailer({ send: async () => Promise.reject(Object.assign(new Error('smtp down'), { status: 502 })) });
    const res = await api().post('/api/auth/signup').send(body);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await User.exists({ email: body.email })).toBeNull();
  });
});
