import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** What the ad platforms may hear about a lead: neutral steps, never a treatment, course or doctor. */
export const LEAD_STEPS = ['lead', 'qualified', 'booked', 'converted'] as const;
export type LeadStep = (typeof LEAD_STEPS)[number];
export const SYNC_PLATFORMS = ['meta', 'google', 'whatsapp'] as const;
export type SyncPlatform = (typeof SYNC_PLATFORMS)[number];

const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    meta: {
      enabled: { type: Boolean, default: false },
      // The dataset (pixel) in Meta Events Manager that receives the events.
      datasetId: { type: String, default: null },
      datasetName: { type: String, default: null },
    },
    google: {
      enabled: { type: Boolean, default: false },
      // Google Ads conversion action ids, one per step; a step without one is not sent.
      actions: { qualified: { type: String, default: null }, booked: { type: String, default: null }, converted: { type: String, default: null } },
    },
    /** Click-to-WhatsApp ads: the dataset belongs to the WhatsApp Business Account. */
    whatsapp: { enabled: { type: Boolean, default: false }, datasetId: { type: String, default: null }, wabaId: { type: String, default: null } },
    /** The business confirmed that its lead forms ask people for permission to share their details for ad measurement. */
    formConsent: { type: Boolean, default: false },
    /** When the owner confirmed that people are told their details may be used for ad measurement. */
    confirmedAt: { type: Date, default: null },
    /** Pipeline stage key -> step. Null: the defaults of the panel. */
    mapping: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, minimize: false },
);
settingsSchema.plugin(tenantScoped);
export type LeadSyncSettingsDoc = HydratedDocument<InferSchemaType<typeof settingsSchema>>;
export const LeadSyncSettings = model('LeadSyncSettings', settingsSchema);

/**
 * waiting -> sending -> sent, or `checking` while Google works through what it received.
 * skipped: deliberately not sent. failed: tried, and given up.
 */
export const LEAD_EVENT_STATUSES = ['waiting', 'sending', 'checking', 'sent', 'skipped', 'failed'] as const;
export type LeadEventStatus = (typeof LEAD_EVENT_STATUSES)[number];

/** The outbox: one row per platform, lead and step. */
const eventSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    platform: { type: String, enum: SYNC_PLATFORMS, required: true },
    step: { type: String, enum: LEAD_STEPS, required: true },
    /** Also sent along, so a repeat is dropped by the platform too. */
    eventId: { type: String, required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    /** Its answer was lost, so it may be counted already. Never sent again: Meta does not drop repeats for WhatsApp. */
    unclear: { type: Boolean, default: false },
    /** FbLead, GoogleAdsLead, or the WhatsApp message that came from the ad; null for a Google click saved with a website lead. */
    leadId: { type: Schema.Types.ObjectId, default: null },
    leadAt: { type: Date, required: true },
    occurredAt: { type: Date, required: true },
    status: { type: String, enum: LEAD_EVENT_STATUSES, default: 'waiting' },
    reason: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    nextAt: { type: Date, required: true },
    lockedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    /** Paise, read when it is sent. */
    value: { type: Number, default: null },
    currency: { type: String, default: null },
    requestId: { type: String, default: null },
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ workspaceId: 1, platform: 1, eventId: 1 }, { unique: true });
eventSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
eventSchema.index({ workspaceId: 1, contactId: 1 });
eventSchema.index({ status: 1, nextAt: 1 });
export type LeadEventDoc = HydratedDocument<InferSchemaType<typeof eventSchema>>;
export const LeadEvent = model('LeadEvent', eventSchema);

export const JUNK_REASONS = ['wrong_number', 'fake', 'not_interested', 'other_area', 'job_seeker', 'spam', 'other'] as const;

/** What the CRM knows about the quality of an online lead, on top of the contact. */
const qualitySchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    junk: { type: Boolean, default: false },
    junkReason: { type: String, enum: [...JUNK_REASONS, null], default: null },
    junkNote: { type: String, trim: true, maxlength: 200, default: '' },
    junkAt: { type: Date, default: null },
    junkBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // First time each step was reached. Kept when the lead is lost later.
    reached: { qualified: { type: Date, default: null }, booked: { type: Date, default: null }, converted: { type: Date, default: null } },
    // The ad click that brought a website lead.
    click: {
      gclid: { type: String, default: null },
      gbraid: { type: String, default: null },
      wbraid: { type: String, default: null },
      utmSource: { type: String, default: null },
      utmMedium: { type: String, default: null },
      utmCampaign: { type: String, default: null },
      at: { type: Date, default: null },
    },
  },
  { timestamps: true },
);
qualitySchema.plugin(tenantScoped);
qualitySchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
qualitySchema.index({ workspaceId: 1, 'click.at': -1 });
export const LeadQuality = model('LeadQuality', qualitySchema);

