import { Contact, type ContactDoc } from '../src/modules/contacts/contact.model.js';
import { Student } from '../src/modules/education/education.model.js';
import { PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { setWhatsAppProvider } from '../src/modules/whatsapp/provider/index.js';
import { FakeProvider } from './fakeProvider.js';
import { addMember, api, signup, type TestUser } from './helpers.js';

/** Last message from the family so far ahead that the 24-hour window is always open. */
export const FAR = new Date('2100-01-01T00:00:00Z');
export const as = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });
export const PDF = Buffer.from('%PDF-1.4\n%test file\n');
let n = 0;

/** An institute with a connected number, and short ways to fill it. */
export async function institute() {
  const fake = new FakeProvider();
  setWhatsAppProvider(fake);
  const owner = await signup();
  const ws = (await api().post('/api/workspaces').set(as(owner)).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
  await api().put(`/api/workspaces/${ws}/whatsapp/connection`).set(as(owner)).send({ wabaId: '9998887776665', phoneNumberId: '1112223334446', accessToken: 'EAAG-test-access-token-0123456789' }).expect(200);
  const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (p: string, body: object = {}, who = owner) => (method === 'get' ? api().get(edu(p)).set(as(who)) : api()[method](edu(p)).set(as(who)).send(body));
  const post = call('post');
  const slots = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '11:00' }));
  return {
    fake,
    owner,
    ws,
    edu,
    get: (p: string, who = owner) => api().get(edu(p)).set(as(who)),
    post,
    put: call('put'),
    patch: call('patch'),
    del: call('delete'),
    join: async (role: string) => {
      const u = await signup();
      await addMember(owner, ws, u, role);
      return u;
    },
    texts: () => fake.sent.map((s) => (s.message as { text?: string }).text ?? '').filter(Boolean),
    today: async () => (await api().get(edu('/today')).set(as(owner)).expect(200)).body.day as string,
    async batch(teacherId: string | null = null, name = 'Batch A', more: object = {}) {
      const course = (await post('/courses', { name: `NEET ${++n}`, fee: 0 }).expect(201)).body.course.id as string;
      const id = (await post('/batches', { courseId: course, name, teacherId, room: '', seats: 30, slots, startDate: '2026-01-01', endDate: null, allowClash: true, ...more }).expect(201)).body.batch.id as string;
      return { course, id };
    },
    async student(b: { course: string; id: string }, name = 'Asha', phone = `98111${String(20_000 + ++n)}`) {
      const id = (await post('/students', { name, phone, courseId: b.course, batchId: b.id, key: `form-${5000 + ++n}`, welcome: false, startedOn: '2026-01-01' }).expect(201)).body.studentId as string;
      const s = (await Student.findOne({ _id: id, workspaceId: ws }))!;
      await Contact.updateOne({ _id: s.contactId, workspaceId: ws }, { $set: { lastInboundAt: FAR } });
      return { id, contactId: s.contactId, phone: ((await Contact.findOne({ _id: s.contactId, workspaceId: ws }))! as ContactDoc).phoneE164 };
    },
    subject: async (name: string) => (await post('/subjects', { name }).expect(201)).body.id as string,
    automate: (students: object) => PanelAutomation.updateOne({ workspaceId: ws }, { $set: { students } }, { upsert: true }),
  };
}
export type Institute = Awaited<ReturnType<typeof institute>>;
export const done = () => setWhatsAppProvider(undefined);
