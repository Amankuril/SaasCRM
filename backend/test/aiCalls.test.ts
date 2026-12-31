import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AiCall, AiCallAccount, AiCallConsent, AiCallCounter } from '../src/modules/aicalls/aicalls.model.js';
import { aiCallsTick, costOf, holdMoney, placeDue, queueCall, takeDay } from '../src/modules/aicalls/aicalls.service.js';
import { FINAL, VoiceError, readExecution, setVoiceProvider, type Execution, type VoiceProvider } from '../src/modules/aicalls/bolna.js';
import { AGENT_PROMPT, CHECKLIST, WELCOME, opening } from '../src/modules/aicalls/script.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Plan, Subscription } from '../src/modules/billing/billing.model.js';
import { Mandate } from '../src/modules/collections/collections.model.js';
import { collectionSettings } from '../src/modules/collections/reminders.service.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { FeeInvoice } from '../src/modules/fees/fees.model.js';
import { RmCall } from '../src/modules/rmdialer/rm.model.js';
import { Task } from '../src/modules/tasks/task.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const KEY = 'bn-test-key-0123456789';
const AGENT = 'agent-0123456789';

/** Remembers what it was asked; tests decide how a call ends. */
class FakeVoice implements VoiceProvider {
  prompt = '';
  welcome = '';
  wallet = 100;
  dialled: { id: string; to: string; from: string; variables: Record<string, string> }[] = [];
  results = new Map<string, Partial<Execution>>();
  fail: VoiceError | null = null;
  stopped: string[] = [];
  canStop = false;
  reads = 0;
  async account() {
    return { name: 'Test', wallet: this.wallet, free: 10 };
  }
  async agent(key: string, id: string) {
    if (key !== KEY) throw new VoiceError('Bolna did not accept the API key.', 'auth');
    return { id, name: 'Front desk', prompt: this.prompt, welcome: this.welcome, languageWelcomes: [], maxSeconds: 120 };
  }
  async setUp(_k: string, _id: string, i: { welcome: string; prompt: string }) {
    this.prompt = i.prompt;
    this.welcome = i.welcome;
  }
  async call(_k: string, i: { to: string; from: string; variables: Record<string, string> }) {
    const id = `exec-${String(this.dialled.length + 1).padStart(6, '0')}-${Math.random().toString(36).slice(2, 8)}`;
    this.dialled.push({ id, to: i.to, from: i.from, variables: i.variables });
    if (this.fail) throw this.fail;
    return id;
  }
  async execution(_k: string, id: string): Promise<Execution> {
    this.reads += 1;
    const d = this.dialled.find((c) => c.id === id);
    return { id, agentId: AGENT, status: 'completed', phone: d?.to ?? null, seconds: 40, cents: 5, transcript: 'assistant: Hello\nuser: Yes, tell me more', summary: 'Wants details.', recording: true, voicemail: false, error: null, ref: d?.variables.zc_ref ?? null, ...this.results.get(id) };
  }
  async stop(_k: string, id: string) {
    this.stopped.push(id);
    return this.canStop;
  }
  async recording() {
    return new Response('audio', { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }
}

let voice: FakeVoice;
beforeEach(() => setVoiceProvider((voice = new FakeVoice())));
afterEach(() => setVoiceProvider(undefined));

async function make(panel = 'education', planCode: string | null = 'edu_pro') {
  const owner = await signup();
  const id = (await api().post('/api/workspaces').set(auth(owner)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
  if (planCode) await Subscription.updateOne({ workspaceId: id }, { $set: { planCode, status: 'active', currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000) } });
  return { owner, id, base: `/api/workspaces/${id}/ai-calls` };
}
type Ctx = Awaited<ReturnType<typeof make>>;
const call = (c: Ctx, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => api()[method](`${c.base}${path}`).set(auth(c.owner)).send(body);

/** Connected, script in place, checklist confirmed, allowed at any time of the day, turned on. */
async function ready(over: Record<string, unknown> = {}, panel = 'education') {
  const c = await make(panel, panel === 'clinic' ? 'clinic_pro' : 'edu_pro');
  await call(c, 'put', '/account', { apiKey: KEY, agentId: AGENT }).expect(200);
  await call(c, 'post', '/account/script', { replace: true }).expect(200);
  for (const { key } of CHECKLIST) await call(c, 'put', '/checklist', { key, done: true }).expect(200);
  await call(c, 'put', '/rules', { monthlyCap: 100_000 }).expect(200);
  await call(c, 'post', '/on').expect(200);
  await AiCallAccount.updateOne({ workspaceId: c.id }, { $set: { hours: { start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6] }, ...over } });
  return c;
}
let n = 0;
async function person(c: Ctx, consent: boolean | null = true, extra: object = {}) {
  const contact = await Contact.create({ workspaceId: c.id, phoneE164: `+9198${String(76_000_000 + ++n)}`, name: 'Asha', source: 'manual', ...extra });
  if (consent !== null) await AiCallConsent.create({ workspaceId: c.id, contactId: contact._id, given: consent, how: 'Asked by phone', at: new Date() });
  return contact;
}
const plan = async (c: Ctx, contact: { _id: Types.ObjectId; phoneE164: string }, key = `t${++n}`, extra: object = {}) =>
  (await queueCall(new Types.ObjectId(c.id), { contact: contact as never, kind: 'new_lead', triggerKey: key, expiresAt: new Date(Date.now() + 86_400_000), ...extra })).call;
const run = async (c: Ctx, now = new Date()) => placeDue((await Workspace.findById(c.id))!, now);
const row = async (id: unknown) => (await AiCall.findById(id as string).setOptions({ skipTenantScope: true }))!;
const hook = async (c: Ctx, id: string) => api().post(`/api/webhooks/ai-calls/${(await AiCallAccount.findOne({ workspaceId: c.id }))!.webhookToken}`).send({ id, status: 'completed', total_cost: 99999 });

describe('setup', () => {
  it('is off and in the Pro panel plans only', async () => {
    const pro = await make();
    expect((await call(pro, 'get', '/settings').expect(200)).body).toMatchObject({ included: true, enabled: false, problem: 'Connect your Bolna account first.' });
    await call(pro, 'post', '/on').expect(409);
    const growth = await make('education', 'edu_growth');
    expect((await call(growth, 'get', '/settings').expect(200)).body.included).toBe(false);
    await call(growth, 'put', '/account', { apiKey: KEY, agentId: AGENT }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
    // Old plans lose nothing and get nothing.
    await Plan.updateMany({}, { $unset: { 'features.aiCalls': 1 } }, { strict: false });
    for (const p of await Plan.find({})) expect(p.features!.aiCalls).toBe(['edu_pro', 'clinic_pro'].includes(p.code));
    await Plan.deleteMany({});
    await make();
    for (const p of await Plan.find({}).lean()) expect(p.features!.aiCalls).toBe(['edu_pro', 'clinic_pro'].includes(p.code));
  });

  it('never returns the key, refuses a wrong one, and needs every step before the first call', async () => {
    const c = await make();
    await call(c, 'put', '/account', { apiKey: 'wrong-key-000', agentId: AGENT }).expect(400);
    const saved = await call(c, 'put', '/account', { apiKey: KEY, agentId: AGENT }).expect(200);
    expect(JSON.stringify(saved.body)).not.toContain(KEY);
    expect((await AiCallAccount.findOne({ workspaceId: c.id }).select('+apiKeyEnc'))!.apiKeyEnc).not.toContain(KEY);
    expect((await call(c, 'post', '/on').expect(409)).body.error.message).toMatch(/script/);
    await call(c, 'post', '/account/script', {}).expect(400);
    await call(c, 'post', '/account/script', { replace: true }).expect(200);
    expect((await call(c, 'post', '/on').expect(409)).body.error.message).toMatch(/checklist/);
    for (const { key } of CHECKLIST) await call(c, 'put', '/checklist', { key, done: true }).expect(200);
    expect((await call(c, 'post', '/on').expect(409)).body.error.message).toMatch(/spend/);
    await call(c, 'put', '/rules', { hours: { start: '07:00', end: '22:00', days: [1] } }).expect(400);
    await call(c, 'put', '/rules', { monthlyCap: 100_000 }).expect(200);
    await call(c, 'post', '/on').expect(200);
    // Taking a confirmation back turns calling off.
    expect((await call(c, 'put', '/checklist', { key: 'declared', done: false }).expect(200)).body.enabled).toBe(false);
  });

  it('says that it is an AI assistant and that the call is recorded, in every language', () => {
    for (const l of ['hinglish', 'english', 'hindi'] as const) {
      expect(opening(l, true, 'Asha', 'Zenith')).toMatch(/AI/);
      expect(opening(l, true, 'Asha', 'Zenith')).toMatch(/record|रिकॉर्ड/);
      expect(opening(l, false, 'Asha', 'Zenith')).not.toMatch(/record|रिकॉर्ड/);
    }
    expect(AGENT_PROMPT).toMatch(/Never give a diagnosis/);
    expect(AGENT_PROMPT).toMatch(/discount/);
    expect(WELCOME).toBe('{zc_opening}');
  });

  it('lets only owners, admins and managers spend money on calls', async () => {
    const c = await ready();
    const agent = await signup();
    await addMember(c.owner, c.id, agent, 'agent');
    const p = await person(c);
    await api().post(`${c.base}/calls`).set(auth(agent)).send({ contactId: p.id, kind: 'new_lead', requestId: 'req-00000001' }).expect(403);
    await api().put(`${c.base}/rules`).set(auth(agent)).send({ dailyLimit: 2 }).expect(403);
  });
});

describe('checks right before a call', () => {
  it('calls a person who agreed, with the right words and number', async () => {
    const c = await ready({ promoNumber: '+911401234567' });
    const p = await person(c);
    const r = await call(c, 'post', '/calls', { contactId: p.id, kind: 'new_lead', requestId: 'req-00000001' }).expect(201);
    expect(r.body.call.status).toBe('calling');
    expect(voice.dialled).toHaveLength(1);
    expect(voice.dialled[0]).toMatchObject({ to: p.phoneE164, from: '+911401234567' });
    expect(voice.dialled[0]!.variables.zc_opening).toMatch(/AI assistant.*record/);
    // The same click again.
    await call(c, 'post', '/calls', { contactId: p.id, kind: 'new_lead', requestId: 'req-00000001' }).expect(200);
    expect(voice.dialled).toHaveLength(1);
  });

  it('skips people who may not be called, also when that changed after planning', async () => {
    const c = await ready();
    const cases: [string, RegExp, (p: Awaited<ReturnType<typeof person>>) => Promise<unknown>][] = [
      ['no consent', /not agreed/, (p) => AiCallConsent.deleteOne({ workspaceId: c.id, contactId: p._id })],
      ['refused', /Said no/, (p) => AiCallConsent.updateOne({ workspaceId: c.id, contactId: p._id }, { given: false })],
      ['blocked', /Blocked/, (p) => Contact.updateOne({ _id: p._id, workspaceId: c.id }, { blocked: true })],
      ['opted out', /Opted out/, (p) => Contact.updateOne({ _id: p._id, workspaceId: c.id }, { 'consent.status': 'opted_out' })],
      ['do not call', /Do not call/, (p) => Contact.updateOne({ _id: p._id, workspaceId: c.id }, { rm: { dnd: true } })],
      ['new number', /number changed/, (p) => Contact.updateOne({ _id: p._id, workspaceId: c.id }, { phoneE164: '+919000000001' })],
    ];
    for (const [, reason, change] of cases) {
      const p = await person(c);
      const planned = await plan(c, p);
      await change(p);
      await run(c);
      expect(await row(planned._id)).toMatchObject({ status: 'skipped', reason: expect.stringMatching(reason) });
    }
    expect(voice.dialled).toHaveLength(0);
    const p = await person(c, null);
    expect((await call(c, 'post', '/calls', { contactId: p.id, kind: 'new_lead', requestId: 'req-00000002' }).expect(409)).body.error.code).toBe('NOT_ALLOWED');
  });

  it('waits for the calling hours of the workspace', async () => {
    const c = await ready({ hours: { start: '10:00', end: '19:00', days: [1, 2, 3, 4, 5, 6] } });
    const planned = await plan(c, await person(c), 'night', { nextAt: new Date('2027-01-04T00:00:00Z'), expiresAt: new Date('2027-01-08T00:00:00Z') });
    // Monday 4 Jan 2027, 20:00 in India: tomorrow at 10.
    await Subscription.updateOne({ workspaceId: c.id }, { currentPeriodEnd: new Date('2027-06-01') });
    await run(c, new Date('2027-01-04T14:30:00Z'));
    expect(await row(planned._id)).toMatchObject({ status: 'queued', reason: 'Waiting for your calling hours', nextAt: new Date('2027-01-05T04:30:00Z') });
    expect(voice.dialled).toHaveLength(0);
    await run(c, new Date('2027-01-05T04:31:00Z'));
    expect(voice.dialled).toHaveLength(1);
  });

  it('keeps the daily limit and the spending cap when calls start together', async () => {
    const c = await ready();
    const id = new Types.ObjectId(c.id);
    const took = await Promise.all(Array.from({ length: 20 }, () => takeDay(id, 'day:x', 5)));
    expect(took.filter(Boolean)).toHaveLength(5);
    const held = await Promise.all(Array.from({ length: 20 }, () => holdMoney(id, 'month:x', 300, 1000)));
    expect(held.filter(Boolean)).toHaveLength(3);
    expect((await AiCallCounter.findOne({ workspaceId: id, key: 'month:x' }))!.held).toBe(900);

    // Two calls of at most ₹16 each do not fit in ₹20, however many servers run.
    await AiCallAccount.updateOne({ workspaceId: c.id }, { monthlyCap: 2000 });
    for (let i = 0; i < 4; i++) await plan(c, await person(c));
    await Promise.all([run(c), run(c), run(c)]);
    expect(voice.dialled).toHaveLength(1);
    expect(await AiCall.countDocuments({ workspaceId: c.id, status: 'queued', reason: /spending cap/ })).toBeGreaterThan(0);
  });

  it('stops at the daily limit', async () => {
    const c = await ready({ dailyLimit: 1 });
    await plan(c, await person(c));
    const second = await plan(c, await person(c));
    await run(c);
    expect(voice.dialled).toHaveLength(1);
    expect((await row(second._id)).reason).toMatch(/1 calls a day/);
  });

  it('checks the plan again', async () => {
    const c = await ready();
    const planned = await plan(c, await person(c));
    await Subscription.updateOne({ workspaceId: c.id }, { planCode: 'edu_growth' });
    await run(c);
    expect(await row(planned._id)).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/not in the/) });
    expect(voice.dialled).toHaveLength(0);
  });

  it('pauses when someone removed the disclosure at Bolna, or the wallet is empty', async () => {
    const c = await ready();
    await plan(c, await person(c));
    voice.welcome = 'Hi, this is Rahul';
    await run(c);
    expect(await AiCallAccount.findOne({ workspaceId: c.id }).lean()).toMatchObject({ enabled: false, scriptAt: null, pausedReason: expect.stringMatching(/first words/) });
    const d = await ready();
    await plan(d, await person(d));
    voice.wallet = 0;
    await run(d);
    expect((await AiCallAccount.findOne({ workspaceId: d.id }).lean())!.pausedReason).toMatch(/wallet is empty/);
    expect(voice.dialled).toHaveLength(0);
  });

  it('does not call about a paid bill or a moved visit', async () => {
    const c = await ready();
    const p = await person(c);
    const bill = await new FeeInvoice({ workspaceId: c.id, number: 1, subjectType: 'student', subjectId: new Types.ObjectId(), subjectName: 'Asha', contactId: p._id, title: 'Fees', subtotal: 5000_00, total: 5000_00, paid: 5000_00, status: 'paid', dueDate: '2026-12-31', currency: 'INR', key: 'k1' }).save();
    const fee = await plan(c, p, 'fee', { kind: 'fee_due', refId: bill._id });
    const visit = await new Appointment({ workspaceId: c.id, contactId: p._id, service: 'Demo class', startAt: new Date(Date.now() + 5 * 3_600_000), durationMinutes: 30, status: 'scheduled' }).save();
    const moved = await plan(c, p, 'visit', { kind: 'appointment', refId: visit._id, refAt: new Date(Date.now() + 3_600_000) });
    await run(c);
    expect((await row(fee._id)).reason).toMatch(/already paid/);
    expect((await row(moved._id)).reason).toMatch(/was moved/);
    expect(voice.dialled).toHaveLength(0);
  });

  it('leaves a bill alone that is paused, promised for later or collected by AutoPay, and a lead the team spoke to', async () => {
    const c = await ready();
    const workspaceId = new Types.ObjectId(c.id);
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const bill = async (number: number, extra: object = {}) => {
      const p = await person(c);
      const subjectId = new Types.ObjectId();
      const b = await new FeeInvoice({ workspaceId, number, subjectType: 'student', subjectId, subjectName: 'Asha', contactId: p._id, title: 'Fees', subtotal: 5000_00, total: 5000_00, dueDate: '2026-01-31', currency: 'INR', key: `h${number}`, ...extra }).save();
      return { p, b, planned: await plan(c, p, `hold${number}`, { kind: 'fee_due', refId: b._id }) };
    };
    const paused = await bill(1, { hold: { paused: true } });
    const promised = await bill(2, { hold: { promise: soon } });
    const auto = await bill(3);
    const free = await bill(4);
    await collectionSettings(workspaceId).then((s) => s.set('autopay.enabled', true).save());
    await Mandate.create({ workspaceId, subjectId: auto.b.subjectId, subjectName: 'Asha', contactId: auto.p._id, firstInvoiceId: auto.b._id, coversFrom: '2026-01-01', phone: auto.p.phoneE164, email: 'a@example.com', maxAmount: 10_000_00, expireAt: new Date(Date.now() + 90 * 86_400_000), status: 'approved' });
    const lead = await person(c);
    const spoken = await plan(c, lead, 'spoken');
    await RmCall.create({ workspaceId, rmCallId: 'human-1', contactId: lead._id, callAt: new Date(Date.now() + 1000), connected: true });
    await run(c);
    expect((await row(paused.planned._id)).reason).toMatch(/paused/);
    expect((await row(promised.planned._id)).reason).toMatch(/promised to pay/);
    expect((await row(auto.planned._id)).reason).toMatch(/AutoPay/);
    expect((await row(spoken._id)).reason).toMatch(/already spoke/);
    expect(voice.dialled.map((d) => d.to)).toEqual([free.p.phoneE164]);
  });
});

describe('once only', () => {
  it('makes one call for one reason, also at the same moment', async () => {
    const c = await ready();
    const p = await person(c);
    await Promise.all(Array.from({ length: 5 }, () => plan(c, p, 'lead:1')));
    await Promise.all([run(c), run(c), run(c)]);
    expect(voice.dialled).toHaveLength(1);
    expect(await AiCall.countDocuments({ workspaceId: c.id })).toBe(1);
    // Another reason, the same phone, while the first call is on.
    await plan(c, p, 'lead:2');
    await run(c);
    expect(voice.dialled).toHaveLength(1);
  });

  it('stores a result once, from Bolna and not from the webhook', async () => {
    const c = await ready();
    const p = await person(c);
    const planned = await plan(c, p);
    await run(c);
    const id = voice.dialled[0]!.id;
    voice.results.set(id, { transcript: 'assistant: Hello\nuser: Can I talk to a person?' });
    await Promise.all([hook(c, id), hook(c, id), hook(c, id)]);
    const done = await AiCall.findById(planned._id).setOptions({ skipTenantScope: true }).select('+transcript +summary');
    // 5 US cents at ₹92.
    expect(done).toMatchObject({ status: 'done', outcome: 'wants_person', seconds: 40, cost: 460, summary: 'Wants details.', hasRecording: true });
    expect(await RmCall.countDocuments({ workspaceId: c.id, contactId: p._id, channel: 'bolna' })).toBe(1);
    expect(await Task.countDocuments({ workspaceId: c.id, contactId: p._id, title: /Asked for a person/ })).toBe(1);
    expect(await AiCallCounter.findOne({ workspaceId: c.id, key: /^month/ })).toMatchObject({ spent: 460, held: 0 });
    await api().post('/api/webhooks/ai-calls/not-a-token').send({ id }).expect(404);
  });

  it('ignores a result for another phone number', async () => {
    const c = await ready();
    const planned = await plan(c, await person(c));
    await run(c);
    voice.results.set(voice.dialled[0]!.id, { phone: '+919999999999' });
    await hook(c, voice.dialled[0]!.id);
    expect((await row(planned._id)).status).toBe('calling');
  });

  it('never dials again when Bolna did not answer, and finds the call by its reference', async () => {
    const c = await ready();
    const planned = await plan(c, await person(c));
    voice.fail = new VoiceError('no answer', 'unknown');
    await run(c);
    voice.fail = null;
    await run(c, new Date(Date.now() + 3_600_000));
    expect(voice.dialled).toHaveLength(1);
    expect((await row(planned._id)).status).toBe('placing');
    await hook(c, voice.dialled[0]!.id);
    expect((await row(planned._id)).status).toBe('done');
  });

  it('tries at most three times in all, then makes a task', async () => {
    const c = await ready({ retries: 2 });
    const planned = await plan(c, await person(c), 'r', { expiresAt: new Date(Date.now() + 5 * 86_400_000) });
    let now = new Date();
    for (let i = 0; i < 5; i++) {
      await run(c, now);
      const d = voice.dialled.at(-1)!;
      voice.results.set(d.id, { status: 'no-answer', seconds: 0, cents: 0, transcript: '' });
      await hook(c, d.id);
      now = new Date(now.getTime() + 2 * 3_600_000);
    }
    expect(voice.dialled).toHaveLength(3);
    expect(await row(planned._id)).toMatchObject({ status: 'done', outcome: 'no_answer' });
    expect(await Task.countDocuments({ workspaceId: c.id })).toBe(1);
  });

  it('calls a new lead once and leaves imports alone', async () => {
    const c = await ready({ 'triggers.newLead': { enabled: true, delayMinutes: 0, formConsent: true } });
    await person(c, null, { source: 'fb_lead' });
    await person(c, null, { source: 'import' });
    await expect.poll(() => AiCall.countDocuments({ workspaceId: c.id }), { timeout: 4000 }).toBe(1);
    await aiCallsTick();
    await aiCallsTick();
    expect(voice.dialled).toHaveLength(1);
  });
});

it('plans a call for a due bill and a coming visit once, from the day it was switched on', async () => {
  const c = await ready();
  const p = await person(c);
  const day = (offset: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offset * 86_400_000));
  const bill = (number: number, dueDate: string) => new FeeInvoice({ workspaceId: c.id, number, subjectType: 'student', subjectId: new Types.ObjectId(), subjectName: 'Asha', contactId: p._id, title: 'Term 1', subtotal: 5000_00, total: 5000_00, dueDate, currency: 'INR', key: `k${number}` }).save();
  await bill(1, day(0));
  await bill(2, day(-1));
  await new Appointment({ workspaceId: c.id, contactId: p._id, service: 'Demo class', startAt: new Date(Date.now() + 5 * 3_600_000), durationMinutes: 30, status: 'scheduled', createdAt: new Date(Date.now() - 86_400_000) }).save({ timestamps: false });
  await aiCallsTick();
  expect(await AiCall.countDocuments({ workspaceId: c.id })).toBe(0);
  await call(c, 'put', '/rules', { triggers: { newLead: { enabled: false, delayMinutes: 2, formConsent: false }, appointment: { enabled: true, hoursBefore: 24 }, feeDue: { enabled: true, daysAfter: 0 } } }).expect(200);
  await aiCallsTick();
  await aiCallsTick();
  const rows = await AiCall.find({ workspaceId: c.id }).lean();
  expect(rows.map((r) => r.kind).sort()).toEqual(['appointment', 'fee_due']);
  // One phone, one call at a time.
  expect(voice.dialled).toHaveLength(1);
});

