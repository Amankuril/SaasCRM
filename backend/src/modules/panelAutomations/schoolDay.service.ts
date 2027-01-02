import type { Types } from 'mongoose';
import { Homework } from '../academics/academics.model.js';
import { pendingOf } from '../academics/academics.service.js';
import { Contact } from '../contacts/contact.model.js';
import { byId } from '../education/access.js';
import { Student, Test } from '../education/education.model.js';
import { studentsIn, whereToLook } from '../education/notify.service.js';
import { dueReminders } from '../events/event.service.js';
import { Exam } from '../exams/exam.model.js';
import { subjectNames } from '../exams/exam.service.js';
import { dayLabel } from '../fees/fees.service.js';
import { sendPanelMessage, type PanelMessageKey } from '../panel/panel.messages.js';
import { addDays, daysBetween } from '../reminders/schedule.js';
import { Book, Loan } from '../services/services.model.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { claim, end, messageKey } from './log.js';
import type { LogKind } from './panelAutomation.model.js';

/** One line in the log and one message for each, however often the round runs. */
async function remind(ws: WorkspaceDoc, kind: LogKind, message: PanelMessageKey, list: { key: string; contactId: Types.ObjectId; about: string; values: Record<string, string> }[]): Promise<void> {
  for (let i = 0; i < list.length; i += 10) {
    const part = list.slice(i, i + 10);
    const contacts = byId(await Contact.find({ workspaceId: ws._id, _id: { $in: part.map((p) => p.contactId) } }));
    await Promise.all(
      part.map(async (p) => {
        const l = await claim(ws._id, kind, p.key, p.contactId);
        if (!l) return;
        const r = await sendPanelMessage(ws, contacts.get(String(p.contactId)) ?? null, message, { ...p.values, business: ws.name }, messageKey(l));
        await end(l, r.sent ? 'done' : 'skipped', r.sent ? p.about : `${p.about}: ${r.reason}`, r.sent);
      }),
    );
  }
}
const active = (ws: WorkspaceDoc, ids: Types.ObjectId[]) => Student.find({ workspaceId: ws._id, _id: { $in: ids }, status: 'active', archivedAt: null }).select('name contactId').lean();

/** The day before the last date: only those who have not handed it in. Drafts are never mentioned. */
export async function homeworkReminders(ws: WorkspaceDoc, today: string): Promise<void> {
  for (const hw of await Homework.find({ workspaceId: ws._id, publishedAt: { $ne: null }, dueOn: addDays(today, 1) })) {
    const students = await active(ws, await pendingOf(ws._id, hw));
    await remind(ws, 'homework', 'homework_due', students.map((s) => ({ key: `homework:${hw.id as string}:${String(s._id)}`, contactId: s.contactId, about: `${s.name}: ${hw.title}`, values: { student: s.name, title: hw.title, date: dayLabel(hw.dueOn), link: whereToLook(ws) } })));
  }
}

/** The day before a paper. Two papers on one day are one message; exams still being planned are left out. */
export async function examReminders(ws: WorkspaceDoc, today: string): Promise<void> {
  const workspaceId = ws._id;
  const day = addDays(today, 1);
  const papers = await Test.find({ workspaceId, examId: { $ne: null }, day }).sort({ start: 1 }).lean();
  const live = new Set((await Exam.distinct('_id', { workspaceId, _id: { $in: papers.map((p) => p.examId) }, status: { $ne: 'draft' } })).map(String));
  const mine = papers.filter((p) => live.has(String(p.examId)));
  const names = await subjectNames(workspaceId, mine.map((p) => p.subjectId));
  const of = new Map<string, typeof mine>();
  for (const p of mine) for (const s of await studentsIn(workspaceId, [p.batchId])) of.set(String(s), [...(of.get(String(s)) ?? []), p]);
  const students = await Student.find({ workspaceId, _id: { $in: [...of.keys()] }, status: 'active', archivedAt: null }).select('name contactId').lean();
  await remind(ws, 'exam', 'exam_reminder', students.map((s) => {
    const list = of.get(String(s._id))!;
    const paper = list.map((p) => `${names.get(String(p.subjectId)) ?? p.name}${list.length > 1 && p.start ? ` (${p.start})` : ''}`).join(' and ');
    return { key: `exam:${String(s._id)}:${day}`, contactId: s.contactId, about: `${s.name}: ${paper}`, values: { student: s.name, paper, date: dayLabel(day), time: list[0]!.start ?? '-' } };
  }));
}

/** Books: once when the last day is near, then once a week while late, four times at most. */
export async function libraryReminders(ws: WorkspaceDoc, today: string): Promise<void> {
  if (!instituteOf(ws).services.library) return;
  const workspaceId = ws._id;
  const loans = await Loan.find({ workspaceId, returnedOn: null, dueOn: { $lte: addDays(today, 1), $gt: addDays(today, -29) }, remindedOn: { $ne: today } }).lean();
  const [books, students] = await Promise.all([Book.find({ workspaceId, _id: { $in: loans.map((l) => l.bookId) } }).select('title').lean().then(byId), active(ws, loans.map((l) => l.studentId)).then(byId)]);
  await remind(ws, 'library', 'library_due', loans.flatMap((l) => {
    const s = students.get(String(l.studentId));
    if (!s) return [];
    const title = books.get(String(l.bookId))?.title ?? 'a book';
    const turn = l.dueOn < today ? String(Math.floor((daysBetween(l.dueOn, today) - 1) / 7)) : 'soon';
    return [{ key: `library:${String(l._id)}:${l.dueOn}:${turn}`, contactId: s.contactId, about: `${s.name}: ${title}`.slice(0, 200), values: { student: s.name, title, date: dayLabel(l.dueOn) } }];
  }));
}

export async function eventReminders(ws: WorkspaceDoc, today: string): Promise<void> {
  for (const { event, contactIds, values } of await dueReminders(ws, today)) await remind(ws, 'event', 'event_reminder', contactIds.map((c) => ({ key: `event:${event.id as string}:${String(c)}`, contactId: c, about: event.title, values })));
}
