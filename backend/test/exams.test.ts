import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Test } from '../src/modules/education/education.model.js';
import { handleParentWord } from '../src/modules/panelAutomations/parentWords.service.js';
import { PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { studentAutomationTick } from '../src/modules/panelAutomations/students.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { done, institute, type Institute } from './eduHelpers.js';

let i: Institute;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

const files = () => i.fake.sent.filter((s) => (s.message as { mediaType?: string }).mediaType === 'document').length;
interface Paper {
  id: string;
  subject: { name: string };
}
/** An exam in physics and chemistry for one batch of three students. */
async function setup(day?: string) {
  const b = await i.batch();
  const [asha, ravi, meena] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi'), await i.student(b, 'Meena')];
  const [physics, chemistry] = [await i.subject('Physics'), await i.subject('Chemistry')];
  const on = day ?? (await i.today());
  const exam = (await i.post('/exams', { name: 'Half yearly', type: 'mid_term', batchIds: [b.id] }).expect(201)).body.exam.id as string;
  const paper = { batchIds: [b.id], day: on, start: '10:00', end: '12:00', maxMarks: 100 };
  await i.post(`/exams/${exam}/papers`, { ...paper, subjectId: physics }).expect(201);
  const r = await i.post(`/exams/${exam}/papers`, { ...paper, subjectId: chemistry, start: '14:00', end: '16:00' }).expect(201);
  const papers = r.body.exam.papers as Paper[];
  const id = (name: string) => papers.find((p) => p.subject.name === name)!.id;
  const mark = (p: string, marks: [string, number | null][], who = i.owner) => i.put(`/tests/${id(p)}/marks`, { results: marks.map(([studentId, m]) => ({ studentId, marks: m })) }, who);
  return { b, asha, ravi, meena, physics, exam, id, mark, on };
}

describe('papers', () => {
  it('refuses a second paper at the same time or in the same subject', async () => {
    const x = await setup();
    const p = { batchIds: [x.b.id], day: x.on, start: '11:00', end: '13:00', maxMarks: 50 };
    expect((await i.post(`/exams/${x.exam}/papers`, { ...p, subjectId: await i.subject('Maths') }).expect(409)).body.error.code).toBe('TIMETABLE_CLASH');
    await i.post(`/exams/${x.exam}/papers`, { ...p, start: '18:00', end: '19:00', subjectId: x.physics }).expect(400);
  });

  it('is planned by the principal, and marked by the teacher of the batch only', async () => {
    const [teacher, principal, other] = [await i.join('teacher'), await i.join('principal'), await i.join('teacher')];
    const x = await setup();
    await i.patch(`/batches/${x.b.id}`, { teacherId: teacher.id }).expect(200);
    await i.post('/exams', { name: 'X', type: 'final', batchIds: [x.b.id] }, teacher).expect(403);
    await i.post('/exams', { name: 'X', type: 'final', batchIds: [x.b.id] }, principal).expect(201);
    await x.mark('Physics', [[x.asha.id, 50]], teacher).expect(200);
    await x.mark('Physics', [[x.asha.id, 50]], other).expect(404);
    await i.get(`/exams/${x.exam}`, other).expect(404);
    await i.post(`/exams/${x.exam}/publish`, {}, teacher).expect(403);
  });

  it('shows class tests and exams apart, and old tests stay', async () => {
    const x = await setup();
    await i.post('/tests', { batchId: x.b.id, name: 'Old test', day: x.on, maxMarks: 20 }).expect(201);
    expect((await i.get('/tests?own=1').expect(200)).body.tests.map((t: { name: string }) => t.name)).toEqual(['Old test']);
    expect((await i.get('/tests').expect(200)).body.tests).toHaveLength(3);
    await i.del(`/tests/${x.id('Physics')}`).expect(409);
    await i.post(`/tests/${x.id('Physics')}/send`).expect(409);
  });
});

describe('results', () => {
  it('adds up marks, grades, ranks and absences', async () => {
    const x = await setup();
    await x.mark('Physics', [[x.asha.id, 90], [x.ravi.id, 40], [x.meena.id, 90]]).expect(200);
    await x.mark('Chemistry', [[x.asha.id, 70], [x.ravi.id, null], [x.meena.id, 70]]).expect(200);
    const r = (await i.get(`/exams/${x.exam}/results`).expect(200)).body;
    const of = (name: string) => r.rows.find((y: { name: string }) => y.name === name);
    expect(of('Asha')).toMatchObject({ total: 160, max: 200, percent: 80, grade: 'A', rank: 1, passed: true, complete: true });
    expect(of('Meena').rank).toBe(1);
    expect(of('Ravi')).toMatchObject({ total: 40, max: 200, percent: 20, rank: 3, passed: false });
    expect(r.summary).toMatchObject({ students: 3, complete: 3, passed: 2, average: 60 });
    for (const f of ['report-cards.pdf', 'admit-cards.pdf', 'result-table?format=pdf']) expect((await i.get(`/exams/${x.exam}/${f}`).expect(200)).body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await i.get(`/exams/${x.exam}/result-table?format=xlsx`).expect(200)).headers['content-type']).toContain('spreadsheetml');
  });

  it('takes the absence noted in the hall, and refuses it for someone with marks', async () => {
    const x = await setup();
    await i.put(`/exams/${x.exam}/papers/${x.id('Physics')}/attendance`, { absent: [x.ravi.id] }).expect(200);
    await x.mark('Physics', [[x.asha.id, 10]]).expect(200);
    await i.put(`/exams/${x.exam}/papers/${x.id('Physics')}/attendance`, { absent: [x.asha.id] }).expect(400);
    const rows = (await i.get(`/exams/${x.exam}/results`).expect(200)).body.rows as { name: string; papers: { subject: string; state: string }[] }[];
    expect(rows.find((r) => r.name === 'Ravi')!.papers[0]!.state).toBe('absent');
    expect(rows.find((r) => r.name === 'Meena')!.papers[0]!.state).toBe('missing');
  });

  it('never tells an unpublished result, and a published one once with its report card', async () => {
    const x = await setup();
    await x.mark('Physics', [[x.asha.id, 90], [x.ravi.id, 40], [x.meena.id, 60]]).expect(200);
    await PanelAutomation.updateOne({ workspaceId: i.ws }, { $set: { words: { enabled: true, off: [], extra: {}, used: {} } } }, { upsert: true });
    const ask = async (id: string) => {
      const before = i.texts().length;
      await handleParentWord((await Workspace.findById(i.ws))!, (await Contact.findOne({ _id: x.asha.contactId, workspaceId: i.ws }))!, { id, text: 'result' }, 'rest');
      return i.texts()[before]!;
    };
    expect(await ask('a')).toContain('No result of Asha has been announced');
    i.fake.sent.length = 0;

    const no = await i.post(`/exams/${x.exam}/publish`, { tell: true }).expect(409);
    expect(no.body.error).toMatchObject({ code: 'MARKS_MISSING', details: { missing: 3 } });
    expect(i.fake.sent).toHaveLength(0);
    await x.mark('Chemistry', [[x.asha.id, 70], [x.ravi.id, 50], [x.meena.id, 60]]).expect(200);
    await i.put(`/exams/${x.exam}/hold/${x.ravi.id}`, { hold: true, reason: 'Fees' }).expect(200);
    const yes = await i.post(`/exams/${x.exam}/publish`, { tell: true }).expect(200);
    expect(yes.body.told).toMatchObject({ sent: 2, failed: 0 });
    expect(files()).toBe(2);
    await i.post(`/exams/${x.exam}/publish`, { tell: true }).expect(200);
    expect(i.texts()).toHaveLength(2);
    expect(files()).toBe(2);
    expect(i.texts().join()).toContain('160 of 200 (80%), grade A, rank 1');
    expect(i.texts().join()).not.toContain('Ravi');
    expect(await ask('b')).toContain('90/100');

    // Marks are fixed while it is out.
    await x.mark('Physics', [[x.asha.id, 95]]).expect(409);
    await i.put(`/exams/${x.exam}/hold/${x.ravi.id}`, { hold: false, tell: true }).expect(200);
    expect(i.texts().at(-1)).toContain('The result of Ravi');
    await i.post(`/exams/${x.exam}/unpublish`).expect(200);
    expect(await ask('c')).toContain('No result of Asha has been announced');
    expect(await Test.countDocuments({ workspaceId: i.ws, locked: true })).toBe(0);
  });

  it('keeps the grades it was published with', async () => {
    const x = await setup();
    for (const p of ['Physics', 'Chemistry']) await x.mark(p, [[x.asha.id, 80], [x.ravi.id, 50], [x.meena.id, 60]]).expect(200);
    await i.post(`/exams/${x.exam}/publish`).expect(200);
    await i.patch('/institute', { grades: [{ name: 'P', from: 0 }] }).expect(200);
    const grade = async () => (await i.get(`/exams/${x.exam}/results`).expect(200)).body.rows[0].grade;
    expect(await grade()).toBe('A');
    await i.post(`/exams/${x.exam}/unpublish`).expect(200);
    expect(await grade()).toBe('P');
    await i.patch('/institute', { grades: [{ name: 'A', from: 50 }] }).expect(400);
  });
});

describe('exam messages', () => {
  it('sends the timetable once, again after a paper moved, and one reminder the day before', async () => {
    await i.automate({ exam: { enabled: true } });
    const day = addDays(await i.today(), 10);
    const x = await setup(day);
    const at = (d: string) => studentAutomationTick(zonedToUtc(d, '10:00', 'Asia/Kolkata'));
    await at(addDays(day, -1));
    expect(i.texts()).toHaveLength(0);
    for (let n = 0; n < 2; n++) await i.post(`/exams/${x.exam}/schedule`, { tell: true }).expect(200);
    expect(i.texts()).toHaveLength(3);
    await i.patch(`/exams/${x.exam}/papers/${x.id('Physics')}`, { start: '09:00' }).expect(200);
    await i.post(`/exams/${x.exam}/schedule`, { tell: true }).expect(200);
    expect(i.texts()).toHaveLength(6);
    await PanelAutomation.updateOne({ workspaceId: i.ws }, { $set: { 'students.doneOn': null } });
    await at(addDays(day, -1));
    await at(day);
    expect(i.texts()).toHaveLength(9);
    expect(i.texts().at(-1)).toContain('Physics (09:00) and Chemistry (14:00)');
  });
});
