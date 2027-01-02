import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Student } from '../src/modules/education/education.model.js';
import { Conversation } from '../src/modules/inbox/conversation.model.js';
import { Message } from '../src/modules/messages/message.model.js';
import { EventGuest } from '../src/modules/events/event.model.js';
import { MaterialOpen, Submission } from '../src/modules/academics/academics.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { FAR, PDF, as, done, institute, type Institute } from './eduHelpers.js';
import { api, signup } from './helpers.js';

let i: Institute;
beforeEach(async () => {
  i = await institute();
  await i.patch('/institute', { portal: true }).expect(200);
});
afterEach(done);

const at = (p = '') => `/api/public/portal/${i.ws}${p}`;
const ask = (phone: string) => api().post(at('/code')).send({ phone });
const code = () => /(\d{6})/.exec(i.texts().at(-1) ?? '')?.[1] ?? '';
async function login(phone: string): Promise<string> {
  await ask(phone).expect(200);
  return (await api().post(at('/login')).send({ phone, code: code() }).expect(200)).body.session as string;
}
const key = (token: string) => ({ Authorization: `Portal ${token}` });
const get = (token: string, p: string) => api().get(at(p)).set(key(token));
const post = (token: string, p: string, body: object = {}) => api().post(at(p)).set(key(token)).send(body);
const upload = (token: string, p: string, data = PDF, type = 'application/pdf') => api().post(at(p)).set(key(token)).set('Content-Type', type).set('x-file-name', 'work.pdf').send(data);

describe('signing in', () => {
  it('is closed until the institute opens it, and when it closes again', async () => {
    const s = await i.student(await i.batch());
    const t = await login(s.phone);
    await get(t, '/me').expect(200);
    await i.patch('/institute', { portal: false }).expect(200);
    await api().get(at()).expect(404);
    await get(t, '/me').expect(404);
    await ask(s.phone).expect(404);
    await api().get('/api/public/portal/nonsense').expect(404);
  });

  it('says the same to a stranger and sends nothing, also to a contact who is no parent', async () => {
    await Contact.create({ workspaceId: i.ws, phoneE164: '+919700011111', name: 'Lead', source: 'manual', lastInboundAt: FAR });
    for (const phone of ['+919700011111', '+919700022222']) {
      expect((await ask(phone).expect(200)).body).toEqual({ ok: true });
      expect((await api().post(at('/login')).send({ phone, code: '123456' }).expect(400)).body.error.code).toBe('WRONG_CODE');
    }
    expect(i.fake.sent).toHaveLength(0);
  });

  it('ends a code after five wrong tries and after one use', async () => {
    const s = await i.student(await i.batch());
    await ask(s.phone).expect(200);
    const right = code();
    const wrong = right === '000000' ? '000001' : '000000';
    for (let n = 0; n < 5; n++) await api().post(at('/login')).send({ phone: s.phone, code: wrong }).expect(400);
    await api().post(at('/login')).send({ phone: s.phone, code: right }).expect(400);
    const other = await i.student(await i.batch(), 'Ravi');
    await ask(other.phone).expect(200);
    const once = code();
    await api().post(at('/login')).send({ phone: other.phone, code: once }).expect(200);
    await api().post(at('/login')).send({ phone: other.phone, code: once }).expect(400);
  });

  it('hides the code from the team, also in the inbox', async () => {
    const s = await i.student(await i.batch(), 'Asha');
    await ask(s.phone).expect(200);
    const right = code();
    expect(right).toMatch(/^\d{6}$/);
    const saved = (await Message.find({ workspaceId: i.ws }).sort({ createdAt: -1 }).lean())[0]!.content as Record<string, unknown>;
    expect(saved.text).toContain('•••••• is your code');
    expect(saved.sealed).toBeUndefined();
    const chat = await Conversation.findOne({ workspaceId: i.ws }).sort({ lastMessageAt: -1 }).lean();
    expect(chat!.lastMessagePreview).toContain('••••••');
    await api().post(at('/login')).send({ phone: s.phone, code: right }).expect(200);
  });

  it('does not take a staff login, a booking key or nothing', async () => {
    const s = await i.student(await i.batch());
    await api().get(at('/me')).expect(401);
    await api().get(at('/me')).set(as(i.owner)).expect(401);
    const t = await login(s.phone);
    await api().get(`/api/public/book/${i.ws}/mine`).set({ Authorization: `Booking ${t}` }).expect(401);
    await api().get(`/api/workspaces/${i.ws}`).set({ Authorization: `Bearer ${t}` }).expect(401);
  });
});

