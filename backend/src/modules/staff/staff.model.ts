import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;
const text = (maxlength: number) => ({ type: String, trim: true, maxlength, default: '' });

export const STAFF_KINDS = ['teaching', 'non_teaching'] as const;
export const STAFF_STATUSES = ['active', 'inactive', 'resigned'] as const;

/** Somebody who works at the institute. With `userId` they also log in; without it (a driver, a cleaner) they are only on record. */
const profileSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    userId: { type: id, ref: 'User', default: null },
    number: { type: Number, required: true },
    /** The institute's own employee ID. Empty = the number. */
    employeeId: text(30),
    name: { type: String, required: true, trim: true, maxlength: 120 },
    kind: { type: String, enum: STAFF_KINDS, default: 'non_teaching' },
    status: { type: String, enum: STAFF_STATUSES, default: 'active' },
    phone: { type: String, default: null },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
    designation: text(80),
    department: text(80),
    subjects: { type: [String], default: [] },
    qualification: text(160),
    experience: text(80),
    address: text(500),
    emergencyName: text(120),
    emergencyPhone: { type: String, default: null },
    branchId: { type: id, ref: 'EduBranch', default: null },
    /** YYYY-MM-DD */
    joinedOn: { type: String, default: null },
    leftOn: { type: String, default: null },
    /** A month, in the smallest unit. Only for those who manage salaries. */
    salary: { type: Number, min: 0, default: 0 },
    photoId: { type: id, default: null },
    reviews: { type: [new Schema({ at: { type: Date, required: true }, period: text(60), rating: { type: Number, min: 1, max: 5, required: true }, text: text(2000), by: { type: String, default: null } })], default: [] },
  },
  { timestamps: true },
);
profileSchema.plugin(tenantScoped);
profileSchema.index({ workspaceId: 1, userId: 1 }, { unique: true, partialFilterExpression: { userId: { $type: 'objectId' } } });
profileSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
profileSchema.index({ workspaceId: 1, status: 1, name: 1 });
export type StaffDoc = HydratedDocument<InferSchemaType<typeof profileSchema>>;
export const StaffProfile = model('StaffProfile', profileSchema);

export const STAFF_MARKS = ['present', 'absent', 'late', 'half_day', 'leave'] as const;
const attendanceSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    staffId: { type: id, ref: 'StaffProfile', required: true },
    day: { type: String, required: true },
    status: { type: String, enum: STAFF_MARKS, required: true },
    /** HH:MM in the workspace's timezone. */
    in: { type: String, default: null },
    out: { type: String, default: null },
    note: text(300),
    by: { type: String, default: null },
  },
  { timestamps: true },
);
attendanceSchema.plugin(tenantScoped);
attendanceSchema.index({ workspaceId: 1, staffId: 1, day: 1 }, { unique: true });
attendanceSchema.index({ workspaceId: 1, day: 1 });
export const StaffAttendance = model('StaffAttendance', attendanceSchema);

export const LEAVE_KINDS = ['casual', 'sick', 'paid', 'unpaid', 'other'] as const;
const leaveSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    staffId: { type: id, ref: 'StaffProfile', required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    halfDay: { type: Boolean, default: false },
    kind: { type: String, enum: LEAVE_KINDS, default: 'casual' },
    reason: text(500),
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: text(300),
    /** Takes the classes meanwhile. */
    substituteId: { type: id, ref: 'User', default: null },
  },
  { timestamps: true },
);
leaveSchema.plugin(tenantScoped);
leaveSchema.index({ workspaceId: 1, status: 1, from: 1 });
leaveSchema.index({ workspaceId: 1, staffId: 1, from: -1 });
export type LeaveDoc = HydratedDocument<InferSchemaType<typeof leaveSchema>>;
export const StaffLeave = model('StaffLeave', leaveSchema);

/** What one person was paid for one month. */
const salarySchema = new Schema(
  {
    workspaceId: workspaceIdField,
    staffId: { type: id, ref: 'StaffProfile', required: true },
    /** YYYY-MM */
    month: { type: String, required: true },
    base: { type: Number, required: true, min: 0 },
    extra: { type: Number, default: 0, min: 0 },
    deduction: { type: Number, default: 0, min: 0 },
    /** Approved unpaid leave is taken off by itself; absences without leave only when somebody says so. */
    cutLeave: { type: Boolean, default: true },
    cutAbsent: { type: Boolean, default: false },
    /** Days and money taken off for them, fixed when the salary is paid. Until then they follow the leave list. */
    cutDays: { type: Number, default: 0, min: 0 },
    cut: { type: Number, default: 0, min: 0 },
    note: text(300),
    status: { type: String, enum: ['due', 'paid'], default: 'due' },
    paidOn: { type: String, default: null },
    method: { type: String, default: null, maxlength: 20 },
    by: { type: String, default: null },
  },
  { timestamps: true },
);
salarySchema.plugin(tenantScoped);
salarySchema.index({ workspaceId: 1, staffId: 1, month: 1 }, { unique: true });
salarySchema.index({ workspaceId: 1, month: 1 });
export type SalaryDoc = HydratedDocument<InferSchemaType<typeof salarySchema>>;
export const SalaryRecord = model('SalaryRecord', salarySchema);

/** A notice for the team, shown on everybody's own page. */
const noticeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 120 },
    text: text(2000),
    for: { type: String, enum: ['all', ...STAFF_KINDS], default: 'all' },
    by: { type: String, default: null },
  },
  { timestamps: true },
);
noticeSchema.plugin(tenantScoped);
noticeSchema.index({ workspaceId: 1, createdAt: -1 });
export const StaffNotice = model('StaffNotice', noticeSchema);
