import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** Where an enquiry came from. Reports group by these. */
export const ENQUIRY_SOURCES = ['whatsapp', 'facebook_ad', 'google_ad', 'website', 'walk_in', 'call', 'referral', 'other', 'instagram_ad', 'justdial', 'manual', 'import'] as const;
export type EnquirySource = (typeof ENQUIRY_SOURCES)[number];

/** Money is in the currency's smallest unit. */
const courseSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    fee: { type: Number, required: true, min: 0 },
    /** Shown as typed: "6 months", "1 year". */
    duration: { type: String, trim: true, maxlength: 60, default: '' },
    description: { type: String, trim: true, maxlength: 1000, default: '' },
    /** One of the institute's departments (institute settings). */
    department: { type: String, trim: true, maxlength: 60, default: '' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
courseSchema.plugin(tenantScoped);
courseSchema.index({ workspaceId: 1, name: 1 });
export type CourseDoc = HydratedDocument<InferSchemaType<typeof courseSchema>>;
export const Course = model('EduCourse', courseSchema);

const batchSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    courseId: { type: id, ref: 'EduCourse', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    teacherId: { type: id, ref: 'User', default: null },
    /** Null = the main branch. */
    branchId: { type: id, ref: 'EduBranch', default: null },
    /** Schools: section "A", stream "Science". */
    section: { type: String, trim: true, maxlength: 40, default: '' },
    stream: { type: String, trim: true, maxlength: 60, default: '' },
    room: { type: String, trim: true, maxlength: 60, default: '' },
    seats: { type: Number, required: true, min: 1, max: 5000 },
    /** Weekly classes, wall-clock time of the workspace. day: 0 = Sunday. Without their own teacher or room they have those of the batch. */
    slots: { type: [new Schema({ day: { type: Number, min: 0, max: 6, required: true }, start: { type: String, required: true }, end: { type: String, required: true }, subjectId: { type: id, default: null }, teacherId: { type: id, default: null }, room: { type: String, trim: true, maxlength: 60, default: '' } }, { _id: false })], default: [] },
    /** YYYY-MM-DD */
    startDate: { type: String, required: true },
    endDate: { type: String, default: null },
    /** Who takes the classes while the teacher is on leave. They reach the batch on these days only. */
    cover: { type: [new Schema({ userId: { type: id, required: true }, /** Whose classes; null = the teacher of the batch. */ forId: { type: id, default: null }, from: { type: String, required: true }, to: { type: String, required: true }, leaveId: { type: id, default: null }, changeId: { type: id, default: null } }, { _id: false })], default: [] },
    status: { type: String, enum: ['active', 'closed'], default: 'active' },
    /** Taken seats. Checked and written in one step, so a batch never goes over its seats. The enrolments say who is in the batch. */
    seatHolders: { type: [new Schema({ studentId: { type: id, required: true }, at: { type: Date, required: true } }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
batchSchema.plugin(tenantScoped);
batchSchema.index({ workspaceId: 1, status: 1, courseId: 1 });
batchSchema.index({ workspaceId: 1, teacherId: 1 });
export type BatchDoc = HydratedDocument<InferSchemaType<typeof batchSchema>>;
export const Batch = model('EduBatch', batchSchema);

export const INTERESTS = ['hot', 'warm', 'cold', 'not_interested'] as const;
export const DOCUMENT_STATUSES = ['pending', 'received', 'verified', 'rejected'] as const;
/** The admission form of an enquiry: documents are checked, then someone approves it. Only then can the student be admitted. */
const applicationSchema = new Schema(
  {
    number: { type: Number, required: true },
    status: { type: String, enum: ['draft', 'review', 'approved', 'rejected'], default: 'draft' },
    documents: {
      type: [new Schema({ name: { type: String, required: true, maxlength: 100 }, status: { type: String, enum: DOCUMENT_STATUSES, default: 'pending' }, fileId: { type: id, default: null }, note: { type: String, maxlength: 300, default: '' } })],
      default: [],
    },
    note: { type: String, trim: true, maxlength: 500, default: '' },
    startedAt: { type: Date, default: () => new Date() },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: String, default: null },
  },
  { _id: false },
);

/** One person's interest in one course. The person's number, chats and calls stay on the contact. */
const enquirySchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: id, ref: 'Contact', required: true },
    /** Empty = the contact themselves. */
    studentName: { type: String, trim: true, maxlength: 120, default: '' },
    courseId: { type: id, ref: 'EduCourse', default: null },
    source: { type: String, enum: ENQUIRY_SOURCES, default: 'other' },
    ownerId: { type: id, ref: 'User', default: null },
    /** Key of a pipeline stage (audience/stage.service). */
    stage: { type: String, required: true, default: 'new' },
    status: { type: String, enum: ['open', 'admitted', 'lost'], default: 'open' },
    /** contact + course + student while open: the same enquiry is never open twice. */
    openKey: { type: String, default: null },
    note: { type: String, trim: true, maxlength: 2000, default: '' },
    lostReason: { type: String, trim: true, maxlength: 300, default: '' },
    referredBy: { type: id, ref: 'EduStudent', default: null },
    studentId: { type: id, ref: 'EduStudent', default: null },
    branchId: { type: id, ref: 'EduBranch', default: null },
    interest: { type: String, enum: [...INTERESTS, null], default: null },
    parentName: { type: String, trim: true, maxlength: 120, default: '' },
    parentPhone: { type: String, default: null },
    qualification: { type: String, trim: true, maxlength: 120, default: '' },
    school: { type: String, trim: true, maxlength: 160, default: '' },
    location: { type: String, trim: true, maxlength: 160, default: '' },
    /** YYYY-MM-DD */
    expectedOn: { type: String, default: null },
    application: { type: applicationSchema, default: null },
    /** Out of every list and report of open work, never deleted. */
    archivedAt: { type: Date, default: null },
    importId: { type: id, default: null },
    events: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true, maxlength: 500 }, by: { type: String, default: null } }, { _id: false })], default: [] },
    stageAt: { type: Date, default: () => new Date() },
    closedAt: { type: Date, default: null },
    createdBy: { type: id, ref: 'User', default: null },
  },
  { timestamps: true },
);
enquirySchema.plugin(tenantScoped);
enquirySchema.index({ workspaceId: 1, openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
enquirySchema.index({ workspaceId: 1, status: 1, stage: 1, stageAt: -1 });
enquirySchema.index({ workspaceId: 1, contactId: 1 });
enquirySchema.index({ workspaceId: 1, createdAt: -1 });
enquirySchema.index({ workspaceId: 1, studentName: 1 });
export type EnquiryDoc = HydratedDocument<InferSchemaType<typeof enquirySchema>>;
export const Enquiry = model('EduEnquiry', enquirySchema);
export const openKeyOf = (contactId: unknown, courseId: unknown, studentName: string): string => `${String(contactId)}:${courseId ? String(courseId) : '-'}:${studentName.trim().toLowerCase()}`;

/** completed = graduated, left = inactive. */
export const STUDENT_STATUSES = ['active', 'completed', 'left', 'suspended', 'transferred', 'dropout'] as const;
const studentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** The parent (or the student): gets every message and pays the fees. */
    contactId: { type: id, ref: 'Contact', required: true },
    guardianName: { type: String, trim: true, maxlength: 120, default: '' },
    guardianRelation: { type: String, trim: true, maxlength: 40, default: '' },
    /** The student's own number, if different. */
    phone: { type: String, default: null },
    /** YYYY-MM-DD */
    birthDate: { type: String, default: null },
    address: { type: String, trim: true, maxlength: 500, default: '' },
    status: { type: String, enum: STUDENT_STATUSES, default: 'active' },
    branchId: { type: id, ref: 'EduBranch', default: null },
    gender: { type: String, enum: ['male', 'female', 'other', null], default: null },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
    rollNo: { type: String, trim: true, maxlength: 30, default: '' },
    emergencyName: { type: String, trim: true, maxlength: 120, default: '' },
    emergencyPhone: { type: String, default: null },
    /** A private file of this student (panel.model). */
    photoId: { type: id, default: null },
    /** What the code on the ID card says (checkin.service). Made when the first card is. */
    cardKey: { type: String, default: null },
    archivedAt: { type: Date, default: null },
    importId: { type: id, default: null },
    joinedOn: { type: String, required: true },
    enquiryId: { type: id, ref: 'EduEnquiry', default: null },
    referredBy: { type: id, ref: 'EduStudent', default: null },
    events: { type: [new Schema({ at: { type: Date, required: true }, kind: { type: String, enum: ['event', 'note', 'complaint', 'discipline'], required: true }, text: { type: String, required: true, maxlength: 2000 }, by: { type: String, default: null } }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
studentSchema.plugin(tenantScoped);
studentSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
studentSchema.index({ workspaceId: 1, status: 1, name: 1 });
studentSchema.index({ workspaceId: 1, contactId: 1 });
studentSchema.index({ workspaceId: 1, cardKey: 1 }, { partialFilterExpression: { cardKey: { $type: 'string' } } });
studentSchema.index({ workspaceId: 1, name: 1 });
studentSchema.index({ workspaceId: 1, guardianName: 1 });
studentSchema.index({ workspaceId: 1, joinedOn: -1 });
export type StudentDoc = HydratedDocument<InferSchemaType<typeof studentSchema>>;
export const Student = model('EduStudent', studentSchema);

/** A student in a course. A renewal or a next course is a new one. */
const enrolmentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    studentId: { type: id, ref: 'EduStudent', required: true },
    courseId: { type: id, ref: 'EduCourse', required: true },
    batchId: { type: id, ref: 'EduBatch', default: null },
    status: { type: String, enum: ['active', 'completed', 'left'], default: 'active' },
    startedOn: { type: String, required: true },
    endedOn: { type: String, default: null },
    endReason: { type: String, trim: true, maxlength: 300, default: '' },
    /** What was agreed at admission; the bills are made from it. Null = no fee plan. */
    plan: {
      type: new Schema({ fee: Number, discount: Number, discountReason: String, installments: [new Schema({ amount: Number, dueDate: String }, { _id: false })] }, { _id: false }),
      default: null,
    },
    /** False until every bill of the plan exists. */
    billed: { type: Boolean, default: false },
  },
  { timestamps: true },
);
enrolmentSchema.plugin(tenantScoped);
enrolmentSchema.index({ workspaceId: 1, studentId: 1, courseId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
enrolmentSchema.index({ workspaceId: 1, batchId: 1, status: 1 });
enrolmentSchema.index({ workspaceId: 1, startedOn: 1 });
export type EnrolmentDoc = HydratedDocument<InferSchemaType<typeof enrolmentSchema>>;
export const Enrolment = model('EduEnrolment', enrolmentSchema);

/**
 * One admission being made. There are no database transactions, so its key (the enquiry, or
 * the form) fixes the ids up front: a double click or a retry after a crash continues the
 * same admission and never starts a second one.
 */
const admissionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    key: { type: String, required: true },
    studentId: { type: id, required: true },
    enrolmentId: { type: id, required: true },
    lockUntil: { type: Date, default: null },
    done: { type: Boolean, default: false },
  },
  { timestamps: true },
);
admissionSchema.plugin(tenantScoped);
admissionSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
admissionSchema.index({ workspaceId: 1, enrolmentId: 1 });
export type AdmissionDoc = HydratedDocument<InferSchemaType<typeof admissionSchema>>;
export const Admission = model('EduAdmission', admissionSchema);

/** Half day counts half. Leave was allowed beforehand, so it does not count against the student. */
export const MARKS = ['present', 'absent', 'late', 'half_day', 'leave'] as const;
const attendanceSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    batchId: { type: id, ref: 'EduBatch', required: true },
    /** YYYY-MM-DD */
    day: { type: String, required: true },
    marks: { type: [new Schema({ studentId: { type: id, required: true }, status: { type: String, enum: MARKS, required: true } }, { _id: false })], default: [] },
    /** Students whose parent already got the absent message for this day. */
    alerted: { type: [id], default: [] },
    /** Students whose parent was told that the absent message was wrong. */
    corrected: { type: [id], default: [] },
    /** Changes made after the first save. */
    changes: { type: [new Schema({ at: { type: Date, required: true }, studentId: { type: id, required: true }, from: { type: String, default: null }, to: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
    takenBy: { type: String, default: null },
  },
  { timestamps: true },
);
attendanceSchema.plugin(tenantScoped);
attendanceSchema.index({ workspaceId: 1, batchId: 1, day: 1 }, { unique: true });
attendanceSchema.index({ workspaceId: 1, day: 1 });
attendanceSchema.index({ workspaceId: 1, 'marks.studentId': 1, day: 1 });
export const Attendance = model('EduAttendance', attendanceSchema);

const testSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    batchId: { type: id, ref: 'EduBatch', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    day: { type: String, required: true },
    maxMarks: { type: Number, required: true, min: 1, max: 10_000 },
    /** marks null = did not take the test. */
    results: { type: [new Schema({ studentId: { type: id, required: true }, marks: { type: Number, default: null } }, { _id: false })], default: [] },
    /** Whose parent got the current marks. A corrected mark can be sent again. */
    sent: { type: [id], default: [] },
    by: { type: String, default: null },
    subjectId: { type: id, ref: 'EduSubject', default: null },
    /** A paper of an exam (exams/exam.model). Null = a class test of its own. */
    examId: { type: id, ref: 'EduExam', default: null },
    start: { type: String, default: null },
    end: { type: String, default: null },
    room: { type: String, trim: true, maxlength: 60, default: '' },
    passMarks: { type: Number, default: null, min: 0 },
    /** Did not come to the paper, as noted on the day. */
    absent: { type: [id], default: [] },
    /** The result of its exam is published: families see it and the marks are fixed. */
    locked: { type: Boolean, default: false },
    /** Results held back: these students do not see theirs. */
    held: { type: [id], default: [] },
    /** The marks of an online or OMR test (quiz/quiz.model). They change there. */
    quizId: { type: id, ref: 'EduQuiz', default: null },
  },
  { timestamps: true },
);
testSchema.plugin(tenantScoped);
testSchema.index({ workspaceId: 1, examId: 1 });
testSchema.index({ workspaceId: 1, quizId: 1, batchId: 1 }, { unique: true, partialFilterExpression: { quizId: { $type: 'objectId' } } });
testSchema.index({ workspaceId: 1, batchId: 1, day: -1 });
testSchema.index({ workspaceId: 1, 'results.studentId': 1 });
export type TestDoc = HydratedDocument<InferSchemaType<typeof testSchema>>;
export const Test = model('EduTest', testSchema);
/** Tests a family may hear about: class tests, and exam papers once the result is published. Held students are left out by the caller. */
export const ANNOUNCED = { $or: [{ examId: null }, { locked: true }] };
