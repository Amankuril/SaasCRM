import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import { byId } from '../education/access.js';
import { Batch, Enrolment, Student, Test, type TestDoc } from '../education/education.model.js';
import { portalUrl, studentsIn, tellFamilies, type Told } from '../education/notify.service.js';
import { dayIn } from '../fees/fees.service.js';
import { sendPanelMessage, type PanelMessageKey, type SendResult } from '../panel/panel.messages.js';
import { PrivateFile } from '../panel/panel.model.js';
import { deletePrivateFile } from '../panel/privateFile.service.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Attempt, Quiz, type AttemptDoc, type QuizDoc } from './quiz.model.js';

export interface AnswerFile {
  id: string;
  name: string;
  type: string;
}
export type Answer = { c?: number[]; n?: number | null; t?: string; f?: AnswerFile[] };
export type Answers = Record<string, Answer>;
/** What a teacher gave for a written answer. */
export type Given = { m: number; note?: string };
export type Givens = Record<string, Given>;
/** Is it written in the portal, with a clock? */
export const inPortal = (quiz: Pick<QuizDoc, 'mode' | 'onPhone'>) => quiz.mode === 'online' || !!quiz.onPhone;
export type Item = QuizDoc['items'][number];
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** A last save may arrive this much after the end. */
const GRACE = 20_000;

/** A question with several right options needs all of them and no other. open: a written answer without marks yet; part: with some of them. */
export function judge(item: Item, a: Answer | undefined, g?: Given): 'right' | 'wrong' | 'blank' | 'open' | 'part' {
  if (item.kind === 'written') {
    if (!a?.t?.trim() && !a?.f?.length) return 'blank';
    return !g ? 'open' : g.m >= item.marks ? 'right' : g.m <= 0 ? 'wrong' : 'part';
  }
  if (item.kind === 'number') {
    if (typeof a?.n !== 'number') return 'blank';
    return typeof item.number === 'number' && Math.abs(a.n - item.number) <= item.tolerance + 1e-9 ? 'right' : 'wrong';
  }
  const chosen = a?.c ?? [];
  if (!chosen.length) return 'blank';
  return chosen.length === item.answer.length && chosen.every((c) => item.answer.includes(c)) ? 'right' : 'wrong';
}
export const marksFor = (item: Item, a: Answer | undefined, g?: Given): number => {
  if (item.bonus) return item.marks;
  const j = judge(item, a, g);
  if (item.kind === 'written') return j === 'blank' || !g ? 0 : g.m;
  return j === 'right' ? item.marks : j === 'wrong' ? -item.negative : 0;
};
const COUNT = { right: 'correct', wrong: 'wrong', blank: 'blank', open: null, part: null } as const;
export function scoreOf(items: Item[], answers: Answers, given: Givens = {}) {
  const out = { score: 0, correct: 0, wrong: 0, blank: 0, toMark: 0 };
  for (const i of items) {
    const [a, g] = [answers[String(i._id)], given[String(i._id)]];
    const j = judge(i, a, g);
    const count = COUNT[j];
    out.score += marksFor(i, a, g);
    if (count) out[count]++;
    if (j === 'open' && !i.bonus) out.toMark++;
  }
  return { ...out, score: round2(out.score) };
}
const scoreOfAttempt = (quiz: QuizDoc, a: AttemptDoc) => scoreOf(quiz.items, a.answers as Answers, (a.given ?? {}) as Givens);
export const maxOf = (items: Item[]) => round2(items.reduce((n, i) => n + i.marks, 0));
export const running = (a: Pick<AttemptDoc, 'submittedAt' | 'endsAt'>, now = Date.now()) => !a.submittedAt && a.endsAt.getTime() + GRACE > now;

/** Hands in what ran out of time, with what was saved. Nobody has to press a button for that. */
export async function closeLate(quiz: QuizDoc, studentId?: Types.ObjectId): Promise<void> {
  const { workspaceId } = quiz;
  const late = await Attempt.find({ workspaceId, quizId: quiz._id, submittedAt: null, endsAt: { $lte: new Date(Date.now() - GRACE) }, ...(studentId ? { studentId } : {}) });
  for (const a of late) await Attempt.updateOne({ _id: a._id, workspaceId, submittedAt: null }, { $set: { submittedAt: a.endsAt, ...scoreOfAttempt(quiz, a) } });
}
/** After a right answer was corrected, or written answers got marks: the marks again, of everybody or of one student. */
export async function rescore(quiz: QuizDoc, studentId?: Types.ObjectId): Promise<void> {
  const { workspaceId } = quiz;
  for (const a of await Attempt.find({ workspaceId, quizId: quiz._id, submittedAt: { $ne: null }, ...(studentId ? { studentId } : {}) })) await Attempt.updateOne({ _id: a._id, workspaceId }, { $set: scoreOfAttempt(quiz, a) });
}

