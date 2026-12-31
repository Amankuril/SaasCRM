import { createHmac } from 'node:crypto';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAdsTransport, type GraphRequest, type GraphResponse } from '../src/modules/fbads/fbads.graph.js';
import { resetAdsSandbox, sandboxSubscribedFields, sandboxTransport } from '../src/modules/fbads/fbads.sandbox.js';
import { signState } from '../src/modules/fbads/fbads.service.js';
import { FbLead } from '../src/modules/fbads/fbleads.model.js';
import { SocialEvent, SocialPerson, SocialPost, SocialRule } from '../src/modules/social/social.model.js';
import { tickSocial } from '../src/modules/social/social.tick.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const MIN = 60_000;
const IG = '17841400000002001';
let calls: GraphRequest[];
let answer: ((req: GraphRequest) => GraphResponse | null) | null;
const posts = (end: string) => calls.filter((c) => c.method === 'POST' && c.path.endsWith(end));

beforeEach(() => {
  calls = [];
  answer = null;
  resetAdsSandbox();
  setAdsTransport(async (token, req) => {
    calls.push(req);
    return answer?.(req) ?? sandboxTransport(token, req);
  });
});
afterEach(() => setAdsTransport(null));

const rule = { name: 'Price', platforms: ['facebook', 'instagram'], trigger: 'comment', match: 'keywords', keywords: ['price', 'fees'], publicReply: 'Hi {name}, we sent you a message.', privateReply: 'Hello from {business}. This is an automatic answer.', capHours: 24 };

async function ready(active = true) {
  const owner = await signup();
  const ws = (await createWorkspace(owner, 'Patidar Dental')).id;
  const at = (p: string) => `/api/workspaces/${ws}${p}`;
  const x = {
    owner,
    ws,
    wid: new Types.ObjectId(ws),
    get: (p: string, u = owner) => api().get(at(p)).set(auth(u)),
    post: (p: string, b: object = {}, u = owner) => api().post(at(p)).set(auth(u)).send(b),
    put: (p: string, b: object, u = owner) => api().put(at(p)).set(auth(u)).send(b),
    del: (p: string, u = owner) => api().delete(at(p)).set(auth(u)),
  };
  await api().get(`/api/facebook-ads/oauth/callback?code=a&state=${encodeURIComponent(signState(ws, owner.id))}`).expect(302);
  await x.post('/facebook-ads/account', { adAccountId: 'act_1001' }).expect(200);
  await x.post('/social/pages/refresh').expect(200);
  if (active) await x.put('/social/pages/2001', { active: true }).expect(204);
  const addRule = async (v: object = {}, on = true) => {
    const r = await x.post('/social/rules', { ...rule, ...v }).expect(201);
    if (on) await x.post(`/social/rules/${r.body.rule.id}/enabled`, { enabled: true }).expect(200);
    return r.body.rule.id as string;
  };
  return { ...x, addRule };
}

const hook = (body: object, secret = 'test-app-secret') => {
  const raw = JSON.stringify(body);
  return api().post('/api/webhooks/meta/leadgen').set('Content-Type', 'application/json').set('X-Hub-Signature-256', `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`).send(raw);
};
let id = 1000;
const fbComment = (text: string, o: Record<string, unknown> = {}) => ({ object: 'page', entry: [{ id: '2001', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: `2001_${++id}`, post_id: '2001_1', parent_id: '2001_1', from: { id: '777', name: 'Asha Rao' }, message: text, created_time: Math.floor(Date.now() / 1000), ...o } }] }] });
const igComment = (text: string, o: Record<string, unknown> = {}) => ({ object: 'instagram', entry: [{ id: IG, time: Math.floor(Date.now() / 1000), changes: [{ field: 'comments', value: { id: `ig${++id}`, from: { id: '888', username: 'asha' }, text, media: { id: 'm1' }, ...o } }] }] });
const dm = (text: string | undefined, o: Record<string, unknown> = {}, from = '777', to = '2001', timestamp = Date.now()) => ({ object: 'page', entry: [{ id: '2001', messaging: [{ sender: { id: from }, recipient: { id: to }, timestamp, message: { mid: `mid.${++id}`, text, ...o } }] }] });

