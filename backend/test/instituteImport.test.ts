import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTable, sheetKind, writeXlsx, type Cell } from '../src/lib/sheet.js';
import { setAiProvider, type StructuredRequest } from '../src/modules/ai/provider.js';

import { Contact } from '../src/modules/contacts/contact.model.js';
import { Attendance, Batch, Enquiry, Enrolment, Student, Test } from '../src/modules/education/education.model.js';
import { EduImport, EduImportRow } from '../src/modules/education/import/import.model.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { Invitation } from '../src/modules/invitations/invitation.model.js';
import { FakeAi } from './fakeAi.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

let owner: TestUser;
let ws: string;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
const post = (p: string, body: object, u = owner) => api().post(edu(p)).set(as(u)).send(body);
const get = (p: string, u = owner) => api().get(edu(p)).set(as(u));
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
let n = 0;
const course = async (name: string) => (await post('/courses', { name, fee: 60_000_00 }).expect(201)).body.course.id as string;
const batch = async (courseId: string, name: string, extra: object = {}) => (await post('/batches', { courseId, name, teacherId: null, room: '', seats: 30, slots: [], startDate: '2026-01-01', endDate: null, ...extra }).expect(201)).body.batch.id as string;
const student = async (courseId: string, batchId: string | null) => (await post('/students', { name: `Student ${++n}`, phone: `98${String(10_000_000 + n)}`, courseId, batchId, key: `form-key-${n}`, welcome: false, startedOn: '2026-01-01' }).expect(201)).body.studentId as string;

const upload = (kind: string, file: Buffer, name = 'list.xlsx', u = owner) => api().post(edu(`/imports?kind=${kind}`)).set(as(u)).set('Content-Type', 'application/octet-stream').set('x-file-name', encodeURIComponent(name)).send(file);
const sheet = (rows: Cell[][]) => writeXlsx([{ name: 'List', rows }]);
/** Upload, check with the suggested columns; returns the import. */
async function prepare(kind: string, rows: Cell[][], options: object = {}, u = owner) {
  const job = (await upload(kind, sheet(rows), 'list.xlsx', u).expect(201)).body.import;
  return (await post(`/imports/${job.id}/check`, { mapping: job.mapping, ...options }, u).expect(200)).body.import;
}
const rowsOf = async (id: string, show = 'all') => (await get(`/imports/${id}/rows?show=${show}`).expect(200)).body.rows as { n: number; state: string; problems: Record<string, string>; duplicateOf: string | null; outcome: string | null; message: string | null; undo: string | null }[];
async function run(id: string, action: 'start' | 'undo' = 'start', u = owner) {
  await post(`/imports/${id}/${action}`, {}, u).expect(202);
  return (await get(`/imports/${id}`, u).expect(200)).body.import;
}

beforeEach(async () => {
  owner = await signup();
  ws = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
});
afterEach(() => setAiProvider(undefined));

describe('files', () => {
  it('writes and reads back Excel, and reads CSV with Hindi, quotes and semicolons', () => {
    const t = readTable(sheet([['Name', 'Phone', 'Fee'], ['अनीता & "शर्मा" <b>', '+919811112222', 12.5], ['', '', ''], ['=1+1', '', 0]]), 'xlsx', 100);
    expect(t.columns).toEqual(['Name', 'Phone', 'Fee']);
    expect(t.rows.map((r) => r.cells)).toEqual([{ Name: 'अनीता & "शर्मा" <b>', Phone: '+919811112222', Fee: '12.5' }, { Name: '', Phone: '', Fee: '' }, { Name: '=1+1', Phone: '', Fee: '0' }]);
    const csv = readTable(Buffer.from('\ufeffनाम;Phone\r\n"राम; ""जी""";98111\r\n'), 'csv', 100);
    expect(csv.rows[0]!.cells).toEqual({ नाम: 'राम; "जी"', Phone: '98111' });
  });
  it('knows a file by its content, and refuses broken and too long ones', async () => {
    expect(sheetKind(Buffer.from('%PDF-1.7'), 'a.xlsx')).toBe('pdf');
    expect(sheetKind(Buffer.from('MZ\0\0'), 'a.csv')).toBeNull();
    await upload('leads', Buffer.from('MZ\0\0\0'), 'virus.exe').expect(400);
    await upload('leads', Buffer.concat([Buffer.from('PK'), Buffer.from('xl/workbook.xml'), Buffer.alloc(40)])).expect(400);
    const long = ['Name,Phone', ...Array.from({ length: 5001 }, (_, i) => `A${i},98${String(10_000_000 + i)}`)].join('\n');
    expect((await upload('leads', Buffer.from(long), 'a.csv').expect(400)).body.error.code).toBe('TOO_MANY_ROWS');
  });
  it('offers a sample file that can be uploaded as it is', async () => {
    for (const kind of ['leads', 'students', 'parents', 'staff', 'fees', 'attendance', 'marks', 'timetable']) {
      const res = await get(`/imports/template/${kind}`).buffer(true).parse((r, done) => {
        const parts: Buffer[] = [];
        r.on('data', (d: Buffer) => parts.push(d));
        r.on('end', () => done(null, Buffer.concat(parts)));
      }).expect(200);
      const job = (await upload(kind, res.body as Buffer).expect(201)).body.import;
      expect(Object.keys(job.mapping).length, kind).toBe(job.columns.length);
    }
  });
});

