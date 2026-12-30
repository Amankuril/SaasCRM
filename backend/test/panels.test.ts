import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearPlatformSettingsCache } from '../src/modules/admin/admin.service.js';
import { User } from '../src/modules/auth/user.model.js';
import { Subscription } from '../src/modules/billing/billing.model.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { createInvoice, feeLinkPaid } from '../src/modules/fees/fees.service.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const make = async (u: TestUser, panel?: string) => (await api().post('/api/workspaces').set(auth(u)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', ...(panel ? { panel } : {}) }).expect(201)).body.workspace as { id: string; panel: string };
const status = async (id: string) => (await Subscription.findOne({ workspaceId: id }).lean())!.status;
async function admin() {
  const a = await signup();
  await User.updateOne({ _id: a.id }, { isPlatformAdmin: true });
  return a;
}
async function buy(u: TestUser, ws: string, planCode: string) {
  const base = `/api/workspaces/${ws}/billing`;
  const c = await api().post(`${base}/checkout`).set(auth(u)).send({ planCode, cycle: 'monthly' }).expect(200);
  await api().post(`${base}/sandbox/complete`).set(auth(u)).send({ providerSubscriptionId: c.body.providerSubscriptionId, outcome: 'success' }).expect(200);
  return (await api().get(base).set(auth(u)).expect(200)).body;
}
beforeEach(() => clearPlatformSettingsCache());

describe('panels', () => {
  it('without a choice a business gets the app as it was', async () => {
    const u = await signup();
    const ws = await make(u);
    expect(ws.panel).toBe('general');
    await Workspace.collection.updateOne({ _id: new Types.ObjectId(ws.id) }, { $unset: { panel: '' } });
    const old = await api().get(`/api/workspaces/${ws.id}`).set(auth(u)).expect(200);
    expect(old.body.workspace.panel).toBe('general');
    const billing = await api().get(`/api/workspaces/${ws.id}/billing`).set(auth(u)).expect(200);
    expect(billing.body.plans.map((p: { code: string }) => p.code)).toEqual(['starter', 'growth', 'pro']);
    await api().get(`/api/workspaces/${ws.id}/fees/invoices`).set(auth(u)).expect(403);
  });

  it('gives the trial to the first panel only, and follows the admin switch', async () => {
    const u = await signup();
    const first = await make(u, 'education');
    const second = await make(u, 'clinic');
    expect([await status(first.id), await status(second.id)]).toEqual(['trialing', 'unpaid']);

    await api().patch('/api/admin/settings').set(auth(await admin())).send({ freeTrialEnabled: false }).expect(200);
    const late = await make(await signup(), 'education');
    expect(await status(late.id)).toBe('unpaid');
    // A trial that is already running goes on.
    expect((await api().get(`/api/workspaces/${first.id}`).set(auth(u)).expect(200)).body.subscription).toMatchObject({ status: 'trialing', access: true });
  });

  it('sells each panel its own plans, with a discount on the second one', async () => {
    const u = await signup();
    const edu = await make(u, 'education');
    const clinic = await make(u, 'clinic');
    const before = (await api().get(`/api/workspaces/${edu.id}/billing`).set(auth(u)).expect(200)).body;
    expect(before.plans.map((p: { code: string; priceMonthly: number }) => [p.code, p.priceMonthly])).toEqual([['edu_starter', 199_900], ['edu_growth', 399_900], ['edu_pro', 799_900]]);
    await api().post(`/api/workspaces/${edu.id}/billing/checkout`).set(auth(u)).send({ planCode: 'clinic_starter', cycle: 'monthly' }).expect(400);

    expect((await buy(u, edu.id, 'edu_growth')).invoices[0].amount).toBe(399_900);
    const paid = await buy(u, clinic.id, 'clinic_growth');
    expect(paid.subscription).toMatchObject({ status: 'active', discountPct: 20 });
    expect(paid.invoices[0].amount).toBe(279_920);
  });

  it('lets the admin change the price of one panel', async () => {
    const a = await admin();
    await api().patch('/api/admin/plans/edu_starter').set(auth(a)).send({ priceMonthly: 149_900 }).expect(200);
    const u = await signup();
    const edu = await make(u, 'education');
    expect((await api().get(`/api/workspaces/${edu.id}/billing`).set(auth(u))).body.plans[0].priceMonthly).toBe(149_900);
  });

  it('says before sign-up whether the next panel starts free', async () => {
    const u = await signup();
    const offer = async () => (await api().get('/api/workspaces/offer').set(auth(u)).expect(200)).body;
    expect(await offer()).toMatchObject({ trial: true });
    expect((await offer()).trialDays).toBeGreaterThan(0);
    await make(u, 'education');
    expect(await offer()).toMatchObject({ trial: false });
  });

  it('counts what panels really pay in the admin numbers, and lists those not paid yet', async () => {
    const a = await admin();
    const before = (await api().get('/api/admin/stats').set(auth(a)).expect(200)).body;
    const u = await signup();
    const edu = await make(u, 'education');
    const clinic = await make(u, 'clinic');
    const listed = async () => (await api().get('/api/admin/workspaces?unpaid=true&panel=clinic').set(auth(a)).expect(200)).body.workspaces.map((w: { id: string }) => w.id);
    expect(await listed()).toContain(clinic.id);
    await buy(u, edu.id, 'edu_growth');
    await buy(u, clinic.id, 'clinic_growth');
    expect(await listed()).not.toContain(clinic.id);
    const after = (await api().get('/api/admin/stats').set(auth(a)).expect(200)).body;
    expect(after.mrr - before.mrr).toBe(399_900 + 279_920);
    const revenue = (await api().get('/api/admin/revenue').set(auth(a)).expect(200)).body;
    expect(revenue.mrr).toBe(after.mrr);
  });

  it('keeps staff inside their part of the app', async () => {
    const owner = await signup();
    const edu = await make(owner, 'education');
    const teacher = await signup();
    await addMember(owner, edu.id, teacher, 'teacher');
    await api().get(`/api/workspaces/${edu.id}`).set(auth(teacher)).expect(200);
    for (const path of ['contacts', 'conversations', 'fees/invoices', 'dashboard', 'files', 'members']) await api().get(`/api/workspaces/${edu.id}/${path}`).set(auth(teacher)).expect(403);
    // Clinic parts do not exist in Education, for anyone; and outsiders see nothing.
    await api().get(`/api/workspaces/${edu.id}/practice`).set(auth(owner)).expect(403);
    await api().get(`/api/workspaces/${edu.id}/fees/invoices`).set(auth(await signup())).expect(404);
    await api().post(`/api/workspaces/${edu.id}/invitations`).set(auth(owner)).send({ email: 'd@example.com', role: 'doctor' }).expect(400);
  });
});

describe('fees', () => {
  let u: TestUser;
  let id: string;
  let bill: string;
  const url = (p = '') => `/api/workspaces/${id}/fees/invoices/${bill}${p}`;
  const pay = (amount: number, key: string) => api().post(url('/payments')).set(auth(u)).send({ amount, method: 'cash', key });
  beforeEach(async () => {
    u = await signup();
    id = (await make(u, 'education')).id;
    const ws = (await Workspace.findById(id))!;
    bill = (await createInvoice(ws, { subjectType: 'student', subjectId: new Types.ObjectId(), subjectName: 'Asha', contactId: null, title: 'Term 1', items: [{ name: 'Fee', quantity: 1, price: 100_000 }], dueDate: '2020-01-01', by: null, userId: null })).id as string;
  });

  it('counts part payments once and never takes more than is due', async () => {
    const a = await pay(40_000, 'form-0001').expect(201);
    expect(a.body.invoice).toMatchObject({ paid: 40_000, balance: 60_000, status: 'partial', overdue: true });
    expect((await pay(40_000, 'form-0001').expect(201)).body.invoice.paid).toBe(40_000);
    await pay(60_001, 'form-0002').expect(400);
    const both = await Promise.all([pay(60_000, 'form-0003'), pay(60_000, 'form-0004')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await api().get(url()).set(auth(u))).body.invoice).toMatchObject({ status: 'paid', paid: 100_000, balance: 0 });
    const s = (await api().get(`/api/workspaces/${id}/fees/summary`).set(auth(u)).expect(200)).body;
    expect(s).toMatchObject({ due: { total: 0 }, collected: { today: 100_000, byMethod: { cash: 100_000 } } });
  });

  it('lists the installments made together, in order of date', async () => {
    const ws = (await Workspace.findById(id))!;
    const sourceId = new Types.ObjectId();
    for (const dueDate of ['2030-03-01', '2030-01-01']) await createInvoice(ws, { subjectType: 'student', subjectId: new Types.ObjectId(), subjectName: 'Asha', contactId: null, title: dueDate, items: [{ name: 'Fee', quantity: 1, price: 100 }], dueDate, sourceId, by: null, userId: null });
    const r = await api().get(`/api/workspaces/${id}/fees/invoices?sourceId=${sourceId}`).set(auth(u)).expect(200);
    expect(r.body.invoices.map((i: { title: string }) => i.title)).toEqual(['2030-01-01', '2030-03-01']);
  });

  it('refunds at most what was paid', async () => {
    await pay(40_000, 'form-0001').expect(201);
    await api().post(url('/cancel')).set(auth(u)).expect(409);
    const back = (amount: number, key: string) => api().post(url('/refunds')).set(auth(u)).send({ amount, method: 'cash', key });
    await back(50_000, 'back-0001').expect(400);
    expect((await back(40_000, 'back-0002').expect(201)).body.invoice).toMatchObject({ status: 'refunded', balance: 0 });
  });

  it('makes the amount due again when a payment was entered by mistake', async () => {
    await pay(40_000, 'form-0001').expect(201);
    const undo = (key: string) => api().post(url('/refunds')).set(auth(u)).send({ amount: 40_000, method: 'cash', key, mistake: true });
    expect((await undo('undo-0001').expect(201)).body.invoice).toMatchObject({ status: 'open', paid: 0, refunded: 0, balance: 100_000 });
    expect((await undo('undo-0001').expect(201)).body.invoice).toMatchObject({ status: 'open', balance: 100_000 });
    await undo('undo-0002').expect(400);
    expect((await pay(100_000, 'form-0002').expect(201)).body.invoice).toMatchObject({ status: 'paid', balance: 0 });
    const s = (await api().get(`/api/workspaces/${id}/fees/summary`).set(auth(u)).expect(200)).body;
    expect(s.collected.today).toBe(100_000);
  });

  it('records a paid link once, however often it is reported', async () => {
    await FeeInvoice.updateOne({ _id: bill, workspaceId: id }, { $push: { links: { id: 'plink_1', url: 'https://rzp.io/1', amount: 100_000, at: new Date() } } });
    const wsId = new Types.ObjectId(id);
    await Promise.all([feeLinkPaid(wsId, 'plink_1', 'pay_1'), feeLinkPaid(wsId, 'plink_1', 'pay_1')]);
    await feeLinkPaid(wsId, 'plink_1', null);
    expect(await FeePayment.countDocuments({ workspaceId: id })).toBe(1);
    expect(await FeeInvoice.findOne({ _id: bill, workspaceId: id }).lean()).toMatchObject({ status: 'paid', paid: 100_000 });
  });

  it('is part of Growth and above', async () => {
    await buy(u, id, 'edu_starter');
    expect((await pay(100, 'form-0001').expect(402)).body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    await api().get(url()).set(auth(u)).expect(200);
  });
});
