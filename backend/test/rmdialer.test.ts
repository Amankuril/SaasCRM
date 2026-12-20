import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { RmCall, RmEmployee, RmEvent, RmIntegration, RmPush, RmRecording, RmRemark, RmRuleRun, RmStatusChange } from '../src/modules/rmdialer/rm.model.js';
import { normalizeCall, normalizeLead, records, rmDate } from '../src/modules/rmdialer/rm.normalize.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const scoped = { skipTenantScope: true };

// Sample rows exactly as the RMDialer Outbound API page shows them.
const LEAD = { id: 436013, name: 'Ravi Kumar', phone_number: '+919812345678', email: 'ravi@example.com', company: 'Kumar Traders', city: 'Surat', status: 'Follow-Up', source: 'Website', interest: 'Auto dialer', budget: '25000', deal_value: 25000, products: [{ id: 12, name: 'Pro Plan' }], assigned_to: { id: 4068, name: 'Aarti' }, dialer_outcome: 'picked', called: true, remark_count: 2, latest_remark: 'Interested, wants a demo on Friday', next_followup_at: '2026-09-12T10:30:00+05:30', custom_fields: { looking_for: 'Sim based dialer' }, created_at: '2026-09-01T09:15:00+05:30', updated_at: '2026-09-11T11:47:00+05:30' };
const CALL = { id: 918273, phone_number: '+919812345678', raw_number: '098123 45678', contact_name: 'Ravi Kumar', call_type: 'outgoing', call_at: '2026-09-11T11:42:05+05:30', duration_seconds: 184, connected: true, spam: false, video: false, lost_lead: false, missed_lead: false, sim_slot: '0', location: 'Gujarat', called_by: { id: 4068, name: 'Aarti' }, lead: { id: 436013, name: 'Ravi Kumar', status: 'Follow-Up' }, synced_at: '2026-09-11T11:45:10+05:30' };
const FOLLOWUP = { id: 11900, lead: { id: 436013, name: 'Ravi Kumar', phone_number: '+919812345678' }, phone_number: '+919812345678', note: 'Share the price list', scheduled_at: '2026-09-12T10:30:00+05:30', done: false, completed_at: null, created_by: { id: 4068, name: 'Aarti' } };
const REMARK = { id: 34306, lead: { id: 436013, name: 'Ravi Kumar', phone_number: '+919812345678' }, phone_number: '+919812345678', remark: 'Interested, wants a demo on Friday', written_by: { id: 4068, name: 'Aarti' }, created_at: '2026-09-11T11:47:00+05:30' };
const RECORDING = { id: 553, lead: { id: 436013, name: 'Ravi Kumar', phone_number: '+919812345678' }, phone_number: '+919812345678', recording_url: 'https://cdn.example.com/call_recordings/4068/436013/3f1c9a.mp3', file_name: '1757571725000_919812345678.mp3', mime_type: 'audio/mpeg', duration_seconds: 184, size_bytes: 227389, recorded_at: '2026-09-11T11:42:05+05:30', recorded_by: { id: 4068, name: 'Aarti' }, call_id: '918273', uploaded_at: '2026-09-11T11:45:10+05:30' };

const page = (data: unknown[]) => ({ success: true, data, meta: { page: 1, per_page: 100, total: data.length, last_page: 1, has_more: false, timezone: 'Asia/Kolkata', next_page_url: null } });

