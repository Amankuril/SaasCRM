import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

const subjectSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    code: { type: String, trim: true, maxlength: 20, default: '' },
    /** Taught in these courses (classes). Empty = in all. */
    courseIds: { type: [id], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
subjectSchema.plugin(tenantScoped);
subjectSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
export type SubjectDoc = HydratedDocument<InferSchemaType<typeof subjectSchema>>;
export const Subject = model('EduSubject', subjectSchema);

export const MATERIAL_KINDS = ['notes', 'pdf', 'video', 'ebook', 'link', 'other'] as const;
/** Notes, files and links for some batches. Files are PrivateFiles with this record as owner. Families see published ones only. */
const materialSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 160 },
    kind: { type: String, enum: MATERIAL_KINDS, default: 'notes' },
    subjectId: { type: id, default: null },
    chapter: { type: String, trim: true, maxlength: 120, default: '' },
    text: { type: String, trim: true, maxlength: 10_000, default: '' },
    url: { type: String, trim: true, maxlength: 1000, default: '' },
    batchIds: { type: [id], required: true },
    publishedAt: { type: Date, default: null },
    userId: { type: id, required: true },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
materialSchema.plugin(tenantScoped);
materialSchema.index({ workspaceId: 1, batchIds: 1, createdAt: -1 });
export type MaterialDoc = HydratedDocument<InferSchemaType<typeof materialSchema>>;
export const Material = model('EduMaterial', materialSchema);

/** Who opened what in the portal, and how often. */
const openSchema = new Schema({ workspaceId: workspaceIdField, materialId: { type: id, required: true }, studentId: { type: id, required: true }, times: { type: Number, default: 0 }, firstAt: { type: Date, required: true }, lastAt: { type: Date, required: true } });
openSchema.plugin(tenantScoped);
openSchema.index({ workspaceId: 1, materialId: 1, studentId: 1 }, { unique: true });
export const MaterialOpen = model('EduMaterialOpen', openSchema);

const homeworkSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 160 },
    text: { type: String, trim: true, maxlength: 10_000, default: '' },
    subjectId: { type: id, default: null },
    batchIds: { type: [id], required: true },
    /** Last day, YYYY-MM-DD. */
    dueOn: { type: String, required: true },
    /** Null = not marked with points. */
    maxMarks: { type: Number, default: null, min: 1 },
    publishedAt: { type: Date, default: null },
    userId: { type: id, required: true },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
homeworkSchema.plugin(tenantScoped);
homeworkSchema.index({ workspaceId: 1, batchIds: 1, dueOn: -1 });
export type HomeworkDoc = HydratedDocument<InferSchemaType<typeof homeworkSchema>>;
export const Homework = model('EduHomework', homeworkSchema);

/** One student's work. Made when it is handed in, or when a teacher notes it was handed in on paper. */
const submissionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    homeworkId: { type: id, required: true },
    studentId: { type: id, required: true },
    text: { type: String, trim: true, maxlength: 10_000, default: '' },
    /** redo: given back to do again. */
    status: { type: String, enum: ['submitted', 'checked', 'redo'], default: 'submitted' },
    via: { type: String, enum: ['portal', 'paper'], default: 'portal' },
    submittedAt: { type: Date, required: true },
    late: { type: Boolean, default: false },
    marks: { type: Number, default: null, min: 0 },
    feedback: { type: String, trim: true, maxlength: 2000, default: '' },
    checkedBy: { type: String, default: null },
    checkedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
submissionSchema.plugin(tenantScoped);
submissionSchema.index({ workspaceId: 1, homeworkId: 1, studentId: 1 }, { unique: true });
submissionSchema.index({ workspaceId: 1, studentId: 1 });
export type SubmissionDoc = HydratedDocument<InferSchemaType<typeof submissionSchema>>;
export const Submission = model('EduSubmission', submissionSchema);

/** One class on one date that is different from the weekly timetable. */
const changeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    batchId: { type: id, required: true },
    day: { type: String, required: true },
    kind: { type: String, enum: ['cancelled', 'changed', 'extra'], required: true },
    /** The regular class it is about. Null = an extra class. */
    slotStart: { type: String, default: null },
    start: { type: String, required: true },
    end: { type: String, required: true },
    subjectId: { type: id, default: null },
    teacherId: { type: id, default: null },
    room: { type: String, trim: true, maxlength: 60, default: '' },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    by: { type: String, default: '' },
    /** When the families were told. */
    toldAt: { type: Date, default: null },
  },
  { timestamps: true },
);
changeSchema.plugin(tenantScoped);
changeSchema.index({ workspaceId: 1, day: 1, batchId: 1 });
export type ChangeDoc = HydratedDocument<InferSchemaType<typeof changeSchema>>;
export const TimetableChange = model('EduTimetableChange', changeSchema);

/** What a teacher wants the family to know. */
const remarkSchema = new Schema({ workspaceId: workspaceIdField, studentId: { type: id, required: true }, text: { type: String, required: true, trim: true, maxlength: 1000 }, userId: { type: id, required: true }, by: { type: String, default: '' } }, { timestamps: true });
remarkSchema.plugin(tenantScoped);
remarkSchema.index({ workspaceId: 1, studentId: 1, createdAt: -1 });
export const Remark = model('EduRemark', remarkSchema);
