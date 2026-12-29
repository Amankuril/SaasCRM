import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { ConversationNote } from '../src/modules/inbox/note.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { RmCall, RmEmployee } from '../src/modules/rmdialer/rm.model.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { ProviderError } from '../src/modules/whatsapp/provider/types.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, createWorkspace, signup } from './helpers.js';

let fake: FakeProvider;
beforeEach(() => setWhatsAppProvider((fake = new FakeProvider())));
afterEach(() => setWhatsAppProvider(undefined));

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
let n = 0;

async function setup(connect = true) {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}`;
  if (connect) await api().put(`${base}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: `11122233${++n}`, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  const contact = (extra: object = {}) => Contact.create({ workspaceId: ws.id, phoneE164: `+9198${String(10_000_000 + ++n)}`, ...extra });
  return { owner, ws, as, base, contact };
}

const call = (workspaceId: string, extra: object) => RmCall.create({ workspaceId, rmCallId: `c${++n}`, callAt: new Date(), callType: 'incoming', connected: false, durationSeconds: 0, ...extra });
const costToday = () => {
  const start = new Date(new Date(`${today()}T00:00:00Z`).getTime() - 330 * 60_000);
  fake.pricingPoints = [{ start, end: new Date(start.getTime() + 86_400_000), phone: '919800000001', country: 'IN', type: 'regular', category: 'marketing', volume: 2, cost: 5 }];
};

describe('WhatsApp page', () => {
  it('shows limits, templates and webhook health, and survives Meta being down', async () => {
    const empty = await setup(false);
    expect((await api().get(`${empty.base}/whatsapp/overview`).set(empty.as).expect(200)).body.overview).toBeNull();
    const { ws, as, base } = await setup();
    for (const status of ['APPROVED', 'APPROVED', 'PENDING', 'REJECTED', 'PAUSED']) await MessageTemplate.create({ workspaceId: ws.id, name: `t${++n}`, language: 'en', category: 'UTILITY', status, components: [] });
    const { overview } = (await api().get(`${base}/whatsapp/overview`).set(as).expect(200)).body;
    expect(overview).toMatchObject({ error: null, templates: { total: 5, approved: 2, pending: 1, rejected: 1, other: 1 }, limit: { used: 0 }, webhook: { received24h: 0 } });
    fake.getAccountHealth = async () => Promise.reject(new ProviderError('down', 'transient'));
    expect((await api().get(`${base}/whatsapp/overview`).set(as).expect(200)).body.overview.error).toMatch(/could not be reached/);
  });

  it('edits the business profile; only the owner may', async () => {
    const { owner, ws, as, base } = await setup();
    expect((await api().get(`${base}/whatsapp/profile`).set(as).expect(200)).body.profile.about).toBe('Open 9 to 6');
    const put = (body: object, auth = as) => api().put(`${base}/whatsapp/profile`).set(auth).send(body);
    expect((await put({ about: 'We are open', websites: ['https://example.com'], email: '' }).expect(200)).body.profile).toMatchObject({ about: 'We are open', websites: ['https://example.com'] });
    await put({ websites: ['javascript:alert(1)'] }).expect(400);
    await put({ websites: ['https://a.in', 'https://b.in', 'https://c.in'] }).expect(400);
    await put({ about: '' }).expect(400);
    await put({}).expect(400);
    await api().post(`${base}/whatsapp/profile/photo`).set(as).set('Content-Type', 'image/png').send(Buffer.from('png')).expect(200);
    expect(fake.profileUpdates.at(-1)).toEqual({ photoHandle: 'handle-3' });
    await api().post(`${base}/whatsapp/profile/photo`).set(as).set('Content-Type', 'application/pdf').send(Buffer.from('x')).expect(400);
    const admin = await signup();
    await addMember(owner, ws.id, admin, 'admin');
    await put({ about: 'x' }, { Authorization: `Bearer ${admin.token}` }).expect(403);
  });
});

