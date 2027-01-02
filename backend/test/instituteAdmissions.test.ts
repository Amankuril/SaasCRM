import { Types } from 'mongoose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bookingSettings } from '../src/modules/appointments/slots.js';
import { FeeInvoice, FeePayment } from '../src/modules/fees/fees.model.js';
import { Enquiry, Enrolment, Student } from '../src/modules/education/education.model.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, createWorkspace, signup, type TestUser } from './helpers.js';

let owner: TestUser;
let ws: string;
const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
const root = (p: string) => `/api/workspaces/${ws}${p}`;
const get = (p: string, u = owner) => api().get(root(`/education${p}`)).set(as(u));
const post = (p: string, body: object, u = owner) => api().post(root(`/education${p}`)).set(as(u)).send(body);
const patch = (p: string, body: object, u = owner) => api().patch(root(`/education${p}`)).set(as(u)).send(body);
const staff = async (role: string) => {
  const u = await signup();
  await addMember(owner, ws, u, role);
  return u;
};
let n = 0;
const course = async (fee = 60_000_00) => (await post('/courses', { name: `Course ${++n}`, fee }).expect(201)).body.course.id as string;
const batch = async (courseId: string, extra: object = {}) => (await post('/batches', { courseId, name: `Batch ${++n}`, teacherId: null, room: '', seats: 30, slots: [], startDate: '2026-01-01', endDate: null, ...extra }).expect(201)).body.batch.id as string;
const enquire = async (phone: string, extra: object = {}, u = owner) => (await post('/enquiries', { phone, ...extra }, u)).body;
const student = async (courseId: string, batchId: string | null, extra: object = {}) => (await post('/students', { name: `Student ${++n}`, phone: `98${String(10_000_000 + n)}`, courseId, batchId, key: `form-key-${n}`, welcome: false, startedOn: '2026-01-01', ...extra }).expect(201)).body.studentId as string;
const member = (u: TestUser) => WorkspaceMember.findOne({ workspaceId: ws, userId: u.id });

beforeEach(async () => {
  setWhatsAppProvider(new FakeProvider());
  owner = await signup();
  ws = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education', mode: 'school' }).expect(201)).body.workspace.id as string;
});
afterEach(() => setWhatsAppProvider(undefined));

