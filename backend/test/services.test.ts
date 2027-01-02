import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Enrolment, Student } from '../src/modules/education/education.model.js';
import { FeeInvoice } from '../src/modules/fees/fees.model.js';
import { studentAutomationTick } from '../src/modules/panelAutomations/students.service.js';
import { erase } from '../src/modules/privacy/erase.service.js';
import { Exporter } from '../src/modules/privacy/export.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { Book, HostelRoll, HostelStay, Loan, Rider, Visitor } from '../src/modules/services/services.model.js';
import { WorkspaceMember } from '../src/modules/workspaces/member.model.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let i: Institute;
let day: string;
beforeEach(async () => {
  i = await institute();
  await i.patch('/institute', { mode: 'school', portal: true }).expect(200);
  day = await i.today();
});
afterEach(done);

const bus = async (seats = 2, number = 'mp04 ab 1') => (await i.post('/services/transport/vehicles', { number, seats, driverName: 'Ramesh', driverPhone: '9822200011' }).expect(201)).body.vehicle.id as string;
const route = async (vehicleId: string | null, name = 'Kolar', fee = 50_000) => (await i.post('/services/transport/routes', { name, vehicleId, stops: [{ name: 'Square', pickup: '07:10', drop: '14:20', fee }, { name: 'Gate', pickup: '07:20', drop: '14:10', fee: 0 }] }).expect(201)).body.route as { id: string; stops: { id: string; name: string }[] };
const ride = (studentId: string, r: { id: string; stops: { id: string }[] }, stop = 0) => i.post('/services/transport/riders', { studentId, routeId: r.id, stopId: r.stops[stop]!.id });
const book = async (copies = 1, title = 'Physics') => (await i.post('/services/library/books', { title, copies }).expect(201)).body.book.id as string;
const lend = (bookId: string, studentId: string, more: object = {}) => i.post('/services/library/loans', { bookId, studentId, ...more });
const room = async (beds = 1, more: object = {}) => (await i.post('/services/hostel/rooms', { name: '101', beds, fee: 300_000, ...more }).expect(201)).body.room.id as string;
const bill = (service: string, more: object = {}) => i.post(`/services/${service}/bills`, { month: day.slice(0, 7), dueDate: day, ...more });
const code = (r: { body: { error: { code: string } } }) => r.body.error.code;

describe('switching on and rights', () => {
  it('is on for a school and off for coaching until chosen, and the choice survives a change of kind', async () => {
    await i.patch('/institute', { mode: 'coaching' }).expect(200);
    expect(code(await i.get('/services/transport').expect(409))).toBe('SERVICE_OFF');
    const r = await i.patch('/institute', { services: { library: true } }).expect(200);
    expect(r.body.institute.services).toEqual({ reception: false, transport: false, library: true, hostel: false });
    await i.get('/services/library/books').expect(200);
    await i.patch('/institute', { services: { hostel: false } }).expect(200);
    expect((await i.patch('/institute', { mode: 'school' }).expect(200)).body.institute.services).toEqual({ reception: true, transport: true, library: true, hostel: false });
  });

  it('gives each role only its own corner', async () => {
    const paths = { visitors: '/services/visitors', transport: '/services/transport', library: '/services/library/books', hostel: '/services/hostel' };
    const may: Record<string, string[]> = { transport_manager: ['transport'], librarian: ['library'], front_desk: ['visitors'], teacher: [], accountant: [], counsellor: [], principal: Object.keys(paths) };
    // One person in turn: the plan has only so many seats.
    const u = await i.join('teacher');
    for (const [role, list] of Object.entries(may)) {
      await WorkspaceMember.updateOne({ workspaceId: i.ws, role: { $ne: 'owner' } }, { $set: { role } });
      for (const [k, p] of Object.entries(paths)) expect((await i.get(p, u)).status, `${role} ${k}`).toBe(list.includes(k) ? 200 : 403);
      if (role === 'librarian' || role === 'transport_manager') {
        await i.get('/institute', u).expect(200);
        await i.get('/services/students?q=a', u).expect(200);
        for (const p of ['/students', '/enquiries', '/insights', '/certificates', '/dashboard']) expect((await i.get(p, u)).status, `${role} ${p}`).toBe(403);
        await api().get(`/api/workspaces/${i.ws}/conversations`).set({ Authorization: `Bearer ${u.token}` }).expect(403);
        // Lending and seats yes, bills no.
        await i.post('/services/transport/bills', { month: day.slice(0, 7), dueDate: day }, u).expect(403);
      }
    }
  });
});

