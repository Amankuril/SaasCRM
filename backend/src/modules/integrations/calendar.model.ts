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
    /** Other events in this calendar close those times for booking. */
    blockBusy: { type: Boolean, default: true },
    /** Google emails an invitation to customers whose email is known. */
    inviteCustomers: { type: Boolean, default: false },
    /** Reading changes made in Google: where the last read stopped. */
    syncToken: { type: String, default: null },
    lastPulledAt: { type: Date, default: null },
    fullPullAt: { type: Date, default: null },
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

/** Times taken by the owner's own Google Calendar events (only the times are kept). */
const calendarBusySchema = new Schema({
  workspaceId: workspaceIdField,
  eventId: { type: String, required: true },
  from: { type: Date, required: true },
  to: { type: Date, required: true },
});
calendarBusySchema.plugin(tenantScoped);
calendarBusySchema.index({ workspaceId: 1, eventId: 1 }, { unique: true });
calendarBusySchema.index({ workspaceId: 1, from: 1, to: 1 });
export const CalendarBusy = model('CalendarBusy', calendarBusySchema);