describe('custom roles', () => {
  const create = (body: object, u = owner) => api().post(root('/roles')).set(as(u)).send(body);

  it('takes rights away on the server, for the next request', async () => {
    const role = (await create({ name: 'Junior accountant', baseRole: 'accountant', permissions: ['students:view', 'fees:view'] }).expect(201)).body.role;
    const u = await staff('accountant');
    const m = (await member(u))!;
    await get('/dashboard', u).expect((r) => expect(r.body.period.collected).toBeTruthy());
    await api().patch(root(`/members/${m.id as string}`)).set(as(owner)).send({ customRoleId: role.id }).expect(200);
    await api().get(root('/fees/invoices')).set(as(u)).expect(200);
    expect((await get('/dashboard', u).expect(200)).body.period).not.toHaveProperty('collected');
    await api().post(root('/fees/invoices/0123456789abcdef01234567/payments')).set(as(u)).send({}).expect(403);
    await api().put(root(`/roles/${role.id}`)).set(as(owner)).send({ name: 'Junior accountant', baseRole: 'accountant', permissions: ['students:view'] }).expect(200);
    await api().get(root('/fees/invoices')).set(as(u)).expect(403);
    await api().delete(root(`/roles/${role.id}`)).set(as(owner)).expect(409);
  });

  it('never gives more than the base role or the person who creates it', async () => {
    await create({ name: 'Too much', baseRole: 'teacher', permissions: ['fees:view'] }).expect(400);
    await create({ name: 'Boss', baseRole: 'owner', permissions: [] }).expect(400);
    await create({ name: 'Doctor', baseRole: 'doctor', permissions: [] }).expect(400);
    const limited = (await create({ name: 'People admin', baseRole: 'admin', permissions: ['members:read', 'members:manage', 'students:view'] }).expect(201)).body.role;
    const u = await staff('admin');
    await api().patch(root(`/members/${(await member(u))!.id as string}`)).set(as(owner)).send({ customRoleId: limited.id }).expect(200);
    await create({ name: 'Money', baseRole: 'accountant', permissions: ['finance:view'] }, u).expect(403);
    await create({ name: 'Viewer', baseRole: 'teacher', permissions: ['students:view'] }, u).expect(201);
    await create({ name: 'Viewer 2', baseRole: 'teacher', permissions: ['students:view'] }, await staff('manager')).expect(403);
    // Nor by inviting somebody with a full role.
    await api().post(root('/invitations')).set(as(u)).send({ email: 'x@example.com', role: 'accountant' }).expect(403);
  });

  it('keeps the education roles out of other panels and out of each other’s areas', async () => {
    const p = await staff('principal');
    await get('/students', p).expect(200);
    await get('/enquiries', p).expect(403);
    await api().get(root('/fees/invoices')).set(as(p)).expect(403);
    await api().get(root('/conversations')).set(as(p)).expect(403);
    const report = (await get('/reports', p).expect(200)).body;
    expect(report.collection).toBeNull();
    const clinic = await createWorkspace(owner);
    await api().post(`/api/workspaces/${clinic.id}/invitations`).set(as(owner)).send({ email: 'y@example.com', role: 'principal' }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
  });
});

describe('branches', () => {
  it('limits a person to their branch everywhere', async () => {
    const north = (await post('/branches', { name: 'North' }).expect(201)).body.branch.id as string;
    const south = (await post('/branches', { name: 'South' }).expect(201)).body.branch.id as string;
    const c = await course();
    const [inNorth, inSouth] = [await student(c, await batch(c, { branchId: north }), { plan: { fee: 60_000_00, installments: [{ amount: 60_000_00, dueDate: '2026-02-01' }] } }), await student(c, await batch(c, { branchId: south }), { plan: { fee: 60_000_00, installments: [{ amount: 60_000_00, dueDate: '2026-02-01' }] } })];
    await enquire('9811110001', { branchId: south });
    const m = await staff('manager');
    await api().patch(root(`/members/${(await member(m))!.id as string}`)).set(as(owner)).send({ branchIds: [north] }).expect(200);
    expect((await get('/students', m).expect(200)).body.students.map((s: { id: string }) => s.id)).toEqual([inNorth]);
    await get(`/students/${inSouth}`, m).expect(404);
    expect((await get('/enquiries?view=list', m).expect(200)).body.total).toBe(0);
    const bills = (await api().get(root('/fees/invoices')).set(as(m)).expect(200)).body.invoices as { subjectId: string }[];
    expect(bills).toHaveLength(1);
    const foreign = await FeeInvoice.findOne({ workspaceId: ws, subjectId: inSouth });
    await api().get(root(`/fees/invoices/${foreign!.id as string}`)).set(as(m)).expect(404);
    expect((await api().get(root('/fees/summary')).set(as(m)).expect(200)).body.due.total).toBe(60_000_00);
    expect((await get('/dashboard', m).expect(200)).body.status).toMatchObject({ students: 1, pendingFees: 60_000_00 });
    expect((await get('/institute', m).expect(200)).body.branches.map((b: { name: string }) => b.name)).toEqual(['North']);
    await post('/enquiries', { phone: '9811110002', branchId: south }, m).expect(400);
    await api().delete(root(`/education/branches/${south}`)).set(as(owner)).expect(409);
  });
});

describe('applications', () => {
  it('needs checked documents and an approval before the admission', async () => {
    const c = await course();
    const { enquiry } = await enquire('9811112222', { courseId: c });
    const counsellor = await staff('counsellor');
    const url = `/enquiries/${enquiry.id}/application`;
    const e = (await post(url, {}, counsellor).expect(201)).body.enquiry;
    expect(e.application.documents.map((d: { name: string }) => d.name)).toContain('Birth certificate');
    // Started twice stays one application.
    expect((await post(url, {}, counsellor).expect(201)).body.enquiry.application.number).toBe(e.application.number);
    const admit = () => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, welcome: false });
    expect((await admit().expect(409)).body.error.code).toBe('APPLICATION_NOT_APPROVED');
    await post(`${url}/review`, {}, counsellor).expect(200);
    await post(`${url}/decision`, { approve: true }, counsellor).expect(403);
    expect((await post(`${url}/decision`, { approve: true }).expect(409)).body.error.code).toBe('DOCUMENTS_NOT_VERIFIED');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(50)]);
    const file = (await api().post(root(`/education/enquiries/${enquiry.id}/files?documentId=${e.application.documents[0].id}`)).set(as(owner)).set('Content-Type', 'image/png').set('x-file-name', 'photo.png').send(png).expect(201)).body.file;
    await api().post(root(`/education/enquiries/${enquiry.id}/files`)).set(as(owner)).set('Content-Type', 'image/png').send(Buffer.from('<script>')).expect(400);
    for (const d of e.application.documents) await patch(`${url}/documents/${d.id}`, { status: 'verified' }).expect(200);
    await post(`${url}/decision`, { approve: false }).expect(400);
    const done = (await post(`${url}/decision`, { approve: true }).expect(200)).body.enquiry;
    expect(done.application.status).toBe('approved');
    const { studentId } = (await admit().expect(201)).body;
    // The documents move to the student.
    expect((await get(`/students/${studentId}`).expect(200)).body.files.map((f: { id: string }) => f.id)).toContain(file.id);
    expect((await get(`/enquiries/${enquiry.id}/timeline`).expect(200)).body.timeline.map((t: { text: string }) => t.text)).toContain('Application approved');
  });

  it('confirms only with a payment when the institute asks for it', async () => {
    await api().patch(root('/education/institute')).set(as(owner)).send({ requirePayment: true }).expect(200);
    const c = await course(50_000_00);
    const { enquiry } = await enquire('9811112222', { courseId: c });
    const plan = { fee: 50_000_00, installments: [{ amount: 20_000_00, dueDate: '2027-01-05' }, { amount: 30_000_00, dueDate: '2027-02-05' }] };
    const admit = (extra: object, u = owner) => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, welcome: false, ...extra }, u);
    expect((await admit({}).expect(409)).body.error.code).toBe('PAYMENT_REQUIRED');
    expect(await Student.countDocuments({ workspaceId: ws })).toBe(0);
    await admit({ plan, payment: { amount: 60_000_00, method: 'upi' } }).expect(400);
    await admit({ plan, payment: { amount: 25_000_00, method: 'upi' } }, await staff('admission_manager')).expect(403);
    const all = await Promise.all([1, 2].map(() => admit({ plan, payment: { amount: 25_000_00, method: 'upi', reference: 'UTR1' } })));
    expect(all.every((r) => r.status < 300)).toBe(true);
    const bills = await FeeInvoice.find({ workspaceId: ws }).sort({ dueDate: 1 }).lean();
    expect(bills.map((b) => [b.status, b.paid])).toEqual([['paid', 20_000_00], ['partial', 5_000_00]]);
    const paid = await FeePayment.find({ workspaceId: ws }).lean();
    expect(paid.reduce((x, p) => x + p.amount, 0)).toBe(25_000_00);
  });

  it('records the first payment once when the same admission is sent again later', async () => {
    const c = await course(27_000_00);
    const { enquiry } = await enquire('9811112222', { courseId: c });
    const plan = { fee: 27_000_00, installments: [{ amount: 13_500_00, dueDate: '2027-01-05' }, { amount: 13_500_00, dueDate: '2027-02-05' }] };
    const admit = (amount: number) => post(`/enquiries/${enquiry.id}/admit`, { studentName: 'Asha', courseId: c, welcome: false, plan, payment: { amount, method: 'cash' } });
    const bills = async () => (await FeeInvoice.find({ workspaceId: ws }).sort({ dueDate: 1 }).lean()).map((b) => b.paid);
    // Less than the first installment: the rest must not land on the second one.
    expect((await admit(10_000_00).expect(201)).body.paid).toBe(10_000_00);
    for (let i = 0; i < 2; i++) expect((await admit(10_000_00).expect(200)).body).toMatchObject({ already: true, paid: 10_000_00 });
    expect(await bills()).toEqual([10_000_00, 0]);
    expect(await FeePayment.countDocuments({ workspaceId: ws })).toBe(1);
    expect(await Student.countDocuments({ workspaceId: ws })).toBe(1);
  });
});