let fake: FakeProvider;
let pushes: Record<string, unknown>[];
let rings: Record<string, unknown>[];
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
  pushes = [];
  rings = [];
  (env as { ALLOW_PRIVATE_OUTBOUND_URLS: boolean }).ALLOW_PRIVATE_OUTBOUND_URLS = true;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.host === 'app.rmdialer.com' && url.pathname.startsWith('/api/datalake/outbound/')) {
      if (init?.headers && (init.headers as Record<string, string>).Authorization !== 'Bearer good-token') return new Response(JSON.stringify({ success: false, message: 'Invalid token' }), { status: 401 });
      const resource = url.pathname.split('/').pop();
      const data = { leads: [LEAD], 'call-logs': [CALL], followups: [FOLLOWUP], remarks: [REMARK], recordings: [RECORDING], branches: [{ id: 7, branch_name: 'mishra dental', status: 'active', employee_count: 2 }], employees: [{ id: 4068, name: 'Aarti', mobile: '9000000001', country_code: '+91', is_active: true, branches: [{ id: 7, name: 'mishra dental' }] }, { id: 4069, name: 'Paused', mobile: '9000000002', country_code: '+91', is_active: false, branches: [] }] }[resource ?? ''] ?? [];
      return new Response(JSON.stringify(page(data)), { status: 200 });
    }
    if (url.host === 'app.rmdialer.com' && url.pathname === '/api/click-to-call') {
      rings.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ success: true, message: 'Ringing your phone.', data: { devices: 1 } }), { status: 200 });
    }
    if (url.host === 'hooks.rmdialer.test') {
      pushes.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ success: true, result: 'NEW' }), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  vi.restoreAllMocks();
  (env as { ALLOW_PRIVATE_OUTBOUND_URLS: boolean }).ALLOW_PRIVATE_OUTBOUND_URLS = false;
});