/** Cost-per-lead limits. Money in the smallest unit of the ad account's currency. */
const guardSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    enabled: { type: Boolean, default: false },
    /** A second switch: without it the owner is only told. */
    autoPause: { type: Boolean, default: false },
    limit: { type: Number, default: null, min: 1 },
    days: { type: Number, default: 7, min: 1, max: 30 },
    /** Own limits, keyed "meta:<id>" or "google:<id>". */
    campaigns: { type: [new Schema({ key: { type: String, required: true }, name: { type: String, default: '' }, limit: { type: Number, required: true, min: 1 } }, { _id: false })], default: [] },
    checkedAt: { type: Date, default: null },
    error: { type: String, default: null },
  },
  { timestamps: true },
);
guardSchema.plugin(tenantScoped);
export type AdGuardDoc = HydratedDocument<InferSchemaType<typeof guardSchema>>;
export const AdGuard = model('AdGuard', guardSchema);

/** One alert per campaign and day. */
const alertSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    key: { type: String, required: true },
    day: { type: String, required: true },
    name: { type: String, required: true },
    platform: { type: String, enum: SYNC_PLATFORMS, required: true },
    spend: { type: Number, required: true },
    leads: { type: Number, required: true },
    limit: { type: Number, required: true },
    days: { type: Number, required: true },
    currency: { type: String, required: true },
    pause: { type: String, enum: ['off', 'done', 'failed'], default: 'off' },
    pauseError: { type: String, default: null },
    emailedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
alertSchema.plugin(tenantScoped);
alertSchema.index({ workspaceId: 1, key: 1, day: 1 }, { unique: true });
alertSchema.index({ workspaceId: 1, createdAt: -1 });
export type AdAlertDoc = HydratedDocument<InferSchemaType<typeof alertSchema>>;
export const AdAlert = model('AdAlert', alertSchema);

/** Two or three ads of one campaign, compared by what became of their leads. Only looks; never changes an ad. */
const adTestSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 100 },
    adAccountId: { type: String, required: true },
    campaignId: { type: String, required: true },
    campaignName: { type: String, default: '' },
    ads: { type: [new Schema({ id: { type: String, required: true }, name: { type: String, default: '' } }, { _id: false })], required: true },
    /** Calendar days of the workspace. */
    from: { type: String, required: true },
    to: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
adTestSchema.plugin(tenantScoped);
adTestSchema.index({ workspaceId: 1, createdAt: -1 });
export type AdTestDoc = HydratedDocument<InferSchemaType<typeof adTestSchema>>;
export const AdTest = model('AdTest', adTestSchema);

export const RETARGET_KINDS = ['form_dropoff', 'no_show'] as const;
export type RetargetKind = (typeof RETARGET_KINDS)[number];

/** An audience at Meta that we keep up to date. */
const retargetSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    kind: { type: String, enum: RETARGET_KINDS, required: true },
    enabled: { type: Boolean, default: false },
    days: { type: Number, default: 90 },
    /** The owner confirmed that these people agreed to be reached with ads. */
    confirmedAt: { type: Date, default: null },
    adAccountId: { type: String, default: null },
    metaId: { type: String, default: null },
    forms: { type: Number, default: 0 },
    syncedAt: { type: Date, default: null },
    error: { type: String, default: null },
    lockedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
retargetSchema.plugin(tenantScoped);
retargetSchema.index({ workspaceId: 1, kind: 1 }, { unique: true });
export type RetargetDoc = HydratedDocument<InferSchemaType<typeof retargetSchema>>;
export const RetargetAudience = model('RetargetAudience', retargetSchema);

/**
 * Whose phone (hashed) Meta may have. Deliberately without the contact: the row must
 * outlive an erased contact until Meta confirmed the removal, and then it goes.
 */
const memberSchema = new Schema({ workspaceId: workspaceIdField, metaId: { type: String, required: true }, hash: { type: String, required: true }, confirmed: { type: Boolean, default: false } }, { timestamps: true });
memberSchema.plugin(tenantScoped);
memberSchema.index({ workspaceId: 1, metaId: 1, hash: 1 }, { unique: true });
export const RetargetMember = model('RetargetMember', memberSchema);

/** What each sync did, in numbers only. */
const runSchema = new Schema(
  { workspaceId: workspaceIdField, kind: { type: String, enum: RETARGET_KINDS, required: true }, added: { type: Number, default: 0 }, removed: { type: Number, default: 0 }, total: { type: Number, default: 0 }, error: { type: String, default: null }, by: { type: String, default: null } },
  { timestamps: true },
);
runSchema.plugin(tenantScoped);
runSchema.index({ workspaceId: 1, createdAt: -1 });
export const RetargetRun = model('RetargetRun', runSchema);
