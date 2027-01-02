import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact, type ContactDoc } from '../src/modules/contacts/contact.model.js';
import { Student } from '../src/modules/education/education.model.js';
import { PANEL_MESSAGES, sendPanelMessage, type PanelMessageKey } from '../src/modules/panel/panel.messages.js';
import { PanelSettings } from '../src/modules/panel/panel.model.js';
import { LANGUAGES, TEXTS, fillText, metaProblem, valuesIn } from '../src/modules/panel/panel.texts.js';
import { MessageTemplate } from '../src/modules/templates/template.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { FAR, as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

/** The wording of automatic messages: ready in three languages, or the business's own. */
let i: Institute;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

const at = (p: string) => `/api/workspaces/${i.ws}/panel${p}`;
const read = async () => (await api().get(at('/settings')).set(as(i.owner)).expect(200)).body;
const patch = (body: object, who = i.owner) => api().patch(at('/settings')).set(as(who)).send(body);
const own = (key: string, text: string | null, more: object = {}) => patch({ messages: { [key]: { enabled: true, templateId: null, own: text, ...more } } });
const message = async (key: string) => (await read()).messages.find((m: { key: string }) => m.key === key);
const contact = (phoneE164: string, lastInboundAt: Date | null): Promise<ContactDoc> => Contact.create({ workspaceId: i.ws, phoneE164, name: 'Mrs Rao', lastInboundAt });
const MARKS = { student: 'Asha', marks: '7/12', test: 'Physics', batch: 'Morning' };
let n = 0;
const send = async (c: ContactDoc, key: PanelMessageKey = 'test_marks', values: Record<string, string> = MARKS) => sendPanelMessage((await Workspace.findById(i.ws))!, c, key, values, `t-${++n}`);
const lastSent = () => JSON.stringify(i.fake.sent.at(-1)!.message);
const decide = (name: RegExp, status: string) => MessageTemplate.updateMany({ workspaceId: i.ws, name }, { $set: { status } });

it('has a text with every value in every language, that Meta takes', () => {
  const problems: string[] = [];
  for (const key of Object.keys(PANEL_MESSAGES) as PanelMessageKey[])
    for (const lang of LANGUAGES) {
      const t = TEXTS[key][lang];
      if (valuesIn(t).sort().join() !== [...PANEL_MESSAGES[key].values].sort().join()) problems.push(`${key} ${lang}: ${valuesIn(t).join()}`);
      if (metaProblem(t)) problems.push(`${key} ${lang}: ${metaProblem(t)}`);
      if (t.length > 900) problems.push(`${key} ${lang}: too long`);
      if (/[\u0900-\u097f]/.test(t) !== (lang === 'hi')) problems.push(`${key} ${lang}: wrong letters`);
    }
  expect(problems).toEqual([]);
  expect(fillText('Hi {{name}},\n\nNote: {{note}}\n\nBye {{x}} now', { name: 'A', note: ' ', x: '' })).toBe('Hi A,');
});

describe('the wording', () => {
  it('is ready in English, and changes to Hinglish or Hindi for every message at once', async () => {
    const c = await contact('+919822300001', FAR);
    await send(c);
    expect(i.texts().at(-1)).toBe('Dear parent,\n\nThe test result of Asha is out.\n\nTest: Physics\nBatch: Morning\nMarks: 7/12\n\nIf you have any question, please reply here.\n\nThank you,\nZenith team');
    await patch({ language: 'hinglish' }).expect(200);
    await send(c);
    expect(i.texts().at(-1)).toMatch(/^Namaste,\n\nAsha ke test ka result aa gaya hai\./);
    await send(c, 'lead_welcome', { name: 'there' });
    expect(i.texts().at(-1)).toContain('Namaste Sir/Madam ji');
    await patch({ language: 'hi' }).expect(200);
    await send(c);
    expect(i.texts().at(-1)).toContain('Asha के टेस्ट का रिज़ल्ट आ गया है');
    await patch({ language: 'fr' }).expect(400);
  });

  it('can be written by the business, checked, and taken back', async () => {
    const c = await contact('+919822300002', FAR);
    const r = await own('test_marks', 'Hi, {{student}} got {{fees}}.').expect(400);
    expect(JSON.stringify(r.body)).toContain('does not know');
    await own('test_marks', '   ').expect(400);
    await patch({ messages: { test_marks: { enabled: true, templateId: null, own: 'x' } } }, await i.join('teacher')).expect(403);
    await own('test_marks', 'Beta {{student}}, shabash! {{marks}} aaye.').expect(200);
    expect((await message('test_marks')).own).toEqual({ text: 'Beta {{student}}, shabash! {{marks}} aaye.', template: null });
    await send(c);
    expect(i.texts().at(-1)).toBe('Beta Asha, shabash! 7/12 aaye.');
    // Saving the switches alone leaves the text as it is.
    await patch({ messages: { test_marks: { enabled: true, templateId: null } } }).expect(200);
    expect((await message('test_marks')).own).not.toBeNull();
    await own('test_marks', null).expect(200);
    await send(c);
    expect(i.texts().at(-1)).toContain('Dear parent');
  });
});

