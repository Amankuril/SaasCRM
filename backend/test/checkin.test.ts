import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hintOf } from '../src/modules/checkin/checkin.service.js';
import { Student } from '../src/modules/education/education.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let I: Institute;
beforeEach(async () => {
  I = await institute();
});
afterEach(done);

const register = async (batch: string, day?: string) => (await I.get(`/attendance?batchId=${batch}${day ? `&day=${day}` : ''}`).expect(200)).body;
const rowOf = (r: { students: { id: string }[] }, id: string) => r.students.find((s) => s.id === id) as unknown as { status: string | null; scan: { at: string; status: string | null } | null };
const noClasses = { slots: [] };

describe('what scans mean', () => {
  const at10 = [{ start: '10:00', end: '11:00' }];
  it.each([
    [['09:50'], 'present'],
    [['10:10'], 'present'],
    [['10:11'], 'late'],
    [['11:30'], null],
    [['06:30'], null],
    [['06:30', '10:05'], 'present'],
    [[], null],
  ] as [string[], string | null][])('%j for a class at ten: %s', (times, want) => expect(hintOf(at10, times)).toBe(want));
  it('takes the best of two classes, and anybody who came when there is no timetable', () => {
    expect(hintOf([...at10, { start: '11:00', end: '12:00' }], ['10:30'])).toBe('present');
    expect(hintOf([], ['20:00'])).toBe('present');
  });
});

describe('ID cards', () => {
  it('scans a card, counts a second scan once, and fills the register without saving it', async () => {
    const b = await I.batch(null, 'Cards', noClasses);
    const [asha, ravi] = [await I.student(b, 'Asha'), await I.student(b, 'Ravi')];
    const cards = (await I.get(`/checkin/cards?batchId=${b.id}`).expect(200)).body.cards as { id: string; code: string }[];
    expect(cards).toHaveLength(2);
    const code = cards.find((c) => c.id === asha.id)!.code;
    expect(code).toMatch(/^ZCID:[\w-]{16}$/);
    expect((await I.get(`/checkin/cards/${asha.id}`).expect(200)).body.code).toBe(code);

    const r = (await I.post('/checkin/scan', { code }).expect(200)).body;
    expect(r).toMatchObject({ again: false, student: { id: asha.id, name: 'Asha' }, batches: [{ name: 'Cards', status: 'present' }] });
    expect((await I.post('/checkin/scan', { code }).expect(200)).body.again).toBe(true);
    const sheet = await register(b.id);
    expect(sheet.taken).toBeNull();
    expect(rowOf(sheet, asha.id)).toMatchObject({ status: null, scan: { status: 'present' } });
    expect(rowOf(sheet, ravi.id).scan).toBeNull();
    const now = (await I.get('/checkin').expect(200)).body;
    expect(now.recent.filter((p: { student: { id: string } }) => p.student.id === asha.id)).toHaveLength(1);

    // A lost card.
    const fresh = (await I.post(`/checkin/cards/${asha.id}/renew`).expect(200)).body.code;
    expect(fresh).not.toBe(code);
    await I.post('/checkin/scan', { code }).expect(404);
    await I.post('/checkin/scan', { code: fresh }).expect(200);
    await I.post('/checkin/scan', { code: 'https://example.com' }).expect(404);
  });

  it('puts a saved register right when an absent student comes, and tells the parent who heard "absent"', async () => {
    const b = await I.batch(null, 'Latecomers', noClasses);
    const s = await I.student(b, 'Meera');
    const number = (await Student.findOne({ _id: s.id, workspaceId: I.ws }))!.number;
    const day = await I.today();
    await I.put('/attendance', { batchId: b.id, day, marks: [{ studentId: s.id, status: 'absent' }] }).expect(200);
    const before = I.texts().length;
    expect((await I.post('/checkin/scan', { code: String(number) }).expect(200)).body.again).toBe(false);
    expect(rowOf(await register(b.id), s.id).status).toBe('present');
    expect(I.texts().slice(before).filter((t) => t.includes('Meera'))).toHaveLength(1);
  });

  it('tells the parent at the scan when that message is on, and not again when the register is saved', async () => {
    const b = await I.batch(null, 'Told', noClasses);
    const s = await I.student(b, 'Kabir');
    await I.automate({ present: { enabled: true } });
    const code = (await I.get(`/checkin/cards/${s.id}`).expect(200)).body.code;
    await I.post('/checkin/scan', { code }).expect(200);
    await I.put('/attendance', { batchId: b.id, day: await I.today(), marks: [{ studentId: s.id, status: 'present' }] }).expect(200);
    expect(I.texts().filter((t) => t.includes('Kabir'))).toHaveLength(1);
    await I.automate({ present: { enabled: false } });
  });

  it('keeps to the roles, the own batches and active students', async () => {
    const teacher = await I.join('teacher');
    const own = await I.batch(teacher.id, 'Own', noClasses);
    const other = await I.batch(null, 'Other', noClasses);
    const [mine, theirs] = [await I.student(own, 'Mine'), await I.student(other, 'Theirs')];
    const code = async (id: string) => (await I.get(`/checkin/cards/${id}`).expect(200)).body.code as string;
    await I.post('/checkin/scan', { code: await code(mine.id) }, teacher).expect(200);
    await I.post('/checkin/scan', { code: await code(theirs.id) }, teacher).expect(404);
    await I.get(`/checkin/cards?batchId=${other.id}`, teacher).expect(404);
    await I.post(`/checkin/cards/${mine.id}/renew`, {}, teacher).expect(403);
    await I.get('/checkin/machines', teacher).expect(403);
    await I.get('/checkin', await I.join('accountant')).expect(403);
    await Student.updateOne({ _id: theirs.id, workspaceId: I.ws }, { $set: { status: 'suspended' } });
    await I.post('/checkin/scan', { code: await code(theirs.id) }).expect(409);
  });
});

