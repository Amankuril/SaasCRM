import { deflateSync, inflateSync } from 'node:zlib';
import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writePdf } from '../src/lib/pdf.js';
import { readPicture } from '../src/lib/pdfImage.js';
import { Homework } from '../src/modules/academics/academics.model.js';
import { AiUsage } from '../src/modules/ai/ai.model.js';
import { setAiProvider } from '../src/modules/ai/provider.js';
import { Certificate } from '../src/modules/certificates/certificate.model.js';
import { Attendance, Test } from '../src/modules/education/education.model.js';
import { PrivateFile } from '../src/modules/panel/panel.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let i: Institute;
let day: string;
beforeEach(async () => {
  i = await institute();
  day = await i.today();
});
afterEach(() => {
  done();
  setAiProvider(undefined);
});
const code = (r: { body: { error: { code: string } } }) => r.body.error.code;

/** `came` of `of` classes, ending `ago` days ago. */
const attend = (batchId: string, studentId: string, came: number, of: number, ago = 1) => Attendance.create(Array.from({ length: of }, (_, n) => ({ workspaceId: i.ws, batchId, day: addDays(day, -ago - n), marks: [{ studentId, status: n < came ? 'present' : 'absent' }] })));
const marks = (batchId: string, studentId: string, list: number[], more: object = {}) => Test.create(list.map((m, n) => ({ workspaceId: i.ws, batchId, name: `T${n}`, day: addDays(day, -30 + n), maxMarks: 100, results: [{ studentId, marks: m }], ...more })));

describe('students who may need help', () => {
  it('weighs real records by fixed rules and judges nobody without enough of them', async () => {
    const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((n) => i.batch(null, n)));
    const [bad, watch, good, fresh] = [await i.student(a!, 'Bad'), await i.student(b!, 'Watch'), await i.student(c!, 'Good'), await i.student(d!, 'Fresh')];
    await attend(a!.id, bad.id, 2, 10);
    await attend(a!.id, bad.id, 10, 10, 35);
    await marks(a!.id, bad.id, [70, 72, 30, 20]);
    await attend(b!.id, watch.id, 7, 10);
    await attend(c!.id, good.id, 10, 10);
    await attend(d!.id, fresh.id, 0, 4);
    await marks(d!.id, fresh.id, [5]);
    const r = (await i.get('/insights?level=all').expect(200)).body;
    expect(r.levels).toEqual({ high: 1, watch: 1, fine: 1, unknown: 1 });
    expect(r.students[0]).toMatchObject({ name: 'Bad', level: 'high', attendance: 20, marks: 48, reasons: [{ key: 'attendance', value: 20 }, { key: 'attendance_fall', value: 20, before: 100 }, { key: 'marks', value: 48, of: 4 }, { key: 'marks_fall', value: 25, before: 71 }] });
    expect((await i.get('/insights').expect(200)).body.students.map((x: { name: string }) => x.name)).toEqual(['Bad', 'Watch']);
  });

  it('counts homework only from the time the student was there, and no marks that are not out', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const hw = (publishedAt: Date | null, n: number) => Homework.create({ workspaceId: i.ws, title: `H${n}`, batchIds: [b.id], dueOn: addDays(day, -n), publishedAt, userId: new Types.ObjectId() });
    await hw(null, 1);
    await hw(new Date('2025-01-01'), 2);
    for (const n of [3, 4, 5]) await hw(new Date(), n);
    await marks(b.id, s.id, [1, 1, 1], { examId: new Types.ObjectId() });
    const [x] = (await i.get('/insights?level=all').expect(200)).body.students;
    expect(x).toMatchObject({ marks: null, reasons: [{ key: 'homework', value: 3, of: 3 }], level: 'fine' });
  });

  it('shows teachers their own students without money, and nothing to the front desk', async () => {
    const t = await i.join('teacher');
    const me = (await api().get('/api/auth/me').set(as(t)).expect(200)).body.user.id as string;
    await i.student(await i.batch(me, 'Mine'), 'Mine');
    await i.student(await i.batch(null, 'Other'), 'Other');
    const r = (await i.get('/insights?level=all', t).expect(200)).body;
    expect(r.students).toMatchObject([{ name: 'Mine', overdue: null }]);
    expect((await i.get('/insights?level=all').expect(200)).body.students[0].overdue).toBe(0);
    await i.get('/insights', await i.join('front_desk')).expect(403);
  });

  it('asks the AI with numbers only, never with a name', async () => {
    const b = await i.batch();
    const [s, fine] = [await i.student(b, 'Secretname'), await i.student(b, 'Fine')];
    await attend(b.id, s.id, 2, 10);
    let asked = '';
    setAiProvider({ name: 'fake', structured: async (r: { system: string; user: string; parse: (v: unknown) => unknown }) => {
      asked = r.system + r.user;
      return { data: r.parse({ summary: 'Low.', steps: ['Call.'] }), model: 'm', inputTokens: 1, outputTokens: 2 };
    } } as never);
    expect((await i.post(`/insights/${s.id}/advice`).expect(200)).body).toEqual({ summary: 'Low.', steps: ['Call.'] });
    expect(asked).toContain('20%');
    expect(asked).not.toMatch(/Secretname|98111|Zenith/);
    expect(await AiUsage.countDocuments({ workspaceId: i.ws, purpose: 'insight' })).toBe(1);
    expect(code(await i.post(`/insights/${fine.id}/advice`).expect(409))).toBe('NOTHING_TO_SAY');
  });
});

