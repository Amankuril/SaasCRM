import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { AuditLog } from '../src/modules/audit/auditLog.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { setStageWithEvents } from '../src/modules/contacts/contactEvents.js';
import { publishDomainEvents, resetDomainInterest } from '../src/modules/events/domainEvents.js';
import { setAdsTransport, type GraphRequest, type GraphResponse } from '../src/modules/fbads/fbads.graph.js';
import { FbEntity } from '../src/modules/fbads/fbads.model.js';
import { resetAdsSandbox, sandboxAudience, sandboxTransport } from '../src/modules/fbads/fbads.sandbox.js';
import { runSync, signState } from '../src/modules/fbads/fbads.service.js';
import { FbLead } from '../src/modules/fbads/fbleads.model.js';
import { compare } from '../src/modules/leadsync/adTests.js';
import { LeadEvent, RetargetMember } from '../src/modules/leadsync/leadsync.model.js';
import { tickLeadSync } from '../src/modules/leadsync/leadsync.send.js';
import { formRule, phoneHash, syncAllAudiences } from '../src/modules/leadsync/retarget.js';
import { Message } from '../src/modules/messages/message.model.js';
import { ProviderConnection } from '../src/modules/whatsapp/connection.model.js';
import { encryptSecret } from '../src/lib/crypto.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const DAY = 86_400_000;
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

