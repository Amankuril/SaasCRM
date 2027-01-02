import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSession } from '../src/modules/auth/auth.service.js';
import { User } from '../src/modules/auth/user.model.js';
import { attachRealtime } from '../src/realtime/socket.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { Types } from 'mongoose';
import { deleteContactsData } from '../src/modules/audience/audience.service.js';
import { MessageMedia } from '../src/modules/messages/messageMedia.service.js';
import { FakeProvider, failWith, inboundPayload, sign } from './fakeProvider.js';
import { addMember, api, app, createWorkspace, signup, type TestUser } from './helpers.js';

const PHONE_ID = '1112223334445';
const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

let fake: FakeProvider;
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
});
afterEach(() => setWhatsAppProvider(undefined));

let seq = 0;
async function inbound(from: string, text: string, phoneNumberId = PHONE_ID) {
  seq += 1;
  const body = JSON.stringify(inboundPayload(phoneNumberId, { id: `wamid.in.${seq}.${Date.now()}`, from, text, name: `Customer ${from.slice(-4)}` }));
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
}

async function team() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const agent1 = await signup();
  const agent2 = await signup();
  const manager = await signup();
  await addMember(owner, ws.id, agent1, 'agent');
  await addMember(owner, ws.id, agent2, 'agent');
  await addMember(owner, ws.id, manager, 'manager');
  await api().put(`/api/workspaces/${ws.id}/whatsapp/connection`).set(auth(owner)).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  return { owner, ws, agent1, agent2, manager, base: `/api/workspaces/${ws.id}/conversations` };
}

const list = async (user: TestUser, base: string, query = '') => (await api().get(`${base}${query}`).set(auth(user)).expect(200)).body.conversations;

