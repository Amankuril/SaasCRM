import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { byId } from '../education/access.js';
import { Batch, Enrolment, Student, Test, type TestDoc } from '../education/education.model.js';
import { portalUrl, studentsIn, tellFamilies, type Told } from '../education/notify.service.js';
import { dayIn } from '../fees/fees.service.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Attempt, Quiz, type AttemptDoc, type QuizDoc } from './quiz.model.js';

export type Answer = { c?: number[]; n?: number | null };
export type Answers = Record<string, Answer>;
export type Item = QuizDoc['items'][number];
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** A last save may arrive this much after the end. */
const GRACE = 20_000;

/** A question with several right options needs all of them and no other. */
export function judge(item: Item, a: Answer | undefined): 'right' | 'wrong' | 'blank' {
  if (item.kind === 'number') {
    if (typeof a?.n !== 'number') return 'blank';
    return typeof item.number === 'number' && Math.abs(a.n - item.number) <= item.tolerance + 1e-9 ? 'right' : 'wrong';
  }
  const chosen = a?.c ?? [];
  if (!chosen.length) return 'blank';
  return chosen.length === item.answer.length && chosen.every((c) => item.answer.includes(c)) ? 'right' : 'wrong';
}
export const marksFor = (item: Item, a: Answer | undefined): number => {
  if (item.bonus) return item.marks;
  const j = judge(item, a);
  return j === 'right' ? item.marks : j === 'wrong' ? -item.negative : 0;
};
const COUNT = { right: 'correct', wrong: 'wrong', blank: 'blank' } as const;
export function scoreOf(items: Item[], answers: Answers) {
  const out = { score: 0, correct: 0, wrong: 0, blank: 0 };
  for (const i of items) {
    const a = answers[String(i._id)];
    out.score += marksFor(i, a);
    out[COUNT[judge(i, a)]]++;
  }
  return { ...out, score: round2(out.score) };
}
export const maxOf = (items: Item[]) => round2(items.reduce((n, i) => n + i.marks, 0));
export const running = (a: Pick<AttemptDoc, 'submittedAt' | 'endsAt'>, now = Date.now()) => !a.submittedAt && a.endsAt.getTime() + GRACE > now;

