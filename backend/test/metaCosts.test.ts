import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { MetaCloudProvider } from '../src/modules/whatsapp/provider/metaCloud.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { api, createWorkspace, signup } from './helpers.js';
import { vi } from 'vitest';

let fake: FakeProvider;
beforeEach(() => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const dayIST = (back: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - back * DAY));
/** Midnight in India, the way Meta reports a day of an account set to IST. */
const point = (day: string, category: string, volume: number, cost: number | null, extra: object = {}) => {
  const start = new Date(new Date(`${day}T00:00:00Z`).getTime() - 330 * 60_000);
  return { start, end: new Date(start.getTime() + DAY), phone: '919800000001', country: 'IN', type: 'regular', category, volume, cost, ...extra };
};

async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}/reports/meta-costs`;
  return { ws, as, base, connect: () => api().put(`/api/workspaces/${ws.id}/whatsapp/connection`).set(as).send({ wabaId: '9998887776665', phoneNumberId: '1112223334445', accessToken: 'EAAG-test-access-token-0123456789' }).expect(200) };
}

describe('Meta charges', () => {
  it('shows daily cost by category, country and number, and shares it over templates', async () => {
    const ctx = await setup();
    expect((await api().get(ctx.base).set(ctx.as).expect(200)).body.connected).toBe(false);
    await ctx.connect();
    const [d1, d2] = [dayIST(5), dayIST(6)];
    fake.pricingPoints = [
      point(d1, 'marketing', 10, 8),
      point(d2, 'marketing', 10, 9),
      point(d1, 'utility', 5, 0.5),
      point(d1, 'marketing', 2, 7, { country: 'AE' }),
      point(d1, 'service', 30, 0, { type: 'free_customer_service' }),
    ];
    const template = await MessageTemplate.create({ workspaceId: ctx.ws.id, name: 'offer', language: 'en', category: 'MARKETING', status: 'APPROVED', components: [] });
    const contact = await Contact.create({ workspaceId: ctx.ws.id, phoneE164: '+919811112222' });
    const send = (billable: boolean) => Message.create({ workspaceId: ctx.ws.id, contactId: contact._id, direction: 'outbound', type: 'template', status: 'delivered', templateId: template._id, pricing: { billable, type: 'regular', category: 'marketing', market: 'IN' }, createdAt: new Date(`${d1}T06:00:00Z`) });
    await send(true);
    await send(true);
    await send(false);

    const { body } = await api().get(`${ctx.base}?from=${d2}&to=${d1}`).set(ctx.as).expect(200);
    expect(body).toMatchObject({ connected: true, currency: 'INR', costAvailable: true, error: null, missingDays: 0, totals: { cost: 24.5, volume: 57, paid: 27, free: 30 } });
    expect(body.series.map((p: { date: string; cost: number }) => [p.date, p.cost])).toEqual([[d2, 9], [d1, 15.5]]);
    expect(body.byCategory[0]).toMatchObject({ key: 'marketing', volume: 22, cost: 24 });
    expect(body.byCountry.map((c: { key: string }) => c.key)).toEqual(['IN', 'AE']);
    expect(body.byNumber).toEqual([expect.objectContaining({ label: '+919800000001', cost: 24.5 })]);
    // Two charged messages at that day's Indian marketing average (8 / 10).
    expect(body.byTemplate).toEqual([expect.objectContaining({ label: 'offer (en)', volume: 2, cost: 1.6 })]);

    const csv = await api().get(`${ctx.base}/export?from=${d2}&to=${d1}`).set(ctx.as).expect(200);
    expect(csv.text).toContain('Total,57,24.50');
  });

  it('says when Meta sends no cost, and keeps old figures when Meta fails', async () => {
    const ctx = await setup();
    await ctx.connect();
    const day = dayIST(1);
    fake.pricingPoints = [point(day, 'marketing', 4, null)];
    const range = `from=${day}&to=${day}`;
    expect((await api().get(`${ctx.base}?${range}`).set(ctx.as).expect(200)).body).toMatchObject({ costAvailable: false, withoutCost: 4 });
    fake.pricingError = new Error('Meta is down');
    const { body } = await api().post(`${ctx.base}/refresh?${range}`).set(ctx.as).expect(200);
    expect(body).toMatchObject({ error: 'Meta is down', totals: { volume: 4 } });
  });

  it('asks Meta for pricing_analytics, not the retired conversation_analytics', async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      urls.push(decodeURIComponent(String(url)));
      return new Response(JSON.stringify({ id: '1', pricing_analytics: { data: [{ data_points: [{ start: 1749193200, end: 1749279600, country: 'IN', tier: '0:750000', pricing_type: 'REGULAR', pricing_category: 'MARKETING', volume: 2, cost: 4.6 }] }] } }), { status: 200 });
    });
    const points = await new MetaCloudProvider().getPricingAnalytics({ wabaId: '1', phoneNumberId: '2', accessToken: 't' }, { start: new Date(1749193200_000), end: new Date(1749279600_000) });
    expect(points).toEqual([expect.objectContaining({ country: 'IN', type: 'regular', category: 'marketing', volume: 2, cost: 4.6 })]);
    expect(urls[0]).toContain('/1?fields=pricing_analytics.start(1749193200).end(1749279600).granularity(DAILY).dimensions(PRICING_CATEGORY,PRICING_TYPE,COUNTRY,PHONE)');
  });
});
