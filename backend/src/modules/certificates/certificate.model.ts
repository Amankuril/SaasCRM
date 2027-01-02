import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** The institute's own wording. The ones that come with the app are in certificate.service; a row here replaces or adds to them. */
const templateSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    key: { type: String, required: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    title: { type: String, required: true, trim: true, maxlength: 80 },
    body: { type: String, required: true, trim: true, maxlength: 3000 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
templateSchema.plugin(tenantScoped);
templateSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
export const CertificateTemplate = model('EduCertificateTemplate', templateSchema);

/** The register: every certificate that was given out, with the text as it was printed. */
const certificateSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    studentId: { type: id, ref: 'EduStudent', required: true },
    template: { type: String, required: true },
    name: { type: String, required: true },
    title: { type: String, required: true },
    text: { type: String, required: true, maxlength: 4000 },
    day: { type: String, required: true },
    by: { type: String, default: '' },
    /** The PDF, kept with the student's documents. */
    fileId: { type: id, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    /** One per press of the button. */
    key: { type: String, required: true },
  },
  { timestamps: true },
);
certificateSchema.plugin(tenantScoped);
certificateSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
certificateSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
certificateSchema.index({ workspaceId: 1, studentId: 1 });
export type CertificateDoc = HydratedDocument<InferSchemaType<typeof certificateSchema>>;
export const Certificate = model('EduCertificate', certificateSchema);
