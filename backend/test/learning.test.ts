import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LectureView } from '../src/modules/learning/learning.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let I: Institute;
beforeEach(async () => {
  I = await institute();
  await I.patch('/institute', { portal: true }).expect(200);
});
afterEach(done);

const at = (p = '') => `/api/public/portal/${I.ws}${p}`;
async function login(phone: string): Promise<{ Authorization: string }> {
  await api().post(at('/code')).send({ phone }).expect(200);
  const code = /(\d{6})/.exec(I.texts().at(-1) ?? '')![1];
  return { Authorization: `Portal ${(await api().post(at('/login')).send({ phone, code }).expect(200)).body.session as string}` };
}
const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

describe('syllabus', () => {
  it('keeps one list for a course and the progress of each batch', async () => {
    const b = await I.batch(null, 'Syllabus');
    const physics = await I.subject('Physics S');
    const add = (names: string[], subjectId: string | null = physics) => I.post('/syllabus/chapters', { courseId: b.course, subjectId, names });
    expect((await add(['Motion', 'Force', 'motion']).expect(201)).body).toEqual({ added: 2, skipped: 1 });
    expect((await add(['Force', 'Energy']).expect(201)).body).toEqual({ added: 1, skipped: 1 });
    await add([]).expect(400);
    const read = async () => (await I.get(`/syllabus/batches/${b.id}`).expect(200)).body.subjects[0] as { name: string; done: number; chapters: { id: string; name: string; state: string; doneOn: string | null }[] };
    let s = await read();
    expect(s.chapters.map((c) => c.name)).toEqual(['Motion', 'Force', 'Energy']);
    await I.patch(`/syllabus/chapters/${s.chapters[2]!.id}`, { move: 'up' }).expect(200);
    await I.patch(`/syllabus/chapters/${s.chapters[0]!.id}`, { name: 'Motion in a line', move: 'up' }).expect(200);
    s = await read();
    expect(s.chapters.map((c) => c.name)).toEqual(['Motion in a line', 'Energy', 'Force']);

    const day = await I.today();
    const mark = (n: number, body: object) => I.put(`/syllabus/batches/${b.id}/chapters/${s.chapters[n]!.id}`, body);
    await mark(0, { state: 'done' }).expect(200);
    await mark(1, { state: 'doing', dueOn: addDays(day, -1) }).expect(200);
    await mark(2, { state: 'done', doneOn: addDays(day, 1) }).expect(400);
    expect(await read()).toMatchObject({ done: 1, chapters: [{ state: 'done', doneOn: day }, { state: 'doing' }, { state: 'open' }] });
    expect((await I.get('/syllabus').expect(200)).body.batches.find((x: { id: string }) => x.id === b.id)).toMatchObject({ total: 3, done: 1, late: 1 });
    await mark(0, { state: 'open' }).expect(200);
    expect(await read()).toMatchObject({ done: 0, chapters: [{ doneOn: null }, {}, {}] });

    await I.del(`/subjects/${physics}`).expect(409);
    await I.del(`/syllabus/chapters/${s.chapters[1]!.id}`).expect(204);
    expect((await I.get('/syllabus').expect(200)).body.batches.find((x: { id: string }) => x.id === b.id)).toMatchObject({ total: 2, late: 0 });
  });

  it('lets a teacher mark the own batches only, and never change the list', async () => {
    const teacher = await I.join('teacher');
    const own = await I.batch(teacher.id, 'T own');
    const other = await I.batch(null, 'T other');
    for (const b of [own, other]) await I.post('/syllabus/chapters', { courseId: b.course, names: ['One'] }).expect(201);
    const idOf = async (b: { id: string }) => (await I.get(`/syllabus/batches/${b.id}`).expect(200)).body.subjects[0].chapters[0].id as string;
    await I.put(`/syllabus/batches/${own.id}/chapters/${await idOf(own)}`, { state: 'done' }, teacher).expect(200);
    await I.put(`/syllabus/batches/${other.id}/chapters/${await idOf(other)}`, { state: 'done' }, teacher).expect(404);
    // A chapter of another course.
    await I.put(`/syllabus/batches/${own.id}/chapters/${await idOf(other)}`, { state: 'done' }).expect(404);
    await I.post('/syllabus/chapters', { courseId: own.course, names: ['Two'] }, teacher).expect(403);
    expect((await I.get('/syllabus', teacher).expect(200)).body.batches.map((b: { id: string }) => b.id)).toEqual([own.id]);
  });
});

