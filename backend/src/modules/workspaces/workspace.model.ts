import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** Industry panel. general: the app without industry modules (every workspace from before panels existed). */
export const PANELS = ['general', 'education', 'clinic'] as const;
export type Panel = (typeof PANELS)[number];

export const WORKSPACE_STATUSES = ['setup', 'active', 'suspended'] as const;

/** The tenant itself. Tenant-owned collections reference it through `workspaceId`. */
const workspaceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, unique: true, lowercase: true },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, default: 'IN' },
    // Chosen when the workspace is created; each panel is its own workspace, so data never mixes.
    panel: { type: String, enum: PANELS, default: 'general', immutable: true },
    industry: { type: String, trim: true, maxlength: 60, default: null },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3, default: 'INR' },
    logoUrl: { type: String, default: null },
    // Language new message templates start with.
    language: { type: String, default: 'en_US', maxlength: 10 },
    // Business hours, away message and opt-out words (messagingRules.ts); null = the defaults.
    messaging: { type: Schema.Types.Mixed, default: null },
    // `setup` until WhatsApp is connected and required settings are complete.
    status: { type: String, enum: WORKSPACE_STATUSES, default: 'setup', index: true },
    suspendedReason: { type: String, default: null },
    // Super Admin: % added on top of Meta's rate in the message cost estimate (reseller billing).
    pricingMarkupPct: { type: Number, min: 0, max: 500, default: 0 },
    // Set while owners and admins must log in with an authenticator app (auth/twoFactor.service.ts).
    twoFactorSince: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

export type WorkspaceDoc = HydratedDocument<InferSchemaType<typeof workspaceSchema>>;
export const Workspace = model('Workspace', workspaceSchema);

export function toPublicWorkspace(ws: WorkspaceDoc) {
  return {
    id: ws.id as string,
    name: ws.name,
    slug: ws.slug,
    timezone: ws.timezone,
    country: ws.country,
    panel: (ws.panel ?? 'general') as Panel,
    industry: ws.industry,
    currency: ws.currency,
    status: ws.status,
    logoUrl: ws.logoUrl ?? null,
    language: ws.language ?? 'en_US',
    createdAt: ws.createdAt,
  };
}