describe('booking settings of a new workspace', () => {
  it('does not call a demo visitor of an institute "Clinic"', async () => {
    const map = async (panel: string) => {
      const id = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Booking test', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel }).expect(201)).body.workspace.id as string;
      const s = await bookingSettings(new Types.ObjectId(id));
      return [s.statusMap?.booked, s.statusMap?.completed, s.statusMap?.noShow];
    };
    expect(await map('education')).toEqual(['Qualified', 'Interested', 'Follow-Up']);
    expect(await map('clinic')).toEqual(['Qualified', 'Clinic', 'Follow-Up']);
  });
});

describe('a new institute', () => {
  it('starts in the new design with its admission steps, and other panels do not', async () => {
    const institute = (await get('/institute').expect(200)).body.institute;
    expect(institute).toMatchObject({ newUi: true, mode: 'school' });
    const keys = (await get('/enquiries').expect(200)).body.stages.map((s: { key: string }) => s.key);
    expect(keys).toEqual(['new', 'contacted', 'interested', 'counselling', 'demo', 'application', 'negotiation', 'admitted', 'lost']);
    // Without a mode it is a coaching institute, in the new design too.
    const make = async (body: object) => (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Second', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', ...body }).expect(201)).body.workspace;
    expect((await make({ panel: 'education' })).institute).toMatchObject({ newUi: true, mode: 'coaching' });
    expect((await make({ panel: 'clinic' })).institute?.newUi ?? false).toBe(false);
  });

  it('can go back to the earlier design, and switching again adds no step twice', async () => {
    await patch('/institute', { newUi: false }).expect(200);
    expect((await get('/institute').expect(200)).body.institute.newUi).toBe(false);
    const before = (await get('/enquiries').expect(200)).body.stages.length;
    expect(before).toBe(7);
    await patch('/institute', { newUi: true }).expect(200);
    await patch('/institute', { newUi: false }).expect(200);
    await patch('/institute', { newUi: true }).expect(200);
    expect((await get('/enquiries').expect(200)).body.stages).toHaveLength(9);
  });
});