describe('reception', () => {
  it('notes who came in and out, finds them and links the enquiry', async () => {
    const v = (await i.post('/services/visitors', { name: 'Sunil', phone: '9826011111', toMeet: 'Principal', purpose: 'admission', people: 2 }).expect(201)).body.visitor;
    expect(v).toMatchObject({ number: 1, phone: '+919826011111', outAt: null, day });
    await i.post('/services/visitors', { name: 'Courier', purpose: 'delivery' }).expect(201);
    await i.post('/services/visitors', { name: 'X', phone: '12' }).expect(400);
    expect((await i.get('/services/visitors?q=98260 11111').expect(200)).body).toMatchObject({ total: 1, inside: 2, todays: 2 });
    await i.post(`/services/visitors/${v.id}/out`).expect(200);
    const again = (await i.post(`/services/visitors/${v.id}/out`).expect(200)).body.visitor.outAt;
    expect((await i.get('/services/visitors?state=inside').expect(200)).body.visitors.map((x: { name: string }) => x.name)).toEqual(['Courier']);
    expect((await i.get('/services/visitors').expect(200)).body.visitors.find((x: { id: string }) => x.id === v.id).outAt).toBe(again);
    await i.patch(`/services/visitors/${v.id}`, { enquiryId: 'a'.repeat(24) }).expect(400);
  });
});