it('compares branches by their own numbers, and hides money from those who may not see it', async () => {
  await i.get('/institute').expect(200);
  const north = (await i.post('/branches', { name: 'North' }).expect(201)).body.branch.id as string;
  const b = await i.batch(null, 'N', { branchId: north });
  const s = await i.student(b);
  await i.student(await i.batch(null, 'M'));
  await attend(b.id, s.id, 1, 2, 0);
  const rows = (await i.get(`/branch-compare?from=${addDays(day, -5)}&to=${day}`).expect(200)).body.branches;
  expect(rows).toHaveLength(2);
  expect(rows.find((x: { id: string }) => x.id === north)).toMatchObject({ name: 'North', active: 1, batches: 1, filled: 1, attendance: 50, collected: 0 });
  expect(rows.find((x: { id: string }) => x.id !== north)).toMatchObject({ active: 1, attendance: null, conversion: null });
  const p = (await i.get('/branch-compare', await i.join('principal')).expect(200)).body;
  expect(p).toMatchObject({ money: false, branches: [{ collected: null, pending: null }, { collected: null, overdue: null }] });
  await i.get('/branch-compare', await i.join('teacher')).expect(403);
});

describe('certificates', () => {
  const give = (studentId: string, text: string, more: object = {}) => i.post('/certificates', { studentId, template: 'bonafide', text, key: `press-${studentId}-1`, ...more });

  it('fills in what is on record, says what is missing, and gives one number for one press', async () => {
    const s = await i.student(await i.batch(), 'Asha');
    const p = (await i.post('/certificates/preview', { studentId: s.id, template: 'bonafide' }).expect(200)).body;
    expect(p.text).toContain('Asha');
    expect(p.missing).toEqual(expect.arrayContaining(["Parent's name", 'Reason']));
    expect(p.asks).toEqual(['reason']);
    await give(s.id, p.text).expect(400);
    const all = await Promise.all([1, 2].map(() => give(s.id, 'Asha studies at Zenith.', { share: true })));
    expect(all.every((x) => x.status < 300)).toBe(true);
    expect(await Certificate.countDocuments({ workspaceId: i.ws })).toBe(1);
    const files = await PrivateFile.find({ workspaceId: i.ws, ownerId: s.id }).lean();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ shared: true, scope: 'student', mimeType: 'application/pdf' });
    const c = (await i.get('/certificates?q=asha').expect(200)).body.certificates[0];
    await i.post(`/certificates/${c.id}/cancel`, { reason: 'x' }).expect(400);
    await i.post(`/certificates/${c.id}/cancel`, { reason: 'Wrong name' }).expect(200);
    expect(await PrivateFile.findOne({ workspaceId: i.ws, ownerId: s.id }).lean()).toMatchObject({ shared: false });
    await i.post(`/certificates/${c.id}/cancel`, { reason: 'Wrong name' }).expect(409);
  });

  it('keeps the wording of each institute, and brings the first one back', async () => {
    const t = { name: 'Bonafide', title: 'BONAFIDE', body: '{{name}} is our student.' };
    await i.put('/certificates/templates/bonafide', { ...t, body: '{{nmae}} is our student.' }).expect(400);
    await i.put('/certificates/templates/bonafide', t).expect(200);
    await i.put('/certificates/templates/nothing', t).expect(404);
    const own = (await i.post('/certificates/templates', { ...t, name: 'Sports' }).expect(201)).body.key;
    const list = async () => (await i.get('/certificates/templates').expect(200)).body.templates as { key: string; body: string; changed: boolean }[];
    expect((await list()).find((x) => x.key === 'bonafide')).toMatchObject({ body: t.body, changed: true });
    await i.del('/certificates/templates/bonafide').expect(204);
    await i.del(`/certificates/templates/${own}`).expect(204);
    expect((await list()).map((x) => [x.key, x.changed])).toEqual([['bonafide', false], ['character', false], ['leaving', false], ['completion', false]]);
    // The desk gives certificates out; the wording is for those who run the institute.
    const desk = await i.join('front_desk');
    await i.get('/certificates', desk).expect(200);
    await i.put('/certificates/templates/bonafide', t, desk).expect(403);
    await i.get('/certificates', await i.join('teacher')).expect(403);
  });

  it('prints cards for a batch and the admission form', async () => {
    const b = await i.batch();
    await api().get(i.edu(`/certificates/id-cards.pdf?batchId=${b.id}`)).set(as(i.owner)).expect(409);
    const s = [];
    for (let n = 0; n < 9; n++) s.push(await i.student(b, `S${n}`));
    const r = await i.get(`/certificates/id-cards.pdf?batchId=${b.id}`).expect(200);
    expect(r.headers['content-type']).toContain('application/pdf');
    expect(r.headers['x-without-photo']).toBe('9');
    expect((r.body as Buffer).toString('latin1')).toContain('/Count 2');
    await i.get('/certificates/admission-form.pdf').expect(200);
    const one = await i.get(`/certificates/admission-form.pdf?studentId=${s[0]!.id}`).expect(200);
    expect((one.body as Buffer).toString('latin1')).toContain('(S0)');
  });
});

