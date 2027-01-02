import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** Message templates chosen for panel messages, used when the customer has not written in the last 24 hours. */
const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    // Message key -> template id.
    templates: { type: Map, of: Schema.Types.ObjectId, default: () => new Map() },
    // Message keys the business switched off.
    off: { type: [String], default: [] },
    // Google review link, the same for everyone.
    reviewUrl: { type: String, default: '', maxlength: 500 },
  },
  { timestamps: true },
);
settingsSchema.plugin(tenantScoped);
export const PanelSettings = model('PanelSettings', settingsSchema);

/** Student documents, prescriptions and reports. Never public: downloads go through the signed-in API. */
const privateFileSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    gridId: { type: Schema.Types.ObjectId, required: true },
    // clinical files (prescriptions, reports) need clinical:view.
    // academic: study material, homework and notices (ownerId is that record); homework: what a student handed in.
    scope: { type: String, enum: ['student', 'patient', 'clinical', 'staff', 'academic', 'homework'], required: true },
    /** The student or patient it belongs to. */
    ownerId: { type: Schema.Types.ObjectId, required: true },
    /** Clinic: the visit it was added in. */
    visitId: { type: Schema.Types.ObjectId, default: null },
    label: { type: String, trim: true, maxlength: 100, default: '' },
    /** A student document (a certificate, for example) the family may open in the portal. */
    shared: { type: Boolean, default: false },
    name: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
privateFileSchema.plugin(tenantScoped);
privateFileSchema.index({ workspaceId: 1, ownerId: 1, createdAt: -1 });
export type PrivateFileDoc = HydratedDocument<InferSchemaType<typeof privateFileSchema>>;
export const PrivateFile = model('PrivateFile', privateFileSchema);
