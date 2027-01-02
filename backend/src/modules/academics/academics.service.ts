import type { Types } from 'mongoose';
import { Batch } from '../education/education.model.js';
import { studentsIn, tellFamilies, whereToLook, type Told } from '../education/notify.service.js';
import { dayLabel } from '../fees/fees.service.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Submission, type HomeworkDoc, type MaterialDoc } from './academics.model.js';

/** Families of the batches hear about new homework or material once, however often it is published. */
export async function tellNew(ws: WorkspaceDoc, item: { kind: 'homework'; doc: HomeworkDoc } | { kind: 'material'; doc: MaterialDoc }): Promise<Told> {
  const batches = await Batch.find({ workspaceId: ws._id, _id: { $in: item.doc.batchIds }, status: 'active' }).select('name').lean();
  const total: Told = { sent: 0, failed: 0, reason: null };
  const done = new Set<string>();
  for (const b of batches) {
    const ids = (await studentsIn(ws._id, [b._id])).filter((s) => !done.has(String(s)));
    for (const s of ids) done.add(String(s));
    const values = { batch: b.name, title: item.doc.title, link: whereToLook(ws), ...(item.kind === 'homework' ? { date: dayLabel(item.doc.dueOn) } : {}) };
    const told = await tellFamilies(ws, ids, item.kind === 'homework' ? 'homework_new' : 'material_new', () => values, (c) => `edu-${item.kind}:${item.doc.id as string}:${c}`, true);
    total.sent += told.sent;
    total.failed += told.failed;
    total.reason ??= told.reason;
  }
  return total;
}

/** Students of a homework who still have to hand it in (or to do it again). */
export async function pendingOf(workspaceId: Types.ObjectId, hw: Pick<HomeworkDoc, '_id' | 'batchIds'>): Promise<Types.ObjectId[]> {
  const [ids, done] = await Promise.all([studentsIn(workspaceId, hw.batchIds), Submission.distinct('studentId', { workspaceId, homeworkId: hw._id, status: { $ne: 'redo' } })]);
  const have = new Set(done.map(String));
  return ids.filter((i) => !have.has(String(i)));
}

/** A reminder to those who have not handed it in. Once per student and day. */
export const remindPending = async (ws: WorkspaceDoc, hw: HomeworkDoc, today: string) =>
  tellFamilies(ws, await pendingOf(ws._id, hw), 'homework_due', (s) => ({ student: s.name, title: hw.title, date: dayLabel(hw.dueOn), link: whereToLook(ws) }), (s) => `edu-homework-due:${hw.id as string}:${s}:${today}`);