describe('Automatic answers', () => {
  it('is off until a Page and a rule are switched on, and stores nothing before', async () => {
    const x = await ready(false);
    const r = await x.post('/social/rules', rule).expect(201);
    expect(r.body.rule.enabled).toBe(false);
    await x.post(`/social/rules/${r.body.rule.id}/enabled`, { enabled: true }).expect(409);
    await hook(fbComment('price please')).expect(200);
    await x.put('/social/pages/2001', { active: true }).expect(204);
    await hook(fbComment('price please')).expect(200);
    expect(await SocialEvent.countDocuments({ workspaceId: x.wid })).toBe(0);
    expect(posts('/comments')).toHaveLength(0);
  });

  it('answers a comment once, publicly and privately, also when the webhook repeats', async () => {
    const x = await ready();
    await x.addRule();
    const c = fbComment('What is the PRICE?');
    await Promise.all([hook(c).expect(200), hook(c).expect(200)]);
    await hook(c).expect(200);
    const commentId = c.entry[0]!.changes[0]!.value.comment_id;
    expect(posts('/comments')).toMatchObject([{ path: `/${commentId}/comments`, params: { message: 'Hi Asha, we sent you a message.' } }]);
    expect(posts('/messages')).toMatchObject([{ path: '/2001/messages', params: { recipient: { comment_id: commentId }, message: { text: 'Hello from Patidar Dental. This is an automatic answer.' } } }]);
    const log = (await x.get('/social/activity').expect(200)).body;
    expect(log).toMatchObject({ total: 1, events: [{ status: 'done', rule: 'Price', person: 'Asha Rao', actions: [{ kind: 'public', status: 'sent' }, { kind: 'private', status: 'sent' }] }] });
  });

  it('answers Instagram comments through the Instagram account', async () => {
    const x = await ready();
    await x.addRule();
    await hook(igComment('fees?')).expect(200);
    expect(posts('/replies')).toHaveLength(1);
    expect(posts('/messages')[0]!.path).toBe(`/${IG}/messages`);
  });

  it('refuses a wrong signature', async () => {
    const x = await ready();
    await x.addRule();
    await hook(fbComment('price'), 'wrong').expect(401);
    await api().post('/api/webhooks/meta/leadgen').set('Content-Type', 'application/json').send(JSON.stringify(fbComment('price'))).expect(401);
    expect(await SocialEvent.countDocuments({ workspaceId: x.wid })).toBe(0);
  });

  it('never answers itself: own comments, answers under comments, edits and echoes', async () => {
    const x = await ready();
    await x.addRule({ match: 'any', keywords: [] });
    await hook(fbComment('price', { from: { id: '2001', name: 'Page' } })).expect(200);
    await hook(igComment('price', { from: { id: IG, username: 'me' } })).expect(200);
    await hook(fbComment('price', { parent_id: '2001_999' })).expect(200);
    await hook(igComment('price', { parent_id: 'ig1' })).expect(200);
    await hook(fbComment('price', { verb: 'edited' })).expect(200);
    await hook(dm('hello', { is_echo: true }, '2001', '777')).expect(200);
    expect(await SocialEvent.countDocuments({ workspaceId: x.wid })).toBe(0);
    expect(posts('/messages')).toHaveLength(0);
  });

  it('matches whole words and prefers a keyword rule', async () => {
    const x = await ready();
    await x.addRule({ name: 'Any', match: 'any', keywords: [], publicReply: 'Thank you.', privateReply: '' });
    await x.addRule({ publicReply: 'Price it is.', privateReply: '' });
    await hook(fbComment('priceless', { from: { id: '1', name: 'A' } }));
    await hook(fbComment('price?', { from: { id: '2', name: 'B' } }));
    expect(posts('/comments').map((c) => c.params!.message)).toEqual(['Thank you.', 'Price it is.']);
  });

  it('answers the same person once in the chosen time', async () => {
    const x = await ready();
    await x.addRule();
    await Promise.all([hook(fbComment('price')), hook(fbComment('price')), hook(fbComment('price'))]);
    expect(posts('/comments')).toHaveLength(1);
    await SocialPerson.updateMany({ workspaceId: x.wid }, [{ $set: { last: {}, dayCount: 10 } }]);
    await hook(fbComment('price'));
    expect(posts('/comments')).toHaveLength(1);
    expect((await x.get('/social/activity?status=skipped')).body.total).toBe(3);
  });

  it('answers messages, stops on request and starts again', async () => {
    const x = await ready();
    await x.addRule({ trigger: 'message', match: 'any', keywords: [], privateReply: 'We are here.' });
    await hook(dm('hi'));
    expect(posts('/messages')[0]).toMatchObject({ path: '/2001/messages', params: { recipient: { id: '777' }, messaging_type: 'RESPONSE' } });
    await SocialPerson.updateMany({ workspaceId: x.wid }, [{ $set: { last: {} } }]);
    await hook(dm('STOP'));
    await hook(dm('hi again'));
    expect(posts('/messages')).toHaveLength(1);
    await hook(dm('start'));
    expect(posts('/messages')).toHaveLength(2);
    await hook(dm(undefined, {}, '555'));
    expect(posts('/messages')).toHaveLength(2);
  });

  it('waits when a person from the team answers, but not for its own echo', async () => {
    const x = await ready();
    await x.addRule({ trigger: 'message', match: 'any', keywords: [], capHours: 1 });
    await hook(dm('hi'));
    const mid = (await SocialEvent.findOne({ workspaceId: x.wid }).lean())!.actions[0]!.metaId;
    await hook(dm('auto', { is_echo: true, mid }, '2001', '777'));
    expect((await SocialPerson.findOne({ workspaceId: x.wid }).lean())!.humanUntil).toBeNull();
    await hook(dm('Hello, this is Ravi', { is_echo: true }, '2001', '777'));
    await SocialPerson.updateMany({ workspaceId: x.wid }, [{ $set: { last: {} } }]);
    await hook(dm('thanks'));
    expect(posts('/messages')).toHaveLength(1);
    const log = (await x.get('/social/activity?status=skipped')).body.events[0];
    expect(log.reason).toContain('your team');
    await x.post(`/social/activity/${log.id}/takeover`, { on: false }).expect(204);
    await hook(dm('one more'));
    expect(posts('/messages')).toHaveLength(2);
  });

  it('keeps to the 7-day and 24-hour windows', async () => {
    const x = await ready();
    await x.addRule();
    await x.addRule({ trigger: 'message', match: 'any', keywords: [] });
    await hook(fbComment('price', { created_time: Math.floor(Date.now() / 1000) - 8 * 86_400 }));
    await hook(dm('hi', {}, '777', '2001', Date.now() - 25 * 3_600_000));
    expect(posts('/comments').length + posts('/messages').length).toBe(0);
    expect(await SocialEvent.countDocuments({ workspaceId: x.wid, status: 'skipped' })).toBe(2);
  });

  it('does not send again when the answer of Meta is unclear, and does when it asked to wait', async () => {
    const x = await ready();
    await x.addRule({ privateReply: '' });
    answer = (r) => (r.path.endsWith('/comments') ? { status: 500, headers: {}, body: {} } : null);
    await hook(fbComment('price'));
    await tickSocial(new Date(Date.now() + 60 * MIN));
    expect(posts('/comments')).toHaveLength(1);
    expect((await x.get('/social/activity')).body.events[0]).toMatchObject({ status: 'failed', actions: [{ status: 'unconfirmed' }] });

    answer = (r) => (r.path.endsWith('/comments') ? { status: 400, headers: {}, body: { error: { message: 'Slow down', code: 32 } } } : null);
    await hook(fbComment('price', { from: { id: '9', name: 'B' } }));
    expect(posts('/comments')).toHaveLength(2);
    answer = null;
    await SocialEvent.updateMany({ workspaceId: x.wid, status: 'received' }, { nextAt: new Date(Date.now() - 2 * MIN) });
    await tickSocial();
    await tickSocial();
    expect(posts('/comments')).toHaveLength(3);
    expect(await SocialEvent.countDocuments({ workspaceId: x.wid, status: 'done' })).toBe(1);
  });

  it('says which permission is missing and does not switch on without it', async () => {
    const x = await ready();
    const r = await x.addRule({}, false);
    answer = (q) => (q.path === '/me/permissions' ? { status: 200, headers: {}, body: { data: [{ permission: 'pages_messaging', status: 'granted' }, { permission: 'instagram_manage_comments', status: 'declined' }] } } : null);
    const e = await x.post(`/social/rules/${r}/enabled`, { enabled: true }).expect(409);
    expect(e.body.error.message).toContain('instagram_manage_comments');
    const setup = (await x.get('/social/setup').expect(200)).body;
    expect(setup.features.find((f: { key: string }) => f.key === 'facebook_posts').missing).toContain('pages_manage_posts');
  });

  it('shares the Page subscription with lead forms, and one workspace answers per Page', async () => {
    const x = await ready();
    await x.post('/facebook-ads/lead-pages/2001/subscription', { subscribed: true }).expect(200);
    expect(sandboxSubscribedFields('2001')).toEqual(['leadgen', 'feed', 'messages', 'message_echoes']);
    const y = await ready(false);
    await y.put('/social/pages/2001', { active: true }).expect(409);
    await x.put('/social/pages/2001', { active: false }).expect(204);
    expect(sandboxSubscribedFields('2001')).toEqual(['leadgen']);
    await hook({ object: 'page', entry: [{ id: '2001', changes: [{ field: 'leadgen', value: { leadgen_id: '123', page_id: '2001' } }] }] }).expect(200);
    expect(await FbLead.countDocuments({ workspaceId: x.wid })).toBe(1);
  });

  it('keeps workspaces and roles apart', async () => {
    const x = await ready();
    const r = await x.addRule();
    await hook(fbComment('price'));
    const y = await ready(false);
    await y.put(`/social/rules/${r}`, rule).expect(404);
    await y.del(`/social/rules/${r}`).expect(404);
    expect((await y.get('/social/activity')).body.total).toBe(0);
    const analyst = await signup();
    await addMember(x.owner, x.ws, analyst, 'analyst');
    await x.post('/social/rules', rule, analyst).expect(403);
    expect(await SocialRule.countDocuments({ workspaceId: x.wid })).toBe(1);
  });
});

