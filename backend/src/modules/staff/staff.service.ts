import type { Types } from 'mongoose';
import { User } from '../auth/user.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import { Batch } from '../education/education.model.js';
import { tellBatch, type Told } from '../education/notify.service.js';
import { dayLabel, nextNumber } from '../fees/fees.service.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { addDays } from '../reminders/schedule.js';
import { WorkspaceMember, type MemberDoc } from '../workspaces/member.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { StaffAttendance, StaffLeave, StaffProfile, type LeaveDoc, type SalaryDoc, type StaffDoc } from './staff.model.js';

/** Everybody who can log in has a profile; made the first time it is needed. */
export async function ensureProfile(workspaceId: Types.ObjectId, member: Pick<MemberDoc, 'userId' | 'role' | 'joinedAt' | 'branchIds'>): Promise<StaffDoc> {
  const where = { workspaceId, userId: member.userId };
  const found = await StaffProfile.findOne(where);
  if (found) return found;
  const user = await User.findById(member.userId).select('name email').lean();
  try {
    return await StaffProfile.create({ ...where, number: await nextNumber(workspaceId, 'staff'), name: user?.name ?? 'Team member', email: user?.email ?? '', kind: member.role === 'teacher' ? 'teaching' : 'non_teaching', branchId: member.branchIds?.length === 1 ? member.branchIds[0] : null, joinedOn: member.joinedAt ? member.joinedAt.toISOString().slice(0, 10) : null });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    return (await StaffProfile.findOne(where))!;
  }
}
export async function ensureProfiles(workspaceId: Types.ObjectId): Promise<void> {
  const have = new Set((await StaffProfile.distinct('userId', { workspaceId, userId: { $ne: null } })).map(String));
  for (const m of await WorkspaceMember.find({ workspaceId }).sort({ joinedAt: 1 })) if (!have.has(String(m.userId))) await ensureProfile(workspaceId, m);
}

export const daysOf = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
};
export const rangeLabel = (l: Pick<LeaveDoc, 'from' | 'to' | 'halfDay'>) => (l.from === l.to ? `${dayLabel(l.from)}${l.halfDay ? ' (half day)' : ''}` : `${dayLabel(l.from)} to ${dayLabel(l.to)}`);

/** Classes of this teacher on the days of a leave. */
export async function affectedClasses(workspaceId: Types.ObjectId, leave: Pick<LeaveDoc, 'from' | 'to'>, userId: Types.ObjectId | null | undefined) {
  if (!userId) return [];
  const batches = await Batch.find({ workspaceId, status: 'active', startDate: { $lte: leave.to }, $and: [{ $or: [{ teacherId: userId }, { 'slots.teacherId': userId }] }, { $or: [{ endDate: null }, { endDate: { $gte: leave.from } }] }] });
  return batches.flatMap((batch) => {
    const own = batch.slots.filter((s) => (s.teacherId ?? batch.teacherId)?.equals(userId));
    const days = daysOf(leave.from, leave.to).filter((d) => d >= batch.startDate && (!batch.endDate || d <= batch.endDate) && own.some((s) => s.day === new Date(`${d}T00:00:00Z`).getUTCDay()));
    return days.length ? [{ batch, days }] : [];
  });
}

/**
 * The answer to a leave request. Approved: the substitute reaches the classes on those days, and with
 * `tell` the families hear who comes. Rejected: nothing about the timetable changes.
 */
