import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** One Google Ads account per workspace. */
const connectionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    // pending: logged in, no account chosen yet. error: Google refused the login, connect again.
    status: { type: String, enum: ['pending', 'connected', 'error'], default: 'pending' },
    email: { type: String, default: null },
    refreshTokenEnc: { type: String, required: true, select: false },
    customerId: { type: String, default: null },
    customerName: { type: String, default: null },
    managerId: { type: String, default: null },
    currency: { type: String, default: 'INR' },
    timezone: { type: String, default: null },
    // What the person allowed on Google's page.
    scopes: { type: [String], default: [] },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    connectedAt: { type: Date, default: null },
    lastError: { type: String, default: null },
    // Lead forms are read up to here; the first time, the last 7 days.
    leadsReadAt: { type: Date, default: null },
  },
  { timestamps: true },
);
connectionSchema.plugin(tenantScoped);
connectionSchema.index({ workspaceId: 1 }, { unique: true });
export type GoogleAdsConnectionDoc = HydratedDocument<InferSchemaType<typeof connectionSchema>>;
export const GoogleAdsConnection = model('GoogleAdsConnection', connectionSchema);

/** A lead form somebody filled in on a Google ad. */
const leadSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    customerId: { type: String, required: true },
    leadId: { type: String, required: true },
    campaignId: { type: String, default: null },
    campaignName: { type: String, default: null },
    // SEARCH, VIDEO, PERFORMANCE_MAX…
    campaignType: { type: String, default: null },
    // The ad click behind the form.
    gclid: { type: String, default: null },
    submittedAt: { type: Date, required: true },
    fields: { type: [new Schema({ name: String, value: String }, { _id: false })], default: [] },
    name: { type: String, default: null },
    email: { type: String, default: null },
    phoneE164: { type: String, default: null },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
  },
  { timestamps: true },
);
leadSchema.plugin(tenantScoped);
leadSchema.index({ workspaceId: 1, customerId: 1, leadId: 1 }, { unique: true });
leadSchema.index({ workspaceId: 1, submittedAt: -1 });
leadSchema.index({ workspaceId: 1, contactId: 1, submittedAt: -1 });
export type GoogleAdsLeadDoc = HydratedDocument<InferSchemaType<typeof leadSchema>>;
export const GoogleAdsLead = model('GoogleAdsLead', leadSchema);