describe('Content calendar', () => {
  const soon = () => new Date(Date.now() + 60 * MIN).toISOString();
  const picture = async (x: Awaited<ReturnType<typeof ready>>, type = 'image/jpeg', name = 'smile.jpg') =>
    (await api().post(`/api/workspaces/${x.ws}/social/files`).set(auth(x.owner)).set('Content-Type', type).set('X-File-Name', name).send(Buffer.from(`${name}-${type}`)).expect(201)).body.file.id as string;
  const draft = async (x: Awaited<ReturnType<typeof ready>>, v: object = {}) =>
    (await x.post('/social/posts', { type: 'image', text: 'Smile', fileId: await picture(x), pageId: '2001', platforms: ['facebook', 'instagram'], scheduledAt: soon(), ...v }).expect(201)).body.post as { id: string; rev: number };

  it('checks what each platform takes', async () => {
    const x = await ready(false);
    const base = { type: 'image', text: 'a', pageId: '2001', platforms: ['instagram'], scheduledAt: soon() };
    await x.post('/social/posts', { ...base, type: 'text' }).expect(400);
    await x.post('/social/posts', { ...base, fileId: await picture(x, 'image/png', 'a.png') }).expect(400);
    await x.post('/social/posts', { ...base, pageId: '2002', fileId: await picture(x) }).expect(400);
    await x.post('/social/posts', { ...base, type: 'reel', fileId: await picture(x) }).expect(400);
    await x.post('/social/posts', { ...base, type: 'reel', platforms: ['facebook', 'instagram'], fileId: await picture(x, 'video/mp4', 'r.mp4') }).expect(201);
    const y = await ready(false);
    await x.post('/social/posts', { ...base, fileId: await picture(y, 'image/jpeg', 'theirs.jpg') }).expect(400);
  });

  it('needs approval, and an edit needs a new one', async () => {
    const x = await ready(false);
    const manager = await signup();
    await addMember(x.owner, x.ws, manager, 'manager');
    const p = await draft(x);
    await x.post(`/social/posts/${p.id}/submit`, { rev: 1 }, manager).expect(200);
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1 }, manager).expect(403);
    await tickSocial(new Date(Date.now() + 2 * 60 * MIN));
    expect(posts('/photos')).toHaveLength(0);
    const file = await picture(x);
    await x.put(`/social/posts/${p.id}`, { rev: 1, type: 'image', text: 'New', fileId: file, pageId: '2001', platforms: ['facebook'], scheduledAt: soon() }, manager).expect(200);
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1 }).expect(409); // approving what was seen before the edit
    await x.post(`/social/posts/${p.id}/approve`, { rev: 2 }).expect(200);
    const again = await x.put(`/social/posts/${p.id}`, { rev: 2, type: 'image', text: 'Newer', fileId: file, pageId: '2001', platforms: ['facebook'], scheduledAt: soon() }, manager).expect(200);
    expect(again.body.post.status).toBe('pending');
  });

  it('publishes at its time, exactly once', async () => {
    const x = await ready(false);
    const p = await draft(x);
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1 }).expect(200);
    await tickSocial();
    expect(posts('/photos')).toHaveLength(0);
    const later = new Date(Date.now() + 61 * MIN);
    await Promise.all([tickSocial(later), tickSocial(later), tickSocial(later)]);
    await tickSocial(later);
    expect(posts('/photos')).toMatchObject([{ path: '/2001/photos', params: { caption: 'Smile', url: expect.stringContaining('/api/files/') } }]);
    expect(posts('/media')).toHaveLength(1);
    expect(posts('/media_publish')).toHaveLength(1);
    expect(await SocialPost.findById(p.id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ status: 'published' });
    const r = (await x.post(`/social/posts/${p.id}/results`).expect(200)).body.post;
    expect(r.targets).toMatchObject([{ likes: 12, comments: 3 }, { likes: 12 }]);
    await x.del(`/social/posts/${p.id}`).expect(409);
  });

  const reel = async (x: Awaited<ReturnType<typeof ready>>) => draft(x, { type: 'reel', text: 'Our clinic', platforms: ['facebook'], fileId: await picture(x, 'video/mp4', 'r.mp4') });
  const phases = () => posts('/video_reels').map((c) => c.params!.upload_phase);
  const at = (min: number) => new Date(Date.now() + min * MIN);

  it('publishes a Facebook reel once: makes room, lets Meta fetch it, publishes, and waits until it is out', async () => {
    const x = await ready(false);
    const p = await reel(x);
    const out = (await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200)).body.post;
    expect(out).toMatchObject({ status: 'publishing' }); // accepted by Meta is not yet published
    expect(phases()).toEqual(['start', 'finish']);
    expect(calls.find((c) => c.hosted)).toMatchObject({ method: 'POST', hosted: { fileUrl: expect.stringContaining('/api/files/') } });
    expect(posts('/video_reels')[1]!.params).toMatchObject({ video_state: 'PUBLISHED', description: 'Our clinic', video_id: expect.any(String) });
    await Promise.all([tickSocial(at(2)), tickSocial(at(2))]);
    await tickSocial(at(4));
    expect(phases()).toEqual(['start', 'finish']);
    expect(await SocialPost.findById(p.id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ status: 'published', targets: [{ status: 'sent' }] });
  });

  it('never publishes a reel again after a lost answer: it looks, and asks a person when Meta stays silent', async () => {
    const x = await ready(false);
    const p = await reel(x);
    answer = (r) => (r.params?.upload_phase === 'finish' ? { status: 500, headers: {}, body: {} } : null);
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200);
    for (let i = 1; i < 50; i++) await tickSocial(at(i * 3));
    expect(phases()).toEqual(['start', 'finish']);
    expect(await SocialPost.findById(p.id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ status: 'failed', targets: [{ status: 'unconfirmed' }] });
    await x.post(`/social/posts/${p.id}/retry`, { rev: 1 }).expect(409);
  });

  it('goes on after a crash in the middle of a reel, without a second publish', async () => {
    const x = await ready(false);
    const p = await reel(x);
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200);
    await SocialPost.updateOne({ _id: p.id }, { $set: { 'targets.0.status': 'sending', 'targets.0.lockedAt': at(-60) } }).setOptions({ skipTenantScope: true });
    await tickSocial(at(5));
    expect(phases()).toEqual(['start', 'finish']);
    expect(await SocialPost.findById(p.id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ status: 'published' });
  });

  it('says why Facebook refused a reel', async () => {
    const x = await ready(false);
    const p = await reel(x);
    answer = (r) => (r.params?.fields === 'status' ? { status: 200, headers: {}, body: { status: { video_status: 'error', processing_phase: { status: 'error', error: { message: 'Video is too short' } } } } } : null);
    const out = (await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200)).body.post;
    expect(out).toMatchObject({ status: 'failed', targets: [{ error: expect.stringContaining('too short') }] });
    expect(phases()).toEqual(['start']);
  });

  it('an unclear Facebook answer is not repeated without a person; the other platform goes on', async () => {
    const x = await ready(false);
    const p = await draft(x);
    answer = (r) => (r.path.endsWith('/photos') ? { status: 500, headers: {}, body: {} } : null);
    const out = (await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200)).body.post;
    expect(out).toMatchObject({ status: 'partly', targets: [{ status: 'unconfirmed' }, { status: 'sent' }] });
    await tickSocial();
    expect(posts('/photos')).toHaveLength(1);
    answer = null;
    await x.post(`/social/posts/${p.id}/retry`, { rev: 1 }).expect(409);
    const done = (await x.post(`/social/posts/${p.id}/retry`, { rev: 1, checked: true }).expect(200)).body.post;
    expect(done.status).toBe('published');
    expect(posts('/photos')).toHaveLength(2);
    expect(posts('/media_publish')).toHaveLength(1);
  });

  it('asks Instagram what happened when its answer was lost', async () => {
    const x = await ready(false);
    const p = await draft(x, { platforms: ['instagram'] });
    let out = false;
    answer = (r) => {
      if (r.path.endsWith('/media_publish')) {
        out = true;
        return { status: 500, headers: {}, body: {} };
      }
      return out && r.method === 'GET' && r.path.startsWith('/c') ? { status: 200, headers: {}, body: { status_code: 'PUBLISHED' } } : null;
    };
    await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200);
    await tickSocial(new Date(Date.now() + 5 * MIN));
    expect(posts('/media_publish')).toHaveLength(1);
    expect((await SocialPost.findOne({ workspaceId: x.wid }).lean())!.status).toBe('published');
  });

  it('shows the reason, names the permission, and skips a post whose time is long gone', async () => {
    const x = await ready(false);
    const p = await draft(x, { type: 'text', fileId: null, platforms: ['facebook'] });
    answer = (r) => (r.path.endsWith('/feed') ? { status: 403, headers: {}, body: { error: { message: 'Not allowed', code: 200 } } } : null);
    const out = (await x.post(`/social/posts/${p.id}/approve`, { rev: 1, now: true }).expect(200)).body.post;
    expect(out).toMatchObject({ status: 'failed', targets: [{ error: expect.stringContaining('pages_manage_posts') }] });
    answer = null;
    const q = await draft(x, { type: 'text', fileId: null, platforms: ['facebook'] });
    await x.post(`/social/posts/${q.id}/approve`, { rev: 1 }).expect(200);
    await tickSocial(new Date(Date.now() + 8 * 60 * MIN));
    expect(posts('/feed')).toHaveLength(1);
    expect(await SocialPost.findOne({ workspaceId: x.wid, _id: q.id }).lean()).toMatchObject({ status: 'failed', targets: [{ error: expect.stringContaining('6 hours') }] });
  });

  it('keeps a brand kit and a library per workspace', async () => {
    const x = await ready(false);
    const file = await picture(x);
    await x.put('/social/brand', { logoFileId: file, colors: [{ name: 'Main', hex: 'green' }], font: '', notes: '' }).expect(400);
    await x.put('/social/brand', { logoFileId: file, colors: [{ name: 'Main', hex: '#1A7F5A' }], font: 'Inter', notes: '' }).expect(204);
    const b = (await x.get('/social/brand').expect(200)).body;
    expect(b).toMatchObject({ kit: { font: 'Inter', logo: { id: file } }, creatives: [{ name: 'smile.jpg', kind: 'image' }] });
    const y = await ready(false);
    await y.del(`/social/creatives/${b.creatives[0].id}`).expect(404);
    await y.put('/social/brand', { logoFileId: file, colors: [], font: '', notes: '' }).expect(400);
    const p = await draft(x);
    await y.get(`/social/posts`).expect(200).then((r) => expect(r.body.posts).toHaveLength(0));
    await y.post(`/social/posts/${p.id}/approve`, { rev: 1 }).expect(404);
  });
});
