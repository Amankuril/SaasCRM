import type { Request } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { decryptSecret } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { Homework, Submission } from '../academics/academics.model.js';
import { AiAgent, AiUsage } from '../ai/ai.model.js';
import { AiProviderError, aiProvider } from '../ai/provider.js';
import { assertFeature } from '../billing/billing.service.js';
import { byId, has, isTeacher, today } from '../education/access.js';
import { attendancePct } from '../education/attendance.service.js';
import { scopes } from '../education/dashboard.service.js';
import { ANNOUNCED, Enrolment, Student, Test } from '../education/education.model.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { dayIn } from '../fees/fees.service.js';
import { addDays } from '../reminders/schedule.js';

/** Why a student is on the list. Every reason is a number from the records, never a guess. */
export type Reason =
  | { key: 'attendance'; value: number }
  | { key: 'attendance_fall'; value: number; before: number }
  | { key: 'marks'; value: number; of: number }
  | { key: 'marks_fall'; value: number; before: number }
  | { key: 'homework'; value: number; of: number };
export type Level = 'high' | 'watch' | 'fine' | 'unknown';
export interface Insight {
  id: string;
  name: string;
  number: number;
  batches: string[];
  level: Level;
  score: number;
  reasons: Reason[];
  attendance: number | null;
  marks: number | null;
  /** Money that is more than 30 days late. Not part of the level. Null = this person may not see money. */
  overdue: number | null;
}

/** Fewer marks than this say nothing about a student. */
const ENOUGH_CLASSES = 5;
const average = (n: number[]) => (n.length ? Math.round(n.reduce((a, b) => a + b, 0) / n.length) : null);

/**
 * Low attendance, weak or falling marks and missing homework of the last weeks, weighed by fixed rules:
 * 4 points or more is high risk, 2 or 3 is worth a look. Nobody is judged without enough data.
 */