describe('what a call leads to', () => {
  it('never calls again someone who asked for that', async () => {
    const c = await ready();
    const p = await person(c);
    await plan(c, p, 'a');
    const later = await plan(c, p, 'b', { nextAt: new Date(Date.now() + 3_600_000) });
    await run(c);
    voice.results.set(voice.dialled[0]!.id, { transcript: "user: please don't call me again" });
    await hook(c, voice.dialled[0]!.id);
    expect((await AiCallConsent.findOne({ workspaceId: c.id, contactId: p._id }))!.given).toBe(false);
    expect((await row(later._id)).status).toBe('skipped');
  });

  it('shows transcripts and recordings to owners and admins only', async () => {
    const c = await ready();
    const planned = await plan(c, await person(c));
    await run(c);
    await hook(c, voice.dialled[0]!.id);
    const mine = (await call(c, 'get', `/calls/${planned.id}`).expect(200)).body.call;
    expect(mine.transcript).toMatch(/tell me more/);
    await api().get(mine.recording).expect(200).expect('Content-Type', /audio/);
    await api().get(mine.recording.replace(/sig=(.)/, (_m: string, ch: string) => `sig=${ch === 'A' ? 'B' : 'A'}`)).expect(404);
    const manager = await signup();
    await addMember(c.owner, c.id, manager, 'manager');
    expect((await api().get(`${c.base}/calls/${planned.id}`).set(auth(manager)).expect(200)).body.call).not.toHaveProperty('transcript');
  });

  it('lets the agent book one visit during its own call, with the key only', async () => {
    const c = await ready({}, 'clinic');
    const made = await call(c, 'post', '/tools', { booking: true }).expect(201);
    const token = made.body.functions[0].value.api_token as string;
    expect(JSON.stringify((await call(c, 'get', '/settings')).body)).not.toContain(token.slice(7));
    const planned = await plan(c, await person(c));
    const tool = (name: string, body: object, t = token) => api().post(`/api/webhooks/ai-call-tools/${name}`).set('Authorization', t).send(body);
    expect((await tool('get_slots', { zc_ref: planned.ref }).expect(200)).body.error).toBeTruthy();
    await run(c);
    await tool('get_slots', { zc_ref: planned.ref }, 'Bearer zct_wrongwrongwrongwrongwrong').expect(401);
    const slots = (await tool('get_slots', { zc_ref: planned.ref, day: '' }).expect(200)).body.slots;
    expect(slots.length).toBeGreaterThan(1);
    await Promise.all([tool('book_slot', { zc_ref: planned.ref, start_at: slots[0].start_at }), tool('book_slot', { zc_ref: planned.ref, start_at: slots[1].start_at })]);
    expect(await Appointment.countDocuments({ workspaceId: c.id })).toBe(1);
    await hook(c, voice.dialled[0]!.id);
    expect((await row(planned._id)).outcome).toBe('booked');
  });
});

