import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getMailer, setMailer, type MailMessage } from '../src/lib/mailer.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { BookingSettings } from '../src/modules/appointments/clinic.model.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { User } from '../src/modules/auth/user.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { createInvoice, dayIn } from '../src/modules/fees/fees.service.js';
import { FeePayment } from '../src/modules/fees/fees.model.js';
import { leadAutomationTick } from '../src/modules/panelAutomations/leads.service.js';
import { AutomationLog, LeadRun, PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { panelSummaryTick } from '../src/modules/panelAutomations/summary.service.js';
import { Student } from '../src/modules/education/education.model.js';
import { Patient, Visit } from '../src/modules/practice/practice.model.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { RmRule } from '../src/modules/rmdialer/rm.model.js';
import { Sequence } from '../src/modules/sequences/sequence.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { FakeProvider, inboundPayload, sign } from './fakeProvider.js';
import { api, signup, type TestUser } from './helpers.js';

const TZ = 'Asia/Kolkata';
const PHONE_ID = '1112223334446';
const HOUR = 3_600_000;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
let n = 0;

const make = async (u: TestUser, panel: string, timezone = TZ) => (await api().post('/api/workspaces').set(as(u)).send({ name: 'Zenith', timezone, country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
const url = (p = '', id = ws) => `/api/workspaces/${id}/panel/automations${p}`;
const patch = (body: object, u = owner, id = ws) => api().patch(url('', id)).set(as(u)).send(body);
const OFF = { assign: { enabled: false, memberIds: [] as string[] }, welcome: { enabled: false }, callTask: { enabled: false, minutes: 5 }, followUp: { enabled: false, hours: 24, max: 3 } };
const ALWAYS = { start: '00:00', end: '00:00' };
const texts = () => fake.sent.map((s) => (s.message as { text?: string }).text ?? '');
const log = (kind: string) => AutomationLog.find({ workspaceId: ws, kind }).sort({ createdAt: 1 }).lean();
/** A new lead who wrote an hour ago, so a normal message may still go out. */
const lead = (o: { source?: string; id?: string } = {}) => Contact.create({ workspaceId: o.id ?? ws, phoneE164: `+9197${String(10_000_000 + ++n)}`, name: 'Mrs Rao', source: o.source ?? 'google_ads', lastInboundAt: new Date(Date.now() - HOUR) });
async function staff(role: string, id = ws) {
  const u = await signup();
  await WorkspaceMember.create({ workspaceId: id, userId: u.id, role });
  return u;
}
const connect = (id: string, u: TestUser, phone: string) => api().put(`/api/workspaces/${id}/whatsapp/connection`).set(as(u)).send({ wabaId: `99${phone}`, phoneNumberId: phone, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);

beforeEach(async () => {
  setWhatsAppProvider((fake = new FakeProvider()));
  owner = await signup();
  ws = await make(owner, 'education');
  await connect(ws, owner, PHONE_ID);
});
afterEach(() => setWhatsAppProvider(undefined));

describe('new leads', () => {
  it('does nothing until the owner switches it on, and only the owner side can', async () => {
    await lead();
    await leadAutomationTick();
    expect([await LeadRun.countDocuments({ workspaceId: ws }), fake.sent.length, await FollowUp.countDocuments({ workspaceId: ws })]).toEqual([0, 0, 0]);
    const manager = await staff('manager');
    await api().get(url()).set(as(manager)).expect(403);
    await patch({ noShow: { enabled: true } }, manager).expect(403);
    const teacher = await staff('teacher');
    await patch({ leads: { ...OFF, assign: { enabled: true, memberIds: [teacher.id] } } }).expect(400);
    await patch({ leads: { ...OFF, assign: { enabled: true, memberIds: [(await signup()).id] } } }).expect(400);
    await patch({ leads: { ...OFF, assign: { enabled: true, memberIds: [] } } }).expect(400);
  });

  it('shares leads equally, also when they arrive together, and skips disabled members', async () => {
    const [a, b, c] = [await staff('manager'), await staff('manager'), await staff('manager')];
    await patch({ leads: { ...OFF, assign: { enabled: true, memberIds: [a.id, b.id, c.id] } } }).expect(200);
    await Promise.all(Array.from({ length: 9 }, () => lead()));
    const count = async () => Promise.all([a, b, c].map((u) => Contact.countDocuments({ workspaceId: ws, ownerId: u.id })));
    expect(await count()).toEqual([3, 3, 3]);
    await User.updateOne({ _id: b.id }, { $set: { status: 'disabled' } });
    await WorkspaceMember.updateOne({ workspaceId: ws, userId: c.id }, { $set: { role: 'teacher' } });
    await Promise.all(Array.from({ length: 4 }, () => lead()));
    expect(await count()).toEqual([7, 3, 3]);
  });

  it('welcomes once and makes one call task, due in five minutes', async () => {
    await patch({ leads: { ...OFF, welcome: { enabled: true }, callTask: { enabled: true, minutes: 5 } }, quiet: ALWAYS }).expect(200);
    const t = Date.now();
    const c = await lead();
    await Promise.all([leadAutomationTick(), leadAutomationTick()]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('Zenith');
    const tasks = await FollowUp.find({ workspaceId: ws }).lean();
    expect(tasks).toMatchObject([{ contactId: c._id, note: 'Call this new lead', source: 'automation' }]);
    expect(Math.abs(tasks[0]!.dueAt.getTime() - t - 5 * 60_000)).toBeLessThan(20_000);
    // Added by hand, imported or admitted: not a new lead.
    for (const source of ['manual', 'import', 'admission']) await lead({ source });
    expect(texts()).toHaveLength(1);
  });

  it('puts the call of a night lead in the morning', async () => {
    const day = dayIn(TZ);
    await PanelAutomation.create({ workspaceId: ws, leads: { callTask: { enabled: true, minutes: 5 } } });
    const c = await Contact.create({ workspaceId: ws, phoneE164: '+919800000001', source: 'admission' });
    await LeadRun.create({ workspaceId: ws, contactId: c._id, source: 'google_ads', status: 'new', runAt: new Date(0) });
    await leadAutomationTick(zonedToUtc(day, '23:00', TZ));
    expect((await FollowUp.findOne({ workspaceId: ws }).lean())!.dueAt).toEqual(zonedToUtc(addDays(day, 1), '09:05', TZ));
  });

  it('leaves the greeting to a feature that already does it', async () => {
    await patch({ leads: { ...OFF, welcome: { enabled: true } } }).expect(200);
    await RmRule.collection.insertOne({ workspaceId: new Types.ObjectId(ws), trigger: 'new_lead', active: true, actions: { templateId: new Types.ObjectId() } });
    await lead();
    await RmRule.collection.deleteMany({});
    await Sequence.collection.insertOne({ workspaceId: new Types.ObjectId(ws), status: 'active', trigger: { type: 'new_contact', sources: ['google_ads'] } });
    await lead();
    await Sequence.collection.deleteMany({});
    await lead({ source: 'booking_page' });
    expect(texts()).toEqual([]);
    expect((await log('welcome')).map((l) => [l.status, l.detail])).toEqual([
      ['skipped', 'A Calling automation writes to new leads.'],
      ['skipped', 'A sequence starts for new contacts.'],
      ['skipped', 'They booked an appointment, which has its own messages.'],
    ]);
  });

  it('waits a minute after a first WhatsApp message, and stays quiet when someone answered', async () => {
    await patch({ leads: { ...OFF, welcome: { enabled: true } } }).expect(200);
    const say = async (from: string) => {
      const body = JSON.stringify(inboundPayload(PHONE_ID, { id: `wamid.auto.${++n}`, from, text: 'Hello' }));
      await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
      return (await Contact.findOne({ workspaceId: ws, phoneE164: `+${from}` }))!;
    };
    await say('919811110001');
    const answered = await say('919811110002');
    expect(texts()).toEqual([]);
    const { Message } = await import('../src/modules/messages/message.model.js');
    await api().post(`/api/workspaces/${ws}/messages`).set(as(owner)).send({ to: answered.phoneE164, type: 'text', text: 'Hi, this is Asha' });
    expect(await Message.countDocuments({ workspaceId: ws, contactId: answered._id, direction: 'outbound' })).toBe(1);
    await leadAutomationTick(new Date(Date.now() + 61_000));
    await leadAutomationTick(new Date(Date.now() + 122_000));
    expect(texts()).toHaveLength(2);
    expect((await log('welcome')).map((l) => l.status).sort()).toEqual(['done', 'skipped']);
  });

  it('follows up after 24 hours, three times at most, and stops at a reply', async () => {
    await patch({ leads: { ...OFF, followUp: { enabled: true, hours: 24, max: 3 } }, quiet: ALWAYS }).expect(200);
    await lead();
    const t = Date.now();
    const tick = (h: number) => leadAutomationTick(new Date(t + h * HOUR + 60_000));
    await tick(23);
    expect(texts()).toHaveLength(0);
    await Promise.all([tick(24), tick(24)]);
    expect(texts()).toHaveLength(1);
    for (const h of [30, 49, 74, 99, 124]) await tick(h);
    expect(texts()).toHaveLength(3);
    expect(await LeadRun.findOne({ workspaceId: ws }).lean()).toMatchObject({ status: 'done', followUps: 3 });

    const c = await lead();
    await Contact.updateOne({ _id: c._id, workspaceId: ws }, { $set: { lastInboundAt: new Date(Date.now() + 1000) } });
    await tick(25);
    expect(texts()).toHaveLength(3);
    expect((await LeadRun.findOne({ workspaceId: ws, contactId: c._id }).lean())!.stopReason).toBe('They replied.');
  });

  it('sends no follow-up in quiet hours', async () => {
    await patch({ leads: { ...OFF, followUp: { enabled: true, hours: 24, max: 3 } } }).expect(200);
    await lead();
    const day = addDays(dayIn(TZ), 3);
    await leadAutomationTick(zonedToUtc(day, '22:00', TZ));
    expect(texts()).toHaveLength(0);
    await leadAutomationTick(zonedToUtc(day, '09:01', TZ));
    expect(texts()).toHaveLength(1);
  });

  it('keeps each workspace apart', async () => {
    const other = await signup();
    const theirs = await make(other, 'clinic');
    await patch({ leads: { ...OFF, welcome: { enabled: true }, callTask: { enabled: true, minutes: 5 } } }).expect(200);
    await lead({ id: theirs });
    expect([await LeadRun.countDocuments({ workspaceId: theirs }), fake.sent.length]).toEqual([0, 0]);
    await api().get(url('/log')).set(as(other)).expect(404);
    await lead();
    expect((await api().get(url('/log', theirs)).set(as(other)).expect(200)).body.log).toEqual([]);
    expect((await api().get(url('/log')).set(as(owner)).expect(200)).body.log).toHaveLength(2);
  });

  it('never runs in a general workspace', async () => {
    const plain = await make(owner, 'general');
    await PanelAutomation.create({ workspaceId: plain, leads: { welcome: { enabled: true }, callTask: { enabled: true, minutes: 5 } }, summary: { enabled: true, hour: 0 } });
    await lead({ id: plain });
    await panelSummaryTick();
    expect([await LeadRun.countDocuments({ workspaceId: plain }), await AutomationLog.countDocuments({ workspaceId: plain })]).toEqual([0, 0]);
  });
});

describe('missed appointments', () => {
  const missed = async (at: Date, changed: Date) => {
    const c = await lead({ source: 'manual' });
    return Appointment.create({ workspaceId: ws, contactId: c._id, service: 'Visit', startAt: at, status: 'no_show', statusChangedAt: changed });
  };
  it('writes once about each, not about old ones, and not when a new time is booked', async () => {
    const now = new Date();
    const ago = (h: number) => new Date(now.getTime() - h * HOUR);
    await missed(ago(4), ago(3));
    await patch({ noShow: { enabled: true }, quiet: ALWAYS }).expect(200);
    await missed(ago(1), now);
    const rebooked = await missed(ago(1), now);
    await Appointment.create({ workspaceId: ws, contactId: rebooked.contactId, service: 'Visit', startAt: new Date(now.getTime() + 48 * HOUR) });
    await leadAutomationTick(now);
    expect(texts()).toEqual([]);
    const later = new Date(now.getTime() + 3 * 60_000);
    // The switch was turned on a moment after `now`.
    await PanelAutomation.updateOne({ workspaceId: ws }, { $set: { 'noShow.since': new Date(now.getTime() - 1000) } });
    await Promise.all([leadAutomationTick(later), leadAutomationTick(later)]);
    expect(texts()).toHaveLength(1);
    expect((await log('no_show')).map((l) => l.status).sort()).toEqual(['done', 'skipped']);
  });
});

describe('daily summary', () => {
  const mails: MailMessage[] = [];
  let before: ReturnType<typeof getMailer>;
  beforeEach(() => {
    mails.length = 0;
    before = getMailer();
    setMailer({ send: async (m) => void mails.push(m) });
  });
  afterEach(() => setMailer(before));

  it('goes out once a day at the local hour, without a calling account', async () => {
    const other = await signup();
    const clinic = await make(other, 'clinic', 'Asia/Dubai');
    mails.length = 0;
    const w = (await Workspace.findById(ws))!;
    const day = dayIn(TZ);
    const c = await lead({ source: 'admission' });
    const b = await createInvoice(w, { subjectType: 'student', subjectId: new Types.ObjectId(), subjectName: 'Asha', contactId: c._id, title: 'Term 1', items: [{ name: 'Fee', quantity: 1, price: 500_000 }], dueDate: day, by: null, userId: null });
    await api().post(`/api/workspaces/${ws}/fees/invoices/${b.id as string}/payments`).set(as(owner)).send({ amount: 200_000, method: 'cash', key: 'form-0001' }).expect(201);
    expect(await FeePayment.countDocuments({ workspaceId: ws, day })).toBe(1);
    await patch({ summary: { enabled: true, hour: 21, phone: '' } }).expect(200);
    await patch({ summary: { enabled: true, hour: 21, phone: '' } }, other, clinic).expect(200);

    await panelSummaryTick(zonedToUtc(day, '20:59', TZ));
    expect(mails).toEqual([]);
    await Promise.all([panelSummaryTick(zonedToUtc(day, '21:00', TZ)), panelSummaryTick(zonedToUtc(day, '21:00', TZ))]);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: owner.email });
    for (const line of ['Admissions: 0', 'Attendance: not taken today', 'Fees collected: ₹2,000', 'Due today, not paid: ₹3,000']) expect(mails[0]!.text).toContain(line);

    await Visit.collection.insertOne({ workspaceId: new Types.ObjectId(clinic), day, status: 'done' });
    await panelSummaryTick(zonedToUtc(day, '21:00', 'Asia/Dubai'));
    expect(mails).toHaveLength(2);
    expect(mails[1]).toMatchObject({ to: other.email });
    for (const line of ['Visits: 1', 'No-shows: 0', 'Collected: ₹0']) expect(mails[1]!.text).toContain(line);
  });
});

const stageTo = async (contactId: unknown, stage: string) => {
  const c = (await Contact.findOne({ _id: contactId, workspaceId: ws }))!;
  c.lifecycleStage = stage;
  await c.save();
};
const later = (m = 2) => new Date(Date.now() + m * 60_000);

describe('offer of a demo when a lead is qualified', () => {
  const booking = (on: boolean) => BookingSettings.updateOne({ workspaceId: ws }, { $set: { bookingEnabled: on } }, { upsert: true });
  const offer = (o: object = {}) => patch({ offer: { enabled: true, stage: 'counselling' }, quiet: ALWAYS, ...o }).expect(200);

  it('is off at first, then sends the booking link once', async () => {
    await booking(true);
    expect((await api().get(url()).set(as(owner)).expect(200)).body).toMatchObject({ offer: { enabled: false, stage: 'counselling' }, review: { enabled: false } });
    const before = await lead();
    await stageTo(before._id, 'counselling');
    await patch({ offer: { enabled: true, stage: 'nonsense' } }).expect(400);
    await offer();
    const c = await lead();
    await stageTo(c._id, 'contacted');
    await stageTo(c._id, 'counselling');
    await leadAutomationTick();
    expect(texts()).toEqual([]);
    await Promise.all([leadAutomationTick(later()), leadAutomationTick(later())]);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain(`/book/${ws}`);
    // Back and forth: still once.
    await stageTo(c._id, 'contacted');
    await stageTo(c._id, 'counselling');
    await leadAutomationTick(later(5));
    expect(texts()).toHaveLength(1);
  });

  it('works from the enquiry board too', async () => {
    await booking(true);
    await offer();
    const e = (await api().post(`/api/workspaces/${ws}/education/enquiries`).set(as(owner)).send({ phone: '9811177777', contactName: 'Mr Das' }).expect(201)).body.enquiry;
    await Contact.updateOne({ workspaceId: ws, phoneE164: '+919811177777' }, { $set: { lastInboundAt: new Date() } });
    await api().patch(`/api/workspaces/${ws}/education/enquiries/${e.id}`).set(as(owner)).send({ stage: 'counselling' }).expect(200);
    await leadAutomationTick(later());
    expect(texts()).toHaveLength(1);
  });

  it('says why it was not sent, and tries again after the lead is moved again', async () => {
    await booking(false);
    await offer();
    const [off, booked, out, seq] = [await lead(), await lead(), await lead(), await lead()];
    await Appointment.create({ workspaceId: ws, contactId: booked._id, service: 'Demo', startAt: later(600) });
    await Contact.updateOne({ _id: out._id, workspaceId: ws }, { $set: { 'consent.status': 'opted_out' } });
    await stageTo(off._id, 'counselling');
    await leadAutomationTick(later());
    await booking(true);
    await stageTo(booked._id, 'counselling');
    await stageTo(out._id, 'counselling');
    await leadAutomationTick(later());
    await stageTo(seq._id, 'counselling');
    await Sequence.collection.insertOne({ workspaceId: new Types.ObjectId(ws), status: 'active', trigger: { type: 'lifecycle_changed', stages: ['counselling'] } });
    await leadAutomationTick(later());
    await Sequence.collection.deleteMany({});
    expect(texts()).toEqual([]);
    expect((await log('offer')).map((l) => l.detail)).toEqual(['Online booking is switched off, so there is no link to send.', 'They already have an appointment.', 'This person asked not to get messages.', 'A sequence starts at this step.']);
    await stageTo(off._id, 'contacted');
    await stageTo(off._id, 'counselling');
    await leadAutomationTick(later());
    expect(texts()).toHaveLength(1);
  });

  it('waits for the morning', async () => {
    await booking(true);
    await offer({ quiet: { start: '20:00', end: '09:00' } });
    await stageTo((await lead())._id, 'counselling');
    const day = addDays(dayIn(TZ), 1);
    await leadAutomationTick(zonedToUtc(day, '08:00', TZ));
    expect(texts()).toEqual([]);
    await leadAutomationTick(zonedToUtc(day, '09:00', TZ));
    expect(texts()).toHaveLength(1);
  });
});

describe('Google review request', () => {
  const day = dayIn(TZ);
  const LINK = 'https://g.page/r/zenith/review';
  const saveLink = (u = owner, id = ws) => api().patch(`/api/workspaces/${id}/panel/settings`).set(as(u)).send({ reviewUrl: LINK }).expect(200);
  const student = async (joinedOn: string, extra: object = {}) => Student.create({ workspaceId: ws, number: ++n, name: 'Asha', contactId: (await lead({ source: 'admission' }))._id, joinedOn, ...extra });

  it('asks every new student some days after admission, once, whatever happened', async () => {
    await patch({ review: { enabled: true, days: 14 } }).expect(400);
    await saveLink();
    await patch({ review: { enabled: true, days: 14 }, quiet: ALWAYS }).expect(200);
    const s = await student(addDays(day, -14));
    // Unhappy or already gone: asked like everyone else.
    await student(addDays(day, -14), { status: 'left', events: [{ at: new Date(), kind: 'complaint', text: 'Bad batch time' }] });
    await student(addDays(day, -15)); // its turn was before the switch-on
    await student(addDays(day, -3));
    await Student.create({ workspaceId: ws, number: ++n, name: 'Brother', contactId: s.contactId, joinedOn: addDays(day, -14) });
    await Promise.all([leadAutomationTick(), leadAutomationTick()]);
    await leadAutomationTick();
    expect(texts()).toHaveLength(2);
    expect(texts()[0]).toContain(LINK);
    await leadAutomationTick(new Date(Date.now() + 11 * 24 * HOUR));
    expect(texts()).toHaveLength(3);
  });

  it('counts requests sent by hand in a clinic, and asks again after half a year', async () => {
    const other = await signup();
    const clinic = await make(other, 'clinic');
    await connect(clinic, other, '1112223334447');
    await saveLink(other, clinic);
    await patch({ review: { enabled: true, days: 0 }, quiet: ALWAYS }, other, clinic).expect(200);
    const visitOf = async (status: string) => {
      const c = await lead({ id: clinic, source: 'clinic' });
      const p = await Patient.create({ workspaceId: clinic, number: ++n, contactId: c._id, phoneE164: c.phoneE164, name: 'Leela' });
      return Visit.create({ workspaceId: clinic, patientId: p._id, contactId: c._id, day, token: ++n, status, arrivedAt: new Date() });
    };
    const [byHand, , left] = [await visitOf('done'), await visitOf('waiting'), await visitOf('left')];
    const ask = () => api().post(`/api/workspaces/${clinic}/practice/visits/${byHand.id as string}/message`).set(as(other)).send({ kind: 'review' });
    expect((await ask().expect(200)).body.sent).toBe(true);
    await leadAutomationTick();
    // The other visitor, also if nobody closed the visit; not the one who left before being seen.
    expect(texts()).toHaveLength(2);
    expect(await AutomationLog.countDocuments({ workspaceId: clinic, contactId: left.contactId })).toBe(0);
    await Visit.updateOne({ _id: byHand._id, workspaceId: clinic }, { $set: { messages: [] } });
    expect((await ask().expect(409)).body.error.code).toBe('ALREADY_ASKED');
    await AutomationLog.collection.updateMany({ contactId: byHand.contactId }, { $set: { createdAt: new Date(Date.now() - 181 * 24 * HOUR) } });
    expect((await ask().expect(200)).body.sent).toBe(true);
  });
});
