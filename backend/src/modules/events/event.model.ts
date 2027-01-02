import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;
export const EVENT_TYPES = ['event', 'seminar', 'workshop', 'ptm', 'holiday', 'annual_function', 'sports', 'exam', 'admission', 'other'] as const;

const TOLD = { sent: { type: Number, default: 0 }, failed: { type: Number, default: 0 }, reason: { type: String, default: null }, at: { type: Date, default: null } };

/** The institute's calendar. Draft: only the team sees it. */
const eventSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 120 },
    type: { type: String, enum: EVENT_TYPES, default: 'event' },
    from: { type: String, required: true },
    to: { type: String, required: true },
    start: { type: String, default: null },
    end: { type: String, default: null },
    place: { type: String, trim: true, maxlength: 160, default: '' },
    text: { type: String, trim: true, maxlength: 4000, default: '' },
    /** Empty = every batch. */
    batchIds: { type: [id], default: [] },
    branchId: { type: id, default: null },
    /** Whom an invitation goes to: families of these batches, and/or people with an open admission enquiry. */
    families: { type: Boolean, default: true },
    enquiries: { type: Boolean, default: false },
    /** Ask whether they come. */
    rsvp: { type: Boolean, default: false },
    status: { type: String, enum: ['draft', 'published', 'cancelled'], default: 'draft' },
    publishedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    /** What came of the last round of messages. */
    told: { type: new Schema(TOLD, { _id: false }), default: null },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ workspaceId: 1, from: 1 });
export type EventDoc = HydratedDocument<InferSchemaType<typeof eventSchema>>;
export const EduEvent = model('EduEvent', eventSchema);

/** One family or guest of an event: invited, their answer, and whether they came. */
const guestSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    eventId: { type: id, required: true },
    contactId: { type: id, ref: 'Contact', required: true },
    invitedAt: { type: Date, default: null },
    answer: { type: String, enum: ['yes', 'no', null], default: null },
    answeredAt: { type: Date, default: null },
    via: { type: String, enum: ['whatsapp', 'portal', 'staff', null], default: null },
    /** Said no on WhatsApp: a YES in words still counts for a day. */
    mayChange: { type: Boolean, default: false },
    came: { type: Boolean, default: null },
  },
  { timestamps: true },
);
guestSchema.plugin(tenantScoped);
guestSchema.index({ workspaceId: 1, eventId: 1, contactId: 1 }, { unique: true });
guestSchema.index({ workspaceId: 1, contactId: 1, invitedAt: -1 });
export const EventGuest = model('EduEventGuest', guestSchema);

/** Something the families should read: a closure, a reminder, new rules. */
const noticeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 120 },
    text: { type: String, required: true, trim: true, maxlength: 2000 },
    batchIds: { type: [id], default: [] },
    branchId: { type: id, default: null },
    publishedAt: { type: Date, default: null },
    told: { type: new Schema(TOLD, { _id: false }), default: null },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
noticeSchema.plugin(tenantScoped);
noticeSchema.index({ workspaceId: 1, publishedAt: -1 });
export type NoticeDoc = HydratedDocument<InferSchemaType<typeof noticeSchema>>;
export const Notice = model('EduNotice', noticeSchema);

/** Days without classes for a batch, with the reason. */
export async function holidaysOf(workspaceId: unknown, from: string, to: string) {
  const rows = await EduEvent.find({ workspaceId, type: 'holiday', status: 'published', from: { $lte: to }, to: { $gte: from } }).select('title from to batchIds branchId').lean();
  return (day: string, batch: { _id: unknown; branchId?: unknown }): string | null =>
    rows.find((h) => h.from <= day && h.to >= day && (!h.batchIds.length || h.batchIds.some((b) => String(b) === String(batch._id))) && (!h.branchId || String(h.branchId) === String(batch.branchId)))?.title ?? null;
}
