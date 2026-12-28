import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { setAdsTransport, type GraphRequest } from '../src/modules/fbads/fbads.graph.js';
import { resetAdsSandbox, sandboxObject, sandboxSubscribed, sandboxTransport } from '../src/modules/fbads/fbads.sandbox.js';
import { signState } from '../src/modules/fbads/fbads.service.js';
import { GoogleAdsError, realGoogleAdsClient, resetGoogleAdsSandbox, sandboxGoogleAdsClient, setGoogleAdsClient } from '../src/modules/googleads/googleads.client.js';
import { GoogleAdsConnection, GoogleAdsLead } from '../src/modules/googleads/googleads.model.js';
import { pullAllLeads } from '../src/modules/googleads/googleads.service.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let owner: TestUser;
let ws: string;
const at = (path: string) => `/api/workspaces/${ws}${path}`;
const get = (p: string, u = owner) => api().get(at(p)).set(auth(u));
const post = (p: string, b: object = {}, u = owner) => api().post(at(p)).set(auth(u)).send(b);
const put = (p: string, b: object, u = owner) => api().put(at(p)).set(auth(u)).send(b);

beforeEach(async () => {
  owner = await signup();
  ws = (await createWorkspace(owner)).id;
});

describe('Meta: guided setup and one-page ad', () => {
  let calls: GraphRequest[];
  let refuse: string | null;
  beforeEach(async () => {
    calls = [];
    refuse = null;
    resetAdsSandbox();
    setAdsTransport(async (token, req) => {
      calls.push(req);
      if (refuse && req.method === 'POST' && req.path.endsWith(refuse)) return { status: 400, headers: {}, body: { error: { message: 'Refused by Meta', code: 100 } } };
      return sandboxTransport(token, req);
    });
    await api().get(`/api/facebook-ads/oauth/callback?code=a&state=${encodeURIComponent(signState(ws, owner.id))}`).expect(302);
  });
  afterEach(() => setAdsTransport(null));

  const ad = { goal: 'whatsapp', name: 'Free check-up', pageId: '2001', dailyBudget: 300, locations: [{ type: 'city', key: '1035921', name: 'Indore' }], ageMin: 25, ageMax: 50, imageHash: 'abc', text: 'Book today', headline: 'Check-up', launch: true };

  it('walks through the steps and switches the Page’s leads on', async () => {
    expect((await get('/facebook-ads/setup').expect(200)).body).toMatchObject({ login: true, adAccount: null, page: null, ads: 0 });
    await post('/facebook-ads/account', { adAccountId: 'act_1001' }).expect(200);
    await put('/facebook-ads/page', { pageId: '9999' }).expect(400);
    const done = await put('/facebook-ads/page', { pageId: '2001' }).expect(200);
    expect(done.body).toMatchObject({ warning: null, setup: { page: { name: 'Dr Patidar Clinic' }, leadTerms: true, whatsapp: true, leads: true } });
    expect(sandboxSubscribed('2001')).toBe(true);
  });

  it('makes and launches a Click-to-WhatsApp ad', async () => {
    await post('/facebook-ads/account', { adAccountId: 'act_1001' }).expect(200);
    const r = await post('/facebook-ads/quick-ad', ad).expect(201);
    expect(r.body).toMatchObject({ launched: true, warning: null });
    expect(sandboxObject(r.body.campaignId)).toMatchObject({ status: 'ACTIVE', objective: 'OUTCOME_ENGAGEMENT' });
    const adset = calls.find((c) => c.method === 'POST' && c.path.endsWith('/adsets'))!.params!;
    expect(adset).toMatchObject({ destination_type: 'WHATSAPP', optimization_goal: 'CONVERSATIONS', promoted_object: { page_id: '2001' }, daily_budget: '30000', targeting: { geo_locations: { cities: [{ key: '1035921' }] }, age_min: 25 } });
    await post('/facebook-ads/quick-ad', { ...ad, locations: [] }).expect(400);
    const analyst = await signup();
    await addMember(owner, ws, analyst, 'analyst');
    await post('/facebook-ads/quick-ad', ad, analyst).expect(403);
  });

  it('makes a lead form and an ad with it', async () => {
    await post('/facebook-ads/account', { adAccountId: 'act_1001' }).expect(200);
    await put('/facebook-ads/page', { pageId: '2001' }).expect(200);
    const body = { pageId: '2001', name: 'Enquiry', questions: ['Which treatment?'], privacyUrl: 'https://example.com/privacy', thanks: 'We will call you.', website: 'https://example.com' };
    await post('/facebook-ads/lead-forms', { ...body, privacyUrl: 'nope' }).expect(400);
    const form = await post('/facebook-ads/lead-forms', body).expect(201);
    await post('/facebook-ads/quick-ad', { ...ad, goal: 'lead_form', leadFormId: '1' }).expect(400);
    await post('/facebook-ads/quick-ad', { ...ad, goal: 'lead_form', leadFormId: form.body.id, launch: false }).expect(201).expect((r) => expect(r.body.launched).toBe(false));
    const creative = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/adcreatives')).at(-1)!.params!;
    expect(JSON.stringify(creative)).toContain(`"lead_gen_form_id":"${form.body.id}"`);
  });

  it('removes the campaign when a later step is refused', async () => {
    await post('/facebook-ads/account', { adAccountId: 'act_1001' }).expect(200);
    refuse = '/adcreatives';
    const r = await post('/facebook-ads/quick-ad', ad).expect(422);
    expect(r.body.error.message).toContain('Refused by Meta');
    const deleted = calls.find((c) => c.method === 'DELETE')!;
    expect(sandboxObject(deleted.path.slice(1))).toMatchObject({ name: 'Free check-up', status: 'DELETED' });
  });
});

