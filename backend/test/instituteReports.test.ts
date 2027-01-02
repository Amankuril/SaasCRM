import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BookingSettings } from '../src/modules/appointments/clinic.model.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Batch, Enquiry } from '../src/modules/education/education.model.js';
import { FbLead } from '../src/modules/fbads/fbleads.model.js';
import { afterCall } from '../src/modules/panelAutomations/calls.service.js';
import { PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { RmCall, RmEmployee } from '../src/modules/rmdialer/rm.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { FAR, as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let i: Institute;
let n = 0;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

const KINDS = ['admission', 'student', 'finance', 'teacher', 'communication', 'counselling', 'marketing'];
type Report = { tiles: { key: string; value: number | null }[]; tables: { key: string; rows: Record<string, unknown>[] }[] };
const report = async (kind: string, q = '', who = i.owner) => (await i.get(`/institute-reports/${kind}${q}`, who).expect(200)).body as Report;
const tile = (r: Report, key: string) => r.tiles.find((t) => t.key === key)?.value;
const table = (r: Report, key: string) => r.tables.find((t) => t.key === key)!.rows;

const enquiry = async (ownerId: string | null, more: object = {}) => {
  const c = await Contact.create({ workspaceId: i.ws, phoneE164: `+9196${String(30_000_000 + ++n)}`, name: `Lead ${n}`, source: 'manual', lastInboundAt: FAR });
  const e = await Enquiry.create({ workspaceId: i.ws, contactId: c._id, source: 'walk_in', ownerId, stage: 'new', status: 'open', openKey: `k${n}`, ...more });
  return { c, e };
};
const call = (who: string, contactId: Types.ObjectId, more: object = {}) => RmCall.create({ workspaceId: i.ws, rmCallId: `c${++n}`, contactId, callAt: new Date(), connected: true, durationSeconds: 120, employee: { id: who, name: who }, ...more });

describe('who may read which report', () => {
  it('follows the permission of its subject', async () => {
    const people = { teacher: await i.join('teacher'), accountant: await i.join('accountant'), principal: await i.join('principal'), counsellor: await i.join('counsellor') };
    const may = async (role: keyof typeof people) => (await i.get('/institute-reports', people[role]).expect(200)).body.kinds as string[];
    expect((await i.get('/institute-reports').expect(200)).body.kinds).toEqual(KINDS);
    expect(await may('teacher')).toEqual([]);
    expect(await may('accountant')).toEqual(['finance']);
    expect(await may('principal')).toEqual(['admission', 'student', 'teacher']);
    expect(await may('counsellor')).toEqual(['counselling']);
    for (const k of KINDS) await i.get(`/institute-reports/${k}`, people.teacher).expect(403);
    for (const k of ['admission', 'finance', 'marketing']) await i.get(`/institute-reports/${k}`, people.counsellor).expect(403);
  });
  it('shows a principal no enquiries', async () => {
    await enquiry(null);
    const r = await report('admission', '', await i.join('principal'));
    expect(tile(r, 'enquiries')).toBeUndefined();
    expect(r.tables.map((t) => t.key)).toEqual(['trend']);
  });
});

describe('numbers', () => {
  it('counts conversion among the enquiries of the period, not admissions without an enquiry', async () => {
    const b = await i.batch();
    await i.student(b);
    await i.student(b, 'Ravi');
    await enquiry(null);
    await enquiry(null, { status: 'admitted', stage: 'admitted', closedAt: new Date() });
    const r = await report('admission');
    expect(tile(r, 'conversion')).toBeLessThanOrEqual(100);
    const sources = table(r, 'source') as { enquiries: number; admitted: number }[];
    const sum = (k: 'enquiries' | 'admitted') => sources.reduce((a, x) => a + x[k], 0);
    expect(tile(r, 'conversion')).toBe(Math.round((sum('admitted') / sum('enquiries')) * 100));
  });
  it('shows no conversion, rather than 0%, when nobody asked', async () => {
    expect(tile(await report('admission'), 'conversion')).toBeNull();
    const people = table(await report('counselling'), 'people') as { conversion: number | null }[];
    expect(people.every((p) => p.conversion === null)).toBe(true);
  });
  it('works for a batch saved before leave cover existed', async () => {
    const b = await i.batch(i.owner.id);
    await Batch.collection.updateOne({ _id: new Types.ObjectId(b.id) }, { $unset: { cover: '' } });
    // One class a day for the 30 days a report covers by itself.
    expect(tile(await report('teacher'), 'classes')).toBe(30);
    await i.get('/dashboard').expect(200);
    expect((await i.get('/today').expect(200)).body.classes).toHaveLength(1);
  });
  it('has the same numbers as the dashboard', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    await i.post(`/students/${s.id}/charges`, { title: 'January', amount: 500_000, dueDate: '2026-12-01' }).expect(201);
    const bill = (await api().get(`/api/workspaces/${i.ws}/fees/invoices?subjectId=${s.id}`).set(as(i.owner)).expect(200)).body.invoices[0].id as string;
    await api().post(`/api/workspaces/${i.ws}/fees/invoices/${bill}/payments`).set(as(i.owner)).send({ amount: 200_000, method: 'upi', key: 'form-0001' }).expect(201);
    await enquiry(null, { status: 'lost', closedAt: new Date(), lostReason: 'Too far' });
    const finance = await report('finance');
    expect(['collected', 'refunds', 'net', 'pending', 'overdue'].map((k) => tile(finance, k))).toEqual([200_000, 0, 200_000, 300_000, 300_000]);
    expect(table(finance, 'methods')).toMatchObject([{ method: 'UPI', in: 200_000 }]);
    expect(table(finance, 'overdue')).toMatchObject([{ name: 'Asha', left: 300_000 }]);
    const sum = table(finance, 'trend').reduce((t, r) => t + Number(r.in), 0);
    expect(sum).toBe(200_000);
    const admission = await report('admission');
    expect(table(admission, 'reasons')).toEqual([{ reason: 'Too far', count: 1 }]);
    expect(tile(admission, 'lost')).toBe(1);
    const student = await report('student');
    expect(table(student, 'batches')).toMatchObject([{ batch: 'Batch A', students: 1 }]);
    // Another branch has nothing of this.
    const branch = (await i.post('/branches', { name: 'North' }).expect(201)).body.branch.id as string;
    expect(tile(await report('finance', `?branchId=${branch}`), 'collected')).toBe(0);
  });

  it('counts the classes of a teacher from the timetable, without holidays', async () => {
    const teacher = await i.join('teacher');
    await i.batch(teacher.id);
    const to = await i.today();
    const q = `?from=${to}&to=${to}`;
    expect(table(await report('teacher', q), 'teachers')).toMatchObject([{ batches: 1, classes: 1, hours: 1, marked: 0 }]);
    const e = (await i.post('/events', { title: 'Holi', type: 'holiday', from: to, to }).expect(201)).body.event.id as string;
    await i.post(`/events/${e}/publish`, { tell: false }).expect(200);
    expect(table(await report('teacher', q), 'teachers')).toMatchObject([{ classes: 0, marked: null }]);
  });

  it('follows a campaign from lead to fees', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const user = await i.join('counsellor');
    await RmEmployee.create({ workspaceId: i.ws, rmUserId: 'r1', name: 'A', userId: user.id });
    const won = await enquiry(user.id, { source: 'facebook_ad', status: 'admitted', studentId: s.id, openKey: null, closedAt: new Date() });
    const open = await enquiry(null, { source: 'facebook_ad' });
    for (const x of [won, open]) await FbLead.collection.insertOne({ workspaceId: new Types.ObjectId(i.ws), leadgenId: `l${++n}`, contactId: x.c._id, campaignId: '77', campaignName: 'NEET ads', createdAt: new Date() });
    await call('r1', won.c._id);
    await i.post(`/students/${s.id}/charges`, { title: 'January', amount: 500_000, dueDate: await i.today() }).expect(201);
    const bill = (await api().get(`/api/workspaces/${i.ws}/fees/invoices?subjectId=${s.id}`).set(as(i.owner)).expect(200)).body.invoices[0].id as string;
    await api().post(`/api/workspaces/${i.ws}/fees/invoices/${bill}/payments`).set(as(i.owner)).send({ amount: 500_000, method: 'cash', key: 'form-0001' }).expect(201);
    const r = await report('marketing');
    expect(table(r, 'campaigns')).toMatchObject([{ name: 'NEET ads', platform: 'Meta', leads: 2, assigned: 1, called: 1, connected: 1, admissions: 1, conversion: 50, revenue: 500_000, spend: null, roi: null }]);
    expect(table(r, 'journey').map((x) => x.count)).toEqual([2, 1, 1, 1, 0, 1]);
    const people = table(await report('counselling'), 'people');
    expect(people.find((p) => p.admissions === 1)).toMatchObject({ rank: 1, calls: 1, connected: 1, averageMinutes: 2, conversion: 100, revenue: 500_000 });
  });

  it('can be downloaded as Excel, CSV and PDF, and a formula in a name stays text', async () => {
    const b = await i.batch(null, '=HYPERLINK("x")');
    await i.student(b);
    const type = async (kind: string, format: string) => (await i.get(`/institute-reports/${kind}?format=${format}`).expect(200)).headers['content-type'];
    for (const k of KINDS) expect(await type(k, 'pdf')).toBe('application/pdf');
    expect(await type('student', 'xlsx')).toMatch(/spreadsheetml/);
    const csv = (await i.get('/institute-reports/student?format=csv').expect(200)).text;
    expect(csv).toMatch(/Student report/);
    expect(csv).not.toMatch(/(^|,)"?=HYPERLINK/m);
    await i.get('/institute-reports/student?from=2020-01-01&to=2026-01-01').expect(400);
  });
});

