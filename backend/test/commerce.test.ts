import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { processCatalogSync } from '../src/modules/commerce/catalog.service.js';
import { Order, Product } from '../src/modules/commerce/commerce.model.js';
import { commerceTick } from '../src/modules/commerce/commerce.tick.js';
import { formatMoney, metaPrice, toMinor } from '../src/modules/commerce/money.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { setWhatsAppProvider, type OutboundMessage } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider, inboundButtonPayload } from './fakeProvider.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

const PHONE_ID = '1234567890123';
const CUSTOMER = '919812345678';
const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const skip = { skipTenantScope: true };
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
let base: string;
let n = 0;

beforeEach(async () => {
  fake = new FakeProvider();
  setWhatsAppProvider(fake);
  owner = await signup();
  ws = (await createWorkspace(owner)).id;
  base = `/api/workspaces/${ws}`;
  await api().put(`${base}/whatsapp/connection`).set(auth(owner)).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  vi.restoreAllMocks();
});

const get = (p: string, u = owner) => api().get(`${base}${p}`).set(auth(u));
const post = (p: string, b: object = {}, u = owner) => api().post(`${base}${p}`).set(auth(u)).send(b);
const patch = (p: string, b: object, u = owner) => api().patch(`${base}${p}`).set(auth(u)).send(b);
const messages = () => fake.sent.map((s) => s.message);
const last = () => messages().at(-1) as OutboundMessage & Record<string, unknown>;
const addProduct = async (over: object = {}) => (await post('/catalog/products', { sku: 'TEA-1', name: 'Masala tea', price: 199.5, stock: 5, images: ['https://cdn.example.com/tea.jpg'], ...over }).expect(201)).body.product as { id: string };

async function webhook(payload: unknown) {
  const body = JSON.stringify(payload);
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', `sha256=${createHmac('sha256', env.META_APP_SECRET!).update(body).digest('hex')}`).send(body).expect(200);
}
const inbound = (message: object) => webhook({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, contacts: [{ wa_id: CUSTOMER, profile: { name: 'Ravi' } }], messages: [{ from: CUSTOMER, timestamp: String(Math.floor(Date.now() / 1000)), ...message }] } }] }] });
const cart = (id = `wamid.cart.${n++}`, quantity = 2) => inbound({ id, type: 'order', order: { catalog_id: '111222333444', text: 'Less sugar', product_items: [{ product_retailer_id: 'TEA-1', quantity, item_price: 199.5, currency: 'INR' }] } });
const orders = async () => (await get('/orders').expect(200)).body.orders as { id: string; number: string; total: number; status: string; address: string; payment: { method: string; status: string; linkUrl: string }; items: { name: string; short: boolean }[]; history: { text: string }[] }[];

describe('money', () => {
  it('keeps exact amounts in every currency', () => {
    expect(toMinor(19.99, 'INR')).toBe(1999);
    expect(toMinor(500, 'JPY')).toBe(500);
    expect(toMinor(1.005, 'KWD')).toBe(1005);
    expect(metaPrice(19950, 'INR')).toBe('199.50 INR');
    expect(formatMoney(12345600, 'INR')).toBe('₹1,23,456');
  });
});