describe('attendance machines', () => {
  const send = (serial: string, lines: string[], table = 'ATTLOG') => api().post(`/iclock/cdata?SN=${serial}&table=${table}&Stamp=9999`).set('Content-Type', 'text/plain').send(lines.join('\n'));

  it('takes records of an added machine only, once, and by student number', async () => {
    const b = await I.batch(null, 'Machine');
    const s = await I.student(b, 'Zoya');
    const number = (await Student.findOne({ _id: s.id, workspaceId: I.ws }))!.number;
    const yesterday = addDays(await I.today(), -1);
    const lines = [`${number}\t${yesterday} 10:30:12\t0\t1\t0\t0`, `987654\t${yesterday} 10:31:00\t0\t1`, `${number}\t2001-01-01 10:00:00\t0\t1`, `${number}\t2099-01-01 10:00:00\t0\t1`, 'rubbish'];

    await api().get('/iclock/cdata?SN=CGKK1234567&options=all').expect(404);
    await send('CGKK1234567', lines).expect(404);
    await I.post('/checkin/machines', { name: 'Gate', serial: 'x' }).expect(400);
    const id = (await I.post('/checkin/machines', { name: 'Gate', serial: 'cgkk1234567' }).expect(201)).body.id;
    await I.post('/checkin/machines', { name: 'Gate 2', serial: 'CGKK1234567' }).expect(400);

    const hello = await api().get('/iclock/cdata?SN=CGKK1234567&options=all').expect(200);
    expect(hello.text).toContain('GET OPTION FROM: CGKK1234567');
    expect((await send('CGKK1234567', lines).expect(200)).text).toBe('OK: 5');
    await send('CGKK1234567', lines).expect(200);
    await send('CGKK1234567', ['OPLOG 4'], 'OPERLOG').expect(200);
    expect((await api().get('/iclock/getrequest?SN=CGKK1234567').expect(200)).text).toBe('OK');

    expect(rowOf(await register(b.id, yesterday), s.id)).toMatchObject({ status: null, scan: { at: '10:30', status: 'late' } });
    const m = (await I.get('/checkin/machines').expect(200)).body.machines[0];
    expect(m).toMatchObject({ name: 'Gate', unknown: ['987654'] });
    expect(m.lastPunchAt).not.toBeNull();

    await I.del(`/checkin/machines/${id}`).expect(204);
    await send('CGKK1234567', lines).expect(404);
  });
});
