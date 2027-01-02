import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { publish } from '../../realtime/bus.js';
import { batchesOf, classesBetween, type ClassView } from '../academics/timetable.service.js';
import { Contact } from '../contacts/contact.model.js';
import { byId } from '../education/access.js';
import { Attendance, Student, type BatchDoc, type MARKS } from '../education/education.model.js';
import { dayIn, dayLabel } from '../fees/fees.service.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { PanelAutomation } from '../panelAutomations/panelAutomation.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Punch } from './checkin.model.js';

type Mark = (typeof MARKS)[number];
export type Sent = SendResult & { studentId: string; name: string };
const MARK_WORDS: Record<Mark, string> = { present: 'present', late: 'present (late)', half_day: 'present for half a day', leave: 'on leave', absent: 'absent' };
/** A few at a time: a class of 100 should not take a minute, nor flood the queue. */
export async function each<T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(fn));
}

/** Minutes after the start of a class from which somebody is late. */
export const LATE_AFTER = 10;
/** Somebody who came this many minutes before a class came for it. */
const EARLY = 180;
/** The same card twice within this time is one visit. */
const AGAIN = 2 * 60_000;

const clock = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** What the scans of a day (HH:MM, in order) say about one batch. Null: did not come for its classes. */
export function hintOf(classes: Pick<ClassView, 'start' | 'end'>[], times: string[]): 'present' | 'late' | null {
  if (!times.length) return null;
  if (!classes.length) return 'present';
  let late = false;
  for (const c of classes) {
    const came = times.map(minutes).find((t) => t >= minutes(c.start) - EARLY && t <= minutes(c.end));
    if (came === undefined) continue;
    if (came <= minutes(c.start) + LATE_AFTER) return 'present';
    late = true;
  }
  return late ? 'late' : null;
}
const held = (c: ClassView) => c.state !== 'cancelled' && c.state !== 'holiday';

/** For the register of a batch: when each student came on a day, and what that means. */
export async function scansFor(ws: WorkspaceDoc, batch: BatchDoc, day: string, studentIds: Types.ObjectId[]): Promise<Map<string, { at: string; status: 'present' | 'late' | null }>> {
  const punches = await Punch.find({ workspaceId: ws._id, day, studentId: { $in: studentIds } }).sort({ at: 1 }).lean();
  if (!punches.length) return new Map();
  const classes = (await classesBetween(ws._id, [batch], day, day)).filter(held);
  const times = new Map<string, string[]>();
  for (const p of punches) times.set(String(p.studentId), [...(times.get(String(p.studentId)) ?? []), clock(p.at, ws.timezone)]);
  return new Map([...times].map(([student, list]) => [student, { at: list[0]!, status: hintOf(classes, list) }]));
}

interface Person {
  _id: Types.ObjectId;
  name: string;
  contactId: Types.ObjectId;
}
/** Parents who were told "absent" by mistake hear what is right. Once. */
export async function tellCorrected(ws: WorkspaceDoc, batchId: Types.ObjectId, day: string, attendanceId: Types.ObjectId, people: (Person & { status: Mark })[]): Promise<Sent[]> {
  const workspaceId = ws._id;
  const out: Sent[] = [];
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: people.map((p) => p.contactId) } }));
  await each(people, async (p) => {
    const claimed = await Attendance.updateOne({ _id: attendanceId, workspaceId, corrected: { $ne: p._id } }, { $push: { corrected: p._id } });
    if (!claimed.modifiedCount) return;
    const r = await sendPanelMessage(ws, contacts.get(String(p.contactId)) ?? null, 'attendance_corrected', { student: p.name, date: dayLabel(day), status: MARK_WORDS[p.status], business: ws.name }, `edu-corrected:${String(batchId)}:${day}:${String(p._id)}`);
    if (!r.sent) await Attendance.updateOne({ _id: attendanceId, workspaceId }, { $pull: { corrected: p._id } });
    out.push({ ...r, studentId: String(p._id), name: p.name });
  });
  return out;
}
/** "Is in class", for institutes that switched this message on. Once for a day and batch. */
export async function tellPresent(ws: WorkspaceDoc, batch: BatchDoc, day: string, people: Person[]): Promise<void> {
  const workspaceId = ws._id;
  if (!people.length || !(await PanelAutomation.exists({ workspaceId, 'students.present.enabled': true }))) return;
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: people.map((p) => p.contactId) } }));
  await each(people, async (p) => {
    await sendPanelMessage(ws, contacts.get(String(p.contactId)) ?? null, 'attendance_present', { student: p.name, batch: batch.name, date: dayLabel(day), business: ws.name }, `edu-present:${String(batch._id)}:${day}:${String(p._id)}`);
  });
}