describe('leads', () => {
  it('filters the ready-made lists, moves and archives in bulk, and merges', async () => {
    await api().patch(root('/education/institute')).set(as(owner)).send({ newUi: true }).expect(200);
    const [c1, c2] = [await course(), await course()];
    const a = (await enquire('9811112222', { courseId: c1, source: 'justdial', school: 'DPS' })).enquiry;
    const b = (await enquire('9811112222', { courseId: c2, studentName: 'Ravi', note: 'Second' })).enquiry;
    const d = (await enquire('9811113333', { courseId: c1, interest: 'hot' })).enquiry;
    const list = async (q: string, u = owner) => (await get(`/enquiries?view=list&${q}`, u).expect(200)).body.enquiries.map((e: { id: string }) => e.id).sort();
    expect(await list('list=duplicates')).toEqual([a.id, b.id].sort());
    expect(await list('interest=hot')).toEqual([d.id]);
    expect((await get('/enquiries').expect(200)).body.stages.map((s: { key: string }) => s.key)).toEqual(expect.arrayContaining(['interested', 'application']));
    expect((await post('/enquiries/bulk', { ids: [a.id, d.id], action: 'stage', stage: 'interested' }).expect(200)).body.changed).toBe(2);
    expect(await list('list=not_contacted')).toEqual([b.id]);
    await post('/enquiries/bulk', { ids: [a.id], action: 'stage', stage: 'admitted' }).expect(400);
    const merged = (await post(`/enquiries/${a.id}/merge`, { otherId: b.id }).expect(200)).body.enquiry;
    expect(merged).toMatchObject({ studentName: 'Ravi', school: 'DPS' });
    expect(merged.note).toContain('Second');
    await post(`/enquiries/${a.id}/merge`, { otherId: d.id }).expect(400);
    await post('/enquiries/bulk', { ids: [d.id], action: 'archive' }).expect(200);
    expect(await list('list=all')).toEqual([a.id]);
    expect(await list('list=archived')).toEqual([b.id, d.id].sort());
    // A counsellor reaches nobody else's leads, also not by id.
    const k = await staff('counsellor');
    await Enquiry.updateOne({ _id: a.id, workspaceId: ws }, { $set: { ownerId: owner.id } });
    expect((await post('/enquiries/bulk', { ids: [a.id], action: 'archive' }, k).expect(200)).body.changed).toBe(0);
    await get(`/enquiries/${a.id}/timeline`, k).expect(404);
  });
});