describe('lists and the stop button', () => {
  it('previews the count and the cost, starts once, and stops', async () => {
    const c = await ready();
    const ok = await Promise.all([person(c), person(c), person(c)]);
    const no = await person(c, null);
    const made = (await call(c, 'post', '/runs', { kind: 're_engage', contactIds: [...ok, no].map((p) => p.id) }).expect(201)).body;
    const a = (await AiCallAccount.findOne({ workspaceId: c.id }))!;
    expect(made.preview).toMatchObject({ total: 4, callable: 3, problem: null, skipped: [{ reason: 'Has not agreed to be called', count: 1 }], estimate: { likely: 3 * costOf(a, 120), most: 3 * 2 * costOf(a, 120) } });
    expect(voice.dialled).toHaveLength(0);
    const starts = await Promise.all([call(c, 'post', `/runs/${made.id}/start`), call(c, 'post', `/runs/${made.id}/start`)]);
    expect(starts.map((s) => s.status).sort()).toEqual([200, 409]);
    expect(voice.dialled).toHaveLength(3);
    expect(await AiCall.countDocuments({ workspaceId: c.id, status: 'skipped' })).toBe(1);
  });

  it('does not start a list over ten people in India from an ordinary number', async () => {
    const c = await ready();
    const people = await Promise.all(Array.from({ length: 11 }, () => person(c)));
    const made = (await call(c, 'post', '/runs', { kind: 're_engage', contactIds: people.map((p) => p.id) }).expect(201)).body;
    expect(made.preview.problem).toMatch(/140/);
    await call(c, 'post', `/runs/${made.id}/start`).expect(409);
  });

  it('stops everything that has not rung', async () => {
    const c = await ready({ dailyLimit: 1 });
    await plan(c, await person(c));
    const waiting = await plan(c, await person(c));
    await run(c);
    voice.canStop = true;
    const r = await call(c, 'post', '/off').expect(200);
    expect(r.body).toMatchObject({ stopped: 2, talking: 0, settings: { enabled: false } });
    expect((await row(waiting._id)).status).toBe('stopped');
    expect((await AiCallCounter.findOne({ workspaceId: c.id, key: /^month/ }))!.held).toBe(0);
    await run(c);
    expect(voice.dialled).toHaveLength(1);
  });
});

