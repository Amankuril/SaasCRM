import type { Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { publish } from '../../realtime/bus.js';
import { User } from '../auth/user.model.js';
import { dayIn } from '../fees/fees.service.js';
import { isRealDate } from '../reminders/schedule.js';
import { can, membersWith, seesOwnOnly, type Permission, type Role } from '../roles.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Batch, Course, Enrolment, Student, type BatchDoc, type CourseDoc, type StudentDoc } from './education.model.js';

export const idSchema = z.string().regex(/^[a-f0-9]{24}$/, 'Choose one from the list.');
export const daySchema = z.string().refine(isRealDate, 'Choose a date.');
export const moneySchema = z.number().int().min(0, 'Enter an amount.').max(1_000_000_000_00);
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });

export const roleOf = (req: Request) => req.membership!.role as Role;
export const has = (req: Request, p: Permission) => can(req.membership!, p);
export const isTeacher = (req: Request) => roleOf(req) === 'teacher';
/** "Room 12", but "Hall 1" and "Room 1" as they were written. */
export const roomName = (room: string): string => (/\p{L}{2}/u.test(room) ? room : `Room ${room}`);

export const today = (req: Request) => dayIn(req.workspace!.timezone);
export const changed = (req: Request) => publish(req.workspace!.id as string, { type: 'panel.changed' });

/** People who belong to certain branches reach only those. Records without a branch belong to the main one, and everybody sees them. */
export const branchLimit = (req: Request): Record<string, unknown> => {
  const own = req.membership!.branchIds ?? [];
  return own.length ? { branchId: { $in: [null, ...own] } } : {};
};
/**
 * Teachers reach only the batches they teach (all of it, or single subjects), and those they stand in for today. Written as $expr so that
 * it is never lost when a query adds its own $or or $and next to it.
 */
export const teaches = (req: Request): Record<string, unknown> => {
  const me = req.user!._id;
  const day = today(req);
  return { $expr: { $or: [{ $eq: ['$teacherId', me] }, { $in: [me, { $ifNull: ['$slots.teacherId', []] }] }, { $gt: [{ $size: { $filter: { input: { $ifNull: ['$cover', []] }, as: 'c', cond: { $and: [{ $eq: ['$$c.userId', me] }, { $lte: ['$$c.from', day] }, { $gte: ['$$c.to', day] }] } } } }, 0] }] } };
};
export const batchScope = (req: Request): Record<string, unknown> => ({ workspaceId: req.workspace!._id, ...branchLimit(req), ...(isTeacher(req) ? teaches(req) : {}) });
/** Counsellors work on their own enquiries and those nobody has taken. */
export const enquiryScope = (req: Request): Record<string, unknown> => ({ workspaceId: req.workspace!._id, ...branchLimit(req), ...(seesOwnOnly(roleOf(req)) ? { ownerId: { $in: [null, req.user!._id] } } : {}) });
export const studentScope = (req: Request): Record<string, unknown> => ({ workspaceId: req.workspace!._id, ...branchLimit(req) });

const oid = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !/^[a-f0-9]{24}$/.test(v)) throw notFound(`${what} not found.`);
  return new Types.ObjectId(v);
};
export async function loadBatch(req: Request, id: unknown): Promise<BatchDoc> {
  const batch = await Batch.findOne({ ...batchScope(req), workspaceId: req.workspace!._id, _id: oid(id, 'Batch') });
  if (!batch) throw notFound('Batch not found.');
  return batch;
}
export async function loadCourse(req: Request, id: unknown): Promise<CourseDoc> {
  const course = await Course.findOne({ workspaceId: req.workspace!._id, _id: oid(id, 'Course') });
  if (!course) throw notFound('Course not found.');
  return course;
}
/** Students of a teacher: active in one of their batches. */
export async function teacherStudentIds(req: Request): Promise<Types.ObjectId[]> {
  const workspaceId = req.workspace!._id;
  const batches = await Batch.distinct('_id', { workspaceId, ...teaches(req) });
  return Enrolment.distinct('studentId', { workspaceId, batchId: { $in: batches }, status: 'active' });
}
export async function loadStudent(req: Request, id: unknown): Promise<StudentDoc> {
  const _id = oid(id, 'Student');
  const student = await Student.findOne({ ...studentScope(req), workspaceId: req.workspace!._id, _id });
  if (!student || (isTeacher(req) && !(await teacherStudentIds(req)).some((s) => s.equals(_id)))) throw notFound('Student not found.');
  return student;
}

/** Members who hold a permission, with names. */
export async function staffWith(workspaceId: Types.ObjectId, permission: Permission) {
  const members = await WorkspaceMember.find({ workspaceId, ...membersWith(permission) }).select('userId role').lean();
  const names = await namesOf(members.map((m) => m.userId));
  return members.map((m) => ({ id: String(m.userId), name: names.get(String(m.userId)) ?? 'Member', role: m.role as Role })).sort((a, b) => a.name.localeCompare(b.name));
}
export async function namesOf(ids: (Types.ObjectId | null | undefined)[]): Promise<Map<string, string>> {
  const users = await User.find({ _id: { $in: ids.filter(Boolean) } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}
export const byId = <T extends { _id: unknown }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));