describe('after 24 hours', () => {
  const ready = (key: string, language: string) => api().post(at(`/starter-templates/${key}/submit`)).set(as(i.owner)).send({ language });
  const mine = (key: string) => api().post(at(`/messages/${key}/own-template`)).set(as(i.owner)).send({});

  it('uses the own text once Meta approved it, and the ready one until then', async () => {
    const c = await contact('+919822300003', null);
    await ready('test_marks', 'en').expect(201);
    await decide(/^auto_test_marks/, 'APPROVED');
    const { templateId } = await message('test_marks');
    await mine('test_marks').expect(400);
    await own('test_marks', '{{student}} got {{marks}}', { templateId }).expect(200);
    expect((await mine('test_marks').expect(400)).body.error.message).toContain('Begin with a word');
    // Not every value is used, and not in the usual order.
    await own('test_marks', 'Good news from our institute! The marks are {{marks}} for your child {{student}} this time. Well done.', { templateId }).expect(200);
    expect((await mine('test_marks').expect(201)).body.messages.find((m: { key: string }) => m.key === 'test_marks').own.template.status).toBe('PENDING');
    await mine('test_marks').expect(400);
    await send(c);
    expect(lastSent()).toContain('auto_test_marks_v2');
    await decide(/^own_test_marks/, 'APPROVED');
    await send(c);
    expect(lastSent()).toContain('own_test_marks_');
    expect(lastSent().indexOf('7/12')).toBeLessThan(lastSent().indexOf('Asha'));
    expect(lastSent()).not.toContain('Morning');
    // It cannot be chosen by hand: its values stand in another order.
    const made = await MessageTemplate.findOne({ workspaceId: i.ws, name: /^own_test_marks/ });
    expect((await message('test_marks')).options.map((o: { name: string }) => o.name)).toEqual(['auto_test_marks_v2']);
    await patch({ messages: { test_marks: { enabled: true, templateId: String(made!._id) } } }).expect(400);
    // A changed text waits for its own approval.
    await own('test_marks', 'Something else for {{student}}.', { templateId }).expect(200);
    await send(c);
    expect(lastSent()).toContain('auto_test_marks_v2');
  });

  it('lets a newer ready text take over only when it is approved, and never from a chosen template', async () => {
    const c = await contact('+919822300004', null);
    const old = await MessageTemplate.create({ workspaceId: i.ws, name: 'auto_test_marks', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 'old', components: [{ type: 'BODY', text: 'Hello, {{1}} has {{2}} today.' }] });
    await patch({ messages: { test_marks: { enabled: true, templateId: String(old._id) } } }).expect(200);
    await ready('test_marks', 'hinglish').expect(201);
    expect((await PanelSettings.findOne({ workspaceId: i.ws }))!.next.size).toBe(0);
    await patch({ language: 'hinglish' }).expect(200);
    await send(c);
    expect(lastSent()).toContain('"auto_test_marks"');
    await decide(/_hinglish$/, 'APPROVED');
    await send(c);
    expect(lastSent()).toContain('auto_test_marks_hinglish');
    const s = (await PanelSettings.findOne({ workspaceId: i.ws }))!;
    expect([s.next.size, s.templates.get('test_marks')!.equals(old._id)]).toEqual([0, false]);

    const hand = await MessageTemplate.create({ workspaceId: i.ws, name: 'my_marks', language: 'en', category: 'UTILITY', status: 'APPROVED', providerTemplateId: 'hand', components: [{ type: 'BODY', text: 'Hello, {{1}} has {{2}} today.' }] });
    await patch({ messages: { test_marks: { enabled: true, templateId: String(hand._id) } } }).expect(200);
    await patch({ language: 'en' }).expect(200);
    await ready('test_marks', 'en').expect(201);
    await decide(/_v2$/, 'APPROVED');
    await send(c);
    expect(lastSent()).toContain('my_marks');
  });
});

it('keeps a taken test in the portal after a change of batch, and says when a message is off', async () => {
  await i.patch('/institute', { portal: true }).expect(200);
  const [a, b] = [await i.batch(), await i.batch()];
  const s = await i.student(a, 'Asha');
  await Contact.updateMany({ workspaceId: i.ws }, { $set: { lastInboundAt: FAR } });
  const hour = 3_600_000;
  const made = async (batchId: string) => {
    const id = (await i.post('/quizzes', { name: `Test ${++n}`, batchIds: [batchId], opensAt: new Date(Date.now() - hour).toISOString(), closesAt: new Date(Date.now() + hour).toISOString(), minutes: 30, mode: 'omr', onPhone: true }).expect(201)).body.quiz.id as string;
    await i.put(`/quizzes/${id}/items`, { items: [{ options: 4, answer: [1], marks: 4, negative: 1 }] }).expect(200);
    await i.post(`/quizzes/${id}/publish`).expect(200);
    return id;
  };
  const [taken, other] = [await made(a.id), await made(a.id)];
  const portal = `/api/public/portal/${i.ws}`;
  await api().post(`${portal}/code`).send({ phone: s.phone }).expect(200);
  const code = /(\d{6})/.exec(i.texts().at(-1)!)![1];
  const auth = { Authorization: `Portal ${(await api().post(`${portal}/login`).send({ phone: s.phone, code }).expect(200)).body.session}` };
  const list = async () => (await api().get(`${portal}/students/${s.id}/quizzes`).set(auth).expect(200)).body.quizzes.map((q: { id: string }) => q.id).sort();
  await api().post(`${portal}/students/${s.id}/quizzes/${taken}/start`).set(auth).send({}).expect(201);
  expect(await list()).toEqual([taken, other].sort());
  const { Enrolment } = await import('../src/modules/education/education.model.js');
  await Enrolment.updateMany({ workspaceId: i.ws, studentId: s.id }, { $set: { batchId: b.id } });
  expect(await list()).toEqual([taken]);
  await api().post(`${portal}/students/${s.id}/quizzes/${other}/start`).set(auth).send({}).expect(404);
  expect(await Student.countDocuments({ workspaceId: i.ws })).toBe(1);

  expect((await i.get(`/quizzes/${taken}`).expect(200)).body.messages).toEqual({ link: true, marks: true });
  await patch({ messages: { test_marks: { enabled: false, templateId: null } } }).expect(200);
  expect((await i.get('/quizzes').expect(200)).body.messages).toEqual({ link: true, marks: false });
});