describe('the page of a counsellor', () => {
  it('shows a counsellor only their own work, and the admission manager everybody', async () => {
    const [a, b] = [await i.join('counsellor'), await i.join('counsellor')];
    const [x] = [await enquiry(a.id), await enquiry(b.id)];
    await FollowUp.create({ workspaceId: i.ws, contactId: x.c._id, dueAt: new Date(Date.now() - 60_000), note: 'Call', assigneeId: a.id, createdBy: a.id });
    const mine = (await i.get('/counselling', a).expect(200)).body;
    expect(mine).toMatchObject({ own: true, team: [{ id: a.id, enquiries: 1, open: 1, neverCalled: 1, followUpsLate: 1 }] });
    expect(mine.today.calls).toMatchObject([{ note: 'Call', late: true }]);
    expect(mine.today.waiting).toHaveLength(1);
    expect((await i.get('/counselling', b).expect(200)).body.today.calls).toEqual([]);
    expect((await i.get('/counselling', await i.join('admission_manager')).expect(200)).body.team.length).toBeGreaterThanOrEqual(2);
    await i.get('/counselling', await i.join('teacher')).expect(403);
  });
});

describe('results of a call', () => {
  const setup = async () => {
    await PanelAutomation.updateOne({ workspaceId: i.ws }, { $set: { calls: { enabled: true }, quiet: { start: '00:00', end: '00:00' } } }, { upsert: true });
    const ws = (await Workspace.findById(i.ws))!;
    const { c } = await enquiry(null);
    return (outcome: string, callId: string) => afterCall(ws, c, { callId, outcome, planned: false, by: new Types.ObjectId(i.owner.id) });
  };
  it('offers a demo, hands a fees issue to a senior once, and stops after an admission', async () => {
    const mark = await setup();
    expect(await mark('demo_required', 'd1')).toMatch(/task to book the demo/);
    await BookingSettings.updateOne({ workspaceId: i.ws }, { $set: { bookingEnabled: true } }, { upsert: true });
    expect(await mark('demo_required', 'd2')).toMatch(/got the link/);
    expect(i.texts().at(-1)).toMatch(/\/book\//);
    expect(await mark('demo_required', 'd2')).toBeNull();
    const manager = await i.join('admission_manager');
    expect(await mark('fees_issue', 'f1')).toMatch(/senior got a task/);
    expect(await mark('fees_issue', 'f2')).toMatch(/already has a task/);
    expect(await FollowUp.find({ workspaceId: i.ws, assigneeId: manager.id }).lean()).toHaveLength(1);
    const before = i.fake.sent.length;
    await mark('admission_confirmed', 'a1');
    expect(i.fake.sent).toHaveLength(before);
  });
  it('offers the results that fit the business', async () => {
    const keys = async (ws: string) => (await api().get(`/api/workspaces/${ws}/calling/settings`).set(as(i.owner)).expect(200)).body.outcomes.map((o: { key: string }) => o.key) as string[];
    expect(await keys(i.ws)).toEqual(expect.arrayContaining(['demo_required', 'fees_issue', 'admission_confirmed']));
    expect(await keys(i.ws)).not.toContain('converted');
    const clinic = (await api().post('/api/workspaces').set(as(i.owner)).send({ name: 'Care', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'clinic' }).expect(201)).body.workspace.id as string;
    expect(await keys(clinic)).toContain('converted');
    expect(await keys(clinic)).not.toContain('fees_issue');
  });
});
