import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * A Facebook Page the connected login manages. Subscribing it (POST
 * /{page_id}/subscribed_apps, field "leadgen") makes Meta send its Instant Form
 * leads to our webhook. The page token is stored encrypted: lead reads use it.
 */
const pageSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    pageId: { type: String, required: true },
    name: { type: String, default: '' },
    pageTokenEnc: { type: String, default: null, select: false },
    leadgenSubscribed: { type: Boolean, default: false },
    subscribedAt: { type: Date, default: null },
    // Comments and messages of the Page reach us (social module). One workspace per Page may switch this on.
    socialActive: { type: Boolean, default: false },
    igId: { type: String, default: null },
    igUsername: { type: String, default: null },
    // Gone from the login's page list on the last refresh.
    missing: { type: Boolean, default: false },
  },
  { timestamps: true },
);
pageSchema.plugin(tenantScoped);
pageSchema.index({ workspaceId: 1, pageId: 1 }, { unique: true });
// Webhook routing: which workspaces want this page's leads.
pageSchema.index({ pageId: 1, leadgenSubscribed: 1 });
pageSchema.index({ pageId: 1 }, { unique: true, partialFilterExpression: { socialActive: true }, name: 'one_social_workspace' });
pageSchema.index({ igId: 1, socialActive: 1 });

export type FbPageDoc = HydratedDocument<InferSchemaType<typeof pageSchema>>;
export const FbPage = model('FbPage', pageSchema);

export const LEAD_FORM_MODES = ['auto', 'draft', 'off'] as const;
export type LeadFormMode = (typeof LEAD_FORM_MODES)[number];

/**
 * An Instant Form and what to do with its leads: `auto` sends the chosen
 * approved template right away, `draft` puts the AI draft in the Team Inbox for
 * a person to approve, `off` only creates the contact.
 */
const formSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    formId: { type: String, required: true },
    pageId: { type: String, default: null },
    name: { type: String, default: '' },
    status: { type: String, default: null }, // Meta: ACTIVE, ARCHIVED…
    mode: { type: String, enum: LEAD_FORM_MODES, default: 'draft' },
    templateId: { type: Schema.Types.ObjectId, ref: 'MessageTemplate', default: null },
    // One value per template body variable; {first_name}, {name}, {form} and {business} are filled per lead.
    bodyParams: { type: [String], default: [] },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
formSchema.plugin(tenantScoped);
formSchema.index({ workspaceId: 1, formId: 1 }, { unique: true });

export type FbLeadFormDoc = HydratedDocument<InferSchemaType<typeof formSchema>>;
export const FbLeadForm = model('FbLeadForm', formSchema);

export const LEAD_STATUSES = ['received', 'processing', 'done', 'failed'] as const;
export const LEAD_AI_STATUSES = ['pending', 'done', 'no_credits', 'failed'] as const;
export const LEAD_WA_STATUSES = ['none', 'draft', 'queued', 'spam', 'no_phone', 'opted_out', 'no_template', 'off', 'failed'] as const;
export type LeadWaStatus = (typeof LEAD_WA_STATUSES)[number];

/** One Instant Form submission, its AI clean-up and its WhatsApp follow-up. */
const leadSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    leadgenId: { type: String, required: true },
    pageId: { type: String, default: null },
    formId: { type: String, default: null },
    adId: { type: String, default: null },
    adName: { type: String, default: null },
    campaignName: { type: String, default: null },
    campaignId: { type: String, default: null },
    adsetId: { type: String, default: null },
    // Where the form was shown: "fb" or "ig".
    platform: { type: String, default: null },
    // Meta's answers as sent: [{ name, values: [] }].
    fieldData: { type: Schema.Types.Mixed, default: null },
    leadCreatedAt: { type: Date, default: null },
    isTest: { type: Boolean, default: false },
    status: { type: String, enum: LEAD_STATUSES, default: 'received' },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    // AI step (or the plain clean-up when no AI credits are left).
    aiStatus: { type: String, enum: LEAD_AI_STATUSES, default: 'pending' },
    name: { type: String, default: null },
    email: { type: String, default: null },
    normalizedPhone: { type: String, default: null },
    language: { type: String, default: null }, // ISO 639-1, e.g. "hi"
    languageName: { type: String, default: null },
    spam: { type: Boolean, default: null },
    spamReason: { type: String, default: null },
    qualityScore: { type: Number, default: null },
    qualityReason: { type: String, default: null },
    aiDraft: { type: String, default: null },
    // WhatsApp follow-up.
    waStatus: { type: String, enum: LEAD_WA_STATUSES, default: 'none' },
    waError: { type: String, default: null },
    messageId: { type: Schema.Types.ObjectId, ref: 'Message', default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
leadSchema.plugin(tenantScoped);
leadSchema.index({ workspaceId: 1, leadgenId: 1 }, { unique: true });
leadSchema.index({ workspaceId: 1, createdAt: -1 });
leadSchema.index({ workspaceId: 1, formId: 1, createdAt: -1 });
leadSchema.index({ workspaceId: 1, contactId: 1, createdAt: -1 });

export type FbLeadDoc = HydratedDocument<InferSchemaType<typeof leadSchema>>;
export const FbLead = model('FbLead', leadSchema);