describe('transport', () => {
  it('never gives more seats than the vehicle has, also at the same moment, and moves instead of doubling', async () => {
    const b = await i.batch();
    const s = [await i.student(b, 'A'), await i.student(b, 'B'), await i.student(b, 'C')];
    const r = await route(await bus(2));
    const all = await Promise.all(s.map((x) => ride(x.id, r)));
    const ok = all.filter((x) => x.status === 201).length;
    expect(ok).toBeLessThanOrEqual(2);
    expect(await Rider.countDocuments({ workspaceId: i.ws, liveKey: { $type: 'string' } })).toBe(ok);
    for (const x of s) await ride(x.id, r);
    expect(await Rider.countDocuments({ workspaceId: i.ws, liveKey: { $type: 'string' } })).toBe(2);
    const rider = (await i.get(`/services/transport/routes/${r.id}/riders`).expect(200)).body.riders[0];
    await ride(rider.student.id, r, 1).expect(201);
    const other = await route(await bus(5, 'MP04 2'), 'Airport');
    await ride(rider.student.id, other).expect(201);
    expect(await Rider.countDocuments({ workspaceId: i.ws, studentId: rider.student.id, liveKey: { $type: 'string' } })).toBe(1);
    expect((await i.get('/services/transport').expect(200)).body.routes.map((x: { name: string; riders: number }) => [x.name, x.riders])).toEqual([['Airport', 1], ['Kolar', 1]]);
  });

  it('keeps stops, seats and vehicles that are in use', async () => {
    const [v, s] = [await bus(1), await i.student(await i.batch())];
    const r = await route(v);
    await ride(s.id, r).expect(201);
    expect(code(await i.patch(`/services/transport/routes/${r.id}`, { stops: [{ id: r.stops[1]!.id, name: 'Gate' }] }).expect(409))).toBe('STOP_IN_USE');
    await i.patch(`/services/transport/routes/${r.id}`, { active: false }).expect(409);
    await i.patch(`/services/transport/vehicles/${v}`, { active: false }).expect(409);
    await i.post('/services/transport/vehicles', { number: 'MP04 AB 1', seats: 3 }).expect(400);
    await i.post('/services/transport/routes', { name: 'KOLAR', stops: [{ name: 'X' }] }).expect(400);
    const noBus = await route(null, 'New');
    expect(code(await ride(s.id, noBus).expect(409))).toBe('NO_VEHICLE');
    const id = (await i.get(`/services/transport/routes/${r.id}/riders`).expect(200)).body.riders[0].id;
    await i.post(`/services/transport/riders/${id}/end`).expect(200);
    await i.post(`/services/transport/riders/${id}/end`).expect(404);
    await i.patch(`/services/transport/routes/${r.id}`, { active: false }).expect(200);
  });

  it('bills a month once, counts first, and leaves out free stops and students who left', async () => {
    const b = await i.batch();
    const [a, c, gone] = [await i.student(b, 'A'), await i.student(b, 'C'), await i.student(b, 'Gone')];
    const r = await route(await bus(10));
    await ride(a.id, r).expect(201);
    await ride(c.id, r, 1).expect(201);
    await ride(gone.id, r).expect(201);
    await Student.updateOne({ _id: gone.id, workspaceId: i.ws }, { $set: { status: 'left' } });
    expect((await bill('transport', { preview: true }).expect(200)).body).toEqual({ count: 1, amount: 50_000, already: 0, free: 1 });
    expect(await FeeInvoice.countDocuments({ workspaceId: i.ws })).toBe(0);
    await Promise.all([bill('transport'), bill('transport')]);
    expect((await bill('transport').expect(201)).body).toMatchObject({ count: 0, already: 1 });
    const bills = await FeeInvoice.find({ workspaceId: i.ws }).lean();
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ total: 50_000, head: 'Transport fee', subjectName: 'A' });
  });

  it('tells each family of the route once and shows it in the portal', async () => {
    const b = await i.batch();
    const a = await i.student(b, 'Asha', '9811133344');
    const sister = await i.student(b, 'Siya', '9811133344');
    await i.student(b, 'Other');
    const r = await route(await bus(10));
    expect(code(await i.post(`/services/transport/routes/${r.id}/notify`, { text: 'Bus is late' }).expect(409))).toBe('NO_RIDERS');
    await ride(a.id, r).expect(201);
    await ride(sister.id, r).expect(201);
    i.fake.sent.length = 0;
    expect((await i.post(`/services/transport/routes/${r.id}/notify`, { text: 'Bus is 20 minutes late' }).expect(200)).body).toMatchObject({ sent: 1, failed: 0 });
    expect(i.texts()).toEqual([expect.stringMatching(/^Transport notice for Kolar\n\nDetails: Bus is 20 minutes late\n[^]*Zenith team$/)]);
    const at = `/api/public/portal/${i.ws}`;
    await api().post(`${at}/code`).send({ phone: a.phone }).expect(200);
    const session = (await api().post(`${at}/login`).send({ phone: a.phone, code: /(\d{6})/.exec(i.texts().at(-1)!)![1] }).expect(200)).body.session;
    const mine = (await api().get(`${at}/students/${a.id}/services`).set({ Authorization: `Portal ${session}` }).expect(200)).body;
    expect(mine.transport).toMatchObject({ route: 'Kolar', stop: 'Square', pickup: '07:10', vehicle: 'MP04 AB 1', driver: 'Ramesh', notices: [{ text: 'Bus is 20 minutes late' }] });
    expect(mine).toMatchObject({ books: [], hostel: null });
    await i.patch('/institute', { services: { transport: false } }).expect(200);
    expect((await api().get(`${at}/students/${a.id}/services`).set({ Authorization: `Portal ${session}` }).expect(200)).body.transport).toBeNull();
    const m = await api().get(`${at}/manifest.webmanifest`).expect(200);
    expect(JSON.parse(m.text ?? String(m.body))).toMatchObject({ name: 'Zenith', start_url: `/portal/${i.ws}`, scope: `/portal/${i.ws}` });
  });
});

