import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { HELP_ARTICLES, HELP_CATEGORIES } from '../src/modules/help/articles.js';
import { SupportRequest } from '../src/modules/help/supportRequest.model.js';
import { api, createWorkspace, signup } from './helpers.js';

let mail: MailMessage[];
beforeEach(() => {
  mail = [];
  setMailer({ send: async (m) => void mail.push(m) });
});
afterEach(() => setMailer(undefined));

async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const auth = { Authorization: `Bearer ${owner.token}` };
  mail = [];
  return { owner, ws, auth, base: `/api/workspaces/${ws.id}/help` };
}

describe('help center', () => {
  it('serves articles and contact details to members only', async () => {
    const { auth, base } = await setup();
    const { body } = await api().get(base).set(auth).expect(200);
    expect(body.contact).toEqual({ email: 'zetaaiautomations@gmail.com', phones: ['+91 99816 11176', '+91 87701 59210', '+91 96856 89979'] });
    expect(new Set(HELP_ARTICLES.map((a) => a.id)).size).toBe(body.articles.length);
    for (const c of HELP_CATEGORIES) expect(body.articles.some((a: { category: string }) => a.category === c.id)).toBe(true);
    const stranger = await signup();
    await api().get(base).set('Authorization', `Bearer ${stranger.token}`).expect(404);
  });

  it('emails a request to support, with replies going to the sender', async () => {
    const { owner, ws, auth, base } = await setup();
    const send = (body: object) => api().post(`${base}/requests`).set(auth).send(body);
    await send({ topic: 'Billing', message: 'short' }).expect(400);
    const res = await send({ topic: 'Billing', message: 'My invoice is <b>wrong</b> this month.', phone: '+91 98111 22222' }).expect(201);
    expect(res.body).toEqual({ reference: expect.stringMatching(/^[A-F0-9]{6}$/), emailed: true });
    expect(mail[0]).toMatchObject({ to: 'zetaaiautomations@gmail.com', replyTo: owner.email, subject: expect.stringContaining('Billing') });
    expect(mail[0]!.html).toContain('&lt;b&gt;wrong');
    expect(mail[0]!.text).toContain(ws.id);

    for (let i = 0; i < 4; i++) await send({ topic: 'Billing', message: 'Another long enough message.' }).expect(201);
    await send({ topic: 'Billing', message: 'Another long enough message.' }).expect(429);
  });

  it('keeps the request and says so when the email cannot be sent', async () => {
    const { ws, auth, base } = await setup();
    setMailer({ send: async () => Promise.reject(new Error('smtp down')) });
    const res = await api().post(`${base}/requests`).set(auth).send({ topic: 'Campaigns', message: 'My campaign does not start.' }).expect(201);
    expect(res.body.emailed).toBe(false);
    expect(await SupportRequest.countDocuments({ workspaceId: ws.id })).toBe(1);
  });
});
