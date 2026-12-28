import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { CallingAccount } from '../src/modules/calling/account.model.js';
import { reconcileCalls, withinHours } from '../src/modules/calling/call.service.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { findOrCreateContact, recordInboundContact } from '../src/modules/contacts/contact.service.js';
import { RmCall, RmIntegration } from '../src/modules/rmdialer/rm.model.js';
import { Types } from 'mongoose';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const skip = { skipTenantScope: true };
const settable = env as { CALLING_PROVIDER: string; PUBLIC_API_URL: string };
const EXOTEL = { accountSid: 'acme1', apiKey: 'exo-key', apiToken: 'exo-token', callerId: '08012345678', region: 'in' };
const TWILIO = { accountSid: 'AC123', authToken: 'tw-token', callerId: '+14155550100' };

let owner: TestUser;
let ws: string;
let base: string;
let sent: { url: URL; method: string; form: URLSearchParams; auth: string }[];
let details: Record<string, unknown>;

beforeEach(async () => {
  settable.PUBLIC_API_URL = 'https://api.zeta.test';
  settable.CALLING_PROVIDER = 'exotel';
  sent = [];
  details = {};
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const h = (init?.headers ?? {}) as Record<string, string>;
    sent.push({ url, method: init?.method ?? 'GET', form: new URLSearchParams(String(init?.body ?? '')), auth: h.Authorization ?? '' });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (url.host === 'api.in.exotel.com') {
      if (h.Authorization !== `Basic ${Buffer.from('exo-key:exo-token').toString('base64')}`) return json({ RestException: { Status: 401, Message: 'Authentication failed' } }, 401);
      if (url.pathname.endsWith('/Calls/connect.json')) return json({ Call: { Sid: 'exo-call-1', Status: 'in-progress' } });
      if (url.pathname.endsWith('/Calls/exo-call-1.json')) return json(details);
      return json({ Calls: [] });
    }
    if (url.host === 'api.twilio.com') {
      if (url.pathname.endsWith('.mp3')) return new Response('AUDIO', { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      if (init?.method === 'POST') return json({ sid: 'CA1' }, 201);
      return json({ status: 'active', friendly_name: 'Acme' });
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  owner = await signup();
  ws = (await createWorkspace(owner)).id;
  base = `/api/workspaces/${ws}`;
});
afterEach(() => {
  settable.CALLING_PROVIDER = 'exotel';
  vi.restoreAllMocks();
});

const post = (path: string, body: object = {}, u = owner) => api().post(`${base}${path}`).set(auth(u)).send(body);
const put = (path: string, body: object, u = owner) => api().put(`${base}${path}`).set(auth(u)).send(body);
const get = (path: string, u = owner) => api().get(`${base}${path}`).set(auth(u));
const allDay = { enabled: false, start: '09:00', end: '21:00' };
const rules = (over: object = {}) => ({ record: false, announcementText: 'This call is recorded.', announcementAudioUrl: '', requireConsent: false, hours: allDay, ...over });

async function ready(credentials: object) {
  await put('/calling/provider', { credentials }).expect(200);
  await put('/calling/me', { phone: '98111 11111' }).expect(200);
  await put('/calling/rules', rules({ record: true, recordingConfirmed: true })).expect(200);
}
const addLead = async (phone = '98222 22222') => (await post('/rmdialer/leads', { name: 'Ravi', phone }).expect(201)).body.lead as { id: string; inAudience: boolean };
/** Path and query of a callback link we gave the provider. */
const local = (link: string) => link.replace('https://api.zeta.test', '');

describe('calling leads stay out of Audience', () => {
  it('keeps a calling lead out of every WhatsApp list until it is moved', async () => {
    const lead = await addLead();
    expect(lead.inAudience).toBe(false);
    const audience = () => get('/audience').expect(200).then((r) => r.body.total as number);
    expect(await audience()).toBe(0);
    expect((await get('/contacts').expect(200)).body.total).toBe(0);
    expect((await get('/contacts/export').expect(200)).text).not.toContain('9822222222');
    expect((await get('/rmdialer/leads').expect(200)).body.total).toBe(1);

    const moved = await post('/rmdialer/leads/bulk', { ids: [lead.id], action: 'audience' }).expect(200);
    expect(moved.body.updated).toBe(1);
    expect(await audience()).toBe(1);
    expect((await get('/rmdialer/leads').expect(200)).body.items[0].inAudience).toBe(true);
  });

  it('joins Audience when the person writes on WhatsApp or is added there', async () => {
    await addLead('98222 22222');
    await addLead('98333 33333');
    const id = new Types.ObjectId(ws);
    const { created } = await recordInboundContact(id, '+919822222222', 'Ravi', new Date());
    expect(created).toBe(true);
    const added = await post('/contacts', { phone: '9833333333', tags: [] }).expect(201);
    expect(added.body.contact.name).toBe('Ravi');
    expect(await Contact.countDocuments({ callingOnly: true }).setOptions(skip)).toBe(0);
    expect(await Contact.countDocuments({}).setOptions(skip)).toBe(2);
    await post('/contacts', { phone: '9833333333' }).expect(409);
  });

  it('never hides an Audience contact that becomes a calling lead', async () => {
    await findOrCreateContact(new Types.ObjectId(ws), '+919822222222', 'manual');
    expect((await addLead()).inAudience).toBe(true);
    expect((await get('/audience').expect(200)).body.total).toBe(1);
  });

  it('offers to separate numbers that were mixed in before', async () => {
    await Contact.create({ workspaceId: ws, phoneE164: '+919800000001', source: 'rmdialer', rm: { origin: 'rmdialer' } });
    await Contact.create({ workspaceId: ws, phoneE164: '+919800000002', source: 'rmdialer', rm: { origin: 'rmdialer' }, lastInboundAt: new Date() });
    expect((await get('/calling/settings').expect(200)).body.inAudience).toBe(1);
    expect((await post('/calling/separate').expect(200)).body.moved).toBe(1);
    expect((await get('/audience').expect(200)).body.total).toBe(1);
  });

  it('imports leads from a file, skipping bad and repeated numbers and sharing them out', async () => {
    await post('/calling/callers', { name: 'Asha', phone: '9811111111' }).expect(201);
    await post('/calling/callers', { name: 'Bina', phone: '9811111112' }).expect(201);
    const rows = [{ name: 'A', phone: '9822222221' }, { name: 'B', phone: '9822222222', email: 'not-an-email' }, { name: 'B again', phone: '+91 98222 22222' }, { name: 'Bad', phone: '12' }];
    const r = await post('/calling/leads/import', { rows, assign: 'round_robin' }).expect(200);
    expect(r.body).toMatchObject({ created: 2, repeated: 1, already: 0, invalid: [{ row: 4, phone: '12' }] });
    const leads = (await get('/rmdialer/leads').expect(200)).body.items as { assignedTo: string }[];
    expect(leads.map((l) => l.assignedTo).sort()).toEqual(['Asha', 'Bina']);
    expect((await get('/audience').expect(200)).body.total).toBe(0);
    expect((await post('/calling/leads/import', { rows }).expect(200)).body).toMatchObject({ created: 0, already: 2 });
  });
});

describe('Exotel', () => {
  it('checks the keys on save and never returns them', async () => {
    const bad = await put('/calling/provider', { credentials: { ...EXOTEL, apiToken: 'wrong' } }).expect(422);
    expect(bad.body.error.code).toBe('CALLING_KEYS_REJECTED');
    const ok = await put('/calling/provider', { credentials: EXOTEL }).expect(200);
    expect(ok.body.provider.connected).toBe(true);
    expect(JSON.stringify(ok.body)).not.toContain('exo-token');
    const raw = await CallingAccount.findOne({}).setOptions(skip).lean();
    expect(JSON.stringify(raw)).not.toContain('exo-token');
  });

  it('places a call, logs it and keeps the recording', async () => {
    await ready(EXOTEL);
    const lead = await addLead();
    const started = await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    const req = sent.find((s) => s.url.pathname.endsWith('/connect.json'))!;
    expect(Object.fromEntries(req.form)).toMatchObject({ From: '+919811111111', To: '+919822222222', CallerId: '08012345678', Record: 'true' });

    const hook = local(req.form.get('StatusCallback')!);
    await api().post(hook.replace(/s=.*/, 's=wrong')).send({ Status: 'completed' }).expect(403);
    const payload = { CallSid: 'exo-call-1', Status: 'completed', ConversationDuration: 65, RecordingUrl: 'https://recordings.exotel.com/acme/1.mp3', Legs: [{ Status: 'completed' }, { Status: 'completed' }] };
    await api().post(hook).send(payload).expect(200);
    await api().post(hook).send(payload).expect(200);

    const call = (await get(`/calling/calls/${started.body.callId}`).expect(200)).body.call;
    expect(call).toMatchObject({ state: 'completed', duration: 65, hasRecording: true });
    const contact = await Contact.findOne({ _id: lead.id }).setOptions(skip);
    expect(contact!.rm).toMatchObject({ callCount: 1, talkSeconds: 65, called: true });
    expect((await get('/rmdialer/recordings').expect(200)).body.total).toBe(1);
  });

  it('never stores a recording link from another server', async () => {
    await ready(EXOTEL);
    const lead = await addLead();
    await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    const hook = local(sent.find((s) => s.url.pathname.endsWith('/connect.json'))!.form.get('StatusCallback')!);
    await api().post(hook).send({ Status: 'completed', ConversationDuration: 5, RecordingUrl: 'https://evil.example/x.mp3' }).expect(200);
    expect((await RmCall.findOne({}).setOptions(skip))!.recordingUrl).toBeNull();
  });

  it('asks Exotel for the result when the callback never comes', async () => {
    await ready(EXOTEL);
    const lead = await addLead();
    await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    details = { Call: { Status: 'completed', Details: { ConversationDuration: 0, Leg1Status: 'completed', Leg2Status: 'busy' } } };
    await reconcileCalls(new Date(Date.now() + 3 * 60_000));
    expect((await RmCall.findOne({}).setOptions(skip))!.voice!.state).toBe('busy');
  });
});

describe('Twilio', () => {
  const signed = (link: string, params: Record<string, string>) => {
    const data = Object.keys(params).sort().reduce((s, k) => s + k + params[k], link);
    return api().post(local(link)).set('X-Twilio-Signature', createHmac('sha1', 'tw-token').update(data).digest('base64')).type('form').send(params);
  };

  it('rings the caller, connects the customer with the announcement and streams the recording', async () => {
    settable.CALLING_PROVIDER = 'twilio';
    await ready(TWILIO);
    const lead = await addLead();
    await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    const req = sent.find((s) => s.method === 'POST')!;
    expect(req.form.get('To')).toBe('+919811111111');
    const connect = req.form.get('Url')!;
    await api().post(local(connect)).type('form').send({ CallSid: 'CA1' }).expect(403);

    const xml = (await signed(connect, { CallSid: 'CA1' }).expect(200)).text;
    expect(xml).toContain('+919822222222</Number>');
    expect(xml).toContain('record-from-answer-dual');
    const step = (name: string) => connect.replace('/connect?', `/${name}?`);
    expect((await signed(step('announce'), { CallSid: 'CA2' }).expect(200)).text).toContain('This call is recorded.');
    await signed(step('dialed'), { DialCallStatus: 'completed', DialCallDuration: '30' }).expect(200);
    await signed(step('status'), { CallStatus: 'completed' }).expect(200);
    await signed(step('recording'), { RecordingStatus: 'completed', RecordingUrl: 'https://api.twilio.com/2010-04-01/Accounts/AC123/Recordings/RE1', RecordingDuration: '30' }).expect(200);

    const call = (await RmCall.findOne({}).setOptions(skip))!;
    expect(call).toMatchObject({ connected: true, durationSeconds: 30 });
    const { url } = (await get(`/rmdialer/recordings/${call.id}/url`).expect(200)).body;
    expect(url).toMatch(/^\/api\/calling\/recordings\//);
    const audio = await api().get(url).buffer(true).parse((res, cb) => { let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => cb(null, s)); }).expect(200);
    expect(audio.body).toBe('AUDIO');
    expect(sent.at(-1)!.auth).toContain('Basic ');
    await api().get(url.replace(/sig=.*/, 'sig=x')).expect(404);
  });

  it('keeps both sets of keys when the platform switches company', async () => {
    await put('/calling/provider', { credentials: EXOTEL }).expect(200);
    settable.CALLING_PROVIDER = 'twilio';
    expect((await get('/calling/settings').expect(200)).body.provider).toMatchObject({ key: 'twilio', connected: false });
    await put('/calling/provider', { credentials: TWILIO }).expect(200);
    settable.CALLING_PROVIDER = 'exotel';
    expect((await get('/calling/settings').expect(200)).body.provider).toMatchObject({ key: 'exotel', connected: true });
  });
});

describe('calling rules', () => {
  const callFails = async (contactId: string, code: string) => expect((await post('/rmdialer/call', { contactId }).expect(409)).body.error.code).toBe(code);

  it('needs keys, a caller phone and permission from the customer', async () => {
    const lead = await addLead();
    await callFails(lead.id, 'CALLING_NOT_SET_UP');
    await put('/calling/provider', { credentials: EXOTEL }).expect(200);
    await callFails(lead.id, 'CALLER_PHONE_MISSING');
    await put('/calling/me', { phone: '9811111111' }).expect(200);
    await put('/calling/rules', rules({ requireConsent: true })).expect(200);
    await callFails(lead.id, 'CALL_NO_CONSENT');
    await api().patch(`${base}/rmdialer/leads/${lead.id}`).set(auth(owner)).send({ callConsent: 'granted' }).expect(200);
    await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    await callFails(lead.id, 'CALL_IN_PROGRESS');
    expect(sent.filter((s) => s.url.pathname.endsWith('/connect.json'))).toHaveLength(1);
  });

  it('asks for confirmation before recording, and does not record someone who refused', async () => {
    await put('/calling/provider', { credentials: EXOTEL }).expect(200);
    await put('/calling/rules', rules({ record: true })).expect(400);
    await ready(EXOTEL);
    expect((await RmIntegration.findOne({}).setOptions(skip))!.voice!.recordingConfirmedAt).toBeTruthy();
    const lead = await addLead();
    await api().patch(`${base}/rmdialer/leads/${lead.id}`).set(auth(owner)).send({ recordingConsent: 'refused' }).expect(200);
    await post('/rmdialer/call', { contactId: lead.id }).expect(201);
    expect(sent.find((s) => s.url.pathname.endsWith('/connect.json'))!.form.get('Record')).toBe('false');
  });

  it('saves the outcome with a follow-up, and "do not call" blocks the next call', async () => {
    await ready(EXOTEL);
    const lead = await addLead();
    const { callId } = (await post('/rmdialer/call', { contactId: lead.id }).expect(201)).body;
    await put(`/calling/calls/${callId}/outcome`, { outcome: 'callback', note: 'After 6', followUpAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(200);
    expect((await get('/rmdialer/leads').expect(200)).body.items[0]).toMatchObject({ status: 'Follow-Up', latestRemark: 'After 6' });
    expect((await get('/rmdialer/reports').expect(200)).body.byOutcome).toEqual([{ outcome: 'callback', count: 1 }]);
    await put(`/calling/calls/${callId}/outcome`, { outcome: 'do_not_call' }).expect(200);
    await callFails(lead.id, 'CALL_DND');
  });

  it('knows the calling hours in the business time zone', () => {
    const hours = { enabled: true, start: '09:00', end: '21:00' };
    expect(withinHours(hours, 'Asia/Kolkata', new Date('2026-12-28T03:29:00Z'))).toBe(false);
    expect(withinHours(hours, 'Asia/Kolkata', new Date('2026-12-28T03:30:00Z'))).toBe(true);
    expect(withinHours(hours, 'Asia/Kolkata', new Date('2026-12-28T15:30:00Z'))).toBe(false);
  });

  it('lets managers assign leads and shows agents only their own', async () => {
    const agent = await signup();
    await addMember(owner, ws, agent, 'agent');
    await put('/calling/me', { phone: '9811111119' }, agent).expect(200);
    const lead = await addLead();
    expect((await get('/rmdialer/leads', agent).expect(200)).body.total).toBe(0);
    await post('/rmdialer/leads/bulk', { ids: [lead.id], action: 'assign', assignedTo: `zc-${agent.id}` }).expect(200);
    expect((await get('/rmdialer/leads', agent).expect(200)).body.total).toBe(1);
    await post('/rmdialer/leads/bulk', { ids: [lead.id], action: 'assign', assignedTo: null }, agent).expect(403);
    await put('/calling/provider', { credentials: EXOTEL }, agent).expect(403);
  });
});