describe('a family', () => {
  it('sees all its children and never another child', async () => {
    const b = await i.batch();
    const asha = await i.student(b, 'Asha', '9811130001');
    const ravi = await i.student(b, 'Ravi', '9811130001');
    const meena = await i.student(b, 'Meena');
    const t = await login(asha.phone);
    expect((await get(t, '/me').expect(200)).body.children.map((c: { name: string }) => c.name)).toEqual(['Asha', 'Ravi']);
    for (const p of ['home', 'timetable', 'homework', 'materials', 'results', 'attendance', 'fees', 'remarks', 'documents', 'news']) {
      await get(t, `/students/${ravi.id}/${p}`).expect(200);
      await get(t, `/students/${meena.id}/${p}`).expect(404);
    }
    // The number was given to somebody else: the old session opens nothing.
    await Student.updateMany({ workspaceId: i.ws, contactId: asha.contactId }, { $set: { contactId: meena.contactId } });
    await get(t, '/me').expect(401);
  });

  it('cannot use a session in another institute', async () => {
    const s = await i.student(await i.batch());
    const t = await login(s.phone);
    const stranger = await signup();
    const other = (await api().post('/api/workspaces').set(as(stranger)).send({ name: 'Other', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
    await api().patch(`/api/workspaces/${other}/education/institute`).set(as(stranger)).send({ portal: true }).expect(200);
    await api().get(`/api/public/portal/${other}`).expect(200);
    await api().get(`/api/public/portal/${other}/me`).set(key(t)).expect(401);
  });
});

describe('homework', () => {
  const give = async (b: string, more: object = {}) => (await i.post('/homework', { title: 'Vectors', batchIds: [b], dueOn: addDays(await i.today(), 2), maxMarks: 10, ...more }).expect(201)).body.homework.id as string;

  it('is handed in with text and files, checked, and then stays as it is', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const hw = await give(b.id);
    const t = await login(s.phone);
    const p = `/students/${s.id}/homework`;
    expect((await get(t, p).expect(200)).body.homework).toEqual([]);
    await post(t, `${p}/${hw}`, { text: 'x' }).expect(404);
    await i.post(`/homework/${hw}/publish`, {}).expect(200);
    expect((await get(t, `/students/${s.id}/home`).expect(200)).body.homeworkPending).toBe(1);
    await upload(t, `${p}/${hw}/files`, Buffer.from('MZ not a pdf')).expect(400);
    expect(await Submission.countDocuments({ workspaceId: i.ws })).toBe(0);
    await post(t, `${p}/${hw}`, { text: '' }).expect(400);
    await post(t, `${p}/${hw}`, { text: 'My answer' }).expect(200);
    const file = (await upload(t, `${p}/${hw}/files`).expect(201)).body.file.id as string;
    expect((await get(t, `${p}/${hw}/files/${file}`).expect(200)).headers['content-type']).toBe('application/pdf');

    const seen = (await i.get(`/homework/${hw}`).expect(200)).body.students[0].submission;
    expect(seen).toMatchObject({ status: 'submitted', via: 'portal', text: 'My answer', late: false, files: [{ id: file }] });
    await i.get(`/homework/${hw}/files/${file}`).expect(200);

    await i.put(`/homework/${hw}/students/${s.id}`, { status: 'redo', feedback: 'Show the steps' }).expect(200);
    expect((await get(t, p).expect(200)).body.homework[0].submission).toMatchObject({ status: 'redo', feedback: 'Show the steps' });
    await post(t, `${p}/${hw}`, { text: 'With steps' }).expect(200);
    await i.put(`/homework/${hw}/students/${s.id}`, { status: 'checked', marks: 9, feedback: 'Good' }).expect(200);
    await post(t, `${p}/${hw}`, { text: 'Changed' }).expect(409);
    await upload(t, `${p}/${hw}/files`).expect(409);
    await api().delete(at(`${p}/${hw}/files/${file}`)).set(key(t)).expect(409);
    expect((await get(t, p).expect(200)).body.homework[0].submission).toMatchObject({ status: 'checked', marks: 9, text: 'With steps' });
  });

  it('takes at most five files, and no file of another student opens', async () => {
    const b = await i.batch();
    const [asha, ravi] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    const hw = await give(b.id);
    await i.post(`/homework/${hw}/publish`, {}).expect(200);
    const t = await login(asha.phone);
    const p = `/students/${asha.id}/homework/${hw}/files`;
    const ids: string[] = [];
    for (let n = 0; n < 5; n++) ids.push((await upload(t, p).expect(201)).body.file.id);
    expect((await upload(t, p).expect(409)).body.error.code).toBe('TOO_MANY_FILES');
    const other = await login(ravi.phone);
    await get(other, `/students/${ravi.id}/homework/${hw}/files/${ids[0]}`).expect(404);
    for (const f of ids) await api().delete(at(`${p}/${f}`)).set(key(t)).expect(204);
    expect(await Submission.countDocuments({ workspaceId: i.ws })).toBe(0);
  });
});

describe('what the institute shows', () => {
  it('shows published material only and counts who opened it', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const make = async (title: string) => (await i.post('/materials', { title, batchIds: [b.id], text: 'Read this' }).expect(201)).body.material.id as string;
    const [open, draft] = [await make('Notes'), await make('Draft')];
    await i.post(`/materials/${open}/publish`, {}).expect(200);
    const t = await login(s.phone);
    const p = `/students/${s.id}/materials`;
    expect((await get(t, p).expect(200)).body.materials.map((m: { title: string }) => m.title)).toEqual(['Notes']);
    await post(t, `${p}/${open}/open`).expect(204);
    await post(t, `${p}/${open}/open`).expect(204);
    await post(t, `${p}/${draft}/open`).expect(404);
    expect(await MaterialOpen.findOne({ workspaceId: i.ws }).lean()).toMatchObject({ times: 2 });
  });

  it('shows a result after it is published, and a held one only as held', async () => {
    const b = await i.batch();
    const [asha, ravi] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    const exam = (await i.post('/exams', { name: 'Half yearly', type: 'mid_term', batchIds: [b.id] }).expect(201)).body.exam.id as string;
    const paper = (await i.post(`/exams/${exam}/papers`, { batchIds: [b.id], day: await i.today(), start: '10:00', end: '12:00', maxMarks: 100, subjectId: await i.subject('Physics') }).expect(201)).body.exam.papers[0].id as string;
    await i.put(`/tests/${paper}/marks`, { results: [{ studentId: asha.id, marks: 80 }, { studentId: ravi.id, marks: 60 }] }).expect(200);
    const t = await login(asha.phone);
    const p = `/students/${asha.id}`;
    expect((await get(t, `${p}/results`).expect(200)).body).toMatchObject({ exams: [], tests: [], upcoming: [] });
    await get(t, `${p}/exams/${exam}/report-card.pdf`).expect(404);
    await get(t, `${p}/exams/${exam}/admit-card.pdf`).expect(404);
    await i.post(`/exams/${exam}/publish`, {}).expect(200);
    expect((await get(t, `${p}/results`).expect(200)).body.exams[0]).toMatchObject({ held: false, percent: 80, rank: 1, passed: true });
    expect((await get(t, `${p}/exams/${exam}/report-card.pdf`).expect(200)).headers['content-type']).toBe('application/pdf');
    await i.put(`/exams/${exam}/hold/${asha.id}`, { hold: true, reason: 'Fees not paid' }).expect(200);
    const held = (await get(t, `${p}/results`).expect(200)).body;
    expect(held.exams[0]).toMatchObject({ held: true });
    // Ids and times may contain "80" by chance.
    expect(JSON.stringify(held).replace(/[0-9a-f]{24}|\d{4}-\d\d-\d\dT[\d:.]+Z/g, '')).not.toMatch(/80|Fees not paid/);
    await get(t, `${p}/exams/${exam}/report-card.pdf`).expect(404);
  });

  it('shows bills and receipts of the own child, and pays only when it is set up', async () => {
    const b = await i.batch();
    const [asha, ravi] = [await i.student(b, 'Asha'), await i.student(b, 'Ravi')];
    await i.post(`/students/${asha.id}/charges`, { title: 'January', amount: 500_000, dueDate: addDays(await i.today(), 5) }).expect(201);
    const t = await login(asha.phone);
    const fees = (await get(t, `/students/${asha.id}/fees`).expect(200)).body;
    expect(fees).toMatchObject({ canPay: false, bills: [{ title: 'January', left: 500_000, overdue: false }], receipts: [] });
    const bill = fees.bills[0].id as string;
    await post(t, `/students/${asha.id}/fees/${bill}/pay`).expect(409);
    await api().post(`/api/workspaces/${i.ws}/fees/invoices/${bill}/payments`).set(as(i.owner)).send({ amount: 200_000, method: 'cash', key: 'form-0001' }).expect(201);
    const paid = (await get(t, `/students/${asha.id}/fees`).expect(200)).body;
    expect(paid).toMatchObject({ bills: [{ left: 300_000 }], receipts: [{ amount: 200_000 }] });
    expect((await get(t, `/students/${asha.id}/receipts/${paid.receipts[0].id}`).expect(200)).headers['content-type']).toBe('application/pdf');
    const other = await login(ravi.phone);
    await get(other, `/students/${ravi.id}/receipts/${paid.receipts[0].id}`).expect(404);
    await post(other, `/students/${ravi.id}/fees/${bill}/pay`).expect(404);
  });

  it('shows a document only after the office shares it', async () => {
    const s = await i.student(await i.batch());
    const file = (await api().post(i.edu(`/students/${s.id}/files?label=Bonafide`)).set(as(i.owner)).set('Content-Type', 'application/pdf').set('x-file-name', 'bonafide.pdf').send(PDF).expect(201)).body.file.id as string;
    const t = await login(s.phone);
    const p = `/students/${s.id}/documents`;
    expect((await get(t, p).expect(200)).body.documents).toEqual([]);
    await get(t, `${p}/${file}`).expect(404);
    await i.patch(`/students/${s.id}/files/${file}`, { shared: true }, await i.join('teacher')).expect(403);
    await i.patch(`/students/${s.id}/files/${file}`, { shared: true }).expect(200);
    expect((await get(t, p).expect(200)).body.documents).toMatchObject([{ id: file, label: 'Bonafide' }]);
    await get(t, `${p}/${file}`).expect(200);
  });

  it('shows notices and events of the own batch, and takes an answer also without an invitation', async () => {
    const [a, b] = [await i.batch(null, 'A'), await i.batch(null, 'B')];
    const s = await i.student(a);
    const day = addDays(await i.today(), 5);
    const event = async (title: string, batchIds: string[]) => (await i.post('/events', { title, type: 'ptm', from: day, to: day, rsvp: true, batchIds }).expect(201)).body.event.id as string;
    const [mine, theirs, draft] = [await event('PTM A', [a.id]), await event('PTM B', [b.id]), await event('Draft', [])];
    for (const e of [mine, theirs]) await i.post(`/events/${e}/publish`, { tell: false }).expect(200);
    for (const [title, batchIds] of [['For all', []], ['For B', [b.id]]] as const) {
      const n = (await i.post('/notices', { title, text: 'Text', batchIds }).expect(201)).body.notice.id as string;
      await i.post(`/notices/${n}/publish`, { tell: false }).expect(200);
    }
    const t = await login(s.phone);
    const news = (await get(t, `/students/${s.id}/news`).expect(200)).body;
    expect(news.events.map((e: { title: string }) => e.title)).toEqual(['PTM A']);
    expect(news.notices.map((e: { title: string }) => e.title)).toEqual(['For all']);
    for (const e of [theirs, draft]) await post(t, `/students/${s.id}/events/${e}/answer`, { answer: 'yes' }).expect(404);
    await post(t, `/students/${s.id}/events/${mine}/answer`, { answer: 'yes' }).expect(200);
    expect(await EventGuest.findOne({ workspaceId: i.ws, contactId: s.contactId }).lean()).toMatchObject({ answer: 'yes', via: 'portal', invitedAt: null });
    expect((await get(t, `/students/${s.id}/news`).expect(200)).body.events[0].answer).toBe('yes');
  });
});
