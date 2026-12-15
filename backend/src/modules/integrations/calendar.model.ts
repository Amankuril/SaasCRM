import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * Google Calendar for a workspace (one per workspace): appointments booked in the
 * app become events in the chosen calendar, with reminders before they start.
 */
const calendarConnectionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    googleAccountId: { type: Schema.Types.ObjectId, ref: 'GoogleAccount', required: true },
    calendarId: { type: String, required: true, default: 'primary' },
    calendarName: { type: String, default: 'Primary calendar' },
    /** Google popup reminders, minutes before the start. */
    reminderMinutes: { type: [Number], default: [30, 10] },
    whatsappReminder: {
      enabled: { type: Boolean, default: false },
      minutesBefore: { type: Number, default: 30 },
      /** Approved template for customers outside the 24-hour window ({{1}} name, {{2}} service, {{3}} date and time). */
      templateId: { type: Schema.Types.ObjectId, ref: 'MessageTemplate', default: null },
    },
    lastError: { type: String, default: null },
    lastSyncedAt: { type: Date, default: null },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
calendarConnectionSchema.plugin(tenantScoped);
calendarConnectionSchema.index({ workspaceId: 1 }, { unique: true });

export type CalendarConnectionDoc = HydratedDocument<InferSchemaType<typeof calendarConnectionSchema>>;
export const CalendarConnection = model('CalendarConnection', calendarConnectionSchema);
