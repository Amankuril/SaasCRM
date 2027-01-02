import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { EventGuest } from '../src/modules/events/event.model.js';
import { onInboundMessage } from '../src/modules/flows/triggers.js';
import { studentAutomationTick } from '../src/modules/panelAutomations/students.service.js';
import { addDays, zonedToUtc } from '../src/modules/reminders/schedule.js';
import { FAR, done, institute, type Institute } from './eduHelpers.js';

let i: Institute;
let n = 0;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

const says = async (contactId: unknown, content: Record<string, unknown>) => {
  const c = (await Contact.findOne({ _id: contactId, workspaceId: i.ws }))!;
  return onInboundMessage(c.workspaceId as never, c, { id: `in-${++n}`, type: 'text', content }, false);
};
const ptm = async (batchIds: string[], more: object = {}) => (await i.post('/events', { title: 'PTM', type: 'ptm', from: addDays(await i.today(), 5), to: addDays(await i.today(), 5), start: '10:00', place: 'Hall', rsvp: true, batchIds, ...more }).expect(201)).body.event.id as string;
const guests = async (e: string) => (await i.get(`/events/${e}`).expect(200)).body.event.guests;

describe('invitations', () => {
  it('goes to the chosen batch only, once, and keeps the answer from a button or from words', async () => {
    const [a, b] = [await i.batch(null, 'A'), await i.batch(null, 'B')];
    const [asha, ravi] = [await i.student(a, 'Asha'), await i.student(a, 'Ravi')];
    await i.student(b, 'Meena');
    const e = await ptm([a.id]);
    expect((await i.get(`/events/${e}`).expect(200)).body.audience).toEqual({ families: 2, enquiries: 0 });
    expect(i.fake.sent).toHaveLength(0);
    for (let k = 0; k < 2; k++) expect((await i.post(`/events/${e}/publish`, { tell: true }).expect(200)).body.event.told).toMatchObject({ sent: 2, failed: 0 });
    expect(i.fake.sent).toHaveLength(2);
    expect((i.fake.sent[0]!.message as unknown as { buttons: { id: string }[] }).buttons.map((x) => x.id)).toEqual([`evt:${e}:yes`, `evt:${e}:no`]);

    expect(await says(asha.contactId, { title: 'Haan / Yes', replyId: `evt:${e}:yes` })).toBe(true);
    await says(ravi.contactId, { text: 'Nahi' });
    expect(await guests(e)).toMatchObject({ invited: 2, yes: 1, no: 1 });
    await says(ravi.contactId, { text: 'haan' });
    expect(await guests(e)).toMatchObject({ yes: 2, no: 0 });
    // Nothing is open any more: the word means something else now.
    const sent = i.fake.sent.length;
    await says(asha.contactId, { text: 'yes' });
    expect(i.fake.sent).toHaveLength(sent);
  });

  it('reminds the day before, but not those who said no, and tells the invited when it is cancelled', async () => {
    await i.automate({ event: { enabled: true } });
    const a = await i.batch();
    const [asha, ravi] = [await i.student(a, 'Asha'), await i.student(a, 'Ravi')];
    const e = await ptm([]);
    await i.post(`/events/${e}/publish`, { tell: true }).expect(200);
    await EventGuest.updateOne({ workspaceId: i.ws, contactId: ravi.contactId }, { $set: { answer: 'no' } });
    i.fake.sent.length = 0;
    const day = await i.today();
    for (const d of [3, 4, 4, 5]) await studentAutomationTick(zonedToUtc(addDays(day, d), '10:00', 'Asia/Kolkata'));
    expect(i.fake.sent.map((s) => s.message.to)).toEqual([asha.phone]);
    await i.del(`/events/${e}`).expect(409);
    await i.post(`/events/${e}/cancel`, { tell: true }).expect(200);
    expect(i.texts().filter((t) => t.includes('will not take place'))).toHaveLength(2);
    expect(await says(asha.contactId, { title: 'Yes', replyId: `evt:${e}:yes` })).toBe(true);
    expect((await guests(e)).yes).toBe(0);
  });

  it('reaches open enquiries when asked to, and respects a STOP of offers', async () => {
    const add = async (name: string, phone: string) => {
      await i.post('/enquiries', { name, phone, source: 'walk_in' }).expect(201);
      await Contact.updateOne({ workspaceId: i.ws, phoneE164: `+91${phone}` }, { $set: { lastInboundAt: FAR } });
    };
    await add('Lead one', '9822200001');
    await add('Lead two', '9822200002');
    await Contact.updateOne({ workspaceId: i.ws, phoneE164: '+919822200002' }, { $set: { 'consent.status': 'opted_out' } });
    const e = await ptm([], { title: 'Open house', type: 'admission', families: false, enquiries: true });
    const told = (await i.post(`/events/${e}/publish`, { tell: true }).expect(200)).body.event.told;
    expect(told).toMatchObject({ sent: 1, failed: 1, reason: expect.stringContaining('not to get messages') });
  });

  it('keeps guests who register at the desk, and who came', async () => {
    const e = await ptm([], { from: await i.today(), to: await i.today() });
    await i.post(`/events/${e}/publish`).expect(200);
    const desk = await i.join('front_desk');
    const g = (await i.post(`/events/${e}/guests`, { name: 'Guest', phone: '9833300001' }, desk).expect(201)).body.contactId as string;
    await i.patch(`/events/${e}/guests/${g}`, { came: true }, desk).expect(200);
    expect(await guests(e)).toEqual({ invited: 0, yes: 1, no: 0, came: 1 });
    await i.post('/events', { title: 'X', type: 'event', from: await i.today(), to: await i.today() }, desk).expect(403);
  });
});

describe('calendar and notices', () => {
  it('hides drafts from those who do not plan', async () => {
    const teacher = await i.join('teacher');
    const e = await ptm([]);
    const seen = async (who = teacher) => (await i.get('/events', who).expect(200)).body.events.length;
    expect([await seen(), await seen(i.owner)]).toEqual([0, 1]);
    await i.get(`/events/${e}`, teacher).expect(404);
    await i.post(`/events/${e}/publish`).expect(200);
    expect(await seen()).toBe(1);
  });

  it('sends a notice to each family once, and it cannot be changed afterwards', async () => {
    const a = await i.batch();
    await i.student(a, 'Asha', '9811100009');
    await i.student(a, 'Ravi', '9811100009');
    const r = await i.post('/notices', { title: 'Closed', text: 'We are closed on Monday.' }).expect(201);
    expect(r.body.families).toBe(1);
    const id = r.body.notice.id as string;
    for (let k = 0; k < 2; k++) expect((await i.post(`/notices/${id}/publish`, { tell: true }).expect(200)).body.notice.told.sent).toBe(1);
    expect(i.texts()).toEqual([expect.stringMatching(/^Notice: Closed\n\nDetails: We are closed on Monday\.\n[^]*Zenith team$/)]);
    await i.patch(`/notices/${id}`, { title: 'X', text: 'Y' }).expect(409);
  });
});
