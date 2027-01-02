import type { Types } from 'mongoose';
import { Attendance } from './education.model.js';

/** What one mark counts, for an aggregation that unwound `marks`. Leave is left out before this. */
export const CAME = { $switch: { branches: [{ case: { $eq: ['$marks.status', 'absent'] }, then: 0 }, { case: { $eq: ['$marks.status', 'half_day'] }, then: 0.5 }], default: 1 } };

/** Share of marked classes attended, 0–100. Late counts as attended, half a day as half, leave not at all. Students never marked are left out. */
export async function attendancePct(workspaceId: Types.ObjectId, studentIds: Types.ObjectId[], where: { batchId?: Types.ObjectId | { $in: Types.ObjectId[] }; from?: string; to?: string } = {}, atLeast = 1): Promise<Map<string, number>> {
  if (!studentIds.length) return new Map();
  const rows = await Attendance.aggregate<{ _id: Types.ObjectId; n: number; came: number }>([
    { $match: { workspaceId, 'marks.studentId': { $in: studentIds }, ...(where.batchId ? { batchId: where.batchId } : {}), ...(where.from || where.to ? { day: { ...(where.from ? { $gte: where.from } : {}), ...(where.to ? { $lte: where.to } : {}) } } : {}) } },
    { $unwind: '$marks' },
    { $match: { 'marks.studentId': { $in: studentIds }, 'marks.status': { $ne: 'leave' } } },
    { $group: { _id: '$marks.studentId', n: { $sum: 1 }, came: { $sum: CAME } } },
  ]);
  return new Map(rows.filter((r) => r.n >= atLeast).map((r) => [String(r._id), Math.round((r.came / r.n) * 100)]));
}
