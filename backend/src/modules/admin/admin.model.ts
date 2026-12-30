import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/**
 * Everything a platform admin does from the Super Admin panel (platform-wide, not
 * tenant-scoped). Changes inside one workspace are also written to that workspace's
 * own audit log so the business can see them.
 */
const adminActionSchema = new Schema(
  {
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: null },
    targetId: { type: String, default: null },
    // Kept even after a workspace is deleted, so its name is stored too.
    workspaceId: { type: Schema.Types.ObjectId, default: null, index: true },
    workspaceName: { type: String, default: null },
    metadata: { type: Schema.Types.Mixed, default: {} },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const AdminAction = model('AdminAction', adminActionSchema);

export const DEFAULT_APP_NAME = 'Connect CRM';
export const DEFAULT_BRAND_COLOR = '#080808';
/** The default until Dec 2026. Saved settings still hold it, and it means "not customised". */
export const OLD_DEFAULT_BRAND_COLOR = '#0a7d55';

/** Platform-wide switches. A single document (`key: 'platform'`). */
const platformSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'platform' },
    // Banner shown at the top of every business workspace.
    announcement: {
      active: { type: Boolean, default: false },
      text: { type: String, default: '', maxlength: 500 },
      tone: { type: String, enum: ['info', 'warning', 'critical'], default: 'info' },
    },
    // Off: /signup refuses new accounts (invites still work).
    // Off: a new business must choose and pay for a plan first. Trials already running are not touched.
    freeTrialEnabled: { type: Boolean, default: true },
    // Taken off the plan of the second industry panel (Education + Clinic) of the same owner.
    secondPanelDiscountPct: { type: Number, default: 20, min: 0, max: 90 },
    signupsEnabled: { type: Boolean, default: true },
    // How many devices one business user can be logged in on at the same time.
    maxDevices: { type: Number, default: 2, min: 2, max: 20 },
    // On: business logins are refused (platform admins can still sign in).
    maintenanceMode: { type: Boolean, default: false },
    maintenanceMessage: { type: String, default: '', maxlength: 300 },
    // White-label branding: product name, logo and theme shown to businesses and in emails.
    branding: {
      appName: { type: String, default: DEFAULT_APP_NAME, maxlength: 40 },
      // data: URL of the logo image (PNG, JPEG, WebP or SVG), served from /api/branding/logo.
      logo: { type: String, default: null },
      logoVersion: { type: String, default: null },
      // Accent colour (buttons, links, active menu).
      brandColor: { type: String, default: DEFAULT_BRAND_COLOR },
      // bright: white cards on a light grey page (default). soft: dimmed off-white. warm: cream.
      surface: { type: String, enum: ['soft', 'warm', 'bright'], default: 'bright' },
    },
    // Date (Reminder) module: visibility and the one-time unlock offer.
    dateReminders: {
      enabled: { type: Boolean, default: true },
      // Off: free for every business.
      paid: { type: Boolean, default: false },
      title: { type: String, default: 'One-time unlock', maxlength: 60 },
      // Paise.
      price: { type: Number, default: 0, min: 0 },
      comparePrice: { type: Number, default: 0, min: 0 },
      currency: { type: String, default: 'INR' },
      benefits: { type: [String], default: ['No subscription', 'Unlimited reminders', 'All businesses'] },
      buttonLabel: { type: String, default: 'Unlock now', maxlength: 40 },
      // workspace: one business. owner: every business of the person who pays.
      scope: { type: String, enum: ['workspace', 'owner'], default: 'owner' },
    },
  },
  { timestamps: true },
);

export type PlatformSettingsDoc = HydratedDocument<InferSchemaType<typeof platformSettingsSchema>>;
export const PlatformSettings = model('PlatformSettings', platformSettingsSchema);

export const SITE_PAGE_SLUGS = ['privacy', 'terms', 'support'] as const;
export type SitePageSlug = (typeof SITE_PAGE_SLUGS)[number];

/** Public pages edited from the Super Admin panel and linked from the business login pages. */
const sitePageSchema = new Schema(
  {
    slug: { type: String, enum: SITE_PAGE_SLUGS, required: true, unique: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    // Lightweight Markdown: headings, paragraphs, lists, bold/italic, links.
    content: { type: String, default: '', maxlength: 60_000 },
    // Support page only: how businesses reach the team.
    contact: {
      email: { type: String, default: null },
      phone: { type: String, default: null },
      whatsapp: { type: String, default: null },
      hours: { type: String, default: null },
    },
    published: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export type SitePageDoc = HydratedDocument<InferSchemaType<typeof sitePageSchema>>;
export const SitePage = model('SitePage', sitePageSchema);