export async function afterDecision(ws: WorkspaceDoc, staff: StaffDoc, leave: LeaveDoc, tell: boolean): Promise<{ reply: SendResult; batches: Told | null }> {
  const workspaceId = ws._id;
  const contact = staff.phone ? await findOrCreateContact(workspaceId, staff.phone, 'manual_send') : null;
  const reply = await sendPanelMessage(ws, contact, 'leave_decision', { name: staff.name, dates: rangeLabel(leave), decision: leave.status, note: leave.note }, `staff-leave:${leave.id as string}:${leave.status}`);
  if (leave.status !== 'approved') return { reply, batches: null };
  const affected = await affectedClasses(workspaceId, leave, staff.userId);
  const substitute = leave.substituteId;
  if (substitute && affected.length) await Batch.updateMany({ workspaceId, _id: { $in: affected.map((a) => a.batch._id) } }, { $push: { cover: { userId: substitute, forId: staff.userId ?? null, from: leave.from, to: leave.to, leaveId: leave._id } } });
  if (!tell || !affected.length) return { reply, batches: null };
  const name = substitute ? ((await StaffProfile.findOne({ workspaceId, userId: substitute }).select('name').lean())?.name ?? (await User.findById(substitute).select('name').lean())?.name) : null;
  const total: Told = { sent: 0, failed: 0, reason: null };
  for (const { batch, days } of affected) {
    const when = days.length > 3 ? `from ${dayLabel(days[0]!)} to ${dayLabel(days.at(-1)!)}` : `on ${days.map(dayLabel).join(', ')}`;
    const told = await tellBatch(ws, batch, name ? `${name} takes the class ${when}` : `${staff.name} is away ${when}`, `staff-leave-batch:${leave.id as string}:${batch.id as string}`, substitute ? [substitute] : []);
    total.sent += told.sent;
    total.failed += told.failed;
    total.reason ??= told.reason;
  }
  return { reply, batches: total };
}

/** A leave that is taken back also ends the substitute's access. */
export const endCover = (workspaceId: Types.ObjectId, leave: LeaveDoc) => Batch.updateMany({ workspaceId, 'cover.leaveId': leave._id }, { $pull: { cover: { leaveId: leave._id } } });

export interface DaysAway {
  /** Approved unpaid leave, a half day as 0.5. */
  unpaid: number;
  /** Marked absent without any approved leave. */
  absent: number;
}
/** Days of a month without pay, by person. */
export async function daysAway(workspaceId: Types.ObjectId, month: string, staffIds: Types.ObjectId[]): Promise<Map<string, DaysAway>> {
  const [from, to] = [`${month}-01`, `${month}-${String(daysIn(month)).padStart(2, '0')}`];
  const [leaves, marks] = await Promise.all([
    StaffLeave.find({ workspaceId, staffId: { $in: staffIds }, status: 'approved', from: { $lte: to }, to: { $gte: from } }).select('staffId from to halfDay kind').lean(),
    StaffAttendance.find({ workspaceId, staffId: { $in: staffIds }, status: 'absent', day: { $gte: from, $lte: to } }).select('staffId day').lean(),
  ]);
  return new Map(
    staffIds.map((id) => {
      const own = leaves.filter((l) => l.staffId.equals(id));
      const unpaid = own.filter((l) => l.kind === 'unpaid').reduce((n, l) => n + (l.halfDay ? 0.5 : daysOf(l.from < from ? from : l.from, l.to > to ? to : l.to).length), 0);
      return [String(id), { unpaid, absent: marks.filter((m) => m.staffId.equals(id) && !own.some((l) => l.from <= m.day && l.to >= m.day)).length }];
    }),
  );
}
const daysIn = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
/** One day is the month's salary divided by the days of that month. */
export function salaryCut(r: Pick<SalaryDoc, 'base' | 'month' | 'cutLeave' | 'cutAbsent'>, away: DaysAway | undefined): { days: number; amount: number } {
  const days = (r.cutLeave ? (away?.unpaid ?? 0) : 0) + (r.cutAbsent ? (away?.absent ?? 0) : 0);
  return { days, amount: Math.min(r.base, Math.round((r.base * days) / daysIn(r.month))) };
}

/** Approved leave on these days, by person. */
export async function onLeave(workspaceId: Types.ObjectId, from: string, to: string) {
  return StaffLeave.find({ workspaceId, status: 'approved', from: { $lte: to }, to: { $gte: from } }).select('staffId from to halfDay').lean();
}