/** Everybody who should take the test, with the batch that counts (the first one of the test they are in). */
export async function peopleOf(quiz: Pick<QuizDoc, 'workspaceId' | 'batchIds'>): Promise<Map<string, Types.ObjectId>> {
  const { workspaceId } = quiz;
  const enrolled = await Enrolment.find({ workspaceId, batchId: { $in: quiz.batchIds }, status: 'active' }).select('studentId batchId').lean();
  const batchOf = new Map<string, Types.ObjectId>();
  for (const b of quiz.batchIds) for (const e of enrolled) if (e.batchId?.equals(b) && !batchOf.has(String(e.studentId))) batchOf.set(String(e.studentId), b);
  return batchOf;
}

export interface QuizRow {
  studentId: string;
  name: string;
  number: number;
  batchId: string;
  batch: string;
  /** missing: has not taken it (yet). */
  state: 'done' | 'running' | 'missing';
  via: 'portal' | 'omr' | null;
  score: number | null;
  correct: number;
  wrong: number;
  blank: number;
  left: number;
  /** Written answers that wait for marks. Until then there is no rank. */
  toMark: number;
  startedAt: Date | null;
  submittedAt: Date | null;
  /** In the whole test and in the own batch. The same marks share a place. */
  rank: number | null;
  batchRank: number | null;
}
function place(rows: QuizRow[], key: 'rank' | 'batchRank') {
  const sorted = rows.filter((r) => r.score !== null && !r.toMark).sort((a, b) => b.score! - a.score!);
  sorted.forEach((r, i) => (r[key] = i && sorted[i - 1]!.score === r.score ? sorted[i - 1]![key] : i + 1));
}
export async function rowsOf(quiz: QuizDoc): Promise<QuizRow[]> {
  const { workspaceId } = quiz;
  await closeLate(quiz);
  const [people, attempts, batches] = await Promise.all([peopleOf(quiz), Attempt.find({ workspaceId, quizId: quiz._id }).select('-answers -given').lean(), Batch.find({ workspaceId, _id: { $in: quiz.batchIds } }).select('name').lean()]);
  const tried = new Map(attempts.map((a) => [String(a.studentId), a]));
  const students = await Student.find({ workspaceId, _id: { $in: [...people.keys(), ...tried.keys()] } }).select('name number').lean();
  const names = byId(batches);
  const rows = students.map((s): QuizRow => {
    const id = String(s._id);
    const a = tried.get(id);
    const batchId = String(a?.batchId ?? people.get(id));
    return { studentId: id, name: s.name, number: s.number, batchId, batch: names.get(batchId)?.name ?? '', state: a ? (a.submittedAt ? 'done' : 'running') : 'missing', via: a?.via ?? null, score: a?.submittedAt ? (a.score ?? null) : null, correct: a?.correct ?? 0, wrong: a?.wrong ?? 0, blank: a?.blank ?? 0, left: a?.left ?? 0, toMark: a?.submittedAt ? (a.toMark ?? 0) : 0, startedAt: a?.startedAt ?? null, submittedAt: a?.submittedAt ?? null, rank: null, batchRank: null };
  });
  place(rows, 'rank');
  for (const b of new Set(rows.map((r) => r.batchId))) place(rows.filter((r) => r.batchId === b), 'batchRank');
  return rows.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.name.localeCompare(b.name));
}

/** The published marks as ordinary class tests, one for each batch, so they stand in the profile, the portal and the reports. */
export async function syncTests(ws: WorkspaceDoc, quiz: QuizDoc): Promise<TestDoc[]> {
  const workspaceId = ws._id;
  const rows = await rowsOf(quiz);
  const out: TestDoc[] = [];
  for (const batchId of quiz.batchIds) {
    const where = { workspaceId, quizId: quiz._id, batchId };
    const mine = rows.filter((r) => r.batchId === String(batchId) && r.state !== 'running');
    if (!mine.some((r) => r.state === 'done')) {
      await Test.deleteOne(where);
      continue;
    }
    const old = await Test.findOne(where).lean();
    const was = new Map((old?.results ?? []).map((r) => [String(r.studentId), r.marks ?? null]));
    const now = new Map(mine.map((r) => [r.studentId, r.score]));
    const sent = (old?.sent ?? []).filter((s) => now.get(String(s)) === was.get(String(s)));
    const set = { name: quiz.name, day: dayIn(ws.timezone, quiz.opensAt), maxMarks: Math.max(1, maxOf(quiz.items)), subjectId: quiz.subjectId, by: quiz.by, locked: true, results: mine.map((r) => ({ studentId: r.studentId, marks: r.score })), sent };
    out.push((await Test.findOneAndUpdate(where, { $set: set }, { upsert: true, new: true }))!);
  }
  return out;
}

