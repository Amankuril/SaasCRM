import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    /** Links to call recordings older than this are removed. null = kept. */
    recordingDays: { type: Number, default: null },
    /** A patient's record cannot be deleted for this long after the last visit. 0 = no wait. */
    medicalYears: { type: Number, default: 3 },
  },
  { timestamps: true },
);
settingsSchema.plugin(tenantScoped);
export const PrivacySettings = model('PrivacySettings', settingsSchema);

/** portal: the parent answered after signing in with a code sent to their own number. */
export const CONSENT_METHODS = ['signed_form', 'in_person', 'phone', 'whatsapp', 'email', 'portal'] as const;

/** A parent's yes or no for a student under 18. Never edited: a change of mind is a new line, and the latest counts. */
const consentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    studentId: { type: id, required: true },
    given: { type: Boolean, required: true },
    at: { type: Date, required: true },
    guardianName: { type: String, required: true, trim: true, maxlength: 120 },
    relation: { type: String, trim: true, maxlength: 40, default: '' },
    method: { type: String, enum: CONSENT_METHODS, required: true },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    byUserId: { type: id, default: null },
    byName: { type: String, default: null },
  },
  { timestamps: true },
);
consentSchema.plugin(tenantScoped);
consentSchema.index({ workspaceId: 1, studentId: 1, _id: -1 });
export const ParentConsent = model('ParentConsent', consentSchema);

export const SUBJECT_KINDS = ['contact', 'student', 'patient'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/** A request to delete one person's data, done only after an owner or admin approves it. */
const requestSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    kind: { type: String, enum: SUBJECT_KINDS, required: true },
    subjectId: { type: id, required: true },
    /** The person's name while it waits; a neutral one ("Student #12") once deleted. */
    label: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    status: { type: String, enum: ['pending', 'running', 'done', 'rejected', 'cancelled'], default: 'pending' },
    /** The subject while the request is open: one at a time. */
    openKey: { type: String, default: null },
    requestedBy: { type: id, required: true },
    requestedByName: { type: String, default: '' },
    startedAt: { type: Date, default: null },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    decisionNote: { type: String, trim: true, maxlength: 300, default: '' },
    /** What was deleted and what was kept, in words and numbers only. */
    deleted: { type: [String], default: [] },
    kept: { type: [String], default: [] },
  },
  { timestamps: true },
);
requestSchema.plugin(tenantScoped);
requestSchema.index({ workspaceId: 1, openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
requestSchema.index({ workspaceId: 1, createdAt: -1 });
export type PrivacyRequestDoc = HydratedDocument<InferSchemaType<typeof requestSchema>>;
export const PrivacyRequest = model('PrivacyRequest', requestSchema);