describe('workspaces stay apart', () => {
  it('shows, calls and changes nothing of another business', async () => {
    const a = await ready();
    const b = await ready();
    const p = await person(a);
    const planned = await plan(a, p);
    await run(a);
    await call(b, 'get', `/calls/${planned.id}`).expect(404);
    await call(b, 'post', `/calls/${planned.id}/stop`).expect(404);
    await call(b, 'post', '/calls', { contactId: p.id, kind: 'new_lead', requestId: 'req-00000003' }).expect(404);
    await call(b, 'post', '/runs', { kind: 're_engage', contactIds: [p.id] }).expect(409);
    await call(b, 'post', '/consent', { contactId: p.id, given: true, how: 'x' }).expect(404);
    await api().get(`${a.base}/calls`).set(auth(b.owner)).expect((r) => expect([403, 404]).toContain(r.status));
    // B's webhook address says nothing about A's call.
    await hook(b, voice.dialled[0]!.id);
    expect((await row(planned._id)).status).toBe('calling');
  });
});

it('reads an execution the way Bolna documents it', () => {
  expect(readExecution({ id: 'e1', agent_id: 'a', status: 'completed', conversation_duration: 31.4, total_cost: 4.2, user_number: '+911', transcript: 't', telephony_data: { recording_url: 'x' }, context_details: { recipient_data: { zc_ref: 'r' } } })).toMatchObject({ seconds: 31, cents: 4.2, recording: true, ref: 'r', voicemail: false });
  expect(FINAL).not.toContain('call-disconnected');
});
