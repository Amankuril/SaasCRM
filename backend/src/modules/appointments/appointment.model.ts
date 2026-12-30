import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

// requested: booked online, waiting for the front desk; checked_in: patient arrived.
export const APPOINTMENT_STATUSES = ['requested', 'scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'] as const;
// ai_assistant: booked by the AI agent in chat; flow: a Flow Builder step; manual / api as named.
export const APPOINTMENT_SOURCES = ['ai_assistant', 'flow', 'manual', 'api', 'booking_page', 'calling', 'whatsapp'] as const;

const appointmentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    service: { type: String, required: true, trim: true, maxlength: 120 },
    startAt: { type: Date, required: true },
    durationMinutes: { type: Number, min: 5, max: 24 * 60, default: 30 },
    status: { type: String, enum: APPOINTMENT_STATUSES, default: 'scheduled' },
    source: { type: String, enum: APPOINTMENT_SOURCES, default: 'manual' },
    notes: { type: String, trim: true, maxlength: 2000, default: '' },
    assigneeId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    statusChangedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** The matching Google Calendar event, once synced. */
    googleEventId: { type: String, default: null },
    calendarError: { type: String, default: null },
    /** The times Google last had, to tell a change made in Google from one made here. */
    googleStartAt: { type: Date, default: null },
    googleEndAt: { type: Date, default: null },
    /** When the WhatsApp reminder went out (it is sent once). */
    whatsappReminderAt: { type: Date, default: null },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    serviceId: { type: Schema.Types.ObjectId, ref: 'ClinicService', default: null },
    /** Clinic panel: which family member the visit is for, once known. */
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', default: null },
    branch: { type: String, trim: true, maxlength: 100, default: '' },
    /** Clinic reminders (24 hours and 2 hours before), each sent once. */
    reminder24At: { type: Date, default: null },
    reminder2At: { type: Date, default: null },
    /** When any "before" reminder of the flow last went out. */
    remindedAt: { type: Date, default: null },
    /** Reminders chosen for this appointment; null = every reminder of the flow. */
    reminders: { type: [new Schema({ key: { type: String, required: true }, templateId: { type: Schema.Types.ObjectId, default: null } }, { _id: false })], default: null },
    /** The patient's answer to a reminder. */
    reply: { type: String, enum: ['confirmed', 'cancelled', 'reschedule', null], default: null },
    rescheduledFrom: { type: Date, default: null },
  },
  { timestamps: true },
);
appointmentSchema.plugin(tenantScoped);
appointmentSchema.index({ workspaceId: 1, startAt: 1 });
appointmentSchema.index({ workspaceId: 1, contactId: 1 });
appointmentSchema.index({ workspaceId: 1, patientId: 1 }, { partialFilterExpression: { patientId: { $type: 'objectId' } } });
appointmentSchema.index({ workspaceId: 1, googleEventId: 1 }, { partialFilterExpression: { googleEventId: { $type: 'string' } } });
appointmentSchema.index({ status: 1, startAt: 1, whatsappReminderAt: 1 });
appointmentSchema.index({ workspaceId: 1, doctorId: 1, startAt: 1 });

export type AppointmentDoc = HydratedDocument<InferSchemaType<typeof appointmentSchema>>;
export const Appointment = model('Appointment', appointmentSchema);
