import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FollowUp } from '../src/modules/audience/followUp.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Attendance, Student } from '../src/modules/education/education.model.js';
import { AutomationLog, PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { studentAutomationTick } from '../src/modules/panelAutomations/students.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { SalaryRecord, StaffAttendance, StaffLeave, StaffProfile } from '../src/modules/staff/staff.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

const FAR = new Date('2100-01-01T00:00:00Z');
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
let fake: FakeProvider;
let owner: TestUser;
let ws: string;
let n = 0;
const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
const st = (p = '') => `/api/workspaces/${ws}/staff${p}`;
const post = (u: string, body: object, who = owner) => api().post(u).set(as(who)).send(body);
const get = (u: string, who = owner) => api().get(u).set(as(who));
const join = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
const texts = () => fake.sent.map((s) => (s.message as { text?: string }).text ?? '');
const slots = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '11:00' }));
async function batch(teacherId: string | null = null, name = 'Batch A') {
  const course = (await post(edu('/courses'), { name: `NEET ${++n}`, fee: 0 }).expect(201)).body.course.id as string;
  const id = (await post(edu('/batches'), { courseId: course, name, teacherId, room: '', seats: 30, slots, startDate: '2026-01-01', endDate: null, allowClash: true }).expect(201)).body.batch.id as string;
  return { course, id };
}
async function student(b: { course: string; id: string }, name = 'Asha') {
  const id = (await post(edu('/students'), { name, phone: `98111${String(20_000 + ++n)}`, courseId: b.course, batchId: b.id, key: `form-${1000 + n}`, welcome: false, startedOn: '2026-01-01' }).expect(201)).body.studentId as string;
  const s = (await Student.findOne({ _id: id, workspaceId: ws }))!;
  await Contact.updateOne({ _id: s.contactId, workspaceId: ws }, { $set: { lastInboundAt: FAR } });
  return { id, contactId: s.contactId };
}
const mark = (b: string, day: string, marks: Record<string, string>, who = owner) => api().put(edu('/attendance')).set(as(who)).send({ batchId: b, day, marks: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) });
const today = async () => (await get(edu('/today')).expect(200)).body.day as string;
const automate = (students: object) => PanelAutomation.updateOne({ workspaceId: ws }, { $set: { students } }, { upsert: true });

