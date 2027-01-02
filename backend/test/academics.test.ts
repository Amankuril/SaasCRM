import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Submission } from '../src/modules/academics/academics.model.js';
import { Batch } from '../src/modules/education/education.model.js';
import { PrivateFile } from '../src/modules/panel/panel.model.js';
import { studentAutomationTick } from '../src/modules/panelAutomations/students.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { PDF, as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let i: Institute;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

describe('subjects', () => {
  it('has each name once, and keeps a subject that is in use', async () => {
    const physics = await i.subject('Physics');
    await i.post('/subjects', { name: 'physics' }).expect(400);
    const b = await i.batch();
    await i.patch(`/batches/${b.id}`, { slots: [{ day: 1, start: '10:00', end: '11:00', subjectId: physics }] }).expect(200);
    expect((await i.del(`/subjects/${physics}`).expect(409)).body.error.code).toBe('SUBJECT_IN_USE');
    // Switching it off changes nothing else.
    await i.patch(`/subjects/${physics}`, { active: false }).expect(200);
    expect((await i.get('/subjects').expect(200)).body.subjects).toMatchObject([{ name: 'Physics', active: false }]);
    const teacher = await i.join('teacher');
    await i.post('/subjects', { name: 'Hindi' }, teacher).expect(403);
  });
  it('shows the teachers to choose from to the principal, who plans batches, but not to a teacher', async () => {
    expect((await i.get('/batches/staff', await i.join('principal')).expect(200)).body.teachers.length).toBeGreaterThan(0);
    await i.get('/batches/staff', await i.join('teacher')).expect(403);
  });
});

describe('homework', () => {
  it('says nothing while it is a draft, and tells each family once when it is published', async () => {
    const b = await i.batch();
    await i.student(b, 'Asha', '9811100001');
    await i.student(b, 'Ravi', '9811100001');
    await i.student(b, 'Meena', '9811100002');
    const due = addDays(await i.today(), 3);
    const hw = (await i.post('/homework', { title: 'Chapter 4', batchIds: [b.id], dueOn: due, maxMarks: 10 }).expect(201)).body.homework;
    expect(i.texts()).toHaveLength(0);
    const first = await i.post(`/homework/${hw.id}/publish`, { tell: true }).expect(200);
    expect(first.body.told).toMatchObject({ sent: 2, failed: 0 });
    await i.post(`/homework/${hw.id}/publish`, { tell: true }).expect(200);
    expect(i.texts()).toHaveLength(2);
    expect(i.texts()[0]).toMatch(/new homework for Batch A\.\n\nHomework: Chapter 4/);
  });

  it('counts who handed in, keeps marks within the limit, and reminds only the others', async () => {
    const b = await i.batch();
    const [asha, ravi] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    const day = await i.today();
    const hw = (await i.post('/homework', { title: 'Chapter 4', batchIds: [b.id], dueOn: day, maxMarks: 10 }).expect(201)).body.homework.id as string;
    await i.put(`/homework/${hw}/students/${asha.id}`, { status: 'checked', marks: 8 }).expect(409);
    await i.post(`/homework/${hw}/publish`).expect(200);
    await i.put(`/homework/${hw}/students/${asha.id}`, { status: 'checked', marks: 11 }).expect(400);
    const r = await i.put(`/homework/${hw}/students/${asha.id}`, { status: 'checked', marks: 8, feedback: 'Good' }).expect(200);
    expect(r.body.homework).toMatchObject({ students: 2, submitted: 1, checked: 1, pending: 1 });
    expect(r.body.students[0].submission).toMatchObject({ marks: 8, feedback: 'Good', via: 'paper' });
    await i.post(`/homework/${hw}/remind`).expect(200);
    await i.post(`/homework/${hw}/remind`).expect(200);
    expect(i.texts()).toEqual([expect.stringContaining('Ravi has not handed in "Chapter 4"')]);
    await i.del(`/homework/${hw}`).expect(409);
    await i.del(`/homework/${hw}/students/${ravi.id}`).expect(409);
  });

  it('reminds the day before by itself, once, and never about a draft', async () => {
    await i.automate({ homework: { enabled: true } });
    const b = await i.batch();
    const [asha] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    const day = await i.today();
    const make = async (title: string) => (await i.post('/homework', { title, batchIds: [b.id], dueOn: addDays(day, 6) }).expect(201)).body.homework.id as string;
    const open = await make('Open');
    await make('Draft');
    await i.post(`/homework/${open}/publish`).expect(200);
    await i.put(`/homework/${open}/students/${asha.id}`, { status: 'submitted' }).expect(200);
    const at = (d: string, t: string) => studentAutomationTick(zonedToUtc(d, t, 'Asia/Kolkata'));
    await at(addDays(day, 4), '10:00');
    expect(i.texts()).toHaveLength(0);
    await at(addDays(day, 5), '10:00');
    await at(addDays(day, 5), '11:00');
    await at(addDays(day, 6), '10:00');
    expect(i.texts()).toEqual([expect.stringContaining('Ravi has not handed in "Open"')]);
  });

  it('keeps teachers to their own batches', async () => {
    const teacher = await i.join('teacher');
    const [mine, other] = [await i.batch(teacher.id, 'Mine'), await i.batch(null, 'Other')];
    const due = addDays(await i.today(), 1);
    await i.post('/homework', { title: 'X', batchIds: [other.id], dueOn: due }, teacher).expect(400);
    const own = (await i.post('/homework', { title: 'X', batchIds: [mine.id], dueOn: due }, teacher).expect(201)).body.homework.id;
    const foreign = (await i.post('/homework', { title: 'Y', batchIds: [other.id], dueOn: due }).expect(201)).body.homework.id;
    const both = (await i.post('/homework', { title: 'Z', batchIds: [mine.id, other.id], dueOn: due }).expect(201)).body.homework.id;
    expect((await i.get('/homework', teacher).expect(200)).body.homework.map((h: { id: string }) => h.id).sort()).toEqual([own, both].sort());
    await i.get(`/homework/${foreign}`, teacher).expect(404);
    await i.patch(`/homework/${both}`, { title: 'Q' }, teacher).expect(403);
    const student = await i.student(other, 'Secret');
    await i.post(`/homework/${both}/publish`).expect(200);
    await i.put(`/homework/${both}/students/${student.id}`, { status: 'checked' }, teacher).expect(404);
    expect(JSON.stringify((await i.get(`/homework/${both}`, teacher).expect(200)).body)).not.toContain('Secret');
    const counsellor = await i.join('counsellor');
    await i.get('/homework', counsellor).expect(403);
  });
});

