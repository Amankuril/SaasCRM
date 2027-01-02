import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** booked / rescheduled / cancelled: sent when that happens. before: sent some minutes before the appointment. */
export const STEP_KINDS = ['booked', 'rescheduled', 'cancelled', 'before'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

const stepSchema = new Schema(
  {
    key: { type: String, required: true, maxlength: 20 },
    kind: { type: String, enum: STEP_KINDS, required: true },
    /** Only for "before". */
    minutes: { type: Number, min: 0, max: 30 * 24 * 60, default: 0 },
    enabled: { type: Boolean, default: true },
    /** Approved template: works at any time. */
    templateId: { type: Schema.Types.ObjectId, default: null },
    /** Own words, for customers who wrote in the last 24 hours. */
    text: { type: String, trim: true, maxlength: 900, default: '' },
  },
  { _id: false },
);

/** The messages around an appointment. One per workspace, separate from Flow Builder flows. */
const reminderFlowSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    active: { type: Boolean, default: false },
    steps: { type: [stepSchema], default: [] },
  },
  { timestamps: true },
);
reminderFlowSchema.plugin(tenantScoped);
reminderFlowSchema.index({ workspaceId: 1 }, { unique: true });
reminderFlowSchema.index({ active: 1 });

/** One line per message the flow sent, or why it did not. */
const reminderLogSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    appointmentId: { type: Schema.Types.ObjectId, required: true },
    contactId: { type: Schema.Types.ObjectId, required: true },
    stepKey: { type: String, required: true },
    kind: { type: String, enum: STEP_KINDS, required: true },
    minutes: { type: Number, default: 0 },
    /** Claims the send: the same step never goes out twice for the same appointment time. */
    dedupe: { type: String, required: true },
    service: { type: String, default: '' },
    startAt: { type: Date, required: true },
    status: { type: String, enum: ['queued', 'skipped', 'failed'], default: 'queued' },
    reason: { type: String, default: '', maxlength: 300 },
    attempts: { type: Number, default: 1 },
    /** A failed reminder is tried again then; null = no more tries. */
    retryAt: { type: Date, default: null },
    /** Delivery status is read from this message. */
    messageId: { type: Schema.Types.ObjectId, default: null },
  },
  { timestamps: true },
);
reminderLogSchema.plugin(tenantScoped);
reminderLogSchema.index({ workspaceId: 1, appointmentId: 1, dedupe: 1 }, { unique: true });
reminderLogSchema.index({ workspaceId: 1, createdAt: -1 });
reminderLogSchema.index({ retryAt: 1 }, { partialFilterExpression: { retryAt: { $type: 'date' } } });

export type ReminderStep = InferSchemaType<typeof stepSchema>;
export type ReminderLogDoc = HydratedDocument<InferSchemaType<typeof reminderLogSchema>>;
export type ReminderFlowDoc = HydratedDocument<InferSchemaType<typeof reminderFlowSchema>>;
export const ReminderFlow = model('ReminderFlow', reminderFlowSchema);
export const ReminderLog = model('ReminderLog', reminderLogSchema);