let phoneId = 830000000;
async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = auth(owner);
  await api().put(`/api/workspaces/${ws.id}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: String(phoneId++), accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  const base = `/api/workspaces/${ws.id}/rmdialer`;
  return { owner, ws, as, base };
}

async function hook(wsId: string, event: string, body: unknown, secret?: string) {
  const i = await RmIntegration.findOne({ workspaceId: wsId });
  return api().post(`/api/webhooks/rmdialer/${wsId}/${event}?s=${secret ?? i!.webhookSecret}`).set('Content-Type', 'application/json').send(JSON.stringify(body));
}

async function hookOk(wsId: string, event: string, body: unknown) {
  const res = await hook(wsId, event, body);
  expect(res.status).toBe(200);
  return res;
}

describe('rmdialer normalize', () => {
  it('reads RMDialer times as India time and the Outbound API shapes', () => {
    expect(rmDate('2026-09-11 11:42:05')!.toISOString()).toBe('2026-09-11T06:12:05.000Z');
    expect(rmDate('2026-09-11T11:42:05+05:30')!.toISOString()).toBe('2026-09-11T06:12:05.000Z');
    const call = normalizeCall(CALL)!;
    expect(call).toMatchObject({ rmCallId: '918273', phoneE164: '+919812345678', callType: 'outgoing', durationSeconds: 184, connected: true, employee: { id: '4068', name: 'Aarti' }, lead: { id: '436013', status: 'Follow-Up' } });
    const lead = normalizeLead(LEAD);
    expect(lead).toMatchObject({ rmLeadId: '436013', status: 'Follow-Up', products: ['Pro Plan'], dealValue: 25000, assignedTo: { id: '4068', name: 'Aarti' } });
    // Webhook bodies: arrays, {data: [...]}, {calls: [...]}, a single object.
    expect(records([CALL, CALL])).toHaveLength(2);
    expect(records({ data: [CALL] })).toHaveLength(1);
    expect(records({ event: 'calls', calls: [CALL, CALL] }, ['calls'])).toHaveLength(2);
    expect(records({ lead: LEAD }, ['lead'])[0]).toMatchObject({ id: 436013 });
    // A call without an id gets a stable one.
    const a = normalizeCall({ number: '98123 45678', type: 'missed', call_time: '2026-09-11 10:00:00' })!;
    const b = normalizeCall({ number: '98123 45678', type: 'missed', call_time: '2026-09-11 10:00:00' })!;
    expect(a.rmCallId).toBe(b.rmCallId);
    expect(a.phoneE164).toBe('+919812345678');
  });
});

describe('rmdialer module', () => {
  it('saves the token, imports everything, and reports a wrong token clearly', async () => {
    const ctx = await setup();
    const bad = await api().put(`${ctx.base}/settings`).set(ctx.as).send({ apiToken: 'wrong' }).expect(422);
    expect(bad.body.error.message).toMatch(/rejected the token/);

    const saved = await api().put(`${ctx.base}/settings`).set(ctx.as).send({ apiToken: 'good-token' }).expect(200);
    expect(saved.body.integration).toMatchObject({ hasApiToken: true, status: 'connected' });
    expect(saved.body.integration.webhookUrls).toHaveLength(11);
    expect(JSON.stringify(saved.body)).not.toContain('good-token');

    // The first token starts the full import (inline queue in tests).
    const lead = await Contact.findOne({ workspaceId: ctx.ws.id, phoneE164: '+919812345678' });
    expect(lead!.rm).toMatchObject({ leadId: '436013', status: 'Follow-Up', source: 'Website', callCount: 1, talkSeconds: 184, remarkCount: 2 });
    expect(lead!.name).toBe('Ravi Kumar');
    const call = await RmCall.findOne({ workspaceId: ctx.ws.id, rmCallId: '918273' });
    expect(call!.recordingUrl).toBe(RECORDING.recording_url);
    expect(await RmRecording.countDocuments({ workspaceId: ctx.ws.id })).toBe(1);
    expect(await FollowUp.countDocuments({ workspaceId: ctx.ws.id, rmFollowupId: '11900' })).toBe(1);
    // Old calls never trigger automations.
    expect(call!.automatedAt).toBeNull();

    // A second (delta) sync changes nothing.
    await api().post(`${ctx.base}/sync`).set(ctx.as).send({ mode: 'delta' }).expect(202);
    expect(await RmCall.countDocuments({ workspaceId: ctx.ws.id })).toBe(1);
    expect(await RmRemark.countDocuments({ workspaceId: ctx.ws.id })).toBe(1);

    const detail = (await api().get(`${ctx.base}/leads/${lead!.id}`).set(ctx.as).expect(200)).body;
    expect(detail.timeline.map((t: { kind: string }) => t.kind)).toEqual(expect.arrayContaining(['call', 'remark', 'followup']));
    const settings = (await api().get(`${ctx.base}/settings`).set(ctx.as).expect(200)).body;
    expect(settings.branches).toEqual([{ id: '7', name: 'mishra dental' }]);
    expect(settings.employees[0]).toMatchObject({ rmUserId: '4068', name: 'Aarti' });
    // Real Outbound API shapes: branch_name, is_active, branches[].
    const emps = await RmEmployee.find({ workspaceId: ctx.ws.id }).setOptions(scoped).lean();
    expect(emps.find((e) => e.rmUserId === '4068')).toMatchObject({ rmBranchId: '7', active: true });
    expect(emps.find((e) => e.rmUserId === '4069')).toMatchObject({ rmBranchId: null, active: false });
  });

  it('takes Post Data webhooks: secret check, missed call → lead + one WhatsApp, re-sends are harmless', async () => {
    const ctx = await setup();
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ lineLabels: { sim0: 'Clinic number', sim1: 'Ads number', adsSim: '1' } }).expect(200);
    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'missed_call_followup', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 'mc1', components: [{ type: 'BODY', text: 'Hi {{1}}, sorry we missed your call at {{2}}. Book here: {{3}}' }] });
    await api().post(`${ctx.base}/rules`).set(ctx.as).send({ name: 'Missed call on ads line', trigger: 'missed_call', conditions: { line: 'ads' }, actions: { templateId: template.id, params: ['{{name}}', '{{clinic}}', '{{booking_link}}'], followupMinutes: 10 } }).expect(201);

    expect((await hook(ctx.ws.id, 'calls-synced', [], 'nope')).status).toBe(401);

    const missed = { id: 'c-1', phone_number: '9876500001', call_type: 'missed', call_at: new Date().toISOString(), duration_seconds: 0, sim_slot: '1', called_by: { id: 4068, name: 'Aarti' } };
    const res = await hook(ctx.ws.id, 'calls-synced', { calls: [missed] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    const lead = await Contact.findOne({ workspaceId: ctx.ws.id, phoneE164: '+919876500001' });
    expect(lead!.rm).toMatchObject({ status: 'New', source: 'Missed call', subSource: 'Ads number', callCount: 1 });
    expect(await Message.countDocuments({ workspaceId: ctx.ws.id, contactId: lead!._id, direction: 'outbound' })).toBe(1);
    const sent = fake.sent.at(-1)!.message as { template?: { components?: { parameters: { text: string }[] }[] } };
    expect(JSON.stringify(sent)).toContain('Acme Clinic');
    expect(await FollowUp.countDocuments({ workspaceId: ctx.ws.id, contactId: lead!._id, source: 'automation' })).toBe(1);

    // Same call again (phone resends): nothing new.
    await hookOk(ctx.ws.id, 'calls-synced', { calls: [missed] });
    expect(await RmCall.countDocuments({ workspaceId: ctx.ws.id })).toBe(1);
    // Calls again 3 times in 10 minutes: cooldown, still one message.
    for (let n = 2; n <= 4; n++) await hookOk(ctx.ws.id, 'calls-synced', [{ ...missed, id: `c-${n}`, call_at: new Date(Date.now() + n * 1000).toISOString() }]);
    expect(await Message.countDocuments({ workspaceId: ctx.ws.id, contactId: lead!._id, direction: 'outbound' })).toBe(1);
    expect(await RmRuleRun.countDocuments({ workspaceId: ctx.ws.id, detail: /cooldown/ })).toBe(3);

    // Clinic line: the ads rule does not fire.
    await hookOk(ctx.ws.id, 'calls-synced', [{ ...missed, id: 'c-9', phone_number: '9876500002', sim_slot: '0' }]);
    const other = await Contact.findOne({ workspaceId: ctx.ws.id, phoneE164: '+919876500002' });
    expect(await Message.countDocuments({ workspaceId: ctx.ws.id, contactId: other!._id })).toBe(0);

    // Every delivery is stored raw.
    expect(await RmEvent.countDocuments({ workspaceId: ctx.ws.id, status: 'processed' })).toBe(6);
  });

  it('status changes go both ways without an echo loop, and older edits never win', async () => {
    const ctx = await setup();
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ customWebhookUrl: 'https://hooks.rmdialer.test/in/abc' }).expect(200);
    await hookOk(ctx.ws.id, 'lead-added', { lead: { ...LEAD, status: 'New' } });
    const lead = await Contact.findOne({ workspaceId: ctx.ws.id, 'rm.leadId': '436013' });
    expect(lead!.rm!.status).toBe('New');

    // RMDialer edit -> history from RMDialer.
    await hookOk(ctx.ws.id, 'lead-edited', { data: { ...LEAD, status: 'Interested', updated_at: '2026-09-12T10:00:00+05:30' } });
    expect((await Contact.findById(lead!._id).setOptions(scoped))!.rm!.status).toBe('Interested');
    // An older edit arriving late is ignored.
    await hookOk(ctx.ws.id, 'lead-edited', { data: { ...LEAD, status: 'Lost', updated_at: '2026-09-10T10:00:00+05:30' } });
    expect((await Contact.findById(lead!._id).setOptions(scoped))!.rm!.status).toBe('Interested');

    // Zeta edit -> pushed to the Custom Webhook.
    await api().patch(`${ctx.base}/leads/${lead!.id}`).set(ctx.as).send({ status: 'Clinic' }).expect(200);
    expect(pushes.at(-1)).toMatchObject({ phone: '919812345678', status: 'Clinic', name: 'Ravi Kumar' });
    expect(await RmPush.countDocuments({ workspaceId: ctx.ws.id, status: 'sent' })).toBe(1);
    // RMDialer echoes our change back: no second history row, no push.
    await hookOk(ctx.ws.id, 'lead-edited', { data: { ...LEAD, status: 'Clinic', updated_at: '2026-09-13T10:00:00+05:30' } });
    const history = await RmStatusChange.find({ workspaceId: ctx.ws.id, contactId: lead!._id }).sort({ at: 1 }).lean();
    expect(history.map((h) => [h.from, h.to, h.source])).toEqual([
      ['New', 'Interested', 'rmdialer'],
      ['Interested', 'Clinic', 'zeta'],
    ]);
    expect(pushes).toHaveLength(1);

    // A lead made in Zeta goes to RMDialer's calling list.
    await api().post(`${ctx.base}/leads`).set(ctx.as).send({ name: 'Meera', phone: '9876500077', source: 'Website' }).expect(201);
    expect(pushes.at(-1)).toMatchObject({ phone: '919876500077', name: 'Meera', status: 'New', source: 'Website' });

    // Click to call rings the staff phone; the key stays on the server.
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ clickToCallKey: 'c2c-key' }).expect(200);
    const ring = await api().post(`${ctx.base}/call`).set(ctx.as).send({ contactId: lead!.id }).expect(200);
    expect(ring.body.devices).toBe(1);
    expect(rings[0]).toMatchObject({ number: '9812345678', source: 'zeta' });
  });

  it('agents see only their own leads and calls; staff numbers are never messaged', async () => {
    const ctx = await setup();
    const agent = await signup({ email: `agent${Date.now()}@example.com` });
    await addMember(ctx.owner, ctx.ws.id, agent, 'agent');
    await api().put(`${ctx.base}/settings`).set(ctx.as).send({ pushNewLeads: true }).expect(200);
    await hookOk(ctx.ws.id, 'lead-added', [{ ...LEAD }, { ...LEAD, id: 500, phone_number: '+919800000500', assigned_to: { id: 99, name: 'Ravi' } }]);
    const settings = (await api().get(`${ctx.base}/settings`).set(ctx.as).expect(200)).body;
    const aarti = settings.employees.find((e: { rmUserId: string }) => e.rmUserId === '4068');
    await api().put(`${ctx.base}/employees/${aarti.id}`).set(ctx.as).send({ userId: agent.id }).expect(200);
    const mine = (await api().get(`${ctx.base}/leads`).set(auth(agent)).expect(200)).body;
    expect(mine.items.map((l: { phone: string }) => l.phone)).toEqual(['+919812345678']);
    await api().get(`${ctx.base}/leads?format=csv`).set(auth(agent)).expect(403);
    await api().put(`${ctx.base}/settings`).set(auth(agent)).send({ pushNewLeads: false }).expect(403);

    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'thanks', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 't1', components: [{ type: 'BODY', text: 'Thanks {{1}}' }] });
    await api().post(`${ctx.base}/rules`).set(ctx.as).send({ name: 'Missed', trigger: 'missed_call', actions: { templateId: template.id } }).expect(201);
    await RmIntegration.updateOne({ workspaceId: ctx.ws.id }, { $set: {} });
    const { RmEmployee } = await import('../src/modules/rmdialer/rm.model.js');
    await RmEmployee.updateOne({ workspaceId: ctx.ws.id, rmUserId: '99' }, { $set: { mobile: '+91 98000 00999' } });
    await hookOk(ctx.ws.id, 'calls-synced', [{ id: 'staff-1', phone_number: '9800000999', call_type: 'missed', call_at: new Date().toISOString() }]);
    expect(await Message.countDocuments({ workspaceId: ctx.ws.id, direction: 'outbound' })).toBe(0);
    expect(await RmRuleRun.findOne({ workspaceId: ctx.ws.id }).lean()).toMatchObject({ result: 'skipped', detail: 'staff number' });
  });
});