describe('files in a chat', () => {
  const media = async (from: string, type: string, content: object) => {
    const payload = inboundPayload(PHONE_ID, { id: `wamid.file.${++seq}.${Date.now()}`, from, text: 'x' });
    Object.assign(payload.entry[0]!.changes[0]!.value.messages[0]!, { type, text: undefined, [type]: content });
    const body = JSON.stringify(payload);
    await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
  };

  it('keeps a copy of what a customer sends, and only the people of that chat can open it', async () => {
    const { owner, agent1, agent2, base, ws } = await team();
    fake.file = { data: Buffer.from('%PDF-1.4 marks'), mimeType: 'application/pdf' };
    await media('919811112222', 'document', { id: '5551', mime_type: 'application/pdf', filename: 'marks.pdf' });
    const [c] = await list(owner, base);
    await api().patch(`${base}/${c.id}`).set(auth(owner)).send({ assigneeId: agent1.id }).expect(200);
    const item = (await api().get(`${base}/${c.id}/timeline`).set(auth(owner)).expect(200)).body.items.find((i: { kind: string }) => i.kind === 'message');
    expect(item).toMatchObject({ hasFile: true, content: { filename: 'marks.pdf' } });
    const url = `${base}/${c.id}/messages/${item.id}/file`;
    // WhatsApp has deleted it meanwhile: our copy is used.
    fake.file = failWith('permanent', '100') as () => never;
    const got = await api().get(url).set(auth(agent1)).buffer(true).expect(200);
    expect(got.body.toString()).toBe('%PDF-1.4 marks');
    expect(got.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment' });
    expect(fake.downloads).toEqual(['5551']);
    await api().get(url).set(auth(agent2)).expect(404);
    await api().get(url).expect(401);
    await api().get(`${base}/${c.id}/messages/${ws.id}/file`).set(auth(owner)).expect(404);
    await deleteContactsData(new Types.ObjectId(ws.id), [new Types.ObjectId(c.contact.id)]);
    expect(await MessageMedia.countDocuments({ workspaceId: ws.id })).toBe(0);
  });

  it('never serves a sent web page as one, and says so when WhatsApp no longer has a file', async () => {
    const { owner, base } = await team();
    fake.file = { data: Buffer.from('<script>1</script>'), mimeType: 'text/html' };
    await media('919811112222', 'document', { id: '5552', mime_type: 'text/html', filename: 'a.html' });
    fake.file = failWith('permanent', '100') as () => never;
    await media('919811112222', 'image', { id: '5553', mime_type: 'image/jpeg' });
    const [c] = await list(owner, base);
    const items = (await api().get(`${base}/${c.id}/timeline`).set(auth(owner)).expect(200)).body.items.filter((i: { kind: string }) => i.kind === 'message') as { id: string; type: string }[];
    const file = (type: string) => api().get(`${base}/${c.id}/messages/${items.find((i) => i.type === type)!.id}/file`).set(auth(owner));
    expect((await file('document').expect(200)).headers['content-type']).toBe('application/octet-stream');
    expect((await file('image').expect(410)).body.error.code).toBe('MEDIA_GONE');
  });
});

describe('team inbox', () => {
  it('"+" starts a chat with a new number, reusing the contact and conversation if they exist', async () => {
    const { owner, agent1, base, ws } = await team();
    const started = await api().post(base).set(auth(owner)).send({ phone: '98111 33344', name: 'Walk-in Riya' }).expect(201);
    expect(started.body).toMatchObject({ created: true, createdContact: true });
    expect(started.body.conversation).toMatchObject({ status: 'open', serviceWindowOpen: false, lastMessagePreview: 'New chat', contact: { phone: '+919811133344', name: 'Walk-in Riya' } });
    expect((await list(owner, base))[0].id).toBe(started.body.conversation.id);

    // Same number again: same chat, no duplicate contact.
    const again = await api().post(base).set(auth(owner)).send({ phone: '+919811133344' }).expect(200);
    expect(again.body).toMatchObject({ created: false, createdContact: false, conversation: { id: started.body.conversation.id } });
    expect((await api().get(`/api/workspaces/${ws.id}/contacts`).set(auth(owner))).body.total).toBe(1);

    // No 24h window yet: free text is refused, a template is required.
    const text = await api().post(`${base}/${started.body.conversation.id}/messages`).set(auth(owner)).send({ type: 'text', text: 'Hello!' }).expect(422);
    expect(text.body.error.code).toBe('OUTSIDE_SERVICE_WINDOW');

    // An agent's new chat is assigned to them so it appears in their list.
    const mine = await api().post(base).set(auth(agent1)).send({ phone: '+919811155566' }).expect(201);
    expect(mine.body.conversation.assignee).toMatchObject({ id: agent1.id });
    await api().post(base).set(auth(owner)).send({ phone: '12' }).expect(400);
  });

  it('a customer message creates an open, unread conversation; replies clear unread', async () => {
    const { owner, base } = await team();
    await inbound('919811112222', 'Hi, need an appointment');
    await inbound('919811112222', 'Tomorrow if possible');

    const [conv] = await list(owner, base);
    expect(conv).toMatchObject({ status: 'open', unreadCount: 2, lastMessagePreview: 'Tomorrow if possible', lastMessageDirection: 'inbound', serviceWindowOpen: true, assignee: null });
    expect(conv.contact).toMatchObject({ phone: '+919811112222', name: 'Customer 2222' });

    const reply = await api().post(`${base}/${conv.id}/messages`).set(auth(owner)).send({ type: 'text', text: 'Sure, 11 AM works?' }).expect(202);
    expect(reply.body.message.status).toBe('submitted');
    const [after] = await list(owner, base);
    expect(after).toMatchObject({ unreadCount: 0, lastMessageDirection: 'outbound', lastMessagePreview: 'Sure, 11 AM works?' });

    const timeline = await api().get(`${base}/${conv.id}/timeline`).set(auth(owner)).expect(200);
    expect(timeline.body.items.map((i: { direction: string }) => i.direction)).toEqual(['inbound', 'inbound', 'outbound']);
  });

  it('resolved conversations reopen when the customer writes again', async () => {
    const { owner, base } = await team();
    await inbound('919811112222', 'Thanks!');
    const [conv] = await list(owner, base);
    await api().patch(`${base}/${conv.id}`).set(auth(owner)).send({ status: 'resolved' }).expect(200);
    expect(await list(owner, base)).toHaveLength(0);
    expect(await list(owner, base, '?status=resolved')).toHaveLength(1);

    await inbound('919811112222', 'One more question');
    const [reopened] = await list(owner, base);
    expect(reopened).toMatchObject({ id: conv.id, status: 'open' });
  });

  it('agents only see unassigned conversations and their own', async () => {
    const { owner, agent1, agent2, manager, base } = await team();
    await inbound('919811112222', 'A');
    await inbound('919822223333', 'B');
    const convs = await list(owner, base);
    const a = convs.find((c: { contact: { phone: string } }) => c.contact.phone === '+919811112222');

    await api().patch(`${base}/${a.id}`).set(auth(manager)).send({ assigneeId: agent1.id }).expect(200);

    expect(await list(agent1, base)).toHaveLength(2);
    expect(await list(agent1, base, '?view=mine')).toHaveLength(1);
    expect(await list(agent2, base)).toHaveLength(1); // only the unassigned one
    await api().get(`${base}/${a.id}`).set(auth(agent2)).expect(404);
    await api().get(`${base}/${a.id}/timeline`).set(auth(agent2)).expect(404);
    await api().post(`${base}/${a.id}/messages`).set(auth(agent2)).send({ type: 'text', text: 'hijack' }).expect(404);

    const counts = await api().get(`${base}/counts`).set(auth(agent1));
    expect(counts.body).toMatchObject({ all: 2, mine: 1, unassigned: 1 });
  });

  it('an agent replying to an unassigned conversation takes it; agents cannot assign others', async () => {
    const { agent1, agent2, base } = await team();
    await inbound('919811112222', 'Hello?');
    const [conv] = await list(agent1, base);

    await api().patch(`${base}/${conv.id}`).set(auth(agent1)).send({ assigneeId: agent2.id }).expect(403);
    await api().post(`${base}/${conv.id}/messages`).set(auth(agent1)).send({ type: 'text', text: 'Hi, how can I help?' }).expect(202);

    const detail = await api().get(`${base}/${conv.id}`).set(auth(agent1)).expect(200);
    expect(detail.body.conversation.assignee).toMatchObject({ id: agent1.id });
    expect(await list(agent2, base)).toHaveLength(0);

    // Releasing it makes it visible to everyone again.
    await api().patch(`${base}/${conv.id}`).set(auth(agent1)).send({ assigneeId: null }).expect(200);
    expect(await list(agent2, base)).toHaveLength(1);
  });

  it('cannot assign to analysts or non-members; assignments are audited', async () => {
    const { owner, ws, base } = await team();
    const analyst = await signup();
    await addMember(owner, ws.id, analyst, 'analyst');
    const outsider = await signup();
    await inbound('919811112222', 'Hi');
    const [conv] = await list(owner, base);

    await api().patch(`${base}/${conv.id}`).set(auth(owner)).send({ assigneeId: analyst.id }).expect(400);
    await api().patch(`${base}/${conv.id}`).set(auth(owner)).send({ assigneeId: outsider.id }).expect(400);
    await api().patch(`${base}/${conv.id}`).set(auth(owner)).send({ assigneeId: owner.id }).expect(200);

    const audit = await api().get(`/api/workspaces/${ws.id}/audit-logs`).set(auth(owner));
    expect(audit.body.items[0]).toMatchObject({ action: 'conversation.assigned', metadata: { from: null, to: owner.id } });

    // Analysts can read the inbox but not reply.
    expect(await list(analyst, base)).toHaveLength(1);
    await api().post(`${base}/${conv.id}/messages`).set(auth(analyst)).send({ type: 'text', text: 'x' }).expect(403);
  });

  it('internal notes appear in the timeline but are never sent', async () => {
    const { owner, base } = await team();
    await inbound('919811112222', 'Is the doctor available?');
    const [conv] = await list(owner, base);

    await api().post(`${base}/${conv.id}/notes`).set(auth(owner)).send({ body: 'VIP patient, offer priority slot' }).expect(201);
    const timeline = await api().get(`${base}/${conv.id}/timeline`).set(auth(owner));
    expect(timeline.body.items.at(-1)).toMatchObject({ kind: 'note', body: 'VIP patient, offer priority slot' });
    expect(fake.sent).toHaveLength(0);
    const [after] = await list(owner, base);
    expect(after.lastMessagePreview).toBe('Is the doctor available?');
  });

  it('marks a conversation read', async () => {
    const { owner, base } = await team();
    await inbound('919811112222', 'hi');
    const [conv] = await list(owner, base);
    await api().post(`${base}/${conv.id}/read`).set(auth(owner)).expect(204);
    expect((await list(owner, base))[0].unreadCount).toBe(0);
  });
});

describe('realtime', () => {
  let socket: Socket | undefined;
  afterEach(() => socket?.disconnect());

  async function startServer() {
    const server = createServer(app);
    attachRealtime(server);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  it('rejects connections without a valid token', async () => {
    const { server, url } = await startServer();
    socket = connect(url, { auth: { token: 'nope' }, transports: ['websocket'], reconnection: false });
    const err = await new Promise<Error>((resolve) => socket!.on('connect_error', resolve));
    expect(err.message).toBe('unauthorized');
    server.close();
  });

  it('gives live chats to both devices of one user, and drops the one that is logged out', async () => {
    const { owner, ws } = await team();
    const { server, url } = await startServer();
    // A second device of the same account.
    const user = (await User.findById(owner.id))!;
    const second = await startSession(user, { get: () => 'Phone', ip: '10.0.0.2' } as never);
    const open = (token: string) =>
      new Promise<Socket>((resolve) => {
        const s = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false });
        s.on('connect', () => s.emit('workspace:join', ws.id, () => resolve(s)));
      });
    const [a, b] = await Promise.all([open(owner.token), open(second.accessToken)]);
    socket = a;
    const both = Promise.all([a, b].map((s) => new Promise((resolve) => s.once('event', resolve))));
    await inbound('919811112222', 'hello both');
    expect(await both).toHaveLength(2);

    const dropped = new Promise((resolve) => b.on('disconnect', resolve));
    const devices = (await api().get('/api/auth/sessions').set(auth(owner)).expect(200)).body.devices as { id: string; current: boolean }[];
    await api().delete(`/api/auth/sessions/${devices.find((d) => !d.current)!.id}`).set(auth(owner)).expect(204);
    expect(await dropped).toBe('io server disconnect');
    expect(a.connected).toBe(true);
    server.close();
  });

  it('only members can join a workspace room, and they get change events', async () => {
    const { owner, ws } = await team();
    const stranger = await signup();
    const { server, url } = await startServer();

    const join = (user: TestUser) =>
      new Promise<{ ok: boolean; socket: Socket }>((resolve) => {
        const s = connect(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false });
        s.on('connect', () => s.emit('workspace:join', ws.id, (res: { ok: boolean }) => resolve({ ok: res.ok, socket: s })));
      });

    const outsider = await join(stranger);
    expect(outsider.ok).toBe(false);
    outsider.socket.disconnect();

    const member = await join(owner);
    socket = member.socket;
    expect(member.ok).toBe(true);
    const received = new Promise<{ type: string }>((resolve) => socket!.on('event', resolve));
    await inbound('919811112222', 'ping');
    expect((await received).type).toMatch(/conversation\.changed|messages\.changed/);
    server.close();
  });
});
