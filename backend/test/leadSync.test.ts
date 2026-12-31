import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { env } from '../src/config/env.js';
import { setMailer, type MailMessage } from '../src/lib/mailer.js';
import { setStageWithEvents } from '../src/modules/contacts/contactEvents.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { setAdsTransport, type GraphRequest, type GraphResponse } from '../src/modules/fbads/fbads.graph.js';
import { resetAdsSandbox, sandboxCreateLead, sandboxTransport } from '../src/modules/fbads/fbads.sandbox.js';
import { signState } from '../src/modules/fbads/fbads.service.js';
import { FbConnection, FbEntity } from '../src/modules/fbads/fbads.model.js';
import { FbLead } from '../src/modules/fbads/fbleads.model.js';
import { processLead } from '../src/modules/fbads/fbleads.service.js';
import { GoogleAdsLead } from '../src/modules/googleads/googleads.model.js';
import { pullLeads } from '../src/modules/googleads/googleads.service.js';
import { encodeState } from '../src/modules/integrations/googleSheets.js';
import { Order } from '../src/modules/commerce/commerce.model.js';
import { Patient } from '../src/modules/practice/practice.model.js';
import { checkAllGuards } from '../src/modules/leadsync/adGuard.js';
import { DataManagerError, googleEmailHash, googlePhoneHash, ingestBody, setDataManagerClient, type ConversionInput, type RequestState } from '../src/modules/leadsync/dataManager.client.js';
import { AdAlert, AdGuard, LeadEvent, LeadQuality } from '../src/modules/leadsync/leadsync.model.js';
import { tickLeadSync } from '../src/modules/leadsync/leadsync.send.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const MIN = 60_000;
const DAY = 86_400_000;

let sent: { path: string; body: { data: Record<string, unknown>[]; test_event_code?: string } }[];
let answer: ((req: GraphRequest) => GraphResponse | null) | null;
let mails: MailMessage[];
let pings: GraphRequest[];
let n = 100;

beforeEach(() => {
  sent = [];
  pings = [];
  answer = null;
  mails = [];
  env.GOOGLE_ADS_PROVIDER = 'sandbox';
  resetAdsSandbox();
  setMailer({ send: async (m) => void mails.push(m) });
  setAdsTransport(async (token, req) => {
    const forced = answer?.(req);
    if (req.method === 'POST') pings.push(req);
    if (req.path.endsWith('/events')) sent.push({ path: req.path, body: req.params as never });
    return forced ?? sandboxTransport(token, req);
  });
});
const provider = env.GOOGLE_ADS_PROVIDER;
afterEach(() => {
  env.GOOGLE_ADS_PROVIDER = provider;
  setAdsTransport(null);
  setDataManagerClient(null);
  setMailer(undefined);
});

