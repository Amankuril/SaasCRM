import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Test } from '../src/modules/education/education.model.js';
import { Student } from '../src/modules/education/education.model.js';
import { omrLayout } from '../src/modules/quiz/omr.js';
import { fromText, readAnswer } from '../src/modules/quiz/questionFile.js';
import { Attempt, Question, Quiz } from '../src/modules/quiz/quiz.model.js';
import { as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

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
type Person = { id: string; phone: string; token: string };
const url = (p: Person, rest: string) => at(`/students/${p.id}/quizzes${rest}`);
const look = (p: Person, rest = '') => api().get(url(p, rest)).set({ Authorization: `Portal ${p.token}` });
const send = (p: Person, rest: string, body: object = {}, method: 'post' | 'put' = 'post') => api()[method](url(p, rest)).set({ Authorization: `Portal ${p.token}` }).send(body);

const ask = async (more: object = {}) => (await i.post('/questions', { text: 'Which is a vector?', options: ['Mass', 'Force', 'Time', 'Work'], answer: [1], ...more }).expect(201)).body.question.id as string;
const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
async function quiz(batchIds: string[], questionIds: string[], more: object = {}) {
  const id = (await i.post('/quizzes', { name: 'Mock 1', batchIds, opensAt: hours(-1), closesAt: hours(2), minutes: 30, ...more }).expect(201)).body.quiz.id as string;
  const { items } = (await i.put(`/quizzes/${id}/items`, { items: questionIds.map((questionId) => ({ questionId, marks: 4, negative: 1 })) }).expect(200)).body;
  return { id, items: items as { id: string; questionId: string }[] };
}
const over = (id: string) => Quiz.updateOne({ _id: id, workspaceId: i.ws }, { $set: { closesAt: new Date(Date.now() - 1000) } });

describe('reading questions', () => {
  it('reads typed questions as teachers write them', () => {
    const { questions, problems } = fromText(`Physics test
1. Which is a vector?
(a) Mass (b) Force (c) Time (d) Work
Ans: b
Solution: It has a direction.
Q2) Units of energy are
A. Joule
B. Watt
C. Calorie
Answer - A, C
3. 20 m in 4 s. Speed?
Ans. 5
4. No key here
(a) x (b) y`);
    expect(questions).toMatchObject([
      { text: 'Which is a vector?', kind: 'single', options: ['Mass', 'Force', 'Time', 'Work'], answer: [1], explanation: 'It has a direction.' },
      { text: 'Units of energy are', kind: 'multiple', options: ['Joule', 'Watt', 'Calorie'], answer: [0, 2] },
      { text: '20 m in 4 s. Speed?', kind: 'number', number: 5 },
    ]);
    expect(problems).toEqual([{ at: 'Question 4', text: 'The right answer is missing.' }]);
  });

  it('understands an answer as a letter, a number or the words', () => {
    const o = ['Mass', 'Force', 'Time'];
    expect([readAnswer('B', o), readAnswer('(b)', o), readAnswer('2', o), readAnswer('force', o), readAnswer('AC', o), readAnswer('a & c', o), readAnswer('D', o), readAnswer('x', o)]).toEqual([[1], [1], [1], [1], [0, 2], [0, 2], null, null]);
  });
});

describe('question bank', () => {
  it('takes a file, adds nothing twice and says what is wrong', async () => {
    const physics = await i.subject('Physics');
    const csv = Buffer.from('Question,A,B,C,D,Answer,Subject,Chapter,Level\nWhich is a vector?,Mass,Force,Time,Work,B,Physics,Vectors,easy\nBad one,Mass,Force,,,D,Physics,,\nSpeed of 20 m in 4 s?,,,,,5,,Motion,hard\n');
    const up = (q = '') => api().post(i.edu(`/questions/import${q}`)).set(as(i.owner)).set('Content-Type', 'application/octet-stream').set('x-file-name', 'q.csv').send(csv);
    expect((await up('?check=1').expect(200)).body).toMatchObject({ added: 2, same: 0, problems: [{ at: 'Row 3' }] });
    expect(await Question.countDocuments({ workspaceId: i.ws })).toBe(0);
    expect((await up().expect(201)).body.added).toBe(2);
    expect((await up().expect(201)).body).toMatchObject({ added: 0, same: 2 });
    const list = (await i.get(`/questions?subjectId=${physics}&level=easy`).expect(200)).body;
    expect(list).toMatchObject({ total: 1, questions: [{ text: 'Which is a vector?', answer: [1], chapter: 'Vectors', subject: { name: 'Physics' } }] });
    expect((await i.post('/questions/pick', { count: 5, kind: 'number' }).expect(200)).body.questions).toMatchObject([{ number: 5 }]);
    await api().get(i.edu('/questions/sample.xlsx')).set(as(i.owner)).expect(200);
  });

  it('refuses a question without a right answer, and people without the permission', async () => {
    await i.post('/questions', { text: 'x', options: ['a', 'b'], answer: [] }).expect(400);
    await i.post('/questions', { text: 'x', options: ['a', ''], answer: [0] }).expect(400);
    await i.post('/questions', { kind: 'number', text: 'x' }).expect(400);
    const counsellor = await i.join('counsellor');
    await i.get('/questions', counsellor).expect(403);
    await i.get('/quizzes', counsellor).expect(403);
  });
});

describe('an online test', () => {
  it('runs from planning to rank, with negative marks, and never shows the key early', async () => {
    const b = await i.batch();
    const people: Person[] = [];
    for (const name of ['Asha', 'Ravi', 'Meena']) {
      const s = await i.student(b, name);
      people.push({ id: s.id, phone: s.phone, token: await login(s.phone) });
    }
    const [asha, ravi, meena] = people as [Person, Person, Person];
    const q = await quiz([b.id], [await ask(), await ask({ text: 'Energy units', kind: 'multiple', options: ['Joule', 'Watt', 'Calorie'], answer: [0, 2] }), await ask({ text: 'Speed', kind: 'number', number: 5, tolerance: 0.1 })]);
    expect((await look(asha).expect(200)).body.quizzes).toEqual([]);
    const before = i.texts().length;
    expect((await i.post(`/quizzes/${q.id}/publish`, { tell: true }).expect(200)).body.told).toMatchObject({ sent: 3 });
    expect((await i.post(`/quizzes/${q.id}/publish`, { tell: true }).expect(200)).body.told.sent).toBe(3);
    expect(i.texts().slice(before)).toHaveLength(3);
    expect(i.texts().at(-1)).toContain(`/portal/${i.ws}/tests`);
    await i.put(`/quizzes/${q.id}/items`, { items: [] }).expect(409);
    await i.patch(`/quizzes/${q.id}`, { minutes: 90 }).expect(409);

    const paper = (await send(asha, `/${q.id}/start`).expect(201)).body;
    expect(paper.questions).toHaveLength(3);
    expect(JSON.stringify(paper)).not.toMatch(/"answer"|explanation|tolerance|"number":/);
    expect(new Date(paper.endsAt).getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    const item = (n: number) => q.items[n]!.id;
    await send(asha, `/${q.id}/answers`, { answers: { [item(0)]: { c: [1] } } }, 'put').expect(200);
    await send(asha, `/${q.id}/answers`, { answers: { [item(1)]: { c: [2, 0] } }, left: 2 }, 'put').expect(200);
    // Going on later: the answers are still there, the clock did not start again.
    const again = (await send(asha, `/${q.id}/start`).expect(200)).body;
    expect(again).toMatchObject({ endsAt: paper.endsAt, answers: { [item(0)]: { c: [1] }, [item(1)]: { c: [0, 2] } } });
    expect((await send(asha, `/${q.id}/submit`, { answers: { [item(2)]: { n: 5.05 } } }).expect(200)).body).toEqual({ done: true, score: null, maxMarks: 12 });
    await send(asha, `/${q.id}/answers`, { answers: { [item(0)]: { c: [0] } } }, 'put').expect(409);
    await send(asha, `/${q.id}/start`).expect(409);
    await look(asha, `/${q.id}/result`).expect(409);
    // One right, one wrong, one left out: 4 - 1.
    await send(ravi, `/${q.id}/start`).expect(201);
    await send(ravi, `/${q.id}/submit`, { answers: { [item(0)]: { c: [1] }, [item(1)]: { c: [0] } } }).expect(200);

    await i.post(`/quizzes/${q.id}/results/publish`).expect(409);
    await over(q.id);
    await send(meena, `/${q.id}/start`).expect(409);
    const told = (await i.post(`/quizzes/${q.id}/results/publish`, { tell: true }).expect(200)).body.told;
    expect(told).toMatchObject({ sent: 2, failed: 0 });
    expect(i.texts().slice(-2).join()).toContain('12 out of 12 (rank 1)');
    const r = (await i.get(`/quizzes/${q.id}/results`).expect(200)).body;
    expect(r.rows).toMatchObject([{ name: 'Asha', score: 12, rank: 1, left: 2 }, { name: 'Ravi', score: 3, rank: 2, correct: 1, wrong: 1, blank: 1 }, { name: 'Meena', state: 'missing', rank: null }]);
    expect(r).toMatchObject({ average: 7.5, best: 12 });
    expect(r.items[1]).toMatchObject({ right: 1, wrong: 1, chosen: [2, 0, 1] });
    expect((await look(ravi, `/${q.id}/result`).expect(200)).body).toMatchObject({ score: 3, rank: 2, of: 2, items: [{ state: 'right', got: 4 }, { state: 'wrong', got: -1, answer: [0, 2] }, { state: 'blank', got: 0, number: 5 }] });
    await look(meena, `/${q.id}/result`).expect(409);

    // It stands with the class tests, where nobody can change it.
    const test = (await Test.findOne({ workspaceId: i.ws, quizId: q.id }))!;
    expect(test).toMatchObject({ maxMarks: 12, locked: true });
    expect(test.results.map((x) => x.marks)).toEqual(expect.arrayContaining([12, 3, null]));
    expect((await i.put(`/tests/${test.id as string}/marks`, { results: [] }).expect(409)).body.error.code).toBe('ONLINE_TEST');
    await i.del(`/tests/${test.id as string}`).expect(409);

    // The key of the second question was wrong: everybody's marks follow, and only the changed ones may go out again.
    await i.patch(`/quizzes/${q.id}/items/${item(1)}`, { answer: [0] }).expect(200);
    expect((await i.get(`/quizzes/${q.id}/results`).expect(200)).body.rows.slice(0, 2)).toMatchObject([{ name: 'Ravi', score: 8 }, { name: 'Asha', score: 7 }]);
    expect((await Test.findById(test._id).setOptions({ allowGlobal: true }).where({ workspaceId: i.ws }))!.results.map((x) => x.marks)).toEqual(expect.arrayContaining([8, 7, null]));
    await i.patch(`/quizzes/${q.id}/items/${item(1)}`, { bonus: true }).expect(200);
    expect((await i.get(`/quizzes/${q.id}/results`).expect(200)).body.rows[0]).toMatchObject({ name: 'Asha', score: 12 });
    await api().get(i.edu(`/quizzes/${q.id}/results.xlsx`)).set(as(i.owner)).expect(200);
    await i.post(`/quizzes/${q.id}/results/hide`).expect(200);
    expect(await Test.countDocuments({ workspaceId: i.ws, quizId: q.id })).toBe(0);
  });

  it('hands in by itself when the time is over, and gives a second try', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const p = { id: s.id, phone: s.phone, token: await login(s.phone) };
    const q = await quiz([b.id], [await ask()], { show: 'now' });
    await i.post(`/quizzes/${q.id}/publish`).expect(200);
    await send(p, `/${q.id}/start`).expect(201);
    await send(p, `/${q.id}/answers`, { answers: { [q.items[0]!.id]: { c: [1] } } }, 'put').expect(200);
    await Attempt.updateOne({ workspaceId: i.ws, quizId: q.id }, { $set: { endsAt: new Date(Date.now() - 60_000) } });
    await send(p, `/${q.id}/answers`, { answers: { [q.items[0]!.id]: { c: [0] } } }, 'put').expect(409);
    // "now": the marks at once, the answers only after the test has closed.
    expect((await look(p).expect(200)).body.quizzes).toMatchObject([{ state: 'done', score: 4, answers: false }]);
    expect((await look(p, `/${q.id}/result`).expect(200)).body).toMatchObject({ score: 4, rank: null, items: null });
    await i.del(`/quizzes/${q.id}/students/${s.id}`).expect(204);
    await send(p, `/${q.id}/start`).expect(201);
    await i.post(`/quizzes/${q.id}/unpublish`).expect(409);
  });

  it('is closed to other batches, other families and before its time', async () => {
    const [a, b] = [await i.batch(null, 'A'), await i.batch(null, 'B')];
    const [x, y] = [await i.student(a, 'Xavi'), await i.student(b, 'Yash')];
    const [px, py] = [{ id: x.id, phone: x.phone, token: await login(x.phone) }, { id: y.id, phone: y.phone, token: await login(y.phone) }];
    const q = await quiz([a.id], [await ask()], { opensAt: hours(1) });
    await i.post(`/quizzes/${q.id}/publish`).expect(200);
    expect((await send(px, `/${q.id}/start`).expect(409)).body.error.code).toBe('QUIZ_NOT_OPEN');
    await send(py, `/${q.id}/start`).expect(404);
    await send({ ...px, token: py.token }, `/${q.id}/start`).expect(404);
    const teacher = await i.join('teacher');
    await i.get(`/quizzes/${q.id}`, teacher).expect(404);
    await i.patch('/institute', { portal: false }).expect(200);
    const r = await quiz([a.id], [await ask()]);
    expect((await i.post(`/quizzes/${r.id}/publish`).expect(409)).body.error.code).toBe('PORTAL_CLOSED');
  });
});

describe('an OMR test', () => {
  it('prints sheets, takes what was read and ranks', async () => {
    const b = await i.batch();
    const [a, r] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    const id = (await i.post('/quizzes', { name: 'NEET mock', mode: 'omr', batchIds: [b.id], opensAt: hours(-1), closesAt: hours(2), minutes: 180 }).expect(201)).body.quiz.id as string;
    const items = (await i.put(`/quizzes/${id}/items`, { items: Array.from({ length: 180 }, (_, n) => ({ options: 4, answer: [n % 4], marks: 4, negative: 1 })) }).expect(200)).body.items as { id: string; answer: number[] }[];
    await i.get(`/quizzes/${id}/omr`).expect(409);
    await i.post(`/quizzes/${id}/publish`).expect(200);
    const { layout, students } = (await i.get(`/quizzes/${id}/omr`).expect(200)).body;
    expect(layout.items).toHaveLength(180);
    expect(students).toMatchObject([{ name: 'Asha', done: false }, { name: 'Ravi' }]);
    for (const p of ['', '?blank=3']) {
      const pdf = (await api().get(i.edu(`/quizzes/${id}/omr.pdf${p}`)).set(as(i.owner)).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c)).on('end', () => cb(null, Buffer.concat(parts)));
      }).expect(200)).body as Buffer;
      expect(pdf.toString('latin1')).toContain(`/Count ${p ? 3 : 2}`);
    }
    const right = Object.fromEntries(items.map((x) => [x.id, x.answer]));
    expect((await i.post(`/quizzes/${id}/omr`, { studentId: a.id, answers: right }).expect(201)).body).toMatchObject({ score: 720, maxMarks: 720 });
    expect((await i.post(`/quizzes/${id}/omr`, { studentId: a.id, answers: {} }).expect(409)).body.error.code).toBe('SHEET_EXISTS');
    await i.post(`/quizzes/${id}/omr`, { studentId: r.id, answers: { [items[0]!.id]: [0], [items[1]!.id]: [0], [items[2]!.id]: [0, 2] } }).expect(201);
    await i.post(`/quizzes/${id}/results/publish`).expect(200);
    expect((await i.get(`/quizzes/${id}/results`).expect(200)).body.rows).toMatchObject([{ name: 'Asha', rank: 1, via: 'omr' }, { name: 'Ravi', score: 2, wrong: 2, blank: 177 }]);
    const s = await Student.findOne({ _id: a.id, workspaceId: i.ws });
    expect(s).toBeTruthy();
    const p = { id: a.id, phone: a.phone, token: await login(a.phone) };
    expect((await look(p).expect(200)).body.quizzes).toMatchObject([{ mode: 'omr', state: 'done', score: 720 }]);
  });

  it('keeps every circle on the page and apart from the others', () => {
    for (const [count, options] of [[1, 4], [100, 6], [200, 4], [200, 6]] as const) {
      const l = omrLayout('0123456789abcdef01234567', Array.from({ length: count }, (_, n) => ({ id: String(n), multiple: false, options })));
      const all = [...l.items.flatMap((q) => q.bubbles), ...l.number.flat(), ...l.corners, ...l.code.map((c) => c.at)];
      for (const [x, y] of all) expect(x > 20 && x < 575 && y > 20 && y < 822).toBe(true);
      const grid = l.items.flatMap((q) => q.bubbles);
      for (let n = 1; n < grid.length; n++) expect(Math.hypot(grid[n]![0] - grid[n - 1]![0], grid[n]![1] - grid[n - 1]![1])).toBeGreaterThan(2 * l.radius + 1);
    }
  });
});
