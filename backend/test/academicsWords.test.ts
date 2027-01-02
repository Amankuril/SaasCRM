import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeXlsx, type Cell } from '../src/lib/sheet.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Batch } from '../src/modules/education/education.model.js';
import { handleParentWord } from '../src/modules/panelAutomations/parentWords.service.js';
import { PanelAutomation } from '../src/modules/panelAutomations/panelAutomation.model.js';
import { addDays } from '../src/modules/reminders/schedule.js';
import { Workspace } from '../src/modules/workspaces/workspace.model.js';
import { as, done, institute, type Institute } from './eduHelpers.js';
import { api } from './helpers.js';

let i: Institute;
let n = 0;
beforeEach(async () => {
  i = await institute();
});
afterEach(done);

describe('words about school work', () => {
  const say = async (contactId: unknown, text: string) => {
    await PanelAutomation.updateOne({ workspaceId: i.ws }, { $set: { words: { enabled: true, off: [] } } }, { upsert: true });
    await handleParentWord((await Workspace.findById(i.ws))!, (await Contact.findOne({ _id: contactId, workspaceId: i.ws }))!, { id: `w${++n}`, text }, 'rest');
    return i.texts().at(-1)!;
  };
  it('tells open homework and published material only', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const due = addDays(await i.today(), 2);
    const make = async (title: string) => (await i.post('/homework', { title, batchIds: [b.id], dueOn: due }).expect(201)).body.homework.id as string;
    const [one] = [await make('Vectors'), await make('Secret draft')];
    expect(await say(s.contactId, 'homework')).toMatch(/no homework to hand in/);
    await i.post(`/homework/${one}/publish`, {}).expect(200);
    const list = await say(s.contactId, 'होमवर्क');
    expect(list).toMatch(/Vectors: अंतिम तिथि/);
    expect(list).not.toMatch(/Secret|\/portal\//);
    await i.patch('/institute', { portal: true }).expect(200);
    expect(await say(s.contactId, 'homework')).toMatch(new RegExp(`/portal/${i.ws}`));
    await i.put(`/homework/${one}/students/${s.id}`, { status: 'checked' }).expect(200);
    expect(await say(s.contactId, 'homework')).toMatch(/no homework to hand in/);
    const m = (await i.post('/materials', { title: 'Optics notes', batchIds: [b.id], text: 'x' }).expect(201)).body.material.id as string;
    expect(await say(s.contactId, 'notes')).toMatch(/no study material/);
    await i.post(`/materials/${m}/publish`, {}).expect(200);
    expect(await say(s.contactId, 'notes')).toMatch(/Optics notes/);
  });
  it('tells the timetable with cancelled classes and holidays', async () => {
    const b = await i.batch();
    const s = await i.student(b);
    const day = addDays(await i.today(), 1);
    await i.post('/timetable/changes', { batchId: b.id, day, kind: 'cancelled', slotStart: '10:00' }).expect(201);
    expect(await say(s.contactId, 'timetable')).toMatch(/Today:\n• 10:00–11:00 Batch A\nTomorrow:\n• 10:00–11:00 Batch A \(cancelled\)/);
    const e = (await i.post('/events', { title: 'Holi', type: 'holiday', from: day, to: day }).expect(201)).body.event.id as string;
    await i.post(`/events/${e}/publish`, { tell: false }).expect(200);
    expect(await say(s.contactId, 'timetable')).toMatch(/Tomorrow:\n• Holiday: Holi/);
  });
});

describe('uploading a timetable', () => {
  const upload = async (rows: Cell[][]) => {
    const file = writeXlsx([{ name: 'List', rows: [['Batch', 'Day', 'From', 'To', 'Subject', 'Teacher', 'Room'], ...rows] }]);
    const job = (await api().post(i.edu('/imports?kind=timetable')).set(as(i.owner)).set('Content-Type', 'application/octet-stream').set('x-file-name', 'list.xlsx').send(file).expect(201)).body.import;
    const checked = (await i.post(`/imports/${job.id}/check`, { mapping: job.mapping }).expect(200)).body.import;
    const list = (await i.get(`/imports/${job.id}/rows?show=all`).expect(200)).body.rows as { state: string; problems: Record<string, string>; duplicateOf: string | null }[];
    return { id: job.id as string, counts: checked.counts, rows: list };
  };
  it('checks every class, adds them, and takes them back', async () => {
    const [a, b] = [await i.batch(null, 'Morning', { slots: [] }), await i.batch(null, 'Evening', { slots: [] })];
    await i.subject('Physics');
    const x = await upload([
      ['Morning', 'Monday', '9:00', '10 AM', 'Physics', '', 'R1'],
      ['Evening', 'Mon', '09:30', '10:30', '', '', 'r1'],
      ['Morning', 'Monday', '09:00', '10:00', '', '', ''],
      ['Morning', 'Funday', '09:00', '08:00', 'Alchemy', 'Nobody', ''],
      ['Evening', 'tue', '2.30 pm', '15:30', '', '', ''],
      ['Morning', 'Wed', '9', '10:00', '', '', ''],
    ]);
    expect(x.rows.map((r) => Object.keys(r.problems).sort())).toEqual([[], ['room'], [], ['day', 'end', 'subject', 'teacher'], [], ['start']]);
    expect(x.rows[2]!.duplicateOf).toMatch(/row/);
    await i.post(`/imports/${x.id}/start`, {}).expect(202);
    const slots = async (id: string) => (await Batch.findOne({ _id: id, workspaceId: i.ws }).lean())!.slots.map((s) => `${s.day} ${s.start}-${s.end} ${s.room}`);
    expect(await slots(a.id)).toEqual(['1 09:00-10:00 R1']);
    expect(await slots(b.id)).toEqual(['2 14:30-15:30 ']);
    await i.post(`/imports/${x.id}/undo`, {}).expect(202);
    expect([await slots(a.id), await slots(b.id)]).toEqual([[], []]);
  });
  it('is for those who plan batches', async () => {
    const kinds = async (role: string) => (await i.get('/imports', await i.join(role)).expect(200)).body.kinds.map((k: { kind: string }) => k.kind) as string[];
    expect(await kinds('principal')).toContain('timetable');
    expect(await kinds('teacher')).not.toContain('timetable');
  });
});