/** Hands in what ran out of time, with what was saved. Nobody has to press a button for that. */
export async function closeLate(quiz: QuizDoc, studentId?: Types.ObjectId): Promise<void> {
  const { workspaceId } = quiz;
  const late = await Attempt.find({ workspaceId, quizId: quiz._id, submittedAt: null, endsAt: { $lte: new Date(Date.now() - GRACE) }, ...(studentId ? { studentId } : {}) });
  for (const a of late) await Attempt.updateOne({ _id: a._id, workspaceId, submittedAt: null }, { $set: { submittedAt: a.endsAt, ...scoreOf(quiz.items, a.answers as Answers) } });
}
/** After a right answer was corrected: everybody's marks again. */
export async function rescore(quiz: QuizDoc): Promise<void> {
  const { workspaceId } = quiz;
  for (const a of await Attempt.find({ workspaceId, quizId: quiz._id, submittedAt: { $ne: null } })) await Attempt.updateOne({ _id: a._id, workspaceId }, { $set: scoreOf(quiz.items, a.answers as Answers) });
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
  startedAt: Date | null;
  submittedAt: Date | null;
  /** In the whole test and in the own batch. The same marks share a place. */
  rank: number | null;
  batchRank: number | null;
}
function place(rows: QuizRow[], key: 'rank' | 'batchRank') {
  const sorted = rows.filter((r) => r.score !== null).sort((a, b) => b.score! - a.score!);
  sorted.forEach((r, i) => (r[key] = i && sorted[i - 1]!.score === r.score ? sorted[i - 1]![key] : i + 1));
}
export async function rowsOf(quiz: QuizDoc): Promise<QuizRow[]> {
  const { workspaceId } = quiz;
  await closeLate(quiz);
  const [people, attempts, batches] = await Promise.all([peopleOf(quiz), Attempt.find({ workspaceId, quizId: quiz._id }).select('-answers').lean(), Batch.find({ workspaceId, _id: { $in: quiz.batchIds } }).select('name').lean()]);
  const tried = new Map(attempts.map((a) => [String(a.studentId), a]));
  const students = await Student.find({ workspaceId, _id: { $in: [...people.keys(), ...tried.keys()] } }).select('name number').lean();
  const names = byId(batches);
  const rows = students.map((s): QuizRow => {
    const id = String(s._id);
    const a = tried.get(id);
    const batchId = String(a?.batchId ?? people.get(id));
    return { studentId: id, name: s.name, number: s.number, batchId, batch: names.get(batchId)?.name ?? '', state: a ? (a.submittedAt ? 'done' : 'running') : 'missing', via: a?.via ?? null, score: a?.submittedAt ? (a.score ?? null) : null, correct: a?.correct ?? 0, wrong: a?.wrong ?? 0, blank: a?.blank ?? 0, left: a?.left ?? 0, startedAt: a?.startedAt ?? null, submittedAt: a?.submittedAt ?? null, rank: null, batchRank: null };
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

/** The marks of one test to the parents, each once. */
export async function tellMarks(ws: WorkspaceDoc, quiz: QuizDoc): Promise<Told> {
  const workspaceId = ws._id;
  const told: Told = { sent: 0, failed: 0, reason: null };
  const rows = new Map((await rowsOf(quiz)).map((r) => [r.studentId, r]));
  for (const test of await syncTests(ws, quiz)) {
    const due = test.results.filter((r) => typeof r.marks === 'number' && !test.sent.some((s) => s.equals(r.studentId)));
    const students = byId(await Student.find({ workspaceId, _id: { $in: due.map((r) => r.studentId) }, archivedAt: null }).select('name contactId').lean());
    const contacts = byId(await Contact.find({ workspaceId, _id: { $in: [...students.values()].map((s) => s.contactId) } }));
    const tell = async (r: (typeof due)[number]) => {
      const s = students.get(String(r.studentId));
      const row = rows.get(String(r.studentId));
      if (!s || !row) return;
      // Claimed before sending, so two clicks send one message.
      const claimed = await Test.updateOne({ _id: test._id, workspaceId, sent: { $ne: r.studentId } }, { $push: { sent: r.studentId } });
      if (!claimed.modifiedCount) return;
      const m = await sendPanelMessage(ws, contacts.get(String(s.contactId)) ?? null, 'test_marks', { student: s.name, marks: `${r.marks} out of ${test.maxMarks} (rank ${row.rank})`, test: test.name, batch: row.batch, business: ws.name }, `edu-test:${String(test._id)}:${String(r.studentId)}:${r.marks}`);
      if (m.sent) return void told.sent++;
      told.failed++;
      told.reason ??= m.reason;
      await Test.updateOne({ _id: test._id, workspaceId }, { $pull: { sent: r.studentId } });
    };
    for (let i = 0; i < due.length; i += 10) await Promise.all(due.slice(i, i + 10).map(tell));
  }
  return told;
}

const momentIn = (timeZone: string, at: Date) => at.toLocaleString('en-IN', { timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/** Families of the batches hear about an online test, once. */
export async function tellQuiz(ws: WorkspaceDoc, quiz: QuizDoc): Promise<Told> {
  const values = { title: quiz.name, from: momentIn(ws.timezone, quiz.opensAt), to: momentIn(ws.timezone, quiz.closesAt), minutes: String(quiz.minutes), link: `${portalUrl(ws) ?? ''}/tests` };
  return tellFamilies(ws, await studentsIn(ws._id, quiz.batchIds), 'quiz_new', (s) => ({ ...values, student: s.name }), (s) => `edu-quiz:${quiz.id as string}:${s}`);
}

/** The order of the questions for one student: always the same for this student, different for the neighbour. */
export function orderFor(quiz: QuizDoc, studentId: string): Item[] {
  if (!quiz.shuffle) return [...quiz.items];
  const key = (i: Item) => createHash('sha1').update(`${studentId}:${String(i._id)}`).digest('hex');
  return [...quiz.items].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}
/** What the student sees of a question while the test runs: never what is right. */
export const asked = (i: Item) => ({ id: String(i._id), kind: i.kind, text: i.text, options: i.options, imageId: i.imageId ? String(i.imageId) : null, marks: i.marks, negative: i.negative });
/** A question with the right answer and what the student chose. */
export const reviewed = (i: Item, a: Answer | undefined) => ({ ...asked(i), answer: i.answer, number: i.number ?? null, tolerance: i.tolerance, explanation: i.explanation, bonus: i.bonus, chosen: a?.c ?? [], given: a?.n ?? null, state: judge(i, a), got: marksFor(i, a) });

/** May a student who handed in see the marks, the right answers and the rank? */
export function visible(quiz: QuizDoc, now = Date.now()) {
  const out = !!quiz.resultsAt;
  return { score: out || quiz.show === 'now', answers: out || (quiz.show === 'now' && quiz.closesAt.getTime() < now), rank: out };
}
export async function deleteQuiz(quiz: QuizDoc): Promise<void> {
  const q = { workspaceId: quiz.workspaceId, quizId: quiz._id };
  await Promise.all([Attempt.deleteMany(q), Test.deleteMany(q)]);
  await Quiz.deleteOne({ _id: quiz._id, workspaceId: quiz.workspaceId });
}
