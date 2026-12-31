import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const consentSchema = new Schema({ given: { type: Boolean, required: true }, at: { type: Date, required: true }, byUserId: { type: Schema.Types.ObjectId, default: null }, byName: { type: String, default: null }, note: { type: String, default: '', maxlength: 300 } }, { _id: false });

/** One person treated here. A family shares the contact (phone number); each member has an own number. */
const patientSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    /** Kept here too, so the record survives when the contact is deleted. */
    phoneE164: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** To the person whose phone it is: Self, Wife, Son… */
    relation: { type: String, trim: true, maxlength: 40, default: '' },
    gender: { type: String, enum: ['', 'female', 'male', 'other'], default: '' },
    /** YYYY-MM-DD */
    birthDate: { type: String, default: null },
    address: { type: String, trim: true, maxlength: 300, default: '' },
    /** Every answer about consent, the latest last. */
    consents: { type: [consentSchema], default: [] },
    /** The patient who sent them, and when that was noted. */
    referredBy: { type: Schema.Types.ObjectId, ref: 'Patient', default: null },
    referredAt: { type: Date, default: null },
    archived: { type: Boolean, default: false },
    // Clinical: only for clinical:view.
    allergies: { type: String, trim: true, maxlength: 1000, default: '' },
    clinicalNotes: { type: String, trim: true, maxlength: 5000, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
patientSchema.plugin(tenantScoped);
patientSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
patientSchema.index({ workspaceId: 1, contactId: 1 });
patientSchema.index({ workspaceId: 1, archived: 1, name: 1 });
patientSchema.index({ workspaceId: 1, phoneE164: 1 });
patientSchema.index({ workspaceId: 1, referredBy: 1 });
export type PatientDoc = HydratedDocument<InferSchemaType<typeof patientSchema>>;
export const Patient = model('Patient', patientSchema);

export const VISIT_STATUSES = ['waiting', 'with_doctor', 'done', 'left'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

/** A patient who came in: the place in the queue and, once seen, what the doctor wrote. */
const visitSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    /** null = walk-in. */
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', default: null },
    service: { type: String, trim: true, maxlength: 120, default: '' },
    /** Calendar day in the workspace's timezone; tokens start at 1 every day for every doctor. */
    day: { type: String, required: true },
    token: { type: Number, required: true },
    status: { type: String, enum: VISIT_STATUSES, default: 'waiting' },
    arrivedAt: { type: Date, required: true },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    // Clinical: only for clinical:view.
    notes: { type: String, trim: true, maxlength: 5000, default: '' },
    diagnosis: { type: String, trim: true, maxlength: 1000, default: '' },
    plan: { type: String, trim: true, maxlength: 5000, default: '' },
    /** YYYY-MM-DD the patient should come back. */
    nextVisit: { type: String, default: null },
    /** Came back, or the team took it off the recall list. */
    recallClosed: { type: Boolean, default: false },
    /** Messages sent about this visit; written before sending, so two clicks send one. */
    messages: { type: [new Schema({ key: { type: String, required: true }, at: { type: Date, required: true }, by: { type: String, default: null } })], default: [] },
  },
  { timestamps: true },
);
visitSchema.plugin(tenantScoped);
visitSchema.index({ workspaceId: 1, day: 1, doctorId: 1, token: 1 }, { unique: true });
visitSchema.index({ workspaceId: 1, appointmentId: 1 }, { unique: true, partialFilterExpression: { appointmentId: { $type: 'objectId' } } });
visitSchema.index({ workspaceId: 1, patientId: 1, arrivedAt: -1 });
visitSchema.index({ workspaceId: 1, doctorId: 1 });
visitSchema.index({ workspaceId: 1, recallClosed: 1, nextVisit: 1 });
export type VisitDoc = HydratedDocument<InferSchemaType<typeof visitSchema>>;
export const Visit = model('Visit', visitSchema);

/** A package on the price list. */
const planSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sessions: { type: Number, required: true, min: 1, max: 200 },
    /** Smallest currency unit. */
    price: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
planSchema.plugin(tenantScoped);
planSchema.index({ workspaceId: 1, name: 1 });
export const PackagePlan = model('PackagePlan', planSchema);

/** A package a patient bought. `used` always equals the number of `uses`. */
const soldSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    name: { type: String, required: true },
    total: { type: Number, required: true, min: 1 },
    used: { type: Number, default: 0, min: 0 },
    uses: { type: [new Schema({ key: { type: String, required: true }, visitId: { type: Schema.Types.ObjectId, default: null }, at: { type: Date, required: true }, by: { type: String, default: null } })], default: [] },
    invoiceId: { type: Schema.Types.ObjectId, default: null },
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  },
  { timestamps: true },
);
soldSchema.plugin(tenantScoped);
soldSchema.index({ workspaceId: 1, patientId: 1 });
soldSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
export type PatientPackageDoc = HydratedDocument<InferSchemaType<typeof soldSchema>>;
export const PatientPackage = model('PatientPackage', soldSchema);

/** What a clinic notes about a lead on top of the contact. */
const leadSchema = new Schema({ workspaceId: workspaceIdField, contactId: { type: Schema.Types.ObjectId, required: true }, lostReason: { type: String, trim: true, maxlength: 200, default: '' }, referredBy: { type: Schema.Types.ObjectId, ref: 'Patient', default: null }, referredAt: { type: Date, default: null } }, { timestamps: true });
leadSchema.plugin(tenantScoped);
leadSchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
leadSchema.index({ workspaceId: 1, referredBy: 1 });
export const ClinicLead = model('ClinicLead', leadSchema);