describe('leads', () => {
  it('shows wrong numbers, empty rows and duplicates before anything is saved', async () => {
    await course('NEET');
    await post('/enquiries', { phone: '9811110009', studentName: 'Known' }).expect(201);
    const job = await prepare('leads', [
      ['Full Name', 'Mobile No', 'Course', 'Source', 'City'],
      ['Rohit', '98111 10001', 'neet', 'Insta', 'Delhi'],
      ['अनीता शर्मा', '+91 98111 10002', '', 'Just Dial', ''],
      ['Wrong', '12345', '', '', ''],
      ['', '', '', '', ''],
      ['Twice', '9811110001', '', '', ''],
      ['Known', '098111 10009', '', '', ''],
      ['', '9811110003', 'Dance', '', ''],
    ]);
    expect(job).toMatchObject({ status: 'ready', counts: { ok: 2, errors: 2, duplicates: 2 } });
    const rows = await rowsOf(job.id);
    expect(rows.map((r) => [r.n, r.state])).toEqual([[2, 'ok'], [3, 'ok'], [4, 'error'], [6, 'duplicate'], [7, 'duplicate'], [8, 'error']]);
    expect(rows[2]!.problems.phone).toContain('12345');
    expect(rows[3]!.duplicateOf).toBe('Same number as row 2');
    expect(Object.keys(rows[5]!.problems).sort()).toEqual(['course', 'name']);
    expect(await Enquiry.countDocuments({ workspaceId: ws })).toBe(1);
    // Correct one row in the preview.
    const fixed = (await api().patch(edu(`/imports/${job.id}/rows/4`)).set(as(owner)).send({ values: { phone: '9811110004' } }).expect(200)).body;
    expect(fixed).toMatchObject({ row: { state: 'ok' }, import: { counts: { ok: 3, errors: 1 } } });

    const done = await run(job.id);
    expect(done).toMatchObject({ status: 'done', report: { created: 3, skipped: 2, failed: 0 } });
    const all = await Enquiry.find({ workspaceId: ws, importId: job.id }).lean();
    expect(all.map((e) => [e.studentName, e.source]).sort()).toEqual([['Rohit', 'instagram_ad'], ['Wrong', 'import'], ['अनीता शर्मा', 'justdial']].sort());
    await post(`/imports/${job.id}/start`, {}).expect(409);
  });

  it('shares leads in turn, and undo keeps what somebody worked on', async () => {
    const [neha, vikas] = [await staff('counsellor'), await staff('counsellor')];
    const job = await prepare('leads', [['Name', 'Phone'], ...[1, 2, 3, 4].map((i) => [`L${i}`, `981111000${i}`])], { assign: [neha.id, vikas.id] });
    await run(job.id);
    const owners = (await Enquiry.find({ workspaceId: ws }).lean()).map((e) => String(e.ownerId));
    expect(owners.filter((o) => o === neha.id)).toHaveLength(2);
    expect(owners.filter((o) => o === vikas.id)).toHaveLength(2);
    const worked = (await Enquiry.findOne({ workspaceId: ws, studentName: 'L1' }))!;
    await api().patch(edu(`/enquiries/${worked.id as string}`)).set(as(owner)).send({ stage: 'counselling' }).expect(200);
    const undone = await run(job.id, 'undo');
    expect(undone).toMatchObject({ status: 'undone', undone: { removed: 3, kept: 1 } });
    expect((await Enquiry.find({ workspaceId: ws }).lean()).map((e) => e.studentName)).toEqual(['L1']);
    expect(await Contact.countDocuments({ workspaceId: ws })).toBe(1);
    expect((await rowsOf(job.id, 'kept'))[0]!.message).toContain('worked on');
    await post(`/imports/${job.id}/undo`, {}).expect(409);
  });

  it('fills in only what is missing when duplicates are merged', async () => {
    const e = (await post('/enquiries', { phone: '9811110001', studentName: 'Rohit', school: 'DPS' }).expect(201)).body.enquiry;
    const job = await prepare('leads', [['Name', 'Phone', 'School', 'City'], ['Rohit', '9811110001', 'Other school', 'Delhi']], { duplicates: 'merge' });
    expect(await run(job.id)).toMatchObject({ report: { updated: 1, created: 0 } });
    expect(await Enquiry.findById(e.id).setOptions({ skipTenantScope: true }).lean()).toMatchObject({ school: 'DPS', location: 'Delhi' });
    await run(job.id, 'undo');
    expect((await Enquiry.findById(e.id).setOptions({ skipTenantScope: true }).lean())!.location).toBe('');
  });
});