describe('dashboard summary', () => {
  it('counts leads, calls, spend and the lists of today; agents see only their part', async () => {
    const { owner, ws, as, base, contact } = await setup();
    const agent = await signup();
    await addMember(owner, ws.id, agent, 'agent');
    costToday();
    const [a, b, c] = [await contact({ name: 'Asha', lastOutboundAt: new Date(), lastInboundAt: new Date() }), await contact({ lifecycleStage: 'converted' }), await contact({ name: 'Old', createdAt: new Date(Date.now() - 60 * 86_400_000) })];
    await Conversation.create({ workspaceId: ws.id, contactId: a._id, unreadCount: 2, lastMessageAt: new Date(), assigneeId: owner.id });
    await Conversation.create({ workspaceId: ws.id, contactId: b._id, unreadCount: 1, lastMessageAt: new Date() });
    await FollowUp.create({ workspaceId: ws.id, contactId: a._id, dueAt: new Date(Date.now() - 86_400_000), note: 'Call', assigneeId: owner.id, createdBy: owner.id });
    await Appointment.create({ workspaceId: ws.id, contactId: a._id, service: 'Consultation', startAt: new Date(`${today()}T06:00:00Z`), createdBy: owner.id });
    await RmEmployee.create({ workspaceId: ws.id, rmUserId: 'e1', name: 'Ravi', userId: agent.id });
    await call(ws.id, { connected: true, durationSeconds: 60, employee: { id: 'e1', name: 'Ravi' } });
    await call(ws.id, { callType: 'missed', employee: { id: 'e2', name: 'Meena' } });

    const { body } = await api().get(`${base}/dashboard/summary?range=7d`).set(as).expect(200);
    expect(body.leads).toMatchObject({ total: 2, won: 1, conversion: 0.5 });
    expect(body.leads.funnel.map((f: { value: number }) => f.value)).toEqual([2, 2, 2, 2, 1]);
    expect(body.calls).toEqual({ total: 2, connected: 1, missed: 1, prevTotal: 0 });
    expect(body.spend).toMatchObject({ currency: 'INR', today: 5, total: 5 });
    expect(body.unread).toMatchObject({ count: 2, items: [expect.anything(), expect.anything()] });
    expect(body.followUps).toMatchObject({ count: 1, items: [{ name: 'Asha', note: 'Call' }] });
    expect(body.appointments).toMatchObject({ count: 1, items: [{ name: 'Asha', service: 'Consultation' }] });
    expect(body.booked).toEqual({ total: 1, prevTotal: 0 });

    const mine = (await api().get(`${base}/dashboard/summary`).set('Authorization', `Bearer ${agent.token}`).expect(200)).body;
    expect(mine).toMatchObject({ spend: null, calls: { total: 1 }, unread: { count: 1 }, followUps: { count: 0 } });
    const stranger = await setup(false);
    expect((await api().get(`${stranger.base}/dashboard/summary`).set(stranger.as).expect(200)).body).toMatchObject({ leads: { total: 0, conversion: null }, calls: null, spend: null });
    await api().get(`${base}/dashboard/summary`).set(stranger.as).expect(404);
    expect(c.name).toBe('Old');
  });
});

describe('customer journey', () => {
  it('puts each customer in the furthest column they reached', async () => {
    const { owner, ws, as, base, contact } = await setup();
    const [fresh, called, booked] = [await contact({ name: 'Fresh' }), await contact({ name: 'Called' }), await contact({ name: 'Booked' })];
    await contact({ name: 'Old', createdAt: new Date(Date.now() - 60 * 86_400_000) });
    const later = (days: number) => new Date(Date.now() + days * 86_400_000);
    for (const c of [called, called, booked]) await FollowUp.create({ workspaceId: ws.id, contactId: c._id, dueAt: later(1), note: 'Call back', createdBy: owner.id });
    await Appointment.create({ workspaceId: ws.id, contactId: booked._id, service: 'Cleaning', startAt: later(2), createdBy: owner.id });
    await Appointment.create({ workspaceId: ws.id, contactId: fresh._id, service: 'Cleaning', startAt: later(2), status: 'cancelled', createdBy: owner.id });
    const { journey } = (await api().get(`${base}/dashboard/summary?range=7d`).set(as).expect(200)).body;
    expect(journey).toMatchObject({
      enquiries: { count: 1, items: [{ name: 'Fresh' }] },
      followUps: { count: 1, items: [{ name: 'Called', note: 'Call back' }] },
      booked: { count: 1, items: [{ name: 'Booked', service: 'Cleaning', status: 'scheduled' }] },
    });
    const { activity } = (await api().get(`${base}/dashboard?appointments=1`).set(as).expect(200)).body;
    expect(activity).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'appointment', title: 'Booked', status: 'scheduled' })]));
  });
});