async function ready(panel = 'education', on = true) {
  const owner = await signup();
  const ws = (await api().post('/api/workspaces').set(auth(owner)).send({ name: 'Test', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
  const at = (p: string) => `/api/workspaces/${ws}${p}`;
  await api().get(`/api/facebook-ads/oauth/callback?code=a&state=${encodeURIComponent(signState(ws, owner.id))}`).expect(302);
  await api().post(at('/facebook-ads/account')).set(auth(owner)).send({ adAccountId: 'act_1001' }).expect(200);
  await api().post(at('/facebook-ads/lead-pages/refresh')).set(auth(owner)).expect(200);
  const wid = new Types.ObjectId(ws);
  const settings = async (v: object = {}) => {
    const now = (await api().get(at('/ads-hub/sync')).set(auth(owner)).expect(200)).body;
    return api().put(at('/ads-hub/sync')).set(auth(owner)).send({ meta: { enabled: true, datasetId: '555', datasetName: 'CRM' }, google: { enabled: false, actions: {} }, formConsent: true, confirmed: true, mapping: now.mapping, ...v });
  };
  if (on) await settings().then((r) => expect(r.status).toBe(204));
  /** A lead as Meta sends it, read and processed. */
  const lead = async (phone = `98270${String(++n).padStart(5, '0')}`, daysAgo = 0) => {
    const leadgenId = sandboxCreateLead('3001', '2001', { name: 'Priya Sharma', phone, extra: ['city', 'Indore'] });
    const l = await FbLead.create({ workspaceId: wid, leadgenId, pageId: '2001', formId: '3001', leadCreatedAt: new Date(Date.now() - daysAgo * DAY - 5000) });
    await processLead({ workspaceId: ws, leadId: String(l._id) });
    if (daysAgo) await FbLead.updateOne({ _id: l._id, workspaceId: wid }, { leadCreatedAt: new Date(Date.now() - daysAgo * DAY) });
    return (await FbLead.findOne({ _id: l._id, workspaceId: wid }))!;
  };
  const stage = (contactId: unknown, to: string) => setStageWithEvents(wid, { workspaceId: wid, _id: contactId }, to);
  const events = (q: object = {}) => LeadEvent.find({ workspaceId: wid, ...q }).sort({ createdAt: 1 }).lean();
  return { owner, ws, wid, at, settings, lead, stage, events, get: (p: string, u = owner) => api().get(at(p)).set(auth(u)), post: (p: string, b: object = {}, u = owner) => api().post(at(p)).set(auth(u)).send(b), put: (p: string, b: object, u = owner) => api().put(at(p)).set(auth(u)).send(b) };
}

describe('Lead quality sync to Meta', () => {
  it('is off by default and needs a confirmation to be switched on', async () => {
    const x = await ready('education', false);
    const l = await x.lead();
    await x.stage(l.contactId, 'counselling');
    expect(await x.events()).toHaveLength(0);
    expect((await x.settings({ confirmed: false })).status).toBe(400);
    expect((await x.settings({ meta: { enabled: true, datasetId: null, datasetName: null } })).status).toBe(400);
    const analyst = await signup();
    await addMember(x.owner, x.ws, analyst, 'analyst');
    await x.put('/ads-hub/sync', {}, analyst).expect(403);
    await x.get('/ads-hub/sync', analyst).expect(200);
  });

  it('sends each step once with a neutral body, and the value after payment', async () => {
    const x = await ready();
    const l = await x.lead();
    await tickLeadSync();
    await x.stage(l.contactId, 'counselling');
    await x.stage(l.contactId, 'demo');
    await x.stage(l.contactId, 'counselling');
    await Promise.all([tickLeadSync(), tickLeadSync(), tickLeadSync()]);
    expect(sent.map((s) => s.body.data[0]!.event_name)).toEqual(expect.arrayContaining(['Lead', 'Qualified', 'DemoBooked']));
    expect(sent).toHaveLength(3);
    const q = sent.find((s) => s.body.data[0]!.event_name === 'Qualified')!;
    expect(q.path).toBe('/555/events');
    expect(q.body.data[0]).toEqual({ event_name: 'Qualified', event_time: expect.any(Number), event_id: `zc_${String(l._id)}_qualified`, action_source: 'system_generated', user_data: { lead_id: l.leadgenId }, custom_data: { event_source: 'crm', lead_event_source: 'Zeta Connect' } });

    await x.stage(l.contactId, 'admitted');
    await tickLeadSync();
    expect(sent).toHaveLength(3); // waits for the first payment
    await Order.create({ workspaceId: x.wid, number: 1, contactId: l.contactId, items: [{ sku: 'a', name: 'a', quantity: 1, price: 250050 }], currency: 'INR', total: 250050, payment: { status: 'paid', paidAt: new Date() } });
    await tickLeadSync(new Date(Date.now() + 16 * MIN));
    expect(sent[3]!.body.data[0]).toMatchObject({ event_name: 'Converted', custom_data: { value: 2500.5, currency: 'INR' } });
    expect((await x.events()).map((e) => e.status)).toEqual(['sent', 'sent', 'sent', 'sent']);
  });

  it('clinic: neutral event names and nothing about the treatment', async () => {
    const x = await ready('clinic');
    const l = await x.lead();
    await Contact.updateOne({ _id: l.contactId, workspaceId: x.wid }, { customFields: { treatment: 'Root canal' } });
    await x.stage(l.contactId, 'booked');
    await tickLeadSync();
    const text = JSON.stringify(sent);
    expect(sent.map((s) => s.body.data[0]!.event_name)).toContain('AppointmentBooked');
    expect(text).not.toMatch(/root|canal|priya|indore|98270|treatment/i);
    // A patient who said no is never shared.
    const l2 = await x.lead();
    await Patient.create({ workspaceId: x.wid, number: 1, contactId: l2.contactId, phoneE164: '+919827000000', name: 'P', consents: [{ given: true, at: new Date() }, { given: false, at: new Date() }] });
    await tickLeadSync();
    expect(await x.events({ contactId: l2.contactId })).toMatchObject([{ status: 'skipped', reason: 'The patient did not give consent.' }]);
  });

  it('respects consent, blocked people and the 7-day limit', async () => {
    const x = await ready();
    expect((await x.settings({ formConsent: false })).status).toBe(204);
    const unknown = await x.lead();
    const out = await x.lead();
    const inn = await x.lead();
    await Contact.updateOne({ _id: out.contactId, workspaceId: x.wid }, { 'consent.status': 'opted_out' });
    await Contact.updateOne({ _id: inn.contactId, workspaceId: x.wid }, { 'consent.status': 'opted_in' });
    await tickLeadSync();
    const by = async (id: unknown) => (await x.events({ contactId: id }))[0]!;
    expect(await by(unknown.contactId)).toMatchObject({ status: 'skipped', reason: 'No consent on record for this person.' });
    expect(await by(out.contactId)).toMatchObject({ status: 'skipped', reason: 'The person opted out.' });
    expect(await by(inn.contactId)).toMatchObject({ status: 'sent' });
    expect(sent).toHaveLength(1);

    await x.stage(inn.contactId, 'demo');
    await LeadEvent.updateOne({ workspaceId: x.wid, contactId: inn.contactId, step: 'booked' }, { occurredAt: new Date(Date.now() - 7 * DAY) });
    await tickLeadSync();
    expect((await x.events({ step: 'booked' }))[0]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('7 days') });
    expect(sent).toHaveLength(1);
  });

  it('holds positive steps of junk back and lets them go when it was a mistake', async () => {
    const x = await ready();
    const l = await x.lead();
    await tickLeadSync();
    await x.stage(l.contactId, 'counselling');
    await x.put(`/ads-hub/leads/${String(l.contactId)}/junk`, { junk: true }).expect(400);
    await x.put(`/ads-hub/leads/${String(l.contactId)}/junk`, { junk: true, reason: 'wrong_number' }).expect(204);
    await x.stage(l.contactId, 'demo');
    await tickLeadSync();
    expect(sent.map((s) => s.body.data[0]!.event_name)).toEqual(['Lead']);
    expect((await x.events({ step: { $ne: 'lead' } })).map((e) => e.status)).toEqual(['skipped', 'skipped']);
    await x.put(`/ads-hub/leads/${String(l.contactId)}/junk`, { junk: false }).expect(204);
    await tickLeadSync();
    expect(sent).toHaveLength(3);
  });

  it('retries a busy Meta with the same event id, gives up on refusals, and retries by hand', async () => {
    const x = await ready();
    await x.lead();
    answer = (r) => (r.path.endsWith('/events') ? { status: 503, headers: {}, body: { error: { message: 'Try later', code: 2 } } } : null);
    await tickLeadSync();
    await tickLeadSync(); // too early: backoff
    expect(sent).toHaveLength(1);
    expect((await x.events())[0]).toMatchObject({ status: 'waiting', reason: 'Try later', attempts: 1 });
    answer = (r) => (r.path.endsWith('/events') ? { status: 403, headers: {}, body: { error: { message: 'No access', code: 200 } } } : null);
    await tickLeadSync(new Date(Date.now() + 5 * MIN));
    expect((await x.events())[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('ads_management') });
    answer = null;
    const list = (await x.get('/ads-hub/sync/events?status=failed').expect(200)).body;
    expect(list).toMatchObject({ total: 1, events: [{ name: 'Lead', contact: 'Priya Sharma' }] });
    await x.post('/ads-hub/sync/events/retry', { id: list.events[0].id }).expect(200);
    await tickLeadSync();
    expect((await x.events())[0]).toMatchObject({ status: 'sent' });
    expect(new Set(sent.map((s) => s.body.data[0]!.event_id)).size).toBe(1);
  });

  it('an accepted event is not repeated when Meta is close to its limit', async () => {
    const x = await ready();
    await x.lead();
    answer = (r) => (r.path.endsWith('/events') ? { status: 200, headers: { 'x-app-usage': '{"call_count":95}' }, body: { events_received: 1 } } : null);
    await tickLeadSync();
    expect((await x.events())[0]).toMatchObject({ status: 'sent' });
  });

  it('takes up a run that died, and a switched-off sync sends nothing', async () => {
    const x = await ready();
    const l = await x.lead();
    await LeadEvent.updateOne({ workspaceId: x.wid }, { status: 'sending', lockedAt: new Date(Date.now() - 11 * MIN) });
    await tickLeadSync();
    expect(sent).toHaveLength(1);
    await x.stage(l.contactId, 'counselling');
    await x.settings({ meta: { enabled: false, datasetId: '555', datasetName: 'CRM' } });
    await tickLeadSync();
    expect(sent).toHaveLength(1);
    expect((await x.events({ step: 'qualified' }))[0]).toMatchObject({ status: 'skipped', reason: 'Sending was switched off.' });
  });

  it('sends a test event with the test code', async () => {
    const x = await ready();
    await x.post('/ads-hub/sync/test', { platform: 'meta', testCode: '' }).expect(400);
    await x.post('/ads-hub/sync/test', { platform: 'meta', testCode: 'TEST123' }).expect(409);
    await x.lead();
    await x.post('/ads-hub/sync/test', { platform: 'meta', testCode: 'TEST123' }).expect(200);
    expect(sent[0]!.body.test_event_code).toBe('TEST123');
  });

  it('keeps workspaces apart', async () => {
    const a = await ready();
    const b = await ready();
    const l = await a.lead();
    const e = (await a.events())[0]!;
    await b.put(`/ads-hub/leads/${String(l.contactId)}/junk`, { junk: true, reason: 'spam' }).expect(404);
    await b.post('/ads-hub/sync/events/retry', { id: String(e._id) }).expect(409);
    expect((await b.get('/ads-hub/sync/events').expect(200)).body.total).toBe(0);
    expect((await b.get('/ads-hub/leads?from=2020-01-01&to=2020-12-31').expect(200)).body.total).toBe(0);
    await a.get(`/ads-hub/sync`, b.owner).expect(404);
  });
});

describe('Lead quality sync to Google', () => {
  let ingests: ConversionInput[];
  let state: RequestState;
  const google = async (x: Awaited<ReturnType<typeof ready>>, sync: boolean) => {
    const s = encodeState({ workspaceId: x.ws, userId: x.owner.id, campaignId: sync ? 'sync' : '', purpose: 'ads' });
    await api().get(`/api/google-ads/oauth/callback?code=sandbox&state=${encodeURIComponent(s)}`).expect(302);
    await x.put('/google-campaigns/account', { customerId: '4445556666' }).expect(204);
  };
  const actions = { qualified: '7001', booked: null, converted: '7003' };
  beforeEach(() => {
    ingests = [];
    state = { state: 'done' };
    setDataManagerClient({ ingest: async (_t, v) => (ingests.push(v), 'req-1'), status: async () => state });
  });

  it('needs its own permission, then sends the click id and hashed details', async () => {
    const x = await ready('education', false);
    await google(x, false);
    expect((await x.settings({ meta: { enabled: false }, google: { enabled: true, actions } })).body.error.code).toBe('GOOGLE_SYNC_NOT_ALLOWED');
    await google(x, true);
    expect((await x.settings({ meta: { enabled: false }, google: { enabled: true, actions } })).status).toBe(204);
    await pullLeads(x.wid);
    const l = (await GoogleAdsLead.findOne({ workspaceId: x.wid, leadId: 'gl-1' }))!;
    expect(l).toMatchObject({ gclid: 'sandbox-gclid-1', campaignType: 'SEARCH' });
    expect(await x.events()).toHaveLength(0); // Google counts the form itself
    await x.stage(l.contactId, 'counselling');
    await x.stage(l.contactId, 'demo'); // no action chosen for this step
    await Promise.all([tickLeadSync(), tickLeadSync()]);
    expect(ingests).toHaveLength(1);
    expect(ingests[0]).toMatchObject({ customerId: '4445556666', managerId: '7778889999', actionId: '7001', gclid: 'sandbox-gclid-1', validateOnly: false, emailHash: googleEmailHash('meera@example.com'), phoneHash: googlePhoneHash('+919826055501') });
    expect((await x.events())[0]!.status).toBe('checking');
    state = { state: 'failed', reason: 'expired click' };
    await tickLeadSync(new Date(Date.now() + 31 * MIN));
    expect((await x.events())[0]).toMatchObject({ status: 'failed', reason: 'Google did not use it: expired click.' });
  });

  it('stops 90 days after the click', async () => {
    const x = await ready('education', false);
    await google(x, true);
    await x.settings({ meta: { enabled: false }, google: { enabled: true, actions } });
    await pullLeads(x.wid);
    const l = (await GoogleAdsLead.findOneAndUpdate({ workspaceId: x.wid, leadId: 'gl-1' }, { submittedAt: new Date(Date.now() - 91 * DAY) }))!;
    await x.stage(l.contactId, 'counselling');
    await tickLeadSync();
    expect(ingests).toHaveLength(0);
    expect((await x.events())[0]).toMatchObject({ status: 'skipped', reason: expect.stringContaining('90 days') });
  });

  it('says why Google refused', async () => {
    const x = await ready('education', false);
    await google(x, true);
    await x.settings({ meta: { enabled: false }, google: { enabled: true, actions } });
    await pullLeads(x.wid);
    const l = (await GoogleAdsLead.findOne({ workspaceId: x.wid, leadId: 'gl-1' }))!;
    setDataManagerClient({ ingest: async () => { throw new DataManagerError('API disabled', 'denied'); }, status: async () => state });
    await x.stage(l.contactId, 'counselling');
    await tickLeadSync();
    expect((await x.events())[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('Data Manager API must be on') });
  });

  it('builds the documented request', () => {
    const b = ingestBody({ customerId: '1', managerId: null, actionId: '7', transactionId: 't', at: new Date('2026-12-30T10:00:00Z'), gclid: 'g', gbraid: null, wbraid: null, emailHash: 'e', phoneHash: 'p', value: 10, currency: 'INR', validateOnly: true });
    expect(b).toMatchObject({ validateOnly: true, encoding: 'HEX', destinations: [{ operatingAccount: { accountType: 'GOOGLE_ADS', accountId: '1' }, productDestinationId: '7' }], events: [{ transactionId: 't', eventTimestamp: '2026-12-30T10:00:00.000Z', adIdentifiers: { gclid: 'g' }, userData: { userIdentifiers: [{ emailAddress: 'e' }, { phoneNumber: 'p' }] }, conversionValue: 10, currency: 'INR' }] });
    expect(googleEmailHash(' A.b+x@Gmail.com ')).toBe(googleEmailHash('ab@gmail.com'));
    expect(googleEmailHash('a.b@x.com')).not.toBe(googleEmailHash('ab@x.com'));
  });
});

describe('Ads report', () => {
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  it('follows leads to payment, per campaign, without counting a repeat twice', async () => {
    const x = await ready();
    await FbLead.deleteMany({ workspaceId: x.wid });
    const a = await x.lead('9827011111');
    const b = await x.lead('9827022222');
    await x.lead('9827011111'); // the same person again
    await x.stage(a.contactId, 'counselling');
    await x.stage(a.contactId, 'admitted');
    await x.put(`/ads-hub/leads/${String(b.contactId)}/junk`, { junk: true, reason: 'fake' }).expect(204);
    await Order.create({ workspaceId: x.wid, number: 1, contactId: a.contactId, items: [{ sku: 'a', name: 'a', quantity: 1, price: 500000 }], currency: 'INR', total: 500000, payment: { status: 'paid', paidAt: new Date() } });
    const q = `from=${today()}&to=${today()}`;
    const r = (await x.get(`/ads-hub/report?${q}`).expect(200)).body;
    expect(r.totals).toMatchObject({ leads: 3, qualified: 1, won: 1, paid: 1, junk: 1, duplicates: 1, revenue: 500000 });
    expect(r.funnel.map((f: { count: number }) => f.count)).toEqual([3, 1, 1, 1, 1, 1]);
    expect(r.totals.spend).toBeGreaterThan(0);
    expect(r.totals.costPerWon).toBe(r.totals.spend);
    expect(r.totals.returnOnSpend).toBeCloseTo(500000 / r.totals.spend, 1);
    expect(r.previous).toMatchObject({ leads: 0 });
    expect(r.areas[0]).toMatchObject({ label: 'Indore', leads: 3 });
    const c = r.campaigns.find((y: { name: string }) => y.name === 'Dental check-up leads');
    expect(c).toMatchObject({ leads: 3, won: 1, revenue: 500000 });
    expect((await x.get(`/ads-hub/leads?${q}&step=paid`).expect(200)).body).toMatchObject({ total: 1, leads: [{ contactId: String(a.contactId), step: 'paid', source: 'facebook' }] });
    expect((await x.get(`/ads-hub/leads?${q}&junk=true`).expect(200)).body.total).toBe(1);
    expect((await x.get(`/ads-hub/report?${q}&source=google`).expect(200)).body.totals.leads).toBe(0);
    const csv = await x.get(`/ads-hub/report.csv?${q}`).expect(200);
    expect(csv.text).toContain('Dental check-up leads,meta');
    const analyst = await signup();
    await addMember(x.owner, x.ws, analyst, 'analyst');
    await x.get(`/ads-hub/leads.csv?${q}`, analyst).expect(403);
  });

  it('missing spend is a warning, not a zero', async () => {
    const x = await ready();
    await x.lead();
    answer = (r) => (r.path.endsWith('/insights') ? { status: 500, headers: {}, body: { error: { message: 'Down', code: 2 } } } : null);
    const r = (await x.get(`/ads-hub/report?from=${today()}&to=${today()}`).expect(200)).body;
    expect(r.warnings[0]).toContain('Meta spend is missing');
    expect(r.totals).toMatchObject({ leads: 1, spend: null, costPerLead: null });
  });

  it('keeps the ad click of a website lead', async () => {
    const x = await ready('general', false);
    const c = await Contact.create({ workspaceId: x.wid, phoneE164: '+919827033333', source: 'api' });
    const { saveClick } = await import('../src/modules/leadsync/leadsync.outbox.js');
    await saveClick(x.wid, c._id, { gclid: 'abc', utmCampaign: 'winter' });
    const r = (await x.get(`/ads-hub/leads?from=${today()}&to=${today()}&source=website`).expect(200)).body;
    expect(r.leads).toMatchObject([{ source: 'website', campaign: 'winter' }]);
    expect(await LeadQuality.countDocuments({ workspaceId: x.wid })).toBe(1);
  });
});

describe('Cost per lead alerts', () => {
  const paused = () => pings.filter((p) => (p.params as { status?: string })?.status === 'PAUSED');
  const setup = async (v: object) => {
    const x = await ready();
    const { runSync } = await import('../src/modules/fbads/fbads.service.js');
    await runSync(x.wid);
    expect(await FbEntity.countDocuments({ workspaceId: x.wid, kind: 'campaign' })).toBeGreaterThan(0);
    await x.put('/ads-hub/guard', { enabled: true, autoPause: false, limit: 1, days: 7, campaigns: [], ...v }).expect(204);
    mails = [];
    return x;
  };

  it('is off by default', async () => {
    const x = await ready();
    expect((await x.get('/ads-hub/guard').expect(200)).body).toMatchObject({ enabled: false, autoPause: false });
    await checkAllGuards();
    expect(await AdAlert.countDocuments({ workspaceId: x.wid })).toBe(0);
  });

  it('tells the owner once a day and pauses nothing by itself', async () => {
    const x = await setup({});
    await Promise.all([checkAllGuards(), checkAllGuards()]);
    await checkAllGuards();
    const alerts = await AdAlert.find({ workspaceId: x.wid }).lean();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ name: 'Dental check-up leads', pause: 'off' });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('still running');
    expect(paused()).toHaveLength(0);
    const bell = (await x.get('/dashboard/notifications').expect(200)).body;
    expect(JSON.stringify(bell)).toContain('Cost per lead is over your limit');
  });

  it('pauses once when the owner asked for it', async () => {
    const x = await setup({ autoPause: true });
    await Promise.all([checkAllGuards(), checkAllGuards()]);
    await checkAllGuards();
    expect(paused()).toHaveLength(1);
    expect(await AdAlert.findOne({ workspaceId: x.wid }).lean()).toMatchObject({ pause: 'done' });
  });

  it('says when the pause did not work, and a high limit is quiet', async () => {
    const x = await setup({ autoPause: true });
    answer = (r) => ((r.params as { status?: string })?.status === 'PAUSED' ? { status: 400, headers: {}, body: { error: { message: 'Not allowed', code: 200 } } } : null);
    await checkAllGuards();
    expect(await AdAlert.findOne({ workspaceId: x.wid }).lean()).toMatchObject({ pause: 'failed', pauseError: expect.stringContaining('Not allowed') });
    expect(mails[0]!.text).toContain('could not be paused');
    await AdAlert.deleteMany({ workspaceId: x.wid });
    await AdGuard.updateOne({ workspaceId: x.wid }, { limit: 100_000_00 });
    await checkAllGuards();
    expect(await AdAlert.countDocuments({ workspaceId: x.wid })).toBe(0);
    expect(await FbConnection.countDocuments({ workspaceId: x.wid })).toBe(1);
  });
});
