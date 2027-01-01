import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const hoursSchema = new Schema(
  {
    days: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday
    start: { type: String, default: '10:00' },
    end: { type: String, default: '19:00' },
    breakStart: { type: String, default: '' },
    breakEnd: { type: String, default: '' },
  },
  { _id: false },
);

const doctorSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 100 },
    specialty: { type: String, trim: true, maxlength: 100, default: '' },
    branch: { type: String, trim: true, maxlength: 100, default: '' },
    /** Own hours; null = the clinic's hours. */
    hours: { type: hoursSchema, default: null },
    active: { type: Boolean, default: true },
    /** Clinic and Education: the team member who is this doctor or teacher. */
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
doctorSchema.plugin(tenantScoped);
doctorSchema.index({ workspaceId: 1, name: 1 });
doctorSchema.index({ workspaceId: 1, userId: 1 });

export const SERVICE_KINDS = ['other', 'demo', 'counselling', 'parent_meeting'] as const;

const serviceSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    durationMinutes: { type: Number, min: 5, max: 600, default: 30 },
    price: { type: Number, min: 0, default: null },
    /** Doctors who do this service; empty = any doctor. */
    doctorIds: { type: [Schema.Types.ObjectId], default: [] },
    bookable: { type: Boolean, default: true },
    /** parent_meeting: only a registered parent can book it, and only with their child's teacher. */
    kind: { type: String, enum: SERVICE_KINDS, default: 'other' },
    /** Offer payment while booking. Off = pay at the visit. */
    onlinePayment: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
serviceSchema.plugin(tenantScoped);
serviceSchema.index({ workspaceId: 1, name: 1 });

const blockedSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    /** null = the whole clinic (holiday). */
    doctorId: { type: Schema.Types.ObjectId, default: null },
    from: { type: Date, required: true },
    to: { type: Date, required: true },
    reason: { type: String, trim: true, maxlength: 200, default: '' },
  },
  { timestamps: true },
);
blockedSchema.plugin(tenantScoped);
blockedSchema.index({ workspaceId: 1, from: 1, to: 1 });

const reminderSchema = new Schema({ enabled: { type: Boolean, default: false }, templateId: { type: Schema.Types.ObjectId, default: null } }, { _id: false });

const settingsSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    bookingEnabled: { type: Boolean, default: false },
    /** Online bookings wait for the front desk to accept them. */
    requireApproval: { type: Boolean, default: false },
    hours: { type: hoursSchema, default: () => ({}) },
    slotMinutes: { type: Number, min: 5, max: 240, default: 15 },
    noticeMinutes: { type: Number, min: 0, max: 7 * 24 * 60, default: 60 },
    maxDaysAhead: { type: Number, min: 1, max: 180, default: 30 },
    /** Patients at the same time when no doctors are set up. */
    parallel: { type: Number, min: 1, max: 50, default: 1 },
    /** Customers can move or cancel until this many minutes before. */
    changeCutoffMinutes: { type: Number, min: 0, max: 7 * 24 * 60, default: 0 },
    language: { type: String, enum: ['en', 'hi', 'hinglish'], default: 'en' },
    /** BOOK, DEMO and APPOINTMENT on WhatsApp start a booking when no keyword rule or flow answers them. */
    chatKeywords: { type: Boolean, default: true },
    intro: { type: String, trim: true, maxlength: 500, default: '' },
    address: { type: String, trim: true, maxlength: 300, default: '' },
    reminder24h: { type: reminderSchema, default: () => ({}) },
    reminder2h: { type: reminderSchema, default: () => ({}) },
    /** WhatsApp message after a booking or change made outside the chat (booking page, team, Google). */
    confirmation: { type: reminderSchema, default: () => ({}) },
    /** Held while a booking is written, so one time is never given to two customers. */
    bookingLockUntil: { type: Date, default: null },
    /** Lead status in Calling/RMDialer when the appointment changes. Empty = leave it. */
    statusMap: {
      booked: { type: String, default: 'Qualified' },
      completed: { type: String, default: 'Clinic' },
      noShow: { type: String, default: 'Follow-Up' },
      cancelled: { type: String, default: '' },
    },
  },
  { timestamps: true },
);
settingsSchema.plugin(tenantScoped);
settingsSchema.index({ workspaceId: 1 }, { unique: true });

export type DoctorDoc = HydratedDocument<InferSchemaType<typeof doctorSchema>>;
export type ClinicServiceDoc = HydratedDocument<InferSchemaType<typeof serviceSchema>>;
export type BookingSettingsDoc = HydratedDocument<InferSchemaType<typeof settingsSchema>>;
export type Hours = InferSchemaType<typeof hoursSchema>;
export const Doctor = model('Doctor', doctorSchema);
export const ClinicService = model('ClinicService', serviceSchema);
export const BlockedSlot = model('BlockedSlot', blockedSchema);
export const BookingSettings = model('BookingSettings', settingsSchema);