describe('live and recorded classes', () => {
  it('checks the links and tells every family once', async () => {
    const b = await I.batch(null, 'Live');
    await I.student(b, 'Anu');
    await I.student(b, 'Binu');
    const make = (more: object) => I.post('/classes', { title: 'Optics', batchIds: [b.id], ...more });
    await make({}).expect(400);
    await make({ startsAt: soon(60) }).expect(400);
    await make({ videoUrl: 'javascript:alert(1)' }).expect(400);
    const l = (await make({ startsAt: soon(60), joinUrl: 'https://meet.google.com/abc-defg-hij' }).expect(201)).body.lecture;
    await I.post(`/classes/${l.id}/tell`, { about: 'recording' }).expect(400);
    const before = I.texts().length;
    expect((await I.post(`/classes/${l.id}/tell`, { about: 'live' }).expect(200)).body.told).toMatchObject({ sent: 2, failed: 0 });
    await I.post(`/classes/${l.id}/tell`, { about: 'live' }).expect(200);
    expect(I.texts().slice(before)).toHaveLength(2);
    expect(I.texts().at(-1)).toContain(`/portal/${I.ws}/classes`);
    // The link of the meeting itself is never in the message.
    expect(I.texts().at(-1)).not.toContain('meet.google');
    await I.patch(`/classes/${l.id}`, { startsAt: soon(120) }).expect(200);
    await I.post(`/classes/${l.id}/tell`, { about: 'live' }).expect(200);
    expect(I.texts().slice(before)).toHaveLength(4);
    await I.patch(`/classes/${l.id}`, { startsAt: soon(-300), videoUrl: 'https://youtu.be/dQw4w9WgXcQ' }).expect(200);
    await I.post(`/classes/${l.id}/tell`, { about: 'live' }).expect(400);
    expect((await I.post(`/classes/${l.id}/tell`, { about: 'recording' }).expect(200)).body.told.sent).toBe(2);
    await I.del(`/classes/${l.id}`).expect(204);
    await I.get(`/classes/${l.id}`).expect(404);
  });

  it('opens in the portal for the own batch, the live link only near the time, and notes who came', async () => {
    const [b, other] = [await I.batch(null, 'P live'), await I.batch(null, 'P other')];
    const s = await I.student(b, 'Chitra');
    const auth = await login(s.phone);
    const p = (rest: string) => at(`/students/${s.id}${rest}`);
    const make = async (title: string, more: object, batch = b.id) => (await I.post('/classes', { title, batchIds: [batch], ...more }).expect(201)).body.lecture.id as string;
    const join = { joinUrl: 'https://zoom.us/j/1' };
    const now = await make('Now', { startsAt: soon(10), ...join });
    const later = await make('Later', { startsAt: soon(90), ...join });
    await make('Gone', { startsAt: soon(-300), ...join });
    const video = await make('Video', { videoUrl: 'https://youtu.be/dQw4w9WgXcQ' });
    const foreign = await make('Foreign', { videoUrl: 'https://youtu.be/dQw4w9WgXcQ' }, other.id);

    const list = (await api().get(p('/classes')).set(auth).expect(200)).body.classes as { title: string; live: boolean; over: boolean; video: boolean }[];
    expect(new Map(list.map((c) => [c.title, [c.live, c.over, c.video]]))).toEqual(new Map([['Later', [false, false, false]], ['Now', [true, false, false]], ['Video', [false, true, true]]]));
    expect(JSON.stringify(list)).not.toContain('zoom.us');
    const open = (id: string, what: string) => api().post(p(`/classes/${id}/open`)).set(auth).send({ what });
    expect((await open(now, 'join').expect(200)).body.url).toBe('https://zoom.us/j/1');
    await open(now, 'join').expect(200);
    await open(later, 'join').expect(409);
    await open(now, 'watch').expect(404);
    await open(foreign, 'watch').expect(404);
    await open(video, 'watch').expect(200);
    await api().get(p('/classes')).expect(401);

    const d = (await I.get(`/classes/${now}`).expect(200)).body;
    expect(d.lecture).toMatchObject({ joined: 1, watched: 0 });
    expect(d.students).toMatchObject([{ name: 'Chitra', watchedAt: null }]);
    expect(d.students[0].joinedAt).not.toBeNull();
    expect((await LectureView.findOne({ workspaceId: I.ws, lectureId: now }))!.times).toBe(2);

    // The same family sees its syllabus and the code of the ID card.
    await I.post('/syllabus/chapters', { courseId: b.course, names: ['Light'] }).expect(201);
    expect((await api().get(p('/syllabus')).set(auth).expect(200)).body.batches).toMatchObject([{ name: 'P live', subjects: [{ done: 0, chapters: [{ name: 'Light', state: 'open' }] }] }]);
    const { code } = (await api().get(p('/card')).set(auth).expect(200)).body;
    expect((await I.get(`/checkin/cards/${s.id}`).expect(200)).body.code).toBe(code);
  });

  it('a teacher changes the own ones, or those of the own batches', async () => {
    const teacher = await I.join('teacher');
    const [own, other] = [await I.batch(teacher.id, 'C own'), await I.batch(null, 'C other')];
    const video = { videoUrl: 'https://youtu.be/dQw4w9WgXcQ' };
    await I.post('/classes', { title: 'X', batchIds: [other.id], ...video }, teacher).expect(400);
    const both = (await I.post('/classes', { title: 'Both', batchIds: [own.id, other.id], ...video }).expect(201)).body.lecture.id;
    await I.get(`/classes/${both}`, teacher).expect(200);
    await I.patch(`/classes/${both}`, { title: 'Mine' }, teacher).expect(403);
    const single = (await I.post('/classes', { title: 'Single', batchIds: [other.id], ...video }).expect(201)).body.lecture.id;
    await I.get(`/classes/${single}`, teacher).expect(404);
  });
});