beforeEach(async () => {
  setWhatsAppProvider((fake = new FakeProvider()));
  owner = await signup();
  ws = (await post('/api/workspaces', { name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id;
  await api().put(`/api/workspaces/${ws}/whatsapp/connection`).set(as(owner)).send({ wabaId: '9998887776665', phoneNumberId: '1112223334446', accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
});
afterEach(() => setWhatsAppProvider(undefined));

describe('student attendance', () => {
  it('can tell the parents after attendance was saved without a message', async () => {
    const b = await batch();
    const [s, here] = [await student(b), await student(b, 'Ravi')];
    const day = await today();
    const alert = (d: string) => post(edu('/attendance/alert'), { batchId: b.id, day: d });
    await alert(day).expect(409);
    await api().put(edu('/attendance')).set(as(owner)).send({ batchId: b.id, day, alert: false, marks: [{ studentId: s.id, status: 'absent' }, { studentId: here.id, status: 'present' }] }).expect(200);
    expect(texts()).toHaveLength(0);
    expect((await alert(day).expect(200)).body.messages).toMatchObject([{ sent: true, name: 'Asha' }]);
    expect((await alert(day).expect(200)).body.messages).toEqual([]);
    expect(texts()).toHaveLength(1);
    // Yesterday too, but not last month.
    await mark(b.id, addDays(day, -1), { [s.id]: 'absent', [here.id]: 'present' }).expect(200);
    expect(texts()).toHaveLength(1);
    expect((await alert(addDays(day, -1)).expect(200)).body.messages).toHaveLength(1);
    await alert(addDays(day, -30)).expect(400);
  });

  it('tells the parent once, and corrects itself once when the mark was wrong', async () => {
    const b = await batch();
    const s = await student(b);
    const day = await today();
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    expect(texts()).toHaveLength(1);
    const fixed = await mark(b.id, day, { [s.id]: 'present' }).expect(200);
    expect(fixed.body.corrections).toMatchObject([{ sent: true, name: 'Asha' }]);
    expect(texts()[1]).toContain('Asha was present on');
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    await mark(b.id, day, { [s.id]: 'late' }).expect(200);
    expect(texts()).toHaveLength(2);
    const view = await get(edu(`/attendance?batchId=${b.id}&day=${day}`)).expect(200);
    expect(view.body.changes.map((c: { from: string; to: string }) => [c.from, c.to])).toEqual([['absent', 'late'], ['present', 'absent'], ['absent', 'present']]);
  });

  it('counts half a day as half and leave not at all, in the month and in the file', async () => {
    const b = await batch();
    const s = await student(b);
    const marks = { '2026-03-02': 'present', '2026-03-03': 'half_day', '2026-03-04': 'leave', '2026-03-05': 'absent', '2026-03-06': 'late' };
    for (const [day, status] of Object.entries(marks)) await mark(b.id, day, { [s.id]: status }).expect(200);
    const m = (await get(edu(`/attendance/month?batchId=${b.id}&month=2026-03`)).expect(200)).body;
    expect(m.students[0]).toMatchObject({ present: 2, halfDays: 1, late: 1, absent: 1, leave: 1, percent: 63 });
    expect(m.days).toHaveLength(5);
    const file = await get(edu(`/attendance/month.xlsx?batchId=${b.id}&month=2026-03`)).expect(200);
    expect(file.headers['content-type']).toContain('spreadsheetml');
    const profile = await get(edu(`/batches/${b.id}`)).expect(200);
    expect(profile.body.students[0].attendance).toBe(63);
  });

  it('makes one call task after three absent days in a row, not after two', async () => {
    await automate({ absence: { enabled: true, days: 3 } });
    const b = await batch();
    const s = await student(b);
    const day = await today();
    await mark(b.id, addDays(day, -2), { [s.id]: 'absent' }).expect(200);
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    expect(await FollowUp.countDocuments({ workspaceId: ws })).toBe(0);
    await mark(b.id, addDays(day, -1), { [s.id]: 'absent' }).expect(200);
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    await mark(b.id, day, { [s.id]: 'absent' }).expect(200);
    const tasks = await FollowUp.find({ workspaceId: ws }).lean();
    expect(tasks.map((t) => t.note)).toEqual(['Call the parent of Asha: absent 3 days in a row']);
  });

  it('warns below 75% once a month, and keeps quiet at night', async () => {
    await automate({ low: { enabled: true, below: 75 } });
    const b = await batch();
    const s = await student(b);
    for (const [d, status] of [['05', 'absent'], ['06', 'absent'], ['07', 'present'], ['08', 'present'], ['09', 'present']]) await Attendance.create({ workspaceId: ws, batchId: b.id, day: `2027-04-${d}`, marks: [{ studentId: s.id, status }] });
    const at = (day: string, time: string) => studentAutomationTick(zonedToUtc(day, time, 'Asia/Kolkata'));
    await at('2027-04-10', '02:00');
    expect(texts()).toHaveLength(0);
    await at('2027-04-10', '10:00');
    await at('2027-04-10', '10:01');
    await at('2027-04-11', '10:00');
    expect(texts()).toEqual([expect.stringContaining('the attendance of Asha is 60%')]);
  });

  it('wishes a happy birthday once a year, never to a student who left or a parent who sent STOP', async () => {
    await automate({ birthday: { enabled: true } });
    const b = await batch();
    const [a, gone, stopped] = [await student(b, 'Asha'), await student(b, 'Ravi'), await student(b, 'Kiran')];
    await Student.updateMany({ workspaceId: ws }, { $set: { birthDate: '2012-05-20' } });
    await Student.updateOne({ _id: gone.id, workspaceId: ws }, { $set: { status: 'left' } });
    await Contact.updateOne({ _id: stopped.contactId, workspaceId: ws }, { $set: { consent: { status: 'opted_out', scope: 'offers' } } });
    for (const day of ['2027-05-20', '2027-05-20', '2027-05-21', '2028-05-20']) {
      await PanelAutomation.updateOne({ workspaceId: ws }, { $set: { 'students.doneOn': null } });
      await studentAutomationTick(zonedToUtc(day, '10:00', 'Asia/Kolkata'));
    }
    expect(texts()).toEqual([expect.stringContaining('Happy birthday, Asha'), expect.stringContaining('Happy birthday, Asha')]);
    expect(a.id).toBeTruthy();
  });

  it('sends the monthly report once, and holds it while attendance is missing', async () => {
    await automate({ report: { enabled: true } });
    const b = await batch();
    const s = await student(b);
    const days = Array.from({ length: 31 }, (_, i) => `2027-05-${String(i + 1).padStart(2, '0')}`).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);
    for (const day of days.slice(1)) await Attendance.create({ workspaceId: ws, batchId: b.id, day, marks: [{ studentId: s.id, status: 'present' }] });
    const tick = (day: string) => studentAutomationTick(zonedToUtc(day, '10:00', 'Asia/Kolkata'));
    await tick('2027-06-01');
    expect(texts()).toHaveLength(0);
    expect(await AutomationLog.findOne({ workspaceId: ws, key: 'report-hold:2027-05' }).lean()).toMatchObject({ detail: expect.stringContaining('Batch A') });
    await Attendance.create({ workspaceId: ws, batchId: b.id, day: days[0], marks: [{ studentId: s.id, status: 'absent' }] });
    await tick('2027-06-02');
    await tick('2027-06-03');
    expect(texts()).toEqual([expect.stringMatching(/Report of Asha for May 2027\nAttendance: 96%\nTests: none this month/)]);
  });

  it('tells a batch about several changes in one message', async () => {
    const b = await batch();
    await student(b);
    const r = await api().patch(edu(`/batches/${b.id}`)).set(as(owner)).send({ room: 'Lab 2', slots: [{ day: 1, start: '16:00', end: '17:00' }], notify: true }).expect(200);
    expect(r.body.told).toMatchObject({ sent: 1, failed: 0 });
    expect(texts()).toEqual([expect.stringContaining('New timetable: Mon 16:00-17:00. Room: Lab 2')]);
  });
});

describe('staff', () => {
  it('lists everybody, keeps salaries from those who may not see them, and people out of each other’s way', async () => {
    const [teacher, principal, accountant, desk] = [await join('teacher'), await join('principal'), await join('accountant'), await join('admission_manager')];
    const list = (await get(st('?view=all')).expect(200)).body;
    expect(list.staff).toHaveLength(5);
    expect(list.counts).toMatchObject({ teaching: 1, non_teaching: 4 });
    const t = list.staff.find((s: { userId: string }) => s.userId === teacher.id);
    expect(t).toMatchObject({ kind: 'teaching', salary: 0 });
    await api().patch(st(`/${t.id}`)).set(as(accountant)).send({ salary: 40_000_00 }).expect(200);
    await api().patch(st(`/${t.id}`)).set(as(accountant)).send({ name: 'X' }).expect(403);
    await api().patch(st(`/${t.id}`)).set(as(principal)).send({ subjects: ['Physics'], phone: '9811177777' }).expect(200);
    await api().patch(st(`/${t.id}`)).set(as(principal)).send({ salary: 1 }).expect(403);
    expect((await get(st(`/${t.id}`), principal).expect(200)).body.staff).not.toHaveProperty('salary');
    await get(st('/salaries?month=2027-01'), principal).expect(403);
    await get(st(), teacher).expect(403);
    await get(st('/salaries?month=2027-01'), teacher).expect(403);
    await get(st(), desk).expect(403);
    const me = (await get(st('/me'), teacher).expect(200)).body;
    expect(me.profile).toMatchObject({ userId: teacher.id, subjects: ['Physics'] });
    expect(me.profile).not.toHaveProperty('salary');
  });

  it('checks in and out once, and the office corrects it', async () => {
    const teacher = await join('teacher');
    await post(st('/me/check'), { what: 'out' }, teacher).expect(409);
    const both = await Promise.all([post(st('/me/check'), { what: 'in' }, teacher), post(st('/me/check'), { what: 'in' }, teacher)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await post(st('/me/check'), { what: 'out' }, teacher).expect(200);
    await post(st('/me/check'), { what: 'out' }, teacher).expect(409);
    const day = await today();
    const view = (await get(st('/attendance')).expect(200)).body;
    const row = view.staff.find((s: { in: string | null }) => s.in);
    expect(row).toMatchObject({ status: 'present', out: expect.stringMatching(/^\d\d:\d\d$/) });
    await api().put(st('/attendance')).set(as(teacher)).send({ day, marks: [{ staffId: row.id, status: 'present' }] }).expect(403);
    await api().put(st('/attendance')).set(as(owner)).send({ day, marks: [{ staffId: row.id, status: 'late', in: '10:20', out: '17:00' }] }).expect(200);
    expect((await get(st(`/attendance/month?month=${day.slice(0, 7)}`)).expect(200)).body.staff.find((s: { id: string }) => s.id === row.id)).toMatchObject({ late: 1, present: 0 });
  });

  it('answers leave, gives the substitute the class for those days only, and tells the families', async () => {
    const [teacher, other] = [await join('teacher'), await join('teacher')];
    const b = await batch(teacher.id);
    const s = await student(b);
    const day = await today();
    await get(edu(`/batches/${b.id}`), other).expect(404);
    await get(st('/me'), teacher);
    await StaffProfile.updateOne({ workspaceId: ws, userId: teacher.id }, { $set: { phone: '+919811188888' } });
    await Contact.create({ workspaceId: ws, phoneE164: '+919811188888', source: 'manual_send', lastInboundAt: FAR });
    const ask = (from: string, to: string) => post(st('/me/leaves'), { from, to, reason: 'Family function' }, teacher);
    const first = (await ask(day, addDays(day, 1)).expect(201)).body.leave;
    await ask(addDays(day, 1), addDays(day, 2)).expect(400);
    await post(st(`/leaves/${first.id}/decide`), { approve: true }, teacher).expect(403);
    const info = (await get(st(`/leaves/${first.id}`)).expect(200)).body;
    expect(info.classes).toEqual([{ batchId: b.id, name: 'Batch A', days: [day, addDays(day, 1)] }]);
    const done = (await post(st(`/leaves/${first.id}/decide`), { approve: true, substituteId: other.id, tell: true }).expect(200)).body;
    expect(done).toMatchObject({ leave: { status: 'approved' }, reply: { sent: true }, batches: { sent: 1 } });
    await post(st(`/leaves/${first.id}/decide`), { approve: false }).expect(409);
    expect(texts().some((t) => t.includes('your leave for') && t.includes('approved'))).toBe(true);
    await mark(b.id, day, { [s.id]: 'present' }, other).expect(200);
    expect((await get(edu('/students'), other).expect(200)).body.students).toHaveLength(1);
    // Taken back: the class is no longer theirs.
    await post(st(`/me/leaves/${first.id}/cancel`), {}, teacher).expect(200);
    await get(edu(`/batches/${b.id}`), other).expect(404);
    expect((await get(edu('/dashboard'), other).expect(200)).status).toBe(200);
    // Rejected: nothing changes, and nobody is told but the teacher.
    const before = texts().length;
    const second = (await ask(addDays(day, 5), addDays(day, 5)).expect(201)).body.leave;
    await post(st(`/leaves/${second.id}/decide`), { approve: false, substituteId: other.id, tell: true }).expect(200);
    expect(texts()).toHaveLength(before + 1);
  });

  it('prepares a month of salaries once and never changes a paid one', async () => {
    await join('teacher');
    await get(st('?view=all')).expect(200);
    await StaffProfile.updateMany({ workspaceId: ws }, { $set: { salary: 50_000_00 } });
    const month = (await today()).slice(0, 7);
    expect((await post(st('/salaries/prepare'), { month }).expect(201)).body.added).toBe(2);
    expect((await post(st('/salaries/prepare'), { month }).expect(201)).body.added).toBe(0);
    const [r] = (await get(st(`/salaries?month=${month}`)).expect(200)).body.salaries;
    await api().patch(st(`/salaries/${r.id}`)).set(as(owner)).send({ deduction: 2_000_00 }).expect(200);
    const paid = (await post(st(`/salaries/${r.id}/pay`), { paid: true, method: 'bank' }).expect(200)).body.salary;
    expect(paid).toMatchObject({ net: 48_000_00, status: 'paid' });
    await api().patch(st(`/salaries/${r.id}`)).set(as(owner)).send({ base: 60_000_00 }).expect(409);
    await post(st(`/salaries/${r.id}/pay`), { paid: true }).expect(409);
    expect(await SalaryRecord.countDocuments({ workspaceId: ws })).toBe(2);
  });

  it('takes approved unpaid leave off the salary, and absences only when asked', async () => {
    const staff = (await post(st(), { name: 'Ramesh', kind: 'non_teaching', phone: '9811166667' }).expect(201)).body.staff;
    await StaffProfile.updateOne({ _id: staff.id, workspaceId: ws }, { $set: { salary: 30_000_00 } });
    await post(st('/salaries/prepare'), { month: '2026-11' }).expect(201);
    const row = async () => (await get(st('/salaries?month=2026-11')).expect(200)).body.salaries[0];
    const leave = (o: object) => StaffLeave.create({ workspaceId: ws, staffId: staff.id, status: 'approved', kind: 'unpaid', reason: 'Home', ...o });
    await leave({ from: '2026-10-30', to: '2026-11-02' });
    await leave({ from: '2026-11-10', to: '2026-11-10', halfDay: true });
    await leave({ from: '2026-11-12', to: '2026-11-13', kind: 'sick' });
    await leave({ from: '2026-11-20', to: '2026-11-21', status: 'pending' });
    await StaffAttendance.create([{ workspaceId: ws, staffId: staff.id, day: '2026-11-12', status: 'absent' }, { workspaceId: ws, staffId: staff.id, day: '2026-11-25', status: 'absent' }]);
    // Nov has 30 days: 2.5 days of 1,000.
    const r = await row();
    expect(r).toMatchObject({ cutDays: 2.5, cut: 2_500_00, net: 27_500_00, absentDays: 1 });
    const change = (body: object) => api().patch(st(`/salaries/${r.id}`)).set(as(owner)).send(body);
    expect((await change({ cutAbsent: true }).expect(200)).body.salary).toMatchObject({ cutDays: 3.5, net: 26_500_00 });
    expect((await change({ cutAbsent: false, cutLeave: false }).expect(200)).body.salary.net).toBe(30_000_00);
    await change({ cutLeave: true, deduction: 29_000_00 }).expect(400);
    await change({ cutLeave: true }).expect(200);
    expect((await post(st(`/salaries/${r.id}/pay`), { paid: true }).expect(200)).body.salary).toMatchObject({ cut: 2_500_00, net: 27_500_00 });
    // Paid is paid: later leave changes nothing.
    await leave({ from: '2026-11-27', to: '2026-11-27' });
    expect((await row()).net).toBe(27_500_00);
  });

  it('keeps papers private, and another institute out', async () => {
    const [teacher, accountant] = [await join('teacher'), await join('accountant')];
    const s = (await post(st(), { name: 'Ramesh (driver)', kind: 'non_teaching', phone: '9811166666' }).expect(201)).body.staff;
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const up = (q: string) => api().post(st(`/${s.id}/files${q}`)).set(as(owner)).set('Content-Type', 'image/png').set('X-File-Name', 'id.png').send(png);
    const paper = (await up('?label=Aadhaar').expect(201)).body.file.id;
    const photo = (await up('?photo=1').expect(201)).body.file.id;
    await get(st(`/${s.id}/files/${paper}`), accountant).expect(403);
    await get(st(`/${s.id}/files/${photo}`), accountant).expect(200);
    await get(st(`/${s.id}/files/${photo}`), teacher).expect(403);
    expect((await get(st(`/${s.id}`)).expect(200)).body.files).toHaveLength(1);
    const stranger = await signup();
    const theirs = (await post('/api/workspaces', { name: 'Other', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }, stranger).expect(201)).body.workspace.id;
    await api().get(`/api/workspaces/${theirs}/staff/${s.id}`).set(as(stranger)).expect(404);
    await get(st(), stranger).expect(404);
  });
});