describe('library', () => {
  it('never lends more copies than there are, nor the same book twice, nor more than allowed', async () => {
    const b = await i.batch();
    const s = await Promise.all(['A', 'B', 'C'].map((n) => i.student(b, n)));
    const one = await book(1);
    const r = await Promise.all(s.map((x) => lend(one, x.id)));
    expect(r.filter((x) => x.status === 201)).toHaveLength(1);
    expect((await Book.findOne({ _id: one, workspaceId: i.ws }))!.out).toBe(1);
    const many = await book(5, 'Maths');
    await lend(many, s[0]!.id).expect(201);
    expect(code(await lend(many, s[0]!.id).expect(409))).toBe('HAS_BOOK');
    expect((await Book.findOne({ _id: many, workspaceId: i.ws }))!.out).toBe(1);
    await i.patch('/institute', { library: { days: 7, finePerDay: 0, max: 1 } }).expect(200);
    expect(code(await lend(await book(2, 'Chemistry'), s[0]!.id).expect(409))).toBe('TOO_MANY_BOOKS');
    expect(code(await i.patch(`/services/library/books/${many}`, { active: false }).expect(409))).toBe('BOOK_OUT');
  });

  it('puts the fine on a bill once, or lets it off with a reason', async () => {
    await i.patch('/institute', { library: { days: 7, finePerDay: 200, max: 3 } }).expect(200);
    const s = await i.student(await i.batch());
    const loans: string[] = [];
    for (const t of ['P', 'Q', 'R']) loans.push((await lend(await book(2, t), s.id).expect(201)).body.loan.id);
    await Loan.updateMany({ workspaceId: i.ws }, { $set: { dueOn: addDays(day, -5) } });
    expect((await i.get('/services/library/loans?state=late').expect(200)).body.loans[0]).toMatchObject({ late: true, fineNow: 1000 });
    expect(code(await i.post(`/services/library/loans/${loans[0]}/renew`).expect(409))).toBe('LATE');
    await i.post(`/services/library/loans/${loans[0]}/return`, { fine: 0 }).expect(400);
    const both = await Promise.all([1, 2].map(() => i.post(`/services/library/loans/${loans[0]}/return`, { fine: 1000 })));
    expect(both.filter((x) => x.status === 200)).toHaveLength(1);
    expect(await FeeInvoice.find({ workspaceId: i.ws }).lean()).toMatchObject([{ total: 1000, head: 'Library fine' }]);
    expect((await i.post(`/services/library/loans/${loans[1]}/return`, { waive: true, note: 'Was ill' }).expect(200)).body.loan).toMatchObject({ fine: 1000, fineState: 'waived', invoiceId: null });
    // A lost copy is gone from the shelf; its price is the fine.
    await i.post(`/services/library/loans/${loans[2]}/return`, { lost: true, fine: 45_000 }).expect(200);
    expect(await FeeInvoice.countDocuments({ workspaceId: i.ws })).toBe(2);
    expect((await Book.find({ workspaceId: i.ws }).sort({ title: 1 }).lean()).map((x) => [x.copies, x.out, x.active])).toEqual([[2, 0, true], [2, 0, true], [1, 0, true]]);
  });

  it('takes the last copy off the list when it is lost', async () => {
    const s = await i.student(await i.batch());
    const id = await book(1);
    const loan = (await lend(id, s.id).expect(201)).body.loan.id;
    await i.post(`/services/library/loans/${loan}/return`, { lost: true }).expect(200);
    expect(await Book.findOne({ _id: id, workspaceId: i.ws }).lean()).toMatchObject({ copies: 1, out: 0, active: false });
  });

  it('reminds only when asked or switched on, and not twice', async () => {
    const s = await i.student(await i.batch());
    const loan = (await lend(await book(), s.id).expect(201)).body.loan.id;
    i.fake.sent.length = 0;
    const round = (d: string) => studentAutomationTick(zonedToUtc(d, '10:00', 'Asia/Kolkata'));
    const due = addDays(day, 14);
    await round(addDays(due, -1));
    expect(i.fake.sent).toHaveLength(0);
    await i.automate({ library: { enabled: true } });
    await round(addDays(due, -2));
    expect(i.fake.sent).toHaveLength(0);
    for (const d of [-1, 0, 1, 2, 7]) await round(addDays(due, d));
    expect(i.fake.sent).toHaveLength(2);
    await round(addDays(due, 8));
    expect(i.fake.sent).toHaveLength(3);
    expect(code(await i.post('/services/library/remind').expect(409))).toBe('NOTHING_LATE');
    await Loan.updateOne({ _id: loan, workspaceId: i.ws }, { $set: { dueOn: addDays(day, -1) } });
    i.fake.sent.length = 0;
    await i.post('/services/library/remind').expect(200);
    await i.post('/services/library/remind').expect(200);
    expect(i.texts()).toHaveLength(1);
  });
});