describe('catalog', () => {
  it('adds products, checks them, and sends them to the Meta catalog', async () => {
    await addProduct();
    await post('/catalog/products', { sku: 'TEA-1', name: 'Again', price: 1 }).expect(400);
    await post('/catalog/products', { name: 'Sale', price: 10, salePrice: 12 }).expect(400);
    await post('/catalog/products', { sku: 'NOPIC', name: 'No photo', price: 10 }).expect(201);
    await post('/catalog/connect', { catalogId: '111222333444' }).expect(200);

    expect(fake.catalogRequests[0]).toMatchObject([{ method: 'UPDATE', item: { id: 'TEA-1', price: '199.50 INR', availability: 'in stock', images: ['https://cdn.example.com/tea.jpg'] } }]);
    fake.batchErrors = [];
    await commerceTick();
    const list = (await get('/catalog/products').expect(200)).body.products as { sku: string; sync: { status: string; error: string } }[];
    expect(Object.fromEntries(list.map((p) => [p.sku, p.sync.status]))).toEqual({ 'TEA-1': 'synced', NOPIC: 'error' });
    expect(list.find((p) => p.sku === 'NOPIC')!.sync.error).toContain('photo');
  });

  it('shows why Meta rejected a product, and removes deleted ones from Meta', async () => {
    const p = await addProduct();
    fake.batchErrors = [{ id: 'TEA-1', message: 'Image too small' }];
    await post('/catalog/connect', { catalogId: '111222333444' }).expect(200);
    await commerceTick();
    expect((await get('/catalog/products').expect(200)).body.products[0].sync).toEqual({ status: 'error', error: 'Image too small' });
    await post('/catalog/products/delete', { ids: [p.id] }).expect(200);
    expect((await get('/catalog/products').expect(200)).body.total).toBe(0);
    await processCatalogSync({ workspaceId: ws });
    expect(fake.catalogRequests.at(-1)).toEqual([{ method: 'DELETE', id: 'TEA-1' }]);
    expect(await Product.countDocuments({}).setOptions(skip)).toBe(0);
    // The SKU is free again.
    await addProduct();
  });

  it('imports a file: adds, updates by SKU, reports bad rows and keeps photos', async () => {
    await addProduct();
    const rows = [{ sku: 'TEA-1', name: 'Masala tea 500g', price: '₹ 249.00', stock: '9' }, { sku: 'COF-1', name: 'Coffee', price: '1,299', images: 'https://cdn.example.com/a.jpg, https://cdn.example.com/b.jpg' }, { name: 'No price', price: '' }];
    const r = await post('/catalog/products/import', { rows }).expect(200);
    expect(r.body).toMatchObject({ created: 1, updated: 1, errors: [{ row: 4 }] });
    const list = (await get('/catalog/products').expect(200)).body.products as { sku: string; price: number; images: string[] }[];
    expect(list.find((p) => p.sku === 'TEA-1')).toMatchObject({ price: 249, images: ['https://cdn.example.com/tea.jpg'] });
    expect(list.find((p) => p.sku === 'COF-1')).toMatchObject({ price: 1299 });
    expect(list.find((p) => p.sku === 'COF-1')!.images).toHaveLength(2);
  });

  it('sends one product, several, or the whole catalog from a chat', async () => {
    await addProduct();
    await addProduct({ sku: 'COF-1', name: 'Coffee', category: 'Coffee' });
    await post('/catalog/send', { to: CUSTOMER, skus: ['TEA-1'] }).expect(409);
    await post('/catalog/connect', { catalogId: '111222333444' }).expect(200);
    await inbound({ id: 'wamid.hi', type: 'text', text: { body: 'hi' } });
    await post('/catalog/send', { to: CUSTOMER, skus: ['TEA-1'], text: 'Fresh' }).expect(202);
    expect(last()).toMatchObject({ type: 'product', productId: 'TEA-1', catalogId: '111222333444', body: 'Fresh' });
    await post('/catalog/send', { to: CUSTOMER, skus: ['TEA-1', 'COF-1'] }).expect(202);
    expect(last()).toMatchObject({ type: 'products', sections: [{ title: 'Products', productIds: ['TEA-1'] }, { title: 'Coffee', productIds: ['COF-1'] }] });
    await post('/catalog/send', { to: CUSTOMER }).expect(202);
    expect(last()).toMatchObject({ type: 'catalog' });
    await post('/catalog/send', { to: CUSTOMER, skus: ['GONE'] }).expect(400);
  });
});