describe('study material', () => {
  const upload = (id: string, data: Buffer, type = 'application/pdf') => api().post(i.edu(`/materials/${id}/files`)).set(as(i.owner)).set('Content-Type', type).set('X-File-Name', 'notes.pdf').send(data);

  it('needs something to read, and its files open only through the material', async () => {
    const teacher = await i.join('teacher');
    const b = await i.batch();
    const m = (await i.post('/materials', { title: 'Optics', batchIds: [b.id], chapter: 'Light' }).expect(201)).body.material.id as string;
    await i.post(`/materials/${m}/publish`).expect(409);
    await upload(m, Buffer.from('<script>')).expect(400);
    const file = (await upload(m, PDF).expect(201)).body.file.id as string;
    expect((await i.post(`/materials/${m}/publish`).expect(200)).body.material.publishedAt).toBeTruthy();
    const got = await i.get(`/materials/${m}/files/${file}`).expect(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    await i.get(`/materials/${m}/files/${file}`, teacher).expect(404);
    await api().get(`/api/workspaces/${i.ws}/panel/files/${file}`).set(as(i.owner)).expect((r) => expect([403, 404]).toContain(r.status));
    await i.post('/materials', { title: 'X', batchIds: [b.id], url: 'javascript:alert(1)' }).expect(400);
    await i.del(`/materials/${m}`).expect(204);
    expect(await PrivateFile.countDocuments({ workspaceId: i.ws })).toBe(0);
  });
});

describe('timetable of days', () => {
  it('shows subject, teacher and room of each class, and an old screen does not wipe them', async () => {
    const t2 = await i.join('teacher');
    const physics = await i.subject('Physics');
    const b = await i.batch(null, 'Batch A', { room: 'R1' });
    const slots = [1, 2].map((day) => ({ day, start: '10:00', end: '11:00', subjectId: physics, teacherId: t2.id, room: 'Lab' }));
    await i.patch(`/batches/${b.id}`, { slots }).expect(200);
    await i.patch(`/batches/${b.id}`, { slots: slots.map(({ day, start, end }) => ({ day, start, end })) }).expect(200);
    const week = await i.get('/timetable?from=2027-03-01&to=2027-03-07').expect(200);
    expect(week.body.classes).toHaveLength(2);
    expect(week.body.classes[0]).toMatchObject({ day: '2027-03-01', subject: 'Physics', room: 'Lab', teacherId: t2.id, state: 'normal' });
    // The teacher of one subject reaches the batch.
    expect((await i.get('/batches', t2).expect(200)).body.batches).toHaveLength(1);
  });

  it('warns about a busy teacher, lets the substitute in for that day, and tells everything in one message', async () => {
    const [main, sub] = [await i.join('teacher'), await i.join('teacher')];
    const a = await i.batch(main.id, 'Batch A');
    await i.batch(sub.id, 'Batch B');
    await i.student(a);
    const day = await i.today();
    const change = { batchId: a.id, day, kind: 'changed', slotStart: '10:00', teacherId: sub.id };
    expect((await i.post('/timetable/changes', change).expect(409)).body.error.code).toBe('TIMETABLE_CLASH');
    await i.get(`/batches/${a.id}`, sub).expect(404);
    await i.post('/timetable/changes', { ...change, allowClash: true }).expect(201);
    await i.post('/timetable/changes', { batchId: a.id, day, kind: 'extra', start: '15:00', end: '16:00', note: 'Doubts' }).expect(201);
    await i.get(`/batches/${a.id}`, sub).expect(200);
    const list = (await i.get(`/timetable?from=${day}&to=${day}&batchId=${a.id}`).expect(200)).body;
    expect(list.classes.map((c: { state: string }) => c.state)).toEqual(['changed', 'extra']);
    expect(list.classes[0].insteadOf).toBeTruthy();
    expect(list.untold).toHaveLength(1);
    await i.post('/timetable/changes/tell', { batchId: a.id, day }).expect(200);
    await i.post('/timetable/changes/tell', { batchId: a.id, day }).expect(409);
    expect(i.texts()).toHaveLength(1);
    expect(i.texts()[0]).toContain('10:00-11:00');
    expect(i.texts()[0]).toContain('Extra class 15:00-16:00');
    // Cancelling the class replaces the change, and the substitute is out again.
    await i.post('/timetable/changes', { batchId: a.id, day, kind: 'cancelled', slotStart: '10:00', note: 'Sick' }).expect(201);
    await i.get(`/batches/${a.id}`, sub).expect(404);
    expect((await Batch.findOne({ _id: a.id, workspaceId: i.ws }))!.cover).toHaveLength(0);
    await i.post('/timetable/changes/tell', { batchId: a.id, day }).expect(200);
    expect(i.texts()[1]).toContain('10:00 class cancelled (Sick)');
    await i.post('/timetable/changes', { batchId: a.id, day, kind: 'cancelled', slotStart: '10:00' }, main).expect(403);
  });

  it('has no classes on a holiday', async () => {
    const b = await i.batch();
    const e = (await i.post('/events', { title: 'Holi', type: 'holiday', from: '2027-03-22', to: '2027-03-22' }).expect(201)).body.event.id as string;
    const state = async () => (await i.get(`/timetable?from=2027-03-22&to=2027-03-22&batchId=${b.id}`).expect(200)).body.classes[0];
    expect((await state()).state).toBe('normal');
    await i.post(`/events/${e}/publish`).expect(200);
    expect(await state()).toMatchObject({ state: 'holiday', note: 'Holi' });
  });
});

describe('erasing a student', () => {
  it('takes their homework, files and remarks along', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const hw = (await i.post('/homework', { title: 'X', batchIds: [b.id], dueOn: await i.today() }).expect(201)).body.homework.id;
    await i.post(`/homework/${hw}/publish`).expect(200);
    await i.put(`/homework/${hw}/students/${s.id}`, { status: 'submitted' }).expect(200);
    await i.post(`/remarks/${s.id}`, { text: 'Works hard' }).expect(201);
    const { erase } = await import('../src/modules/privacy/erase.service.js');
    const { Remark } = await import('../src/modules/academics/academics.model.js');
    const { Workspace } = await import('../src/modules/workspaces/workspace.model.js');
    const { Enrolment } = await import('../src/modules/education/education.model.js');
    await Enrolment.updateMany({ workspaceId: i.ws }, { $set: { status: 'completed' } });
    const ws = (await Workspace.findById(i.ws))!;
    const sub = (await Submission.findOne({ workspaceId: i.ws }))!;
    await PrivateFile.create({ workspaceId: i.ws, gridId: sub._id, scope: 'homework', ownerId: sub._id, name: 'a.pdf', mimeType: 'application/pdf', size: 1 });
    await erase(ws, 'student', sub.studentId);
    expect(await Promise.all([Submission, Remark, PrivateFile].map((m) => (m as typeof Submission).countDocuments({ workspaceId: i.ws })))).toEqual([0, 0, 0]);
  });
});