export async function insightsOf(req: Request, input: { branchId?: string | undefined; batchId?: string | undefined }, only?: Types.ObjectId): Promise<Insight[]> {
  const s = await scopes(req, input);
  const { workspaceId } = s;
  const day = today(req);
  const students = await Student.find({ ...s.student, status: 'active', ...(only ? { _id: only } : {}) }).select('name number').limit(5000).lean();
  const ids = students.map((x) => x._id);
  const mine = isTeacher(req) ? { batchId: { $in: s.batchIds } } : {};
  const [now, before, tests, enrolled, homework, late] = await Promise.all([
    attendancePct(workspaceId, ids, { ...mine, from: addDays(day, -29), to: day }, ENOUGH_CLASSES),
    attendancePct(workspaceId, ids, { ...mine, from: addDays(day, -59), to: addDays(day, -30) }, ENOUGH_CLASSES),
    Test.find({ workspaceId, ...mine, day: { $gte: addDays(day, -120), $lte: day }, 'results.studentId': { $in: ids }, ...ANNOUNCED }).sort({ day: 1, _id: 1 }).select('day maxMarks results held').lean(),
    Enrolment.find({ workspaceId, studentId: { $in: ids }, status: 'active', batchId: { $ne: null } }).select('studentId batchId startedOn').lean(),
    Homework.find({ workspaceId, batchIds: { $in: s.batchIds }, publishedAt: { $ne: null }, dueOn: { $gte: addDays(day, -30), $lt: day } }).select('batchIds publishedAt').lean(),
    has(req, 'fees:view') ? FeeInvoice.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectType: 'student', subjectId: { $in: ids }, status: { $in: ['open', 'partial'] }, dueDate: { $lt: addDays(day, -30) } } }, { $group: { _id: '$subjectId', n: { $sum: { $subtract: ['$total', '$paid'] } } } }]) : null,
  ]);
  const handed = new Set((await Submission.find({ workspaceId, homeworkId: { $in: homework.map((h) => h._id) }, status: { $ne: 'redo' } }).select('homeworkId studentId').lean()).map((x) => `${String(x.homeworkId)}:${String(x.studentId)}`));
  const marks = new Map<string, number[]>();
  for (const t of tests) for (const r of t.results) if (r.marks !== null && r.marks !== undefined && !t.held?.some((h) => h.equals(r.studentId))) marks.set(String(r.studentId), [...(marks.get(String(r.studentId)) ?? []), (r.marks / t.maxMarks) * 100]);
  const batchName = byId(s.batches);
  const places = new Map<string, typeof enrolled>();
  for (const e of enrolled) places.set(String(e.studentId), [...(places.get(String(e.studentId)) ?? []), e]);
  const tz = req.workspace!.timezone;

  return students
    .map((x): Insight => {
      const id = String(x._id);
      const own = places.get(id) ?? [];
      const reasons: Reason[] = [];
      let score = 0;
      const a = now.get(id) ?? null;
      const was = before.get(id) ?? null;
      if (a !== null && a < 75) {
        reasons.push({ key: 'attendance', value: a });
        score += a < 60 ? 3 : 2;
      }
      if (a !== null && was !== null && was - a >= 15) {
        reasons.push({ key: 'attendance_fall', value: a, before: was });
        score += 1;
      }
      const all = marks.get(id) ?? [];
      const recent = average(all.slice(-5));
      // One bad test is no trend.
      if (recent !== null && all.length >= 2 && recent < 50) {
        reasons.push({ key: 'marks', value: recent, of: Math.min(5, all.length) });
        score += recent < 40 ? 2 : 1;
      }
      if (all.length >= 4) {
        const [earlier, last] = [average(all.slice(0, -2))!, average(all.slice(-2))!];
        if (earlier - last >= 15) {
          reasons.push({ key: 'marks_fall', value: last, before: earlier });
          score += 1;
        }
      }
      // Only homework given while the student was in the batch.
      const given = homework.filter((h) => own.some((e) => h.batchIds.some((b) => b.equals(e.batchId!)) && e.startedOn <= dayIn(tz, h.publishedAt!)));
      const missed = given.filter((h) => !handed.has(`${String(h._id)}:${id}`)).length;
      if (missed >= 3 && missed * 2 >= given.length) {
        reasons.push({ key: 'homework', value: missed, of: given.length });
        score += 1;
      }
      const known = a !== null || all.length >= 2 || given.length >= 3;
      return { id, name: x.name, number: x.number, batches: own.flatMap((e) => batchName.get(String(e.batchId))?.name ?? []), level: !known ? 'unknown' : score >= 4 ? 'high' : score >= 2 ? 'watch' : 'fine', score, reasons, attendance: a, marks: recent, overdue: late ? (late.find((l) => l._id.equals(x._id))?.n ?? 0) : null };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

const adviceSchema = z.object({ summary: z.string().max(1000), steps: z.array(z.string().max(400)).max(6) });
const WORDS: Record<Reason['key'], (r: never) => string> = {
  attendance: (r: { value: number }) => `attendance in the last 30 days: ${r.value}%`,
  attendance_fall: (r: { value: number; before: number }) => `attendance fell from ${r.before}% to ${r.value}%`,
  marks: (r: { value: number; of: number }) => `average of the last ${r.of} tests: ${r.value}%`,
  marks_fall: (r: { value: number; before: number }) => `test average fell from ${r.before}% to ${r.value}% in the last two tests`,
  homework: (r: { value: number; of: number }) => `homework not handed in: ${r.value} of ${r.of} in the last 30 days`,
};

/** What the team could do, written by the AI from the numbers alone: no name, number or note leaves the app. */
export async function adviceFor(req: Request, i: Insight): Promise<{ summary: string; steps: string[] }> {
  const workspaceId = req.workspace!._id;
  await assertFeature(workspaceId, 'ai');
  const provider = aiProvider();
  const agent = await AiAgent.findOne({ workspaceId }).select('+apiKeyEncrypted');
  const model = (agent ?? new AiAgent({ workspaceId })).model as unknown as string;
  const facts = i.reasons.map((r) => WORDS[r.key](r as never));
  const started = Date.now();
  try {
    if (!provider.structured) throw new AiProviderError('This AI cannot write suggestions.', 'not_configured');
    const r = await provider.structured({
      apiKey: agent?.apiKeyEncrypted ? decryptSecret(agent.apiKeyEncrypted) : null,
      model,
      system: 'You help the staff of a school or coaching institute in India support one student. You get only numbers from the records. Write a summary of one or two sentences that says what the numbers show, and 2 to 4 short, practical steps for the teacher or counsellor. Use only the numbers given. Never guess a cause, never mention health, family, money or character, never compare with other students, and never suggest punishment. Plain simple English.',
      user: `Facts about the student:\n- ${facts.join('\n- ')}`,
      maxTokens: 1000,
      schema: { type: 'object', properties: { summary: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } } }, required: ['summary', 'steps'], additionalProperties: false },
      parse: (v) => adviceSchema.parse(v),
      sandbox: () => ({ summary: `Test mode: ${facts.join('; ')}.`, steps: ['Connect an AI key under AI agent to get real suggestions.'] }),
    });
    await AiUsage.create({ workspaceId, purpose: 'insight', provider: provider.name, model: r.model, outcome: 'answered', inputTokens: r.inputTokens, outputTokens: r.outputTokens, latencyMs: Date.now() - started });
    return r.data;
  } catch (err) {
    if (err instanceof AiProviderError) throw new AppError(err.kind === 'not_configured' ? 400 : 502, 'AI_FAILED', err.kind === 'not_configured' ? 'Suggestions need an AI key. Add one under AI agent.' : err.message);
    throw err;
  }
}