/** The student's own WhatsApp number, where it is known and not the one messages go to anyway. */
async function ownContact(workspaceId: Types.ObjectId, phone: string | null | undefined, family: ContactDoc | null | undefined): Promise<ContactDoc | null> {
  if (!phone || phone === family?.phoneE164) return null;
  return findOrCreateContact(workspaceId, phone, 'manual_send').catch(() => null);
}
const count = (told: Told, r: SendResult) => {
  if (r.sent) return void told.sent++;
  told.failed++;
  told.reason ??= r.reason;
};

/** The marks of one test to the parents and to students with an own number, each once. */
export async function tellMarks(ws: WorkspaceDoc, quiz: QuizDoc): Promise<Told> {
  const workspaceId = ws._id;
  const told: Told = { sent: 0, failed: 0, reason: null };
  const all = await rowsOf(quiz);
  const rows = new Map(all.map((r) => [r.studentId, r]));
  const ranked = all.filter((r) => r.rank).length;
  for (const test of await syncTests(ws, quiz)) {
    const due = test.results.filter((r) => typeof r.marks === 'number' && !test.sent.some((s) => s.equals(r.studentId)));
    const students = byId(await Student.find({ workspaceId, _id: { $in: due.map((r) => r.studentId) }, archivedAt: null }).select('name contactId phone').lean());
    const contacts = byId(await Contact.find({ workspaceId, _id: { $in: [...students.values()].map((s) => s.contactId) } }));
    const tell = async (r: (typeof due)[number]) => {
      const s = students.get(String(r.studentId));
      const row = rows.get(String(r.studentId));
      if (!s || !row) return;
      // Claimed before sending, so two clicks send one message.
      const claimed = await Test.updateOne({ _id: test._id, workspaceId, sent: { $ne: r.studentId } }, { $push: { sent: r.studentId } });
      if (!claimed.modifiedCount) return;
      const family = contacts.get(String(s.contactId)) ?? null;
      const values = { student: s.name, marks: `${r.marks}/${test.maxMarks}${ranked > 1 && row.rank ? `, rank ${row.rank} of ${ranked}` : ''}`, test: test.name, batch: row.batch, business: ws.name };
      const key = `edu-test:${String(test._id)}:${String(r.studentId)}:${r.marks}`;
      const m = await sendPanelMessage(ws, family, 'test_marks', values, key);
      count(told, m);
      const own = await ownContact(workspaceId, s.phone, family);
      if (own) count(told, await sendPanelMessage(ws, own, 'test_marks', values, `${key}:own`));
      if (!m.sent) await Test.updateOne({ _id: test._id, workspaceId }, { $pull: { sent: r.studentId } });
    };
    for (let i = 0; i < due.length; i += 10) await Promise.all(due.slice(i, i + 10).map(tell));
  }
  return told;
}

const momentIn = (timeZone: string, at: Date) => at.toLocaleString('en-IN', { timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** The link to a test for the families of its batches, and for students with an own number. Once. */
export async function tellQuiz(ws: WorkspaceDoc, quiz: QuizDoc): Promise<Told> {
  const workspaceId = ws._id;
  const message: PanelMessageKey = 'quiz_new';
  const common = { title: quiz.name, from: momentIn(ws.timezone, quiz.opensAt), to: momentIn(ws.timezone, quiz.closesAt), minutes: String(quiz.minutes) };
  const values = (s: { _id: Types.ObjectId; name: string }) => ({ ...common, student: s.name, link: `${portalUrl(ws) ?? ''}/tests?child=${String(s._id)}` });
  const key = (s: string) => `edu-quiz:${quiz.id as string}:${s}`;
  const ids = await studentsIn(workspaceId, quiz.batchIds);
  const { students: _, ...told } = await tellFamilies(ws, ids, message, values, key);
  const grown = await Student.find({ workspaceId, _id: { $in: ids }, status: 'active', archivedAt: null, phone: { $nin: [null, ''] } }).select('name contactId phone').lean();
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: grown.map((s) => s.contactId) } }));
  const tell = async (s: (typeof grown)[number]) => {
    const own = await ownContact(workspaceId, s.phone, contacts.get(String(s.contactId)));
    if (own) count(told, await sendPanelMessage(ws, own, message, { ...values(s), business: ws.name }, `${key(String(s._id))}:own`));
  };
  for (let i = 0; i < grown.length; i += 10) await Promise.all(grown.slice(i, i + 10).map(tell));
  return told;
}

