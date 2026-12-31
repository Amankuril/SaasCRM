import type { Types } from 'mongoose';
import { Student } from '../education/education.model.js';
import { dayIn } from '../fees/fees.service.js';
import { ParentConsent } from './privacy.model.js';

/** Born after this day (YYYY-MM-DD) = under 18 today. */
export const adultSince = (timezone: string): string => {
  const [y, rest] = [dayIn(timezone).slice(0, 4), dayIn(timezone).slice(4)];
  return `${Number(y) - 18}${rest}`;
};
export const isMinor = (birthDate: string | null | undefined, timezone: string): boolean => !!birthDate && birthDate > adultSince(timezone);

/** Active students under 18 whose parent has not said yes (or took it back), and those without a birth date. */
export async function consentGaps(workspaceId: Types.ObjectId, timezone: string) {
  const [minors, noBirthDate] = await Promise.all([
    Student.find({ workspaceId, status: 'active', birthDate: { $gt: adultSince(timezone) } }).select('name number guardianName birthDate').sort({ name: 1 }).lean(),
    Student.countDocuments({ workspaceId, status: 'active', birthDate: { $in: [null, ''] } }),
  ]);
  const latest = await ParentConsent.aggregate<{ _id: Types.ObjectId; given: boolean }>([{ $match: { workspaceId, studentId: { $in: minors.map((s) => s._id) } } }, { $sort: { _id: -1 } }, { $group: { _id: '$studentId', given: { $first: '$given' } } }]);
  const answer = new Map(latest.map((c) => [String(c._id), c.given]));
  const missing = minors.filter((s) => !answer.get(String(s._id)));
  return { minors: minors.length, noBirthDate, missing: missing.map((s) => ({ id: String(s._id), name: s.name, number: s.number, guardianName: s.guardianName, refused: answer.get(String(s._id)) === false })) };
}