async function ready(panel = 'education') {
  const owner = await signup();
  const ws = (await api().post('/api/workspaces').set(auth(owner)).send({ name: 'Test', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
  const at = (p: string) => `/api/workspaces/${ws}${p}`;
  await api().get(`/api/facebook-ads/oauth/callback?code=a&state=${encodeURIComponent(signState(ws, owner.id))}`).expect(302);
  await api().post(at('/facebook-ads/account')).set(auth(owner)).send({ adAccountId: 'act_1001' }).expect(200);
  await api().post(at('/facebook-ads/lead-pages/refresh')).set(auth(owner)).expect(200);
  const wid = new Types.ObjectId(ws);
  let n = 0;
  const contact = (v: object = {}) => Contact.create({ workspaceId: wid, phoneE164: `+9198270${String(10_000 + ++n)}`, name: `P${n}`, consent: { status: 'opted_in' }, ...v });
  const missed = async (v: object = {}) => {
    const c = await contact(v);
    await Appointment.create({ workspaceId: wid, contactId: c._id, service: 'Demo class', startAt: new Date(Date.now() - 2 * DAY), status: 'no_show' });
    return c;
  };
  return { owner, ws, wid, contact, missed, get: (p: string, u = owner) => api().get(at(p)).set(auth(u)), post: (p: string, b: object = {}, u = owner) => api().post(at(p)).set(auth(u)).send(b), put: (p: string, b: object, u = owner) => api().put(at(p)).set(auth(u)).send(b), del: (p: string, u = owner) => api().delete(at(p)).set(auth(u)) };
}

describe('Creative test', () => {
  const side = (id: string, spend: number, leads: number, results: number) => ({ id, name: id, spend, leads, results });

  it('says nothing with too little data, and names a leader only when it is more than chance', () => {
    expect(compare([side('a', 1000, 5, 4), side('b', 1000, 40, 0)], 20, 'qualified leads')).toMatchObject({ state: 'not_enough' });
    expect(compare([side('a', 1000, 50, 30), side('b', 1000, 50, 5)], 3, 'qualified leads')).toEqual({ state: 'not_enough', needs: ['4 more day(s)'] });
    expect(compare([side('a', 1000, 50, 3), side('b', 1000, 50, 0)], 20, 'x')).toMatchObject({ state: 'not_enough' });
    expect(compare([side('a', 1000, 50, 30), side('b', 0, 50, 5)], 20, 'x')).toMatchObject({ state: 'not_enough' });
    expect(compare([side('a', 1000, 50, 12), side('b', 1000, 50, 9)], 20, 'x')).toEqual({ state: 'close' });
    expect(compare([side('a', 1000, 50, 30), side('b', 1000, 50, 8)], 20, 'x')).toEqual({ state: 'leading', adId: 'a' });
    // The same results for a third of the money.
    expect(compare([side('a', 3000, 60, 25), side('b', 1000, 60, 25)], 20, 'x')).toEqual({ state: 'leading', adId: 'b' });
    // Two against one needs to be surer.
    expect(compare([side('a', 1000, 60, 27), side('b', 1000, 60, 13)], 20, 'x')).toMatchObject({ state: 'leading' });
    expect(compare([side('a', 1000, 60, 27), side('b', 1000, 60, 13), side('c', 1000, 60, 13)], 20, 'x')).toEqual({ state: 'close' });
  });

  it('counts our own leads per ad, changes no ad, and stays in its workspace', async () => {
    const x = await ready();
    await runSync(x.wid);
    const ad = (await FbEntity.findOne({ workspaceId: x.wid, kind: 'ad', name: 'Check-up WhatsApp ad' }).lean())!;
    await FbEntity.create({ ...ad, _id: new Types.ObjectId(), metaId: '990001', name: 'Second ad' });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const from = new Date(Date.parse(today) - 10 * DAY).toISOString().slice(0, 10);
    const options = (await x.get('/ads-hub/tests/options').expect(200)).body.campaigns;
    expect(options).toMatchObject([{ id: ad.campaignMetaId, ads: [{ id: ad.metaId }, { id: '990001' }] }]);
    const body = { name: 'Smile or braces', campaignId: ad.campaignMetaId, adIds: [ad.metaId, '990001'], from };
    await x.post('/ads-hub/tests', { ...body, adIds: [ad.metaId, '555'] }).expect(400);
    await x.post('/ads-hub/tests', { ...body, adIds: [ad.metaId, ad.metaId] }).expect(400);
    const id = (await x.post('/ads-hub/tests', body).expect(201)).body.id;
    for (const [i, adId] of [ad.metaId, ad.metaId, '990001'].entries()) {
      const c = await x.contact();
      await FbLead.create({ workspaceId: x.wid, leadgenId: `l${i}`, adId, campaignId: ad.campaignMetaId, contactId: c._id, leadCreatedAt: new Date(Date.now() - 60_000), status: 'done' });
      if (!i) await setStageWithEvents(x.wid, { workspaceId: x.wid, _id: c._id }, 'counselling');
    }
    calls = [];
    const t = (await x.get(`/ads-hub/tests/${id}`).expect(200)).body.test;
    expect(t.ads).toMatchObject([{ leads: 2, qualified: 1, won: 0 }, { leads: 1, qualified: 0 }]);
    expect(t.ads[0].costPerQualified).toBe(t.ads[0].spend);
    expect(t.qualified.state).toBe('not_enough');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    answer = (r) => (r.path.endsWith('/insights') ? { status: 500, headers: {}, body: { error: { message: 'Down', code: 2 } } } : null);
    expect((await x.get(`/ads-hub/tests/${id}`).expect(200)).body.test).toMatchObject({ warning: expect.stringContaining('Down'), ads: [{ spend: null, costPerQualified: null }, {}], qualified: { state: 'not_enough' } });
    const y = await ready();
    await y.get(`/ads-hub/tests/${id}`).expect(404);
    await y.del(`/ads-hub/tests/${id}`).expect(404);
    const analyst = await signup();
    await addMember(x.owner, x.ws, analyst, 'analyst');
    await x.post('/ads-hub/tests', body, analyst).expect(403);
  });
});

describe('Retargeting', () => {
  const list = async (x: Awaited<ReturnType<typeof ready>>) => {
    const m = await RetargetMember.findOne({ workspaceId: x.wid }).lean();
    return m ? sandboxAudience(m.metaId) : [];
  };
  const on = (x: Awaited<ReturnType<typeof ready>>) => x.put('/ads-hub/retargeting/no_show', { enabled: true, days: 90, confirmed: true });

  it('is off, needs a confirmation, and uploads only people who agreed and did not come', async () => {
    const x = await ready();
    const good = await x.missed();
    await x.missed({ consent: { status: 'unknown' } });
    await x.missed({ consent: { status: 'opted_out' } });
    await x.missed({ blocked: true });
    await x.missed({ lifecycleStage: 'admitted' });
    const junk = await x.missed();
    await x.put(`/ads-hub/leads/${junk.id}/junk`, { junk: true, reason: 'fake' }).expect(204);
    const came = await x.missed();
    await Appointment.create({ workspaceId: x.wid, contactId: came._id, service: 'Demo', startAt: new Date(Date.now() - DAY), status: 'completed' });
    const again = await x.missed();
    await Appointment.create({ workspaceId: x.wid, contactId: again._id, service: 'Demo', startAt: new Date(Date.now() + DAY), status: 'confirmed' });
    await syncAllAudiences();
    expect(posts('/customaudiences')).toHaveLength(0);
    await x.put('/ads-hub/retargeting/no_show', { enabled: true, days: 90, confirmed: false }).expect(400);
    expect((await on(x).expect(200)).body.error).toBeNull();
    const up = posts('/users');
    expect(up).toHaveLength(1);
    // Hashes only: no name, no number, nothing about the appointment.
    expect(up[0]!.params).toEqual({ payload: { schema: ['PHONE'], data: [[phoneHash(good.phoneE164)]] } });
    const r = (await x.get('/ads-hub/retargeting').expect(200)).body;
    expect(r.audiences[1]).toMatchObject({ kind: 'no_show', enabled: true, onList: 1, ready: 1, left: { noConsent: 3, junk: 1, done: 3 }, error: null });
    expect(r.runs[0]).toMatchObject({ added: 1, removed: 0, total: 1 });
    expect(await AuditLog.countDocuments({ workspaceId: x.wid, action: 'fbads.retargeting_on' })).toBe(1);
    // Nothing new: nothing is sent, and no second audience.
    await syncAllAudiences();
    expect(posts('/users')).toHaveLength(1);
    expect(posts('/customaudiences')).toHaveLength(1);
  });

  it('takes people off at the next sync: opted out, erased, junk, converted, and everybody when switched off', async () => {
    const x = await ready();
    const [a, b, c, d, e] = [await x.missed(), await x.missed(), await x.missed(), await x.missed(), await x.missed()];
    await on(x).expect(200);
    expect(await list(x)).toHaveLength(5);
    await Contact.updateOne({ _id: a._id, workspaceId: x.wid }, { 'consent.status': 'opted_out' });
    await Contact.deleteOne({ _id: b._id, workspaceId: x.wid });
    await x.put(`/ads-hub/leads/${c.id}/junk`, { junk: true, reason: 'fake' }).expect(204);
    await setStageWithEvents(x.wid, { workspaceId: x.wid, _id: d._id }, 'admitted');
    await syncAllAudiences();
    expect(await list(x)).toEqual([phoneHash(e.phoneE164)]);
    expect(posts('/users').at(-1)!.params).toMatchObject({ method: 'DELETE' });
    await x.put('/ads-hub/retargeting/no_show', { enabled: false, days: 90 }).expect(200);
    expect(await RetargetMember.countDocuments({ workspaceId: x.wid })).toBe(0);
  });

  it('keeps trying to remove somebody when Meta does not answer, and says so', async () => {
    const x = await ready();
    const a = await x.missed();
    await on(x).expect(200);
    await Contact.deleteOne({ _id: a._id, workspaceId: x.wid });
    answer = (r) => (r.path.endsWith('/users') ? { status: 500, headers: {}, body: { error: { message: 'Down', code: 2 } } } : null);
    await syncAllAudiences();
    expect(await list(x)).toHaveLength(1);
    expect((await x.get('/ads-hub/retargeting')).body.audiences[1].error).toContain('Down');
    answer = null;
    await syncAllAudiences();
    expect(await RetargetMember.countDocuments({ workspaceId: x.wid })).toBe(0);
  });

  it('can remove a person whose upload got no answer', async () => {
    const x = await ready();
    const a = await x.missed();
    answer = (r) => (r.path.endsWith('/users') ? { status: 500, headers: {}, body: {} } : null);
    expect((await on(x).expect(200)).body.error).toBeTruthy();
    await Contact.updateOne({ _id: a._id, workspaceId: x.wid }, { 'consent.status': 'opted_out' });
    answer = null;
    await syncAllAudiences();
    expect(posts('/users').at(-1)!.params).toMatchObject({ method: 'DELETE', payload: { data: [[phoneHash(a.phoneE164)]] } });
    expect(posts('/customaudiences')).toHaveLength(1);
  });

  it('never uploads a list for a clinic, also not when the panel changes later; the form audience works', async () => {
    const x = await ready('clinic');
    await x.missed();
    expect((await on(x).expect(409)).body.error.code).toBe('NOT_FOR_CLINICS');
    expect((await x.get('/ads-hub/retargeting')).body.audiences[1]).toMatchObject({ blocked: expect.stringContaining('health'), ready: null });
    expect((await x.put('/ads-hub/retargeting/form_dropoff', { enabled: true, days: 30 }).expect(200)).body.error).toContain('No lead form');
    await x.post('/facebook-ads/lead-pages/2001/subscription', { subscribed: true }).expect(200);
    await x.put('/ads-hub/retargeting/form_dropoff', { enabled: true, days: 30 }).expect(200);
    expect(posts('/users')).toHaveLength(0);
    const made = posts('/customaudiences')[0]!.params as { name: string; rule: string; subtype?: string };
    expect(made.subtype).toBeUndefined();
    expect(JSON.parse(made.rule).inclusions.rules[0]).toMatchObject({ event_sources: expect.arrayContaining([{ id: '3001', type: 'lead' }]), retention_seconds: 30 * 86_400, filter: { filters: [{ field: 'event', operator: 'eq', value: 'lead_generation_dropoff' }] } });
    expect(formRule(['1'], 7).exclusions.rules[0]!.filter.filters[0]!.value).toBe('lead_generation_submitted');

    const y = await ready('education');
    await y.missed();
    await on(y).expect(200);
    const { Workspace } = await import('../src/modules/workspaces/workspace.model.js');
    // The app never changes a panel; this checks the second lock.
    await Workspace.collection.updateOne({ _id: y.wid }, { $set: { panel: 'clinic' } });
    await syncAllAudiences();
    expect(await RetargetMember.countDocuments({ workspaceId: y.wid })).toBe(0);
  });

  it('is for the owner and admin, and only knows its own workspace', async () => {
    const x = await ready();
    await x.missed();
    const manager = await signup();
    await addMember(x.owner, x.ws, manager, 'manager');
    await x.get('/ads-hub/retargeting', manager).expect(403);
    await x.put('/ads-hub/retargeting/no_show', { enabled: true, days: 90, confirmed: true }, manager).expect(403);
    const y = await ready();
    expect((await on(y).expect(200)).body.error).toBeNull();
    expect(posts('/users')).toHaveLength(0);
  });
});

describe('Click-to-WhatsApp leads', () => {
  const setup = async (panel = 'education', enabled = true) => {
    const x = await ready(panel);
    await ProviderConnection.create({ workspaceId: x.wid, provider: 'meta', wabaId: `77${x.ws.slice(-6)}`, phoneNumberId: `p${x.ws}`, accessTokenEncrypted: encryptSecret('wa-token'), connectedBy: x.owner.id });
    const save = (on: boolean) => x.put('/ads-hub/sync', { meta: { enabled: false }, google: { enabled: false, actions: {} }, whatsapp: { enabled: on }, formConsent: true, confirmed: true, mapping: panel === 'clinic' ? { visited: 'qualified' } : { counselling: 'qualified', demo: 'booked', admitted: 'converted' } });
    if (panel === 'education' && enabled) await save(true).expect(204);
    const chat = async (v: object = {}, clid: string | null = 'click-1') => {
      const c = await x.contact(v);
      await Message.create({ workspaceId: x.wid, contactId: c._id, direction: 'inbound', type: 'text', content: { text: 'Hi', ...(clid ? { referral: { source_type: 'ad', source_id: '1', ctwa_clid: clid } } : {}) }, status: 'received' });
      resetDomainInterest(x.wid);
      await publishDomainEvents(x.wid, [{ type: 'message.inbound', contactId: c.id, text: 'Hi' }]);
      return c;
    };
    return { ...x, chat, save, sent: () => posts('/events').map((c) => (c.params as { data: Record<string, unknown>[] }).data[0]!) };
  };

  it('is off by default, and then sends the documented event once, with nothing about the person', async () => {
    const off = await setup('education', false);
    await off.chat();
    await tickLeadSync();
    expect(off.sent()).toHaveLength(0);
    const x = await setup();
    const c = await x.chat();
    await x.chat({}, null); // no ad
    await publishDomainEvents(x.wid, [{ type: 'message.inbound', contactId: c.id, text: 'Again' }]);
    await Promise.all([tickLeadSync(), tickLeadSync()]);
    expect(x.sent()).toEqual([{ event_name: 'LeadSubmitted', event_time: expect.any(Number), action_source: 'business_messaging', messaging_channel: 'whatsapp', user_data: { whatsapp_business_account_id: `77${x.ws.slice(-6)}`, ctwa_clid: 'click-1' } }]);
    resetDomainInterest(x.wid);
    for (const s of ['counselling', 'demo', 'admitted']) await setStageWithEvents(x.wid, { workspaceId: x.wid, _id: c._id }, s);
    await tickLeadSync(new Date(Date.now() + 20 * 60_000));
    expect(x.sent().map((e) => e.event_name)).toEqual(['LeadSubmitted', 'QualifiedLead']);
  });

  it('needs the person\'s own consent, and never repeats an unclear answer', async () => {
    const x = await setup();
    await x.chat({ consent: { status: 'unknown' } });
    await tickLeadSync();
    expect(x.sent()).toHaveLength(0);
    expect(await LeadEvent.findOne({ workspaceId: x.wid }).lean()).toMatchObject({ status: 'skipped', reason: expect.stringContaining('No consent') });
    answer = (r) => (r.path.endsWith('/events') ? { status: 500, headers: {}, body: {} } : null);
    const c = await x.chat();
    await tickLeadSync();
    answer = null;
    const ev = (await LeadEvent.findOne({ workspaceId: x.wid, contactId: c._id }).lean())!;
    expect(ev).toMatchObject({ status: 'failed', unclear: true });
    await x.post('/ads-hub/sync/events/retry', { id: String(ev._id) }).expect(409);
    await x.post('/ads-hub/sync/events/retry', {}).expect(200);
    await tickLeadSync(new Date(Date.now() + DAY));
    expect(x.sent()).toHaveLength(1);
  });

  it('names the missing permission, and a clinic tells only that a chat began', async () => {
    const x = await setup('clinic');
    answer = (r) => (r.path.endsWith('/dataset') ? { status: 403, headers: {}, body: { error: { message: 'Nope', code: 200 } } } : null);
    expect((await x.save(true).expect(422)).body.error.message).toContain('whatsapp_business_manage_events');
    answer = null;
    await x.save(true).expect(204);
    const c = await x.chat();
    resetDomainInterest(x.wid);
    await setStageWithEvents(x.wid, { workspaceId: x.wid, _id: c._id }, 'visited');
    await tickLeadSync();
    expect(x.sent().map((e) => e.event_name)).toEqual(['LeadSubmitted']);
  });
});