describe('orders', () => {
  it('turns a WhatsApp cart into an order and tracks it to delivered', async () => {
    await addProduct();
    await cart('wamid.cart.once');
    await cart('wamid.cart.once');
    const [o, ...rest] = await orders();
    expect(rest).toHaveLength(0);
    expect(o).toMatchObject({ number: '#1001', total: 399, status: 'new', items: [{ name: 'Masala tea', short: false }], payment: { method: 'cod', status: 'unpaid' } });
    expect((await Product.findOne({ sku: 'TEA-1' }).setOptions(skip))!.stock).toBe(3);
    expect(messages()).toMatchObject([{ type: 'text', text: expect.stringContaining('2 × Masala tea: ₹399') }, { type: 'address_request', country: 'IN' }]);

    await inbound({ id: 'wamid.addr', type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { name: 'address_message', response_json: JSON.stringify({ values: { name: 'Ravi', address: '12 MG Road', city: 'Indore', in_pin_code: '452001' } }) } } });
    expect((await orders())[0]!.address).toBe('Ravi, 12 MG Road, Indore, 452001');

    await patch(`/orders/${o!.id}`, { status: 'shipped', trackingUrl: 'https://track.example.com/1' }).expect(200);
    expect(last()).toMatchObject({ type: 'text', text: 'Your order #1001 is on the way. Track it here: https://track.example.com/1' });
    await patch(`/orders/${o!.id}`, { status: 'delivered', notify: false }).expect(200);
    expect(last().text).toContain('on the way');
    await patch(`/orders/${o!.id}`, { paymentStatus: 'paid' }).expect(200);
    expect((await orders())[0]).toMatchObject({ status: 'delivered', payment: { status: 'paid' } });
  });

  it('flags items that are out of stock and returns stock on cancel', async () => {
    await addProduct({ stock: 3 });
    await cart(undefined, 2);
    await cart(undefined, 2);
    const [second, first] = await orders();
    expect([first!.items[0]!.short, second!.items[0]!.short]).toEqual([false, true]);
    await patch(`/orders/${first!.id}`, { status: 'cancelled' }).expect(200);
    await patch(`/orders/${second!.id}`, { status: 'cancelled' }).expect(200);
    expect((await Product.findOne({ sku: 'TEA-1' }).setOptions(skip))!.stock).toBe(3);
    await patch(`/orders/${first!.id}`, { status: 'new' }).expect(409);
  });

  it('uses the chosen template once the 24-hour window is closed', async () => {
    await cart();
    const [o] = await orders();
    await Contact.updateMany({}, { $set: { lastInboundAt: new Date(Date.now() - 48 * 3_600_000) } }).setOptions(skip);
    await patch(`/orders/${o!.id}`, { status: 'confirmed' }).expect(200);
    expect((await orders())[0]!.history.at(-1)!.text).toContain('no template is chosen');
    const t = await MessageTemplate.create({ workspaceId: ws, name: 'order_packed', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}, order {{2}} is packed.' }] });
    await patch('/catalog/settings', { updates: { packed: { enabled: true, text: 'Packed', templateId: t.id } } }).expect(200);
    await patch(`/orders/${o!.id}`, { status: 'packed' }).expect(200);
    expect(last()).toMatchObject({ type: 'template', template: { name: 'order_packed', bodyParams: ['Ravi', '#1001'] } });
  });

  it('takes an online payment through Razorpay with the business’s own keys', async () => {
    const calls: { url: string; auth: string; body: Record<string, unknown> }[] = [];
    let paid = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const h = init!.headers as Record<string, string>;
      calls.push({ url: String(url), auth: Buffer.from(h.Authorization!.slice(6), 'base64').toString(), body: JSON.parse(String(init!.body ?? '{}')) });
      return new Response(JSON.stringify({ id: 'plink_1', short_url: 'https://rzp.io/i/x', status: paid ? 'paid' : 'created', payments: paid ? [{ payment_id: 'pay_1' }] : null }), { status: h.Authorization!.length < 20 ? 401 : 200 });
    });
    const saved = await patch('/catalog/settings', { online: 'razorpay', razorpayKeyId: 'rzp_test_1', razorpaySecret: 'very-secret' }).expect(200);
    expect(JSON.stringify(saved.body)).not.toContain('very-secret');
    await cart();
    const [o] = await orders();
    expect(messages()[0]).toMatchObject({ type: 'buttons', buttons: [{ title: 'Pay online' }, { title: 'Cash on delivery' }] });
    await webhook(inboundButtonPayload(PHONE_ID, { id: 'wamid.pay', from: CUSTOMER, buttonId: `order-pay:${o!.id}:online`, title: 'Pay online' }));
    expect(calls.at(-1)).toMatchObject({ auth: 'rzp_test_1:very-secret', body: { amount: 39900, currency: 'INR', notify: { sms: false, email: false } } });
    expect(last()).toMatchObject({ type: 'cta_url', url: 'https://rzp.io/i/x' });

    const body = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1' } }, payment: { entity: { id: 'pay_1' } } } });
    const hook = (sig: string) => api().post(`/api/webhooks/commerce/razorpay/${ws}`).set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).send(body);
    await hook('00').expect(401);
    await hook(createHmac('sha256', saved.body.razorpay.webhookSecret).update(body).digest('hex')).expect(200);
    await hook(createHmac('sha256', saved.body.razorpay.webhookSecret).update(body).digest('hex')).expect(200);
    expect((await orders())[0]!.payment.status).toBe('paid');
    expect(messages().filter((m) => m.type === 'text' && m.text.includes('We received your payment'))).toHaveLength(1);

    // No webhook at all: our own check finds the payment.
    await Order.updateMany({}, { $set: { 'payment.status': 'unpaid' } }).setOptions(skip);
    paid = true;
    await commerceTick();
    expect((await orders())[0]!.payment.status).toBe('paid');
  });

  it('keeps payment keys for owner and admins, and orders inside their workspace', async () => {
    const [manager, analyst, stranger] = [await signup(), await signup(), await signup()];
    await addMember(owner, ws, manager, 'manager');
    await addMember(owner, ws, analyst, 'analyst');
    await patch('/catalog/settings', { razorpayKeyId: 'x' }, manager).expect(403);
    await patch('/catalog/settings', { codEnabled: false }, manager).expect(200);
    await cart();
    const [o] = await orders();
    await patch(`/orders/${o!.id}`, { status: 'confirmed' }, analyst).expect(403);
    const other = await createWorkspace(stranger);
    await api().get(`/api/workspaces/${other.id}/orders/${o!.id}`).set(auth(stranger)).expect(404);
  });
});
