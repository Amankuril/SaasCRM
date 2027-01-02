import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeXlsx } from '../src/lib/sheet.js';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { setAiProvider } from '../src/modules/ai/provider.js';
import { wantsPerson } from '../src/modules/ai/guard.js';
import { Contact, type ContactDoc } from '../src/modules/contacts/contact.model.js';
import { refuses } from '../src/modules/contacts/consent.js';
import { Attendance, Course, Enquiry, Test } from '../src/modules/education/education.model.js';
import { dayIn } from '../src/modules/fees/fees.service.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { PANEL_MESSAGES, sendPanelMessage, type PanelMessageKey } from '../src/modules/panel/panel.messages.js';
import { templateBody } from '../src/modules/panel/starterTemplates.js';
import { afterCall } from '../src/modules/panelAutomations/calls.service.js';
import { leadAutomationTick } from '../src/modules/panelAutomations/leads.service.js';
import { LeadRun } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { DEFAULT_RULES, nextOpening } from '../src/modules/workspaces/messagingRules.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { FakeAi } from './fakeAi.js';
import { FakeProvider, inboundPayload, sign } from './fakeProvider.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const TZ = 'Asia/Kolkata';
const PHONE_ID = '1112223334450';
const HOUR = 3_600_000;
const PARENT = '919822200001';
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let wa: FakeProvider;
let ai: FakeAi;
let owner: TestUser;
let ws: string;
let seq = 0;
const at = (p: string) => `/api/workspaces/${ws}${p}`;
const post = (p: string, body: object = {}, who = owner) => api().post(at(p)).set(as(who)).send(body);
const get = (p: string, who = owner) => api().get(at(p)).set(as(who));
const settings = (body: object, who = owner) => api().patch(at('/panel/automations')).set(as(who)).send(body);
const words = (o: object = {}) => settings({ words: { enabled: true, off: [], extra: {}, ...o } });
const last = () => (wa.sent.at(-1)?.message as { text?: string } | undefined)?.text ?? '';
async function say(text: string, from = PARENT) {
  const before = wa.sent.length;
  const body = JSON.stringify(inboundPayload(PHONE_ID, { id: `wamid.pw.${++seq}`, from, text }));
  await api().post('/api/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(body)).send(body).expect(200);
  return wa.sent.slice(before).map((s) => (s.message as { text?: string; type: string }).text ?? s.message.type);
}
const person = async (phone = PARENT) => (await Contact.findOne({ workspaceId: ws, phoneE164: `+${phone}` }))! as ContactDoc;
async function child(name: string, phone = PARENT) {
  const courseId = (await Course.findOne({ workspaceId: ws }).lean())?._id ?? (await post('/education/courses', { name: 'NEET', fee: 6_000_000 }).expect(201)).body.course.id;
  return (await post('/education/students', { name, phone: phone.slice(2), courseId: String(courseId), batchId: null, key: `form-pw-${++seq}-key`, welcome: false }).expect(201)).body.studentId as string;
}
const bill = (studentId: string, amount = 500_000) => post(`/education/students/${studentId}/charges`, { title: 'January fees', amount, dueDate: addDays(dayIn(TZ), 5) }).expect(201);

beforeEach(async () => {
  setWhatsAppProvider((wa = new FakeProvider()));
  setAiProvider((ai = new FakeAi()));
  owner = await signup();
  ws = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Zenith', timezone: TZ, country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id;
  await api().put(at('/whatsapp/connection')).set(as(owner)).send({ wabaId: '9998887776665', phoneNumberId: PHONE_ID, accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
});
afterEach(() => {
  setWhatsAppProvider(undefined);
  setAiProvider(undefined);
});

describe('words from parents', () => {
  it('answers nothing until the owner switches them on', async () => {
    await child('Asha');
    expect(await say('fees')).toEqual([]);
    const manager = await signup();
    await addMember(owner, ws, manager, 'manager');
    await settings({ words: { enabled: true, off: [], extra: {} } }, manager).expect(403);
  });

  it('tells the dues in English and in Hindi', async () => {
    await words().expect(200);
    const id = await child('Asha Rao');
    expect((await say('FEES'))[0]).toMatch(/No fees are due for Asha Rao/);
    await bill(id);
    expect((await say('fees'))[0]).toMatch(/Fees due for Asha Rao: .*5,000/);
    expect((await say('फीस'))[0]).toMatch(/Asha Rao की बाकी फीस: .*5,000/);
  });

  it('asks which child, takes "2", and forgets the question after half an hour', async () => {
    await words().expect(200);
    await child('Asha');
    await bill(await child('Ravi'), 700_000);
    expect(await say('fees')).toEqual(['Which student? Reply with the number:\n1. Asha\n2. Ravi']);
    expect((await say('2'))[0]).toMatch(/Ravi: .*7,000/);
    expect((await say('1'))[0]).toMatch(/No fees are due for Asha/);
    expect(await say('3')).toEqual([]);
    const { default: mongoose } = await import('mongoose');
    await mongoose.model('ParentWordAsk').updateMany({ workspaceId: ws }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await say('2')).toEqual([]);
  });

  it('answers only registered families: for anybody else a keyword is an ordinary message', async () => {
    await words().expect(200);
    await bill(await child('Asha Rao'));
    for (const w of ['fees', 'attendance', 'result', 'receipt', 'timetable', 'homework', 'notes', 'courses', 'support']) expect(await say(w, '919822209999')).toEqual([]);
    expect((await get('/panel/automations').expect(200)).body.words.list.every((x: { used: number }) => x.used === 0)).toBe(true);
    expect((await say('courses'))[0]).toMatch(/NEET.*60,000/);
  });

  it('tells attendance of this month, and only marks that were announced', async () => {
    await words().expect(200);
    const id = new Types.ObjectId(await child('Asha'));
    const batchId = new Types.ObjectId();
    const today = dayIn(TZ);
    await Attendance.collection.insertOne({ workspaceId: new Types.ObjectId(ws), batchId, day: today, marks: [{ studentId: id, status: 'absent' }] });
    expect((await say('hajri'))[0]).toMatch(new RegExp(`0%\\nAbsent on: ${Number(today.slice(8))}`));
    const t = await Test.collection.insertOne({ workspaceId: new Types.ObjectId(ws), batchId, name: 'Physics', day: today, maxMarks: 100, results: [{ studentId: id, marks: 72 }], sent: [] });
    expect((await say('result'))[0]).toMatch(/No result of Asha has been announced/);
    await Test.collection.updateOne({ _id: t.insertedId }, { $set: { sent: [id] } });
    expect((await say('result'))[0]).toMatch(/Physics.*72\/100/);
  });

  it('lets own replies win, warns about them, and keeps STOP and START fixed', async () => {
    await words({ extra: { fees: ['paisa'] } }).expect(200);
    await child('Asha');
    expect((await say('Paisa!'))[0]).toMatch(/No fees are due/);
    const r = await post('/auto-replies', { name: 'My fees', match: 'equals', keywords: ['fees', 'stop'], action: { type: 'text', config: { text: 'Ask the office.' } }, active: true });
    if (r.status === 201) {
      expect(r.body.warnings.join()).toMatch(/also a parent keyword/);
      expect(r.body.warnings.join()).toMatch(/is fixed/);
      expect(await say('fees')).toEqual(['Ask the office.']);
      const view = (await get('/panel/automations').expect(200)).body.settings?.words ?? (await get('/panel/automations')).body.words;
      expect(view.list.find((w: { key: string }) => w.key === 'fees')).toMatchObject({ used: 1, clashes: [{ word: 'fees', by: 'auto reply "My fees"' }] });
    } else throw new Error(JSON.stringify(r.body));
    await words({ extra: { fees: ['stop'] } }).expect(400);
    await words({ extra: { fees: ['result'] } }).expect(400);
  });

  it('brings in a person for SUPPORT, and then stays silent', async () => {
    await words().expect(200);
    await child('Asha');
    await say('hello');
    await Contact.updateOne({ workspaceId: ws, phoneE164: `+${PARENT}` }, { $set: { ownerId: owner.id } });
    expect((await say('support'))[0]).toMatch(/Our team will reply/);
    expect(await Conversation.findOne({ workspaceId: ws }).lean()).toMatchObject({ botPaused: true, assigneeId: new Types.ObjectId(owner.id) });
    expect(await say('fees')).toEqual([]);
    expect(await say('support')).toEqual([]);
  });

  it('can switch one word off', async () => {
    await words({ off: ['fees'] }).expect(200);
    await child('Asha');
    expect(await say('fees')).toEqual([]);
    expect((await say('attendance'))[0]).toMatch(/Asha/);
  });
});

describe('STOP and STOP ALL', () => {
  // The confirmation is off until the business switches it on.
  beforeEach(() => Workspace.updateOne({ _id: ws }, { $set: { messaging: { ...DEFAULT_RULES, optOut: { ...DEFAULT_RULES.optOut, confirm: true } } } }));

  it('ends offers with STOP and keeps receipts, alerts and own questions', async () => {
    await words().expect(200);
    await child('Asha');
    await say('hi');
    expect(await say('STOP')).toHaveLength(1);
    const c = await person();
    expect([c.consent?.status, c.consent?.scope, refuses(c, 'offer'), refuses(c, 'service')]).toEqual(['opted_out', 'offers', true, false]);
    const workspace = (await Workspace.findById(ws))!;
    const values = { student: 'Asha', business: 'Zenith', name: 'Mrs Rao', amount: '1', title: 'Fees', receipt: '1', balance: '0', batch: 'A', date: 'today' };
    expect((await sendPanelMessage(workspace, c, 'birthday', values, 'k1')).sent).toBe(false);
    expect((await sendPanelMessage(workspace, c, 'absent', values, 'k2')).sent).toBe(true);
    expect((await sendPanelMessage(workspace, c, 'fee_receipt', values, 'k3')).sent).toBe(true);
    expect((await say('fees'))[0]).toMatch(/Asha/);
  });

  it('sends nothing at all after STOP ALL, until START', async () => {
    await words().expect(200);
    await child('Asha');
    await say('hi');
    await say('STOP');
    expect(await say('Stop all')).toEqual(['You will not get any more messages from us. Reply START to get them again.']);
    const c = await person();
    const workspace = (await Workspace.findById(ws))!;
    expect((await sendPanelMessage(workspace, c, 'absent', { student: 'Asha', batch: 'A', date: 'today', business: 'Zenith' }, 'k4')).sent).toBe(false);
    expect(await say('fees')).toEqual([]);
    // A later plain STOP does not loosen it.
    expect(await say('stop')).toEqual([]);
    expect((await person()).consent?.scope).toBe('all');
    await say('START');
    expect((await person()).consent).toMatchObject({ status: 'opted_in', scope: null });
    expect((await say('fees'))[0]).toMatch(/Asha/);
  });

  it('treats an opt-out from before, and one set by hand, as everything', async () => {
    await say('hi');
    const c = await person();
    await Contact.collection.updateOne({ _id: c._id }, { $set: { consent: { status: 'opted_out', source: 'keyword', updatedAt: new Date() } } });
    expect(refuses(await person(), 'service')).toBe(true);
    await api().patch(at(`/contacts/${c.id}`)).set(as(owner)).send({ consentStatus: 'opted_out', consentScope: 'offers' }).expect(200);
    expect((await person()).consent?.scope).toBe('offers');
    await api().patch(at(`/contacts/${c.id}`)).set(as(owner)).send({ consentStatus: 'opted_in' }).expect(200);
    const r = await api().patch(at(`/contacts/${c.id}`)).set(as(owner)).send({ consentStatus: 'opted_out' }).expect(200);
    expect(r.body.contact.consent).toMatchObject({ status: 'opted_out', scope: 'all' });
  });
});

describe('leads and calls', () => {
  const LEADS = { assign: { enabled: false, memberIds: [] }, welcome: { enabled: false }, callTask: { enabled: false, minutes: 5 } };
  const quiet = { start: '00:00', end: '00:00' };
  const lead = () => Contact.create({ workspaceId: ws, phoneE164: `+9197${String(20_000_000 + ++seq)}`, name: 'Mrs Rao', source: 'google_ads', lastInboundAt: new Date(Date.now() - HOUR) });

  it('follows up on day 1, 3 and 7, then asks for a call', async () => {
    await settings({ leads: { ...LEADS, followUp: { enabled: true, hours: 24, max: 3, days: [1, 3, 7], thenCall: true } }, quiet }).expect(200);
    await settings({ leads: { ...LEADS, followUp: { enabled: true, hours: 24, max: 3, days: [3, 1] } } }).expect(400);
    const c = await lead();
    const t = Date.now();
    const sent: number[] = [];
    for (let h = 12; h <= 24 * 9; h += 12) {
      const before = wa.sent.length;
      await leadAutomationTick(new Date(t + h * HOUR + 60_000));
      if (wa.sent.length > before) sent.push(h / 24);
    }
    expect(sent).toEqual([1, 3, 7]);
    expect(await FollowUp.find({ workspaceId: ws }).lean()).toMatchObject([{ contactId: c._id, note: 'Call this lead: no reply to 3 messages', source: 'automation' }]);
    expect(await LeadRun.findOne({ workspaceId: ws }).lean()).toMatchObject({ status: 'done', followUps: 3 });
  });

  it('acts on the result of a call once, and only when switched on', async () => {
    const workspace = (await Workspace.findById(ws))!;
    const by = new Types.ObjectId(owner.id);
    const c = await lead();
    const mark = (outcome: string, callId: string, planned = false) => afterCall(workspace, c, { callId, outcome, planned, by });
    expect(await mark('no_answer', 'c0')).toBeNull();
    await settings({ calls: { enabled: true }, quiet }).expect(200);
    const both = await Promise.all([mark('no_answer', 'c1'), mark('no_answer', 'c1')]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(wa.sent).toHaveLength(1);
    expect(await FollowUp.countDocuments({ workspaceId: ws, status: 'open' })).toBe(1);
    await FollowUp.updateMany({ workspaceId: ws }, { $set: { status: 'done' } });
    await mark('no_answer', 'c2');
    await FollowUp.updateMany({ workspaceId: ws }, { $set: { status: 'done' } });
    expect(await mark('no_answer', 'c3')).toMatch(/No answer 3 times/);
    expect([await FollowUp.countDocuments({ workspaceId: ws, status: 'open' }), wa.sent.length]).toEqual([0, 1]);
    expect(await mark('callback', 'c4')).toMatch(/tomorrow/);
    expect(await mark('wrong_number', 'c5')).toMatch(/Wrong number/);
    expect((await Contact.findOne({ _id: c._id, workspaceId: ws }))!.consent).toMatchObject({ status: 'opted_out', scope: 'all', source: 'wrong_number' });
    expect(await FollowUp.countDocuments({ workspaceId: ws, status: 'open' })).toBe(0);
  });
});

describe('the list of planned messages', () => {
  it('shows fee messages, stops a lead follow-up, and stays inside the workspace', async () => {
    await settings({ leads: { assign: { enabled: false, memberIds: [] }, welcome: { enabled: false }, callTask: { enabled: false, minutes: 5 }, followUp: { enabled: true, hours: 24, max: 3 } } }).expect(200);
    await Contact.create({ workspaceId: ws, phoneE164: '+919700000001', name: 'Mrs Rao', source: 'google_ads' });
    await bill(await child('Asha'));
    const { steps } = (await get('/fees/collections/settings').expect(200)).body.reminders as { steps: { key: string; enabled: boolean; days: number }[] };
    await api().patch(at('/fees/collections/settings')).set(as(owner)).send({ reminders: { enabled: true, steps: steps.map(({ key, enabled, days }) => ({ key, enabled, days })) } }).expect(200);
    const r = (await get('/scheduled').expect(200)).body;
    expect(r.counts.lead).toBe(1);
    expect(r.counts.fee).toBeGreaterThan(0);
    expect(r.items.find((i: { kind: string }) => i.kind === 'fee')).toMatchObject({ title: 'January fees', to: 'Asha' });
    const times = r.items.map((i: { at: string }) => i.at);
    expect(times).toEqual([...times].sort());
    const id = r.items.find((i: { kind: string }) => i.kind === 'lead').id;
    const other = await signup();
    await get('/scheduled', other).expect(404);
    const teacher = await signup();
    await addMember(owner, ws, teacher, 'teacher');
    await get('/scheduled', teacher).expect(403);
    await post(`/scheduled/leads/${id}/stop`).expect(200);
    await post(`/scheduled/leads/${id}/stop`).expect(404);
    expect((await get('/scheduled?kind=lead').expect(200)).body.items).toEqual([]);
  });

  it('logs automatic messages with their state, and not what a person wrote', async () => {
    await words().expect(200);
    await child('Asha');
    await say('fees');
    await post('/messages', { to: `+${PARENT}`, type: 'text', text: 'Written by hand' });
    await say('ok thanks');
    const { messages } = (await get('/scheduled/log').expect(200)).body;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ replied: true, cost: null });
    await Message.updateMany({ workspaceId: ws, direction: 'outbound' }, { $set: { status: 'failed' } });
    expect((await get('/scheduled/log?status=failed').expect(200)).body.messages).toHaveLength(1);
  });

  it('makes drafts of every automatic message once, ready for Meta', async () => {
    const first = (await post('/panel/starter-templates', { language: 'en' }).expect(201)).body;
    expect(first.created).toContain('auto_absent_v2');
    expect((await post('/panel/starter-templates', { language: 'en' }).expect(201)).body).toEqual({ created: [], already: first.created.length });
    expect((await post('/panel/starter-templates', { language: 'hi' }).expect(201)).body.created).toContain('auto_absent_v2');
    expect(await MessageTemplate.countDocuments({ workspaceId: ws, status: { $ne: 'DRAFT' } })).toBe(0);
    const problems: string[] = [];
    for (const key of Object.keys(PANEL_MESSAGES) as PanelMessageKey[])
      for (const lang of ['en', 'hi'] as const) {
        const b = templateBody(key, lang);
        if (!b) continue;
        const used = [...b.text.matchAll(/\{\{(-?\d+)\}\}/g)].map((m) => Number(m[1]));
        const want = PANEL_MESSAGES[key].values.map((_, i) => i + 1);
        if ([...new Set(used)].sort((x, y) => x - y).join() !== want.join()) problems.push(`${key} ${lang}: ${used.join()} for ${want.length} values`);
        if (/^\s*\{\{|\}\}\s*$/.test(b.text)) problems.push(`${key} ${lang}: starts or ends with a variable`);
        // Meta refused every text with two words or less for each variable.
        const words = b.text.replace(/\{\{\d+\}\}/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
        if (words <= 2 * used.length) problems.push(`${key} ${lang}: ${words} words are too few for ${used.length} variables`);
      }
    expect(problems).toEqual([]);
  });
});

describe('the assistant', () => {
  async function live(draft: object = {}) {
    await api().put(at('/ai/studio/draft')).set(as(owner)).send({ profile: { timings: 'Open 9 AM to 6 PM.' }, ...draft }).expect(200);
    await post('/ai/studio/publish').expect(200);
    await api().put(at('/ai/settings')).set(as(owner)).send({ enabled: true, autoReply: true }).expect(200);
  }

  it('brings in a person when asked, without asking the model', async () => {
    await live();
    await say('I want to talk to a human');
    expect(ai.requests).toHaveLength(0);
    expect(await Conversation.findOne({ workspaceId: ws }).lean()).toMatchObject({ botPaused: true, awaitingHuman: true });
    expect(['mujhe kisi se baat karni hai', 'किसी से बात करनी है', 'connect me to a counsellor'].map(wantsPerson)).toEqual([true, true, true]);
    expect(['What do you teach?', 'Is there a human biology course?', 'Who is the teacher?'].map(wantsPerson)).toEqual([false, false, false]);
  });

  it('plans the answer for the next opening when it is closed', async () => {
    const hours = { ...DEFAULT_RULES.hours, enabled: true };
    // Saturday 20:00 in India: closed on Sunday, open again on Monday at 10:00.
    expect(nextOpening(hours, TZ, new Date('2027-01-02T14:30:00Z'))).toEqual(new Date('2027-01-04T04:30:00Z'));
    expect(nextOpening({ ...hours, enabled: false }, TZ)).toBeNull();
    await live();
    // Open only on one day that is not today or tomorrow, so it is closed whenever this test runs.
    const day = (new Date().getUTCDay() + 3) % 7;
    await Workspace.updateOne({ _id: ws }, { $set: { messaging: { ...DEFAULT_RULES, hours: { enabled: true, days: hours.days.map((_, i) => ({ open: i === day, from: '10:00', to: '19:00' })) } } } });
    await say('I want to talk to a human');
    const tasks = await FollowUp.find({ workspaceId: ws }).lean();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.dueAt.getTime()).toBeGreaterThan(Date.now() + 24 * HOUR);
    expect(tasks[0]!.dueAt.toISOString()).toMatch(/T04:30:00/);
  });

  it('keeps what a lead told it in an enquiry, and never changes what the team wrote', async () => {
    await post('/education/courses', { name: 'NEET', fee: 6_000_000 }).expect(201);
    await live({ leadFields: ['name', 'course', 'class'] });
    const told = (o: object) => () => ({ answer: 'Hello', small_talk: true, lead: { student_name: '', course: '', class_or_qualification: '', city: '', ...o } });
    ai.next.push(told({ student_name: 'Kiran', course: 'neet', city: 'Bhopal' }));
    await say('Hi, NEET for Kiran', '919822205555');
    expect(ai.requests[0]!.lead).toBe(true);
    const c = await person('919822205555');
    const e = (await Enquiry.find({ workspaceId: ws, contactId: c._id }).lean());
    expect(e).toHaveLength(1);
    // City is not on the list, so it is not kept.
    expect(e[0]).toMatchObject({ studentName: 'Kiran', status: 'open', source: 'whatsapp' });
    expect(e[0]!.location || '').toBe('');
    expect(e[0]!.courseId).toBeTruthy();
    ai.next.push(told({ student_name: 'Someone Else', class_or_qualification: 'Class 12' }));
    await say('Class 12', '919822205555');
    const after = await Enquiry.find({ workspaceId: ws, contactId: c._id }).lean();
    expect(after).toMatchObject([{ studentName: 'Kiran', qualification: 'Class 12' }]);
    // A parent of a student is not a lead.
    await child('Asha');
    ai.next.push(told({ student_name: 'Asha', course: 'NEET' }));
    await say('NEET for Asha');
    expect(await Enquiry.countDocuments({ workspaceId: ws, contactId: (await person())._id, status: 'open' })).toBe(0);
  });

  it('reads Excel and Word files', async () => {
    const upload = (type: string, body: Buffer) => api().post(at('/ai/knowledge/files?name=file')).set(as(owner)).set('Content-Type', type).send(body);
    const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const { KnowledgeSource } = await import('../src/modules/ai/knowledge.model.js');
    const x = await upload(XLSX, writeXlsx([{ name: 'Fees', rows: [['Course', 'Fee'], ['NEET', 60000], ['JEE', 55000]] }])).expect(201);
    expect(x.body.source.status).toBe('ready');
    const w = await upload(DOCX, zipOne('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>Hostel fee is 45000 rupees.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Bus</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>900</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')).expect(201);
    expect(w.body.source.status).toBe('ready');
    const all = JSON.stringify(await KnowledgeSource.find({ workspaceId: ws }).lean());
    expect(all).toMatch(/NEET[^}]*60000/);
    expect(all).toMatch(/Hostel fee is 45000 rupees/);
    expect(all).toMatch(/Bus\s*\|\s*900/);
    await upload(XLSX, Buffer.from('not excel')).expect(400);
  });
});

/** A zip with one file, stored without compression. */
function zipOne(name: string, content: string): Buffer {
  const [n, d] = [Buffer.from(name), Buffer.from(content)];
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(d.length, 18);
  local.writeUInt32LE(d.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(d.length, 20);
  central.writeUInt32LE(d.length, 24);
  central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length + d.length, 16);
  return Buffer.concat([local, n, d, central, n, end]);
}