describe('students, parents and staff', () => {
  it('adds students with their batch, two children on one number, and takes them back', async () => {
    const c = await course('Class 10');
    const b = await batch(c, '10 A', { seats: 2 });
    const job = await prepare('students', [
      ['Student Name', 'Father Mobile', "Father's Name", 'Class', 'Section', 'DOB', 'Gender', 'Admission Date'],
      ['Aarav', '9811110001', 'Mr Singh', 'Class 10', '10 A', '15-08-2010', 'M', '01/04/2026'],
      ['Anaya', '9811110001', 'Mr Singh', 'Class 10', '10 A', '20-11-2012', 'F', '01/04/2026'],
      ['Third', '9811110002', '', 'Class 10', '10 A', '', '', ''],
      ['Bad date', '9811110003', '', 'Class 10', '', '45-13-2010', '', ''],
      ['Aarav', '9811110001', '', 'Class 10', '', '', '', ''],
    ]);
    const rows = await rowsOf(job.id);
    expect(rows.map((r) => r.state)).toEqual(['ok', 'ok', 'error', 'error', 'duplicate']);
    expect(rows[2]!.problems.batch).toContain('no free seats');
    expect(await run(job.id)).toMatchObject({ report: { created: 2 } });
    const s = await Student.find({ workspaceId: ws }).sort({ name: 1 }).lean();
    expect(s.map((x) => [x.name, x.gender, x.birthDate, x.joinedOn])).toEqual([['Aarav', 'male', '2010-08-15', '2026-04-01'], ['Anaya', 'female', '2012-11-20', '2026-04-01']]);
    expect(String(s[0]!.contactId)).toBe(String(s[1]!.contactId));
    expect((await Batch.findById(b).setOptions({ skipTenantScope: true }).lean())!.seatHolders).toHaveLength(2);

    const p = await prepare('parents', [['Parent mobile', "Mother's name", 'Occupation'], ['9811110001', 'Sunita', 'Business'], ['9800000000', 'Nobody', '']]);
    expect(p.counts).toEqual({ ok: 1, errors: 1, duplicates: 0 });
    await run(p.id);
    expect((await get(`/parents/${String(s[0]!.contactId)}`).expect(200)).body.parent).toMatchObject({ motherName: 'Sunita', occupation: 'Business' });
    await run(p.id, 'undo');
    expect((await get(`/parents/${String(s[0]!.contactId)}`).expect(200)).body.parent.occupation).toBe('');

    expect(await run(job.id, 'undo')).toMatchObject({ undone: { removed: 2, kept: 0 } });
    expect([await Student.countDocuments({ workspaceId: ws }), await Enrolment.countDocuments({ workspaceId: ws }), await Contact.countDocuments({ workspaceId: ws })]).toEqual([0, 0, 0]);
    expect((await Batch.findById(b).setOptions({ skipTenantScope: true }).lean())!.seatHolders).toHaveLength(0);
  });

  it('invites staff, but never as owner', async () => {
    const job = await prepare('staff', [['Name', 'Email', 'Designation'], ['Neha', 'neha@example.com', 'Teacher'], ['Boss', 'boss@example.com', 'Owner'], ['Me', owner.email, 'Teacher'], ['Vik', 'vik@example.com', 'Receptionist']]);
    expect((await rowsOf(job.id)).map((r) => r.state)).toEqual(['ok', 'error', 'duplicate', 'ok']);
    await run(job.id);
    expect((await Invitation.find({ workspaceId: ws }).sort({ email: 1 }).lean()).map((i) => [i.email, i.role])).toEqual([['neha@example.com', 'teacher'], ['vik@example.com', 'front_desk']]);
    await run(job.id, 'undo');
    expect(await Invitation.countDocuments({ workspaceId: ws, revokedAt: null })).toBe(0);
  });
});

