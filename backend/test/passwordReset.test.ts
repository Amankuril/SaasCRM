import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { Session } from '../src/modules/auth/session.model.js';
import { api, signup } from './helpers.js';

let mail: MailMessage[] = [];
beforeEach(() => {
  mail = [];
  setMailer({ send: async (m) => void mail.push(m) });
});
afterEach(() => setMailer(undefined));

const codeOf = (m: MailMessage) => /\b(\d{6})\b/.exec(m.text)![1]!;

describe('forgot password', () => {
  it('resets the password with the emailed code and signs out every session', async () => {
    const user = await signup({ email: 'reset@example.com', password: 'oldpass123' });
    mail = [];
    const start = await api().post('/api/auth/password/forgot').send({ email: 'Reset@Example.com' }).expect(200);
    expect(start.body).toMatchObject({ otpRequired: true, email: 're***@example.com' });
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toMatch(/password reset code/);

    const bad = await api().post('/api/auth/password/reset').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!) === '000000' ? '111111' : '000000', password: 'newpass123' });
    expect(bad.body.error.code).toBe('INVALID_CODE');
    const weak = await api().post('/api/auth/password/reset').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!), password: 'short' });
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');

    await api().post('/api/auth/password/reset').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!), password: 'newpass123' }).expect(200);
    expect(await Session.countDocuments({ userId: user.id, revokedAt: null })).toBe(0);

    const old = await api().post('/api/auth/login').send({ email: 'reset@example.com', password: 'oldpass123' });
    expect(old.body.error.code).toBe('INVALID_CREDENTIALS');
    await api().post('/api/auth/login').send({ email: 'reset@example.com', password: 'newpass123' }).expect(200);

    const reused = await api().post('/api/auth/password/reset').send({ challengeToken: start.body.challengeToken, code: codeOf(mail[0]!), password: 'other123x' });
    expect(reused.body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('answers the same for an unknown email and sends nothing', async () => {
    const res = await api().post('/api/auth/password/forgot').send({ email: 'nobody@example.com' }).expect(200);
    expect(res.body).toMatchObject({ otpRequired: true, challengeToken: expect.any(String) });
    expect(mail).toHaveLength(0);
    const guess = await api().post('/api/auth/password/reset').send({ challengeToken: res.body.challengeToken, code: '123456', password: 'newpass123' });
    expect(guess.body.error.code).toBe('INVALID_CODE');
  });
});
