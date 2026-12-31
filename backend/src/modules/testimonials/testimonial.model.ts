import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const answerSchema = new Schema({ given: { type: Boolean, required: true }, name: { type: Boolean, default: false }, photo: { type: Boolean, default: false }, at: { type: Date, required: true }, by: { type: String, default: null } }, { _id: false });

/** What a student, parent or patient said about the business, and what they allow it to be used for. */
const testimonialSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    subjectType: { type: String, enum: ['student', 'patient'], required: true },
    subjectId: { type: Schema.Types.ObjectId, required: true },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    /** YYYY-MM-DD */
    saidOn: { type: String, required: true },
    recordedBy: { type: String, default: null },
    /** Every answer about permission, the latest last. `given`: the words may be shown; name and photo are asked on their own. */
    permissions: { type: [answerSchema], default: [] },
  },
  { timestamps: true },
);
testimonialSchema.plugin(tenantScoped);
testimonialSchema.index({ workspaceId: 1, subjectId: 1, createdAt: -1 });
export type TestimonialDoc = HydratedDocument<InferSchemaType<typeof testimonialSchema>>;
export const Testimonial = model('Testimonial', testimonialSchema);