/** How long a test that is over waits for its last marks before the result is left to the teacher. */
const WAIT = 30 * 86_400_000;
/** Puts out the results of tests that are over, where the teacher chose that. Nothing goes out while somebody writes or an answer has no marks. */
export async function publishDue(now = new Date()): Promise<number> {
  const due = await Quiz.find({ autoResult: true, resultsAt: null, publishedAt: { $ne: null }, closesAt: { $lte: now, $gt: new Date(now.getTime() - WAIT) } }).setOptions({ skipTenantScope: true }).limit(200);
  let out = 0;
  for (const quiz of due) {
    try {
      const rows = await rowsOf(quiz);
      if (!rows.some((r) => r.state === 'done') || rows.some((r) => r.state === 'running' || r.toMark)) continue;
      const ws = await Workspace.findById(quiz.workspaceId);
      if (!ws || ws.status === 'suspended') continue;
      const mine = await Quiz.findOneAndUpdate({ _id: quiz._id, workspaceId: quiz.workspaceId, resultsAt: null, autoResult: true }, { $set: { resultsAt: now } }, { new: true });
      if (!mine) continue;
      await tellMarks(ws, mine);
      publish(String(quiz.workspaceId), { type: 'panel.changed' });
      out++;
    } catch (err) {
      logger.error({ err, quizId: quiz.id as string }, 'Result of a test could not go out');
    }
  }
  return out;
}

/** The order of the questions for one student: always the same for this student, different for the neighbour. */
export function orderFor(quiz: QuizDoc, studentId: string): Item[] {
  // The numbers of a sheet are those of its question paper.
  if (!quiz.shuffle || quiz.mode === 'omr') return [...quiz.items];
  const key = (i: Item) => createHash('sha1').update(`${studentId}:${String(i._id)}`).digest('hex');
  return [...quiz.items].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}
/** What the student sees of a question while the test runs: never what is right. */
export const asked = (i: Item) => ({ id: String(i._id), kind: i.kind, text: i.text, options: i.options, imageId: i.imageId ? String(i.imageId) : null, marks: i.marks, negative: i.negative });
/** A question with the right answer and what the student chose. */
export const reviewed = (i: Item, a: Answer | undefined, g?: Given) => ({ ...asked(i), answer: i.answer, number: i.number ?? null, tolerance: i.tolerance, explanation: i.explanation, bonus: i.bonus, chosen: a?.c ?? [], given: a?.n ?? null, written: a?.t ?? '', files: a?.f ?? [], note: g?.note ?? '', state: judge(i, a, g), got: marksFor(i, a, g) });
/** The question paper as the teacher uploaded it. */
export const papersOf = async (quiz: Pick<QuizDoc, '_id' | 'workspaceId'>) => (await PrivateFile.find({ workspaceId: quiz.workspaceId, ownerId: quiz._id, scope: 'academic' }).sort({ createdAt: 1, _id: 1 })).map((f) => ({ id: f.id as string, name: f.name, size: f.size, mimeType: f.mimeType }));

/** May a student who handed in see the marks, the right answers and the rank? */
export function visible(quiz: QuizDoc, now = Date.now()) {
  const out = !!quiz.resultsAt;
  return { score: out || quiz.show === 'now', answers: out || (quiz.show === 'now' && quiz.closesAt.getTime() < now), rank: out };
}
/** The files of these tests or attempts. */
export async function dropFiles(workspaceId: Types.ObjectId, ownerIds: Types.ObjectId[]): Promise<void> {
  for (const f of await PrivateFile.find({ workspaceId, ownerId: { $in: ownerIds } })) await deletePrivateFile(f);
}
export async function deleteQuiz(quiz: QuizDoc): Promise<void> {
  const q = { workspaceId: quiz.workspaceId, quizId: quiz._id };
  await dropFiles(quiz.workspaceId, [quiz._id, ...((await Attempt.distinct('_id', q)) as Types.ObjectId[])]);
  await Promise.all([Attempt.deleteMany(q), Test.deleteMany(q)]);
  await Quiz.deleteOne({ _id: quiz._id, workspaceId: quiz.workspaceId });
}