describe('analytics details', () => {
  it('reports failures, replies, template cost, calls per agent and exports CSV', async () => {
    const { ws, as, base, contact } = await setup();
    costToday();
    const template = await MessageTemplate.create({ workspaceId: ws.id, name: 'offer', language: 'en', category: 'MARKETING', status: 'APPROVED', components: [] });
    const [a, b] = [await contact({ source: '=evil()' }), await contact()];
    const at = (min: number) => new Date(Date.now() - min * 1000);
    const out = { workspaceId: ws.id, direction: 'outbound', type: 'template', templateId: template._id, pricing: { billable: true, type: 'regular', category: 'marketing', market: 'IN' } };
    await Message.create({ ...out, contactId: a._id, status: 'read', createdAt: at(30) });
    await Message.create({ ...out, contactId: b._id, status: 'delivered', createdAt: at(20) });
    await Message.create({ ...out, contactId: b._id, status: 'failed', error: { code: '131049', title: 'Not delivered to keep engagement healthy' }, createdAt: at(20) });
    await Message.create({ workspaceId: ws.id, contactId: a._id, direction: 'inbound', type: 'text', status: 'received', createdAt: at(10) });
    await call(ws.id, { connected: true, durationSeconds: 90, employee: { id: 'e1', name: 'Ravi' } });
    await call(ws.id, { callType: 'missed', employee: { id: 'e1', name: 'Ravi' } });

    const range = `from=${today()}&to=${today()}`;
    const { body } = await api().get(`${base}/analytics/details?${range}`).set(as).expect(200);
    expect(body.failures).toEqual([{ code: '131049', reason: 'Not delivered to keep engagement healthy', count: 1 }]);
    expect(body.customers).toEqual({ messaged: 2, replied: 1 });
    expect(body.templates[0]).toMatchObject({ name: 'offer (en)', sent: 3, read: 1, failed: 1 });
    expect(body.templates[0].costPerRead).toBe(body.templates[0].cost);
    expect(body.calls).toMatchObject({ total: 2, connected: 1, missed: 1, talkSeconds: 90, agents: [{ name: 'Ravi', calls: 2 }] });
    expect(body.calls.daily).toHaveLength(1);
    expect((await api().get(`${base}/analytics?${range}`).set(as).expect(200)).body.messages.daily).toHaveLength(1);

    const csv = (await api().get(`${base}/analytics/export?${range}`).set(as).expect(200)).text;
    expect(csv).toContain('offer (en),3,2,1,1');
    expect(csv).toContain('Ravi,2,1,1,90');
    expect(csv).not.toMatch(/(^|,)=evil/m);
    await api().get(`${base}/analytics/details?from=2026-02-30`).set(as).expect(400);
    await api().get(`${base}/analytics/details?from=2026-03-05&to=2026-03-01`).set(as).expect(400);
  });
});

describe('contact profile', () => {
  it('brings everything together, and hides chats an agent may not see', async () => {
    const { owner, ws, as, base, contact } = await setup();
    const agent = await signup();
    await addMember(owner, ws.id, agent, 'agent');
    const c = await contact({ name: 'Asha' });
    const conv = await Conversation.create({ workspaceId: ws.id, contactId: c._id, lastMessageAt: new Date(), lastMessagePreview: 'Hi', assigneeId: owner.id });
    await ConversationNote.create({ workspaceId: ws.id, conversationId: conv._id, contactId: c._id, body: 'Likes blue', authorId: owner.id });
    await Message.create({ workspaceId: ws.id, contactId: c._id, direction: 'inbound', type: 'text', status: 'received' });
    await call(ws.id, { contactId: c._id, employee: { id: 'e9', name: 'Meena' } });
    const url = `${base}/contacts/${c.id}/profile`;
    const { body } = await api().get(url).set(as).expect(200);
    expect(body).toMatchObject({ chat: { received: 1, sent: 0 }, chatHidden: false, callCount: 1, notes: [{ body: 'Likes blue' }], appointments: [], followUps: [] });
    const hidden = (await api().get(url).set('Authorization', `Bearer ${agent.token}`).expect(200)).body;
    expect(hidden).toMatchObject({ chat: null, chatHidden: true, notes: [], callCount: 0 });
    const other = await setup(false);
    await api().get(`${other.base}/contacts/${c.id}/profile`).set(other.as).expect(404);
  });
});