describe('Google Ads', () => {
  const provider = env.GOOGLE_ADS_PROVIDER;
  beforeEach(() => {
    env.GOOGLE_ADS_PROVIDER = 'sandbox';
    resetGoogleAdsSandbox();
  });
  afterEach(() => {
    env.GOOGLE_ADS_PROVIDER = provider;
    setGoogleAdsClient(null);
    vi.restoreAllMocks();
  });
  const connect = async () => {
    const { url } = (await post('/google-campaigns/connect').expect(200)).body as { url: string };
    const cb = await api().get(url.slice(url.indexOf('/api/'))).expect(302);
    expect(cb.headers.location).toContain(`/w/${ws}/ads-manager/google/setup?google=choose`);
    await put('/google-campaigns/account', { customerId: '1112223333' }).expect(204);
  };
  const range = 'from=2026-12-01&to=2026-12-07';

  it('connects by login, keeps the token secret, and shows spend', async () => {
    await get(`/google-campaigns/campaigns?${range}`).expect(409);
    await connect();
    const home = await get('/google-campaigns').expect(200);
    expect(home.body.connection).toMatchObject({ status: 'connected', customerName: 'Sandbox Clinic' });
    expect(JSON.stringify(home.body)).not.toContain('refresh');
    expect((await GoogleAdsConnection.findOne({ workspaceId: ws }).select('+refreshTokenEnc'))!.refreshTokenEnc).not.toContain('sandbox');
    const c = await get(`/google-campaigns/campaigns?${range}`).expect(200);
    expect(c.body.series).toHaveLength(7);
    expect(c.body.totals).toMatchObject({ leads: 0, costPerLead: null });
    expect(c.body.totals.spend).toBeGreaterThan(0);
    await get('/google-campaigns/campaigns?from=2026-12-07&to=2026-12-01').expect(400);
    await post('/google-campaigns/campaigns/9001/status', { status: 'PAUSED' }).expect(204);
    expect((await get(`/google-campaigns/campaigns?${range}`)).body.campaigns.find((x: { id: string }) => x.id === '9001').status).toBe('PAUSED');
    await api().get('/api/google-ads/oauth/callback?code=x&state=forged.sig').expect(302).expect((r) => expect(r.headers.location).toContain('google=expired'));
  });

  it('turns lead forms into contacts, once', async () => {
    await connect();
    await pullAllLeads();
    await pullAllLeads();
    expect(await GoogleAdsLead.countDocuments({ workspaceId: ws })).toBe(2);
    const contacts = await Contact.find({ workspaceId: ws });
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({ phoneE164: '+919826055501', name: 'Meera Joshi', source: 'google_lead', attribution: { source: 'ad', campaignName: 'Dental clinic near me' } });
    const leads = (await get('/google-campaigns/leads').expect(200)).body;
    expect(leads.leads[0]).toMatchObject({ name: 'Meera Joshi', campaign: 'Dental clinic near me', contactId: contacts[0]!.id });
    expect(leads.leads[1].contactId).toBeNull();
  });

  it('makes a search ad and checks the text limits', async () => {
    await connect();
    const ad = { name: 'Cleaning', dailyBudget: 250.5, finalUrl: 'https://example.com', headlines: ['A', 'B', 'C'], descriptions: ['One', 'Two'], keywords: [{ text: 'dentist', match: 'PHRASE' }], geoIds: ['1007787'], notPolitical: true };
    await post('/google-campaigns/campaigns', { ...ad, headlines: ['A', 'a', 'C'] }).expect(400);
    await post('/google-campaigns/campaigns', { ...ad, headlines: ['A', 'B', 'x'.repeat(31)] }).expect(400);
    await post('/google-campaigns/campaigns', { ...ad, notPolitical: false }).expect(400);
    await post('/google-campaigns/campaigns', ad).expect(201);
    expect((await get(`/google-campaigns/campaigns?${range}`)).body.campaigns[0]).toMatchObject({ name: 'Cleaning', status: 'PAUSED', budget: 250.5 });
    expect((await post('/google-campaigns/campaigns', ad).expect(422)).body.error.message).toContain('already exists');
  });

  it('asks to connect again when Google refuses the login', async () => {
    await connect();
    setGoogleAdsClient({ ...sandboxGoogleAdsClient, campaigns: async () => { throw new GoogleAdsError('expired', 'auth'); } });
    expect((await get(`/google-campaigns/campaigns?${range}`).expect(409)).body.error.code).toBe('GOOGLE_ADS_RECONNECT');
    expect((await get('/google-campaigns')).body.connection.status).toBe('error');
  });

  it('sends one all-or-nothing request to Google', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ mutateOperationResponses: [{}, { campaignResult: { resourceName: 'customers/1/campaigns/77' } }] }), { status: 200 }));
    const id = await realGoogleAdsClient.createSearchAd({ accessToken: 't', customerId: '1', managerId: '2' }, { name: 'N', dailyBudget: 250.5, finalUrl: 'https://e.com', headlines: ['A', 'B', 'C'], descriptions: ['D', 'E'], keywords: [{ text: 'k', match: 'EXACT' }], geoIds: ['2356'], enabled: false });
    expect(id).toBe('77');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/customers\/1\/googleAds:mutate$/);
    expect((init!.headers as Record<string, string>)['login-customer-id']).toBe('2');
    const ops = JSON.parse(String(init!.body)).mutateOperations as Record<string, { create: Record<string, unknown> }>[];
    expect(ops[0]!.campaignBudgetOperation!.create.amountMicros).toBe('250500000');
    expect(ops[1]!.campaignOperation!.create.status).toBe('PAUSED');
  });
});