describe('pictures in a PDF', () => {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    return Buffer.concat([head, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const png = (kind: number, rows: number[][], width: number) => {
    const h = Buffer.alloc(13);
    h.writeUInt32BE(width, 0);
    h.writeUInt32BE(rows.length, 4);
    h.set([8, kind, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', deflateSync(Buffer.from(rows.flat()))), chunk('IEND', Buffer.alloc(0))]);
  };

  it('undoes every PNG filter and puts see-through pixels on white', () => {
    const rgb = readPicture(png(2, [[0, 10, 20, 30, 40, 50, 60], [1, 10, 20, 30, 30, 30, 30], [2, 1, 1, 1, 1, 1, 1], [3, 0, 0, 0, 0, 0, 0], [4, 0, 0, 0, 0, 0, 0]], 2))!;
    expect([...inflateSync(rgb.data)]).toEqual([10, 20, 30, 40, 50, 60, 10, 20, 30, 40, 50, 60, 11, 21, 31, 41, 51, 61, 5, 10, 15, 23, 30, 38, 5, 10, 15, 23, 30, 38]);
    expect([...inflateSync(readPicture(png(6, [[0, 0, 0, 0, 0, 9, 9, 9, 255]], 2))!.data)]).toEqual([255, 255, 255, 9, 9, 9]);
  });

  it('refuses what is broken instead of failing, and keeps every offset right', () => {
    for (const f of [Buffer.from('nothing'), Buffer.from([0xff, 0xd8, 0xff]), png(2, [[0, 1]], 5)]) expect(readPicture(f)).toBeNull();
    const picture = readPicture(png(0, [[0, 128]], 1))!;
    const out = writePdf('T', [{ x: 1, y: 1, text: 'A' }, { x: 1, y: 1, text: 'B', page: 1 }], [], false, { images: [{ x: 1, y: 1, w: 9, h: 9, page: 1, picture }], rects: [{ x: 1, y: 1, w: 9, h: 9 }] }).toString('latin1');
    const at = Number(/startxref\n(\d+)/.exec(out)![1]);
    expect(out.slice(at, at + 4)).toBe('xref');
    [...out.slice(at).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, n) => expect(out.slice(Number(m[1])).startsWith(`${n + 1} 0 obj`)).toBe(true));
  });
});
