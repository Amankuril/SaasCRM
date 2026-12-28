import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { Order } from '../src/modules/commerce/commerce.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { DEFAULT_RULES, isOpen } from '../src/modules/workspaces/messagingRules.js';
import { sendNoticeEmails } from '../src/modules/workspaces/noticeEmails.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';
import { env } from '../src/config/env.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
beforeEach(() => setWhatsAppProvider(new FakeProvider()));
afterEach(() => setWhatsAppProvider(undefined));

const PHONE_ID = '1234567890123';
const connectWhatsApp = (u: TestUser, ws: string) => api().put(`/api/workspaces/${ws}/whatsapp/connection`).set(auth(u)).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
async function inbound(from: string, text: string, id: string) {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, contacts: [{ wa_id: from, profile: { name: 'Ravi' } }], messages: [{ from, id: `wamid.${id}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] });
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', `sha256=${createHmac('sha256', env.META_APP_SECRET!).update(body).digest('hex')}`).send(body).expect(200);
}
const look = { theme: 'night', accent: 'violet', font: 'readable', size: 'large', compact: true };

describe('own account', () => {
  it('saves appearance on the account, so another device gets it', async () => {
    const u = await signup();
    const before = await api().get('/api/auth/me').set(auth(u)).expect(200);
    expect(before.body.user).toMatchObject({ appearance: null, notify: { muted: [], email: [] } });
    await api().patch('/api/auth/me/preferences').set(auth(u)).send({ appearance: look }).expect(200);
    await api().patch('/api/auth/me/preferences').set(auth(u)).send({ notify: { muted: ['orders'], email: [] } }).expect(200);
    const me = await api().get('/api/auth/me').set(auth(u)).expect(200);
    expect(me.body.user).toMatchObject({ appearance: look, notify: { muted: ['orders'] } });
    await api().patch('/api/auth/me/preferences').set(auth(u)).send({ appearance: { ...look, theme: 'pink' } }).expect(400);
    // Somebody else keeps their own.
    const other = await signup();
    expect((await api().get('/api/auth/me').set(auth(other))).body.user.appearance).toBeNull();
  });

  it('changes the name and the password; other devices are logged out', async () => {
    const u = await signup();
    await api().patch('/api/auth/me').set(auth(u)).send({ name: '  Asha Rao ' }).expect(200).expect((r) => expect(r.body.user.name).toBe('Asha Rao'));
    const wrong = await api().post('/api/auth/me/password').set(auth(u)).send({ current: 'nope12345', password: 'newpass123' }).expect(400);
    expect(wrong.body.error.details.current).toBeTruthy();
    await api().post('/api/auth/me/password').set(auth(u)).send({ current: 'password123', password: 'short' }).expect(400);
    await api().post('/api/auth/me/password').set(auth(u)).send({ current: 'password123', password: 'newpass123' }).expect(200);
    await api().get('/api/auth/me').set(auth(u)).expect(200);
    await api().post('/api/auth/login').send({ email: u.email, password: 'password123' }).expect(401);
    await api().post('/api/auth/login').send({ email: u.email, password: 'newpass123' }).expect(200);
    await api().post('/api/auth/me/password').send({ current: 'a', password: 'newpass123' }).expect(401);
  });
});

describe('business hours', () => {
  const day = (open: boolean, from = '10:00', to = '19:00') => ({ open, from, to });
  const week = (d: ReturnType<typeof day>) => ({ enabled: true, days: Array.from({ length: 7 }, () => d) });
  it('follows the workspace timezone and overnight hours', () => {
    const at = (iso: string) => new Date(iso);
    const h = { enabled: true, days: DEFAULT_RULES.hours.days };
    expect(isOpen(h, 'Asia/Kolkata', at('2026-12-28T05:00:00Z'))).toBe(true); // Monday 10:30
    expect(isOpen(h, 'Asia/Kolkata', at('2026-12-28T13:30:00Z'))).toBe(false); // Monday 19:00
    expect(isOpen(h, 'Asia/Kolkata', at('2026-12-27T07:00:00Z'))).toBe(false); // Sunday
    const night = week(day(true, '18:00', '02:00'));
    expect(isOpen(night, 'UTC', at('2026-12-28T01:00:00Z'))).toBe(true);
    expect(isOpen(night, 'UTC', at('2026-12-28T03:00:00Z'))).toBe(false);
    expect(isOpen({ ...night, enabled: false }, 'UTC', at('2026-12-28T03:00:00Z'))).toBe(true);
  });

  it('sends one away message while closed, and none when open', async () => {
    const owner = await signup();
    const ws = await createWorkspace(owner);
    const base = `/api/workspaces/${ws.id}/settings/messaging`;
    await connectWhatsApp(owner, ws.id);
    const start = await api().get(base).set(auth(owner)).expect(200);
    // Open one minute a day, at a time that is not now.
    const h = (new Date().getUTCHours() + 12) % 24;
    const closed = week(day(true, `${String(h).padStart(2, '0')}:00`, `${String(h).padStart(2, '0')}:01`));
    await api().put(base).set(auth(owner)).send({ ...start.body, away: { enabled: true, text: 'Closed' } }).expect(400);
    await api().put(base).set(auth(owner)).send({ ...start.body, hours: closed, away: { enabled: true, text: 'We are closed' } }).expect(200);
    await inbound('919800000001', 'hello', 'm1');
    await inbound('919800000001', 'anyone?', 'm2');
    const out = await Message.find({ workspaceId: ws.id, direction: 'outbound' }).lean();
    expect(out.map((m) => (m.content as { text: string }).text)).toEqual(['We are closed']);
    await api().put(base).set(auth(owner)).send({ ...start.body, hours: week(day(true, '00:00', '23:59')), away: { enabled: true, text: 'We are closed' } }).expect(200);
    await Conversation.updateMany({ workspaceId: ws.id }, { awaySentAt: null });
    if (new Date().toISOString().slice(11, 16) !== '18:29') await inbound('919800000002', 'hello', 'm3');
    expect(await Message.countDocuments({ workspaceId: ws.id, direction: 'outbound' })).toBe(1);
  });

  it('honours own opt-out words and confirms once', async () => {
    const owner = await signup();
    const ws = await createWorkspace(owner);
    const base = `/api/workspaces/${ws.id}/settings/messaging`;
    await connectWhatsApp(owner, ws.id);
    const agent = await signup();
    await addMember(owner, ws.id, agent, 'agent');
    const start = await api().get(base).set(auth(agent)).expect(200);
    await api().put(base).set(auth(agent)).send(start.body).expect(403);
    await api().put(base).set(auth(owner)).send({ ...start.body, optOut: { words: ['band karo'], confirm: true, text: 'Done, no more offers.' } }).expect(200);
    await inbound('919800000003', 'Please do not band karo', 'o0');
    expect(await Contact.countDocuments({ workspaceId: ws.id, 'consent.status': 'opted_out' })).toBe(0);
    await inbound('919800000003', 'Band Karo!', 'o1');
    await inbound('919800000003', 'STOP', 'o2');
    expect((await Contact.findOne({ workspaceId: ws.id, phoneE164: '+919800000003' }))!.consent!.status).toBe('opted_out');
    const out = await Message.find({ workspaceId: ws.id, direction: 'outbound' }).lean();
    expect(out.map((m) => (m.content as { text: string }).text)).toEqual(['Done, no more offers.']);
  });
});

describe('business details and data', () => {
  it('stores the logo and language, and exports chats', async () => {
    const owner = await signup();
    const ws = await createWorkspace(owner);
    const base = `/api/workspaces/${ws.id}`;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await api().post(`${base}/settings/logo`).set(auth(owner)).set('Content-Type', 'image/png').send(png).expect(201);
    expect(up.body.workspace.logoUrl).toMatch(/^\/api\/files\//);
    await api().get(up.body.workspace.logoUrl).expect(200);
    await api().post(`${base}/settings/logo`).set(auth(owner)).set('Content-Type', 'image/svg+xml').send('<svg/>').expect(400);
    await api().patch(base).set(auth(owner)).send({ language: 'hi' }).expect(200).expect((r) => expect(r.body.workspace.language).toBe('hi'));
    await api().delete(`${base}/settings/logo`).set(auth(owner)).expect(200);
    await connectWhatsApp(owner, ws.id);
    await inbound('919800000004', '=1+1, "hi"', 'e1');
    const csv = await api().get(`${base}/settings/export/messages`).set(auth(owner)).expect(200);
    expect(csv.text.split('\n')[0]).toBe('time,phone,name,direction,type,message,status');
    expect(csv.text).toContain('919800000004');
    expect(csv.text).not.toMatch(/,"?=1\+1/);
    const agent = await signup();
    await addMember(owner, ws.id, agent, 'agent');
    await api().get(`${base}/settings/export/messages`).set(auth(agent)).expect(403);
  });
});

describe('notifications', () => {
  let mail: MailMessage[];
  beforeEach(() => {
    mail = [];
    setMailer({ send: async (m) => void mail.push(m) });
  });
  afterEach(() => setMailer(undefined));

  it('hides muted groups and emails only what was asked for, once', async () => {
    const owner = await signup();
    const ws = await createWorkspace(owner);
    const order = (at: Date) => ({ _id: new Types.ObjectId(), workspaceId: new Types.ObjectId(ws.id), contactId: new Types.ObjectId(), items: [], total: 100, currency: 'INR', status: 'new', number: Math.floor(Math.random() * 1e6), createdAt: at });
    await Order.collection.insertOne(order(new Date(Date.now() - 60_000)) as never);
    const list = async () => (await api().get(`/api/workspaces/${ws.id}/dashboard/notifications`).set(auth(owner)).expect(200)).body.notifications.map((n: { group: string }) => n.group) as string[];
    expect(await list()).toEqual(expect.arrayContaining(['account', 'orders']));
    expect(await sendNoticeEmails()).toBe(0);
    await api().patch('/api/auth/me/preferences').set(auth(owner)).send({ notify: { muted: ['orders', 'account'], email: ['orders'] } }).expect(200);
    expect(await list()).toContain('account');
    expect(await list()).not.toContain('orders');

    const t = Date.now();
    expect(await sendNoticeEmails(new Date(t))).toBe(1);
    expect(mail[0]).toMatchObject({ to: owner.email, subject: expect.stringContaining('1 new order') });
    expect(mail[0]!.text).not.toContain('Connect your WhatsApp');
    expect(await sendNoticeEmails(new Date(t + 60 * 60_000))).toBe(0);
    // A newer order while the first is still open.
    await Order.collection.insertOne(order(new Date()) as never);
    expect(await sendNoticeEmails(new Date(t + 5 * 60_000))).toBe(0); // paused
    expect(await sendNoticeEmails(new Date(t + 2 * 60 * 60_000))).toBe(1);
    expect(mail[1]!.subject).toContain('2 new order');
  });
});