describe('fees, attendance and marks', () => {
  it('adds bills with old payments, and takes them back without deleting money records', async () => {
    const c = await course('NEET');
    await student(c, null);
    await student(c, null);
    const rows = [['Adm No', 'Fee Head', 'Amount', 'Due Date', 'Paid Amount', 'Mode'], ['1', 'April fee', '₹5,000', '10-04-2026', '5000', 'GPay'], ['2', 'April fee', '5000', '10-04-2026', '2000', ''], ['9', 'April fee', '5000', '10-04-2026', '', ''], ['1', 'April fee', '5000', '10-04-2026', '', ''], ['2', 'May fee', '5000', '10-05-2026', '6000', '']];
    const job = await prepare('fees', rows);
    expect((await rowsOf(job.id)).map((r) => r.state)).toEqual(['ok', 'ok', 'error', 'duplicate', 'error']);
    await run(job.id);
    expect((await FeeInvoice.find({ workspaceId: ws }).sort({ number: 1 }).lean()).map((i) => [i.total, i.paid, i.status]).sort()).toEqual([[5000_00, 2000_00, 'partial'], [5000_00, 5000_00, 'paid']]);
    // The same file again adds nothing.
    expect((await prepare('fees', rows)).counts.ok).toBe(0);
    await run(job.id, 'undo');
    expect(await FeeInvoice.countDocuments({ workspaceId: ws, status: 'cancelled' })).toBe(2);
    expect(await FeePayment.countDocuments({ workspaceId: ws })).toBe(4);
    expect((await get('/dashboard').expect(200)).body.period).toMatchObject({ net: { now: 0 }, refunds: { now: 0 } });
  });

  it('lets a teacher upload attendance and marks of their own batch only', async () => {
    const c = await course('NEET');
    const t = await staff('teacher');
    const mine = await batch(c, 'Mine', { teacherId: t.id });
    const a = await student(c, mine);
    await student(c, await batch(c, 'Other'));
    await api().put(edu('/attendance')).set(as(owner)).send({ batchId: mine, day: '2026-04-02', marks: [{ studentId: a, status: 'late' }] });
    const job = await prepare('attendance', [['Adm No', 'Date', 'Status'], ['1', '01-04-2026', 'P'], ['1', '02-04-2026', 'A'], ['2', '01-04-2026', 'P'], ['1', '03-04-2026', 'maybe']], {}, t);
    const states = (await EduImportRow.find({ workspaceId: ws, importId: job.id }).sort({ n: 1 }).lean()).map((r) => r.state);
    expect(states[0]).toBe('ok');
    expect(states.slice(2)).toEqual(['error', 'error']);
    expect((await run(job.id, 'start', t)).report.created).toBeGreaterThanOrEqual(1);
    expect((await Attendance.findOne({ workspaceId: ws, batchId: mine, day: '2026-04-01' }).lean())!.marks.map((m) => m.status)).toEqual(['present']);
    await upload('fees', sheet([['a', 'b'], ['1', '2']]), 'x.xlsx', t).expect(403);
    await get(`/imports/${job.id}`, await staff('accountant')).expect(403);

    const m = await prepare('marks', [['Adm No', 'Exam', 'Exam Date', 'Max Marks', 'Score'], ['1', 'Unit 1', '12-04-2026', '100', '78'], ['1', 'Unit 2', '13-04-2026', '50', '60']], {}, t);
    expect(m.counts).toMatchObject({ ok: 1, errors: 1 });
    await run(m.id, 'start', t);
    expect((await Test.findOne({ workspaceId: ws }).lean())!.results[0]).toMatchObject({ marks: 78 });
    await run(m.id, 'undo', t);
    expect(await Test.countDocuments({ workspaceId: ws })).toBe(0);
    await run(job.id, 'undo', t);
    expect(await Attendance.findOne({ workspaceId: ws, batchId: mine, day: '2026-04-01' })).toBeNull();
  });
});

describe('PDF and photo', () => {
  it('reads the list with AI and waits for the review', async () => {
    const ai = new FakeAi() as FakeAi & { structured?: unknown; asked?: StructuredRequest<unknown> };
    ai.structured = async (req: StructuredRequest<unknown>) => {
      ai.asked = req;
      return { data: req.parse({ rows: [{ name: 'Sita', phone: '98111 10001' }, { name: 'Gita', phone: '98?11' }] }), model: req.model, inputTokens: 10, outputTokens: 10 };
    };
    setAiProvider(ai as never);
    const job = (await upload('leads', Buffer.from('%PDF-1.7 test'), 'form.pdf').expect(201)).body.import;
    expect(ai.asked!.files).toHaveLength(1);
    expect(job).toMatchObject({ readBy: 'ai', status: 'mapping', total: 2 });
    expect(await Enquiry.countDocuments({ workspaceId: ws })).toBe(0);
    const ready = (await post(`/imports/${job.id}/check`, { mapping: job.mapping }).expect(200)).body.import;
    expect(ready.counts).toEqual({ ok: 1, errors: 1, duplicates: 0 });
    expect(await Enquiry.countDocuments({ workspaceId: ws })).toBe(0);
  });
});
