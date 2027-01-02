import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;
export const EXAM_TYPES = ['unit_test', 'monthly', 'mid_term', 'final', 'mock', 'practical', 'other'] as const;

/**
 * An exam for some batches. Its papers are ordinary tests (education.model Test) with this exam's id, one for
 * each batch and subject, so marks, uploads and the student's history work the same way for both.
 */
const examSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    type: { type: String, enum: EXAM_TYPES, default: 'unit_test' },
    batchIds: { type: [id], required: true },
    /** One of the institute's terms. */
    termId: { type: id, default: null },
    instructions: { type: String, trim: true, maxlength: 2000, default: '' },
    /** draft: only the team; scheduled: families see timetable and admit card; published: and the result. */
    status: { type: String, enum: ['draft', 'scheduled', 'published'], default: 'draft' },
    publishedAt: { type: Date, default: null },
    publishedBy: { type: String, default: null },
    /** The grades at the moment of publishing: a later change of the scale does not change old report cards. */
    grades: { type: [new Schema({ name: String, from: Number }, { _id: false })], default: [] },
    passPercent: { type: Number, default: null },
    /** Results held back, with the reason for the team. */
    held: { type: [new Schema({ studentId: { type: id, required: true }, reason: { type: String, trim: true, maxlength: 200, default: '' }, by: { type: String, default: '' } }, { _id: false })], default: [] },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
examSchema.plugin(tenantScoped);
examSchema.index({ workspaceId: 1, batchIds: 1, createdAt: -1 });
export type ExamDoc = HydratedDocument<InferSchemaType<typeof examSchema>>;
export const Exam = model('EduExam', examSchema);