describe('students and parents', () => {
  it('changes the status, frees the seat, archives and exports', async () => {
    const c = await course();
    const b = await batch(c, { seats: 1 });
    const s = await student(c, b, { gender: 'female', rollNo: '12' });
    await post(`/students/${s}/status`, { status: 'suspended' }).expect(400);
    await post(`/students/${s}/status`, { status: 'suspended', reason: 'Exam copying' }).expect(200);
    expect((await get('/students?status=suspended').expect(200)).body.total).toBe(1);
    expect(await Enrolment.countDocuments({ workspaceId: ws, status: 'active' })).toBe(1);
    await post(`/students/${s}/archive`, { archived: true }).expect(409);
    await post(`/students/${s}/status`, { status: 'active' }).expect(200);
    await post(`/students/${s}/status`, { status: 'transferred', reason: 'Moved to Pune' }).expect(200);
    await student(c, b);
    await post(`/students/${s}/status`, { status: 'active' }).expect(409);
    await post(`/students/${s}/archive`, { archived: true }, await staff('manager')).expect(403);
    await post(`/students/${s}/archive`, { archived: true }).expect(200);
    expect((await get('/students?status=all').expect(200)).body.total).toBe(1);
    expect((await get('/students?status=archived').expect(200)).body.total).toBe(1);
    await get('/students/export').expect(200).expect('Content-Type', /spreadsheet/);
    await get('/students/export', await staff('teacher')).expect(403);
  });

  it('promotes a class and names those who could not be moved', async () => {
    const [c1, c2] = [await course(), await course()];
    const [from, to] = [await batch(c1), await batch(c2, { seats: 1 })];
    const [x, y] = [await student(c1, from), await student(c1, from)];
    const r = (await post('/students/promote', { fromBatchId: from, toBatchId: to, studentIds: [x, y] }).expect(200)).body;
    expect(r.moved).toBe(1);
    expect(r.failed).toHaveLength(1);
    expect(r.failed[0]).toMatchObject({ id: y });
    const active = await Enrolment.find({ workspaceId: ws, status: 'active' }).lean();
    expect(active.map((e) => [String(e.studentId), String(e.batchId)]).sort()).toEqual([[x, to], [y, from]].sort());
  });

  it('shows one parent with all children, and the discipline notes never to a teacher', async () => {
    const c = await course();
    const teacher = await staff('teacher');
    const b = await batch(c, { teacherId: teacher.id });
    const family = { phone: '9811112222', guardianName: 'Mr Rao', guardianRelation: 'Father' };
    const s = await student(c, b, { ...family, name: 'Asha' });
    await student(c, b, { ...family, name: 'Kiran' });
    const { parents, total } = (await get('/parents?q=kiran').expect(200)).body;
    expect(total).toBe(1);
    expect(parents[0].children.map((k: { name: string }) => k.name)).toEqual(['Asha', 'Kiran']);
    await patch(`/parents/${parents[0].id}`, { occupation: 'Doctor', altPhone: 'abc' }).expect(400);
    expect((await patch(`/parents/${parents[0].id}`, { name: 'Dr Rao', occupation: 'Doctor' }).expect(200)).body.parent).toMatchObject({ name: 'Dr Rao', occupation: 'Doctor' });
    expect((await Student.find({ workspaceId: ws }).lean()).map((k) => k.guardianName)).toEqual(['Dr Rao', 'Dr Rao']);
    await get('/parents', teacher).expect(403);
    await post(`/students/${s}/notes`, { kind: 'discipline', text: 'Late three times' }).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await get(`/students/${s}`).expect(200)).body.discipline).toHaveLength(1);
    expect((await get(`/students/${s}`, teacher).expect(200)).body.discipline).toEqual([]);
    const found = (await api().get(root('/search?q=Dr Rao')).set(as(owner)).expect(200)).body.results as { kind: string }[];
    expect(found.some((h) => h.kind === 'parent')).toBe(true);
  });

  it('hides the totals of the institute from a counsellor in the new layout', async () => {
    const k = await staff('counsellor');
    await api().patch(root('/education/institute')).set(as(owner)).send({ newUi: false }).expect(200);
    await api().get(root('/fees/summary')).set(as(k)).expect(200);
    await api().patch(root('/education/institute')).set(as(owner)).send({ newUi: true }).expect(200);
    await api().get(root('/fees/summary')).set(as(k)).expect(403);
    await api().get(root('/fees/invoices')).set(as(k)).expect(200);
    await api().patch(root('/education/institute')).set(as(k)).send({ newUi: false }).expect(403);
  });
});
