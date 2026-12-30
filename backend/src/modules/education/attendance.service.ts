import type { Types } from 'mongoose';
import { Attendance } from './education.model.js';

/** Share of marked classes attended, 0–100. Late counts as attended. Students never marked are left out. */
export async function attendancePct(workspaceId: Types.ObjectId, studentIds: Types.ObjectId[], where: { batchId?: Types.ObjectId | { $in: Types.ObjectId[] }; from?: string } = {}, atLeast = 1): Promise<Map<string, number>> {
  if (!studentIds.length) return new Map();
  const rows = await Attendance.aggregate<{ _id: Types.ObjectId; n: number; came: number }>([
    { $match: { workspaceId, 'marks.studentId': { $in: studentIds }, ...(where.batchId ? { batchId: where.batchId } : {}), ...(where.from ? { day: { $gte: where.from } } : {}) } },
    { $unwind: '$marks' },
    { $match: { 'marks.studentId': { $in: studentIds } } },
    { $group: { _id: '$marks.studentId', n: { $sum: 1 }, came: { $sum: { $cond: [{ $eq: ['$marks.status', 'absent'] }, 0, 1] } } } },
  ]);
  return new Map(rows.filter((r) => r.n >= atLeast).map((r) => [String(r._id), Math.round((r.came / r.n) * 100)]));
}
