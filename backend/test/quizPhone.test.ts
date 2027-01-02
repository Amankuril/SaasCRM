import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Student } from '../src/modules/education/education.model.js';
import { PrivateFile } from '../src/modules/panel/panel.model.js';
import { Attempt, Quiz } from '../src/modules/quiz/quiz.model.js';
import { publishDue } from '../src/modules/quiz/quiz.service.js';
import { FAR, PDF, as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

/** Tests on the phone: written answers, OMR circles in the portal, the question paper, and results that go out by themselves. */
let i: Institute;
beforeEach(async () => {
  i = await institute();
  await i.patch('/institute', { portal: true }).expect(200);
});
afterEach(done);

const at = (p = '') => `/api/public/portal/${i.ws}${p}`;
async function login(phone: string): Promise<string> {
  await api().post(at('/code')).send({ phone }).expect(200);
  const code = /(\d{6})/.exec(i.texts().at(-1) ?? '')![1];
  return (await api().post(at('/login')).send({ phone, code }).expect(200)).body.session as string;
}
type Person = { id: string; token: string };
const url = (p: Person, rest: string) => at(`/students/${p.id}/quizzes${rest}`);
const auth = (p: Person) => ({ Authorization: `Portal ${p.token}` });
const look = (p: Person, rest = '') => api().get(url(p, rest)).set(auth(p));
const send = (p: Person, rest: string, body: object = {}, method: 'post' | 'put' = 'post') => api()[method](url(p, rest)).set(auth(p)).send(body);
const upload = (p: Person, rest: string, data = PDF, type = 'application/pdf') => api().post(url(p, rest)).set(auth(p)).set('Content-Type', type).set('x-file-name', 'page.pdf').send(data);
const paper = (id: string) => api().post(i.edu(`/quizzes/${id}/paper`)).set(as(i.owner)).set('Content-Type', 'application/pdf').set('x-file-name', 'paper.pdf').send(PDF);

const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const person = async (b: { course: string; id: string }, name: string): Promise<Person & { phone: string }> => {
  const s = await i.student(b, name);
  return { id: s.id, phone: s.phone, token: await login(s.phone) };
};
const make = async (batchId: string, more: object = {}) => (await i.post('/quizzes', { name: 'Unit test', batchIds: [batchId], opensAt: hours(-1), closesAt: hours(2), minutes: 30, ...more }).expect(201)).body.quiz.id as string;
const over = (id: string) => Quiz.updateOne({ _id: id, workspaceId: i.ws }, { $set: { closesAt: new Date(Date.now() - 1000) } });
const ask = async (body: object) => (await i.post('/questions', body).expect(201)).body.question.id as string;

describe('written answers', () => {
  it('takes text and files while the clock runs, waits for the marks, and then sends the result by itself', async () => {
    const b = await i.batch();
    const [asha, ravi] = [await person(b, 'Asha'), await person(b, 'Ravi')];
    const essay = await ask({ kind: 'written', text: 'Explain inertia', explanation: 'A body keeps its state.', options: ['x'], answer: [0] });
    const pick = await ask({ text: 'Vector?', options: ['Mass', 'Force'], answer: [1] });
    const id = await make(b.id, { show: 'now', autoResult: true });
    const items = (await i.put(`/quizzes/${id}/items`, { items: [essay, pick].map((questionId) => ({ questionId, marks: 5, negative: 1 })) }).expect(200)).body.items as { id: string; kind: string; options: string[] }[];
    expect(items[0]).toMatchObject({ kind: 'written', options: [] });
    const [w, c] = [items[0]!.id, items[1]!.id];
    await i.post(`/quizzes/${id}/publish`).expect(200);
    await upload(asha, `/${id}/items/${w}/files`).expect(409);

    const start = (await send(asha, `/${id}/start`).expect(201)).body;
    expect(JSON.stringify(start)).not.toContain('keeps its state');
    const file = (await upload(asha, `/${id}/items/${w}/files`).expect(201)).body.file.id as string;
    await send(asha, `/${id}/answers`, { answers: { [w]: { t: 'It resists change.', f: [{ id: 'x' }] }, [c]: { c: [1] } } }, 'put').expect(200);
    // Text and files do not wipe each other.
    expect((await send(asha, `/${id}/start`).expect(200)).body.answers[w]).toMatchObject({ t: 'It resists change.', f: [{ id: file }] });
    await upload(asha, `/${id}/items/${c}/files`).expect(404);
    await upload(asha, `/${id}/items/${w}/files`, Buffer.from('<html>')).expect(400);
    const second = (await upload(asha, `/${id}/items/${w}/files`).expect(201)).body.file.id as string;
    await api().delete(url(asha, `/${id}/items/${w}/files/${second}`)).set(auth(asha)).expect(204);
    await Promise.all(Array.from({ length: 6 }, () => upload(asha, `/${id}/items/${w}/files`)));
    expect((await Attempt.findOne({ workspaceId: i.ws, quizId: id }))!.answers[w].f).toHaveLength(5);
    expect(await PrivateFile.countDocuments({ workspaceId: i.ws, scope: 'homework' })).toBe(5);
    expect((await upload(asha, `/${id}/items/${w}/files`).expect(409)).body.error.code).toBe('TOO_MANY_FILES');
    await look(asha, `/${id}/files/${file}`).expect(200);
    await look(ravi, `/${id}/files/${file}`).expect(404);

    // Marks are not shown before the teacher gave them, even with "right after handing in".
    expect((await send(asha, `/${id}/submit`).expect(200)).body.score).toBeNull();
    await upload(asha, `/${id}/items/${w}/files`).expect(409);
    await api().delete(url(asha, `/${id}/items/${w}/files/${file}`)).set(auth(asha)).expect(409);
    expect((await look(asha).expect(200)).body.quizzes).toMatchObject([{ state: 'done', score: null, written: true }]);
    await look(asha, `/${id}/result`).expect(409);
    await send(ravi, `/${id}/start`).expect(201);
    await send(ravi, `/${id}/submit`, { answers: { [c]: { c: [0] } } }).expect(200);
    await over(id);
    expect((await i.get(`/quizzes/${id}/results`).expect(200)).body).toMatchObject({ quiz: { toMark: 1 }, rows: [{ name: 'Ravi', score: -1, rank: 1 }, { name: 'Asha', toMark: 1, rank: null }] });
    expect((await i.post(`/quizzes/${id}/results/publish`).expect(409)).body.error.code).toBe('NOT_MARKED');
    expect(await publishDue()).toBe(0);

    const seen = (await i.get(`/quizzes/${id}/students/${asha.id}`).expect(200)).body;
    expect(seen.items[0]).toMatchObject({ written: 'It resists change.', state: 'open', marked: false });
    await api().get(i.edu(`/quizzes/${id}/students/${asha.id}/files/${file}`)).set(as(i.owner)).expect(200);
    await api().get(i.edu(`/quizzes/${id}/students/${ravi.id}/files/${file}`)).set(as(i.owner)).expect(404);
    const stranger = await i.join('teacher');
    await api().get(i.edu(`/quizzes/${id}/students/${asha.id}/files/${file}`)).set(as(stranger)).expect(404);
    await i.put(`/quizzes/${id}/students/${asha.id}/marks`, { marks: { [w]: { marks: 3 } } }, stranger).expect(404);
    await i.put(`/quizzes/${id}/students/${asha.id}/marks`, { marks: { [w]: { marks: 6 } } }).expect(400);
    await i.put(`/quizzes/${id}/students/${asha.id}/marks`, { marks: { [c]: { marks: 1 } } }).expect(400);
    expect((await i.put(`/quizzes/${id}/students/${asha.id}/marks`, { marks: { [w]: { marks: 3.5, note: 'Good, add an example.' } } }).expect(200)).body).toEqual({ score: 8.5, toMark: 0 });

    const before = i.texts().length;
    expect(await publishDue()).toBe(1);
    expect(await publishDue()).toBe(0);
    const out = i.texts().slice(before);
    expect(out).toHaveLength(2);
    expect(out.join()).toContain('8.5 out of 10 (rank 1)');
    expect((await look(asha, `/${id}/result`).expect(200)).body).toMatchObject({ score: 8.5, rank: 1, items: [{ state: 'part', got: 3.5, note: 'Good, add an example.', written: 'It resists change.' }, { state: 'right' }] });
    await api().get(i.edu(`/quizzes/${id}/results.xlsx`)).set(as(i.owner)).expect(200);
    // Taken back by the teacher: it stays back.
    await i.post(`/quizzes/${id}/results/hide`).expect(200);
    expect(await publishDue()).toBe(0);
    // Another try, and the test itself, take their files with them.
    await i.del(`/quizzes/${id}/students/${asha.id}`).expect(204);
    expect(await PrivateFile.countDocuments({ workspaceId: i.ws })).toBe(0);
  });
});

describe('an OMR test on the phone', () => {
  it('shows the paper and the circles, runs on the clock and cannot hold text', async () => {
    const b = await i.batch();
    const asha = await person(b, 'Asha');
    const id = await make(b.id, { mode: 'omr', onPhone: true, autoResult: true, shuffle: true });
    const items = (await i.put(`/quizzes/${id}/items`, { items: [0, 1, 2, 3].map((n) => ({ options: 4, answer: [n], marks: 4, negative: 1 })) }).expect(200)).body.items as { id: string }[];
    await paper(id).expect(201);
    expect((await i.get(`/quizzes/${id}`).expect(200)).body).toMatchObject({ quiz: { portal: true, state: 'draft' }, papers: [{ name: 'paper.pdf' }] });
    expect((await look(asha).expect(200)).body.quizzes).toEqual([]);
    await i.post(`/quizzes/${id}/publish`).expect(200);
    expect((await look(asha).expect(200)).body.quizzes).toMatchObject([{ mode: 'omr', state: 'open', minutes: 30 }]);
    const fileId = (await i.get(`/quizzes/${id}`).expect(200)).body.papers[0].id as string;
    await look(asha, `/${id}/files/${fileId}`).expect(404);

    const start = (await send(asha, `/${id}/start`).expect(201)).body;
    expect(start).toMatchObject({ mode: 'omr', papers: [{ id: fileId, mimeType: 'application/pdf' }] });
    // The same order as on the paper, whatever "shuffle" says.
    expect(start.questions.map((q: { id: string }) => q.id)).toEqual(items.map((x) => x.id));
    expect(JSON.stringify(start)).not.toContain('"answer"');
    await look(asha, `/${id}/files/${fileId}`).expect(200);
    await send(asha, `/${id}/answers`, { answers: { [items[0]!.id]: { c: [0] }, [items[1]!.id]: { c: [3] } } }, 'put').expect(200);
    // Nobody presses "Hand in": the clock does it with what was saved.
    await Attempt.updateOne({ workspaceId: i.ws, quizId: id }, { $set: { endsAt: new Date(Date.now() - 60_000) } });
    await over(id);
    expect(await publishDue()).toBe(1);
    expect(i.texts().at(-1)).toContain('3 out of 16 (rank 1)');
    expect((await look(asha, `/${id}/result`).expect(200)).body).toMatchObject({ score: 3, correct: 1, wrong: 1, blank: 2 });
  });

  it('on paper stays as it was: not in the portal before the result, and never out by itself without sheets', async () => {
    const b = await i.batch();
    const asha = await person(b, 'Asha');
    const id = await make(b.id, { mode: 'omr', autoResult: true });
    await i.put(`/quizzes/${id}/items`, { items: [{ options: 4, answer: [1], marks: 4, negative: 1 }] }).expect(200);
    expect((await i.post(`/quizzes/${id}/publish`, { tell: true }).expect(200)).body.told).toBeNull();
    expect((await look(asha).expect(200)).body.quizzes).toEqual([]);
    await send(asha, `/${id}/start`).expect(404);
    await over(id);
    expect(await publishDue()).toBe(0);
  });

  it('refuses written questions on a sheet', async () => {
    const b = await i.batch();
    const q = await ask({ kind: 'written', text: 'Explain' });
    const id = await make(b.id, { mode: 'omr', onPhone: true });
    await i.put(`/quizzes/${id}/items`, { items: [{ questionId: q, marks: 4, negative: 0 }] }).expect(200);
    expect((await i.post(`/quizzes/${id}/publish`).expect(409)).body.error.code).toBe('NUMBER_QUESTION');
    expect((await i.get('/questions?options=1').expect(200)).body.questions).toEqual([]);
  });
});

it("sends the link and the marks to the student's own number too, where the student signs in", async () => {
  const b = await i.batch();
  const s = await i.student(b, 'Asha');
  await i.student(b, 'Ravi');
  const own = '+919822200011';
  await Student.updateOne({ _id: s.id, workspaceId: i.ws }, { $set: { phone: own } });
  await Contact.create({ workspaceId: i.ws, phoneE164: own, source: 'manual_send', lastInboundAt: FAR });
  const q = await ask({ text: 'Vector?', options: ['Mass', 'Force'], answer: [1] });
  const id = await make(b.id);
  const items = (await i.put(`/quizzes/${id}/items`, { items: [{ questionId: q, marks: 4, negative: 1 }] }).expect(200)).body.items;
  const from = i.fake.sent.length;
  expect((await i.post(`/quizzes/${id}/publish`, { tell: true }).expect(200)).body.told).toMatchObject({ sent: 3, failed: 0 });
  await i.post(`/quizzes/${id}/publish`, { tell: true }).expect(200);
  const sent = i.fake.sent.slice(from).map((x) => JSON.stringify(x));
  expect(sent).toHaveLength(3);
  expect(sent.filter((x) => x.includes('9822200011'))).toHaveLength(1);
  expect(sent.find((x) => x.includes('9822200011'))).toContain(`/portal/${i.ws}/tests?child=${s.id}`);
  const me = { id: s.id, token: await login(own) };
  await send(me, `/${id}/start`).expect(201);
  await send(me, `/${id}/submit`, { answers: { [items[0].id]: { c: [1] } } }).expect(200);
  await over(id);
  expect((await i.post(`/quizzes/${id}/results/publish`, { tell: true }).expect(200)).body.told).toMatchObject({ sent: 2, failed: 0 });
});