export interface CheckIn {
  /** The same visit as a moment ago: nothing was done. */
  again: boolean;
  batches: { id: string; name: string; status: 'present' | 'late' | null }[];
}
/**
 * Notes that a student came. The teacher still saves the register, which starts from these scans. If today's register
 * was saved already with this student as absent, it is put right.
 */
export async function checkIn(ws: WorkspaceDoc, student: Person, at: Date, via: 'card' | 'number' | 'machine', by: string): Promise<CheckIn> {
  const workspaceId = ws._id;
  const day = dayIn(ws.timezone, at);
  const near = await Punch.exists({ workspaceId, studentId: student._id, at: { $gt: new Date(at.getTime() - AGAIN), $lt: new Date(at.getTime() + AGAIN) } });
  const made = near
    ? null
    : await Punch.create({ workspaceId, studentId: student._id, at, day, via, by }).catch((err: { code?: number }) => {
        if (err.code === 11000) return null;
        throw err;
      });
  const batches = await batchesOf(workspaceId, student._id);
  const times = (await Punch.find({ workspaceId, studentId: student._id, day }).sort({ at: 1 }).lean()).map((p) => clock(p.at, ws.timezone));
  const classes = (await classesBetween(workspaceId, batches, day, day)).filter(held);
  const out: CheckIn = { again: !made, batches: batches.map((b) => ({ id: b.id as string, name: b.name, status: hintOf(classes.filter((c) => c.batchId === b.id), times) })) };
  // What a machine sends from earlier days only fills the register when somebody opens it.
  if (!made || day !== dayIn(ws.timezone)) return out;
  for (const b of batches) {
    const status = out.batches.find((x) => x.id === b.id)!.status;
    if (!status) continue;
    const saved = await Attendance.findOneAndUpdate({ workspaceId, batchId: b._id, day, marks: { $elemMatch: { studentId: student._id, status: 'absent' } } }, { $set: { 'marks.$.status': status }, $push: { changes: { $each: [{ at: new Date(), studentId: student._id, from: 'absent', to: status, by }], $slice: -500 } } });
    const person = { _id: student._id, name: student.name, contactId: student.contactId };
    if (saved?.alerted.some((a) => a.equals(student._id))) await tellCorrected(ws, b._id, day, saved._id, [{ ...person, status }]);
    else if (saved || !(await Attendance.exists({ workspaceId, batchId: b._id, day }))) await tellPresent(ws, b, day, [person]);
  }
  publish(ws.id as string, { type: 'panel.changed' });
  return out;
}

/** What the code on an ID card says: nothing about the student, only a key that can be changed when a card is lost. */
const cardCode = (key: string) => `ZCID:${key}`;
export async function cardOf(workspaceId: Types.ObjectId, studentId: Types.ObjectId, renew = false): Promise<string> {
  const read = async () => (await Student.findOne({ workspaceId, _id: studentId }).select('cardKey').lean())?.cardKey;
  const now = renew ? null : await read();
  if (now) return cardCode(now);
  // Two at once: the first one wins, both print the same.
  const s = await Student.findOneAndUpdate({ workspaceId, _id: studentId, ...(renew ? {} : { cardKey: null }) }, { $set: { cardKey: randomBytes(12).toString('base64url') } }, { new: true }).select('cardKey').lean();
  return cardCode((s?.cardKey ?? (await read()))!);
}