describe('hostel', () => {
  it('fills beds, keeps boys and girls apart, takes the roll call of those who live there and bills', async () => {
    const b = await i.batch();
    const [a, c] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    await Student.updateOne({ _id: c.id, workspaceId: i.ws }, { $set: { gender: 'male' } });
    const r = await room(1, { kind: 'girls' });
    const live = (studentId: string, roomId = r) => i.post('/services/hostel/stays', { studentId, roomId });
    await live(c.id).expect(400);
    await live(a.id).expect(201);
    expect(code(await live((await i.student(b, 'Meena')).id).expect(409))).toBe('FULL');
    await i.patch(`/services/hostel/rooms/${r}`, { active: false }).expect(409);
    const roll = (await i.get('/services/hostel/roll').expect(200)).body;
    expect(roll.people).toMatchObject([{ student: { name: 'Asha' }, room: '101', status: null }]);
    await i.put('/services/hostel/roll', { day, marks: [{ studentId: c.id, status: 'present' }] }).expect(400);
    await i.put('/services/hostel/roll', { day: addDays(day, 1), marks: [{ studentId: a.id, status: 'present' }] }).expect(400);
    for (const status of ['absent', 'present']) await i.put('/services/hostel/roll', { day, marks: [{ studentId: a.id, status }] }).expect(200);
    expect(await HostelRoll.find({ workspaceId: i.ws }).lean()).toMatchObject([{ status: 'present' }]);
    expect((await bill('hostel').expect(201)).body).toMatchObject({ count: 1, amount: 300_000 });
    expect((await bill('hostel').expect(201)).body).toMatchObject({ count: 0, already: 1 });
    const stay = (await i.get('/services/hostel').expect(200)).body.stays[0].id;
    await i.post(`/services/hostel/stays/${stay}/end`).expect(200);
    expect(await HostelStay.countDocuments({ workspaceId: i.ws, liveKey: { $type: 'string' } })).toBe(0);
  });
});

it('keeps people of one branch out of the other', async () => {
  await i.get('/institute').expect(200);
  const branch = (await i.post('/branches', { name: 'Kolar Road' }).expect(201)).body.branch.id as string;
  const v = (await i.post('/services/transport/vehicles', { number: 'MP1', seats: 5, branchId: branch }).expect(201)).body.vehicle.id;
  await i.post('/services/transport/vehicles', { number: 'MP2', seats: 5 }).expect(201);
  expect((await i.get(`/services/transport?branchId=${branch}`).expect(200)).body.vehicles.map((x: { id: string }) => x.id)).toEqual([v]);
  const main = (await i.get('/institute').expect(200)).body.branches.find((x: { isMain: boolean }) => x.isMain).id;
  const u = await i.join('transport_manager');
  await WorkspaceMember.updateOne({ workspaceId: i.ws, role: 'transport_manager' }, { $set: { branchIds: [main] } });
  expect((await i.get('/services/transport', u).expect(200)).body.vehicles.map((x: { number: string }) => x.number)).toEqual(['MP2']);
  await i.patch(`/services/transport/vehicles/${v}`, { seats: 9 }, u).expect(404);
  await i.del(`/branches/${branch}`).expect(409);
});

it('deletes and exports these records with the person', async () => {
  const s = await i.student(await i.batch());
  const r = await route(await bus());
  await ride(s.id, r).expect(201);
  const loan = (await lend(await book(), s.id).expect(201)).body.loan.id;
  await i.post('/services/visitors', { name: 'Parent', phone: s.phone }).expect(201);
  const ws = (await Workspace.findById(i.ws))!;
  const out = await new Exporter(ws, true).student((await Student.findOne({ _id: s.id, workspaceId: i.ws }))!);
  expect(out.sections.map((x) => x.title)).toEqual(expect.arrayContaining(['Transport', 'Library']));

  await Enrolment.updateMany({ workspaceId: i.ws }, { $set: { status: 'completed' } });
  const id = (await Student.findOne({ _id: s.id, workspaceId: i.ws }))!._id;
  await expect(erase(ws, 'student', id)).rejects.toThrow('1 library book not returned yet');
  await i.post(`/services/library/loans/${loan}/return`, {}).expect(200);
  await erase(ws, 'student', id);
  expect(await Promise.all([Rider, Loan].map((M) => (M as typeof Rider).countDocuments({ workspaceId: i.ws })))).toEqual([0, 0]);
  expect(await Visitor.countDocuments({ workspaceId: i.ws })).toBe(1);
  await erase(ws, 'contact', s.contactId);
  expect(await Visitor.countDocuments({ workspaceId: i.ws })).toBe(0);
  expect(await Contact.countDocuments({ workspaceId: i.ws, phoneE164: s.phone })).toBe(0);
});
