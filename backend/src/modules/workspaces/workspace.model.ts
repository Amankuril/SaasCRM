import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';

/** Industry panel. general: the app without industry modules (every workspace from before panels existed). */
export const PANELS = ['general', 'education', 'clinic'] as const;
export type Panel = (typeof PANELS)[number];

export const WORKSPACE_STATUSES = ['setup', 'active', 'suspended'] as const;

export const INSTITUTE_MODES = ['coaching', 'school'] as const;
export type InstituteMode = (typeof INSTITUTE_MODES)[number];

/** Parts of a school that a coaching institute mostly does not have. */
export const SERVICES = ['reception', 'transport', 'library', 'hostel'] as const;
export type ServiceKey = (typeof SERVICES)[number];
/** Null = not chosen yet: on for a school, off for a coaching institute. */
const choice = { type: Boolean, default: null };

/** Education only. Workspaces from before this existed read the defaults: a coaching institute with the old screens. */
const instituteSchema = new Schema(
  {
    mode: { type: String, enum: INSTITUTE_MODES, default: 'coaching' },
    /** The new layout. On for new institutes (createWorkspace); the owner or an admin can switch at any time. */
    newUi: { type: Boolean, default: false },
    /** Catalog and Orders are not part of an institute's menu unless asked for. */
    showCatalog: { type: Boolean, default: false },
    /** An admission is confirmed only together with its first payment. */
    requirePayment: { type: Boolean, default: false },
    address: { type: String, trim: true, maxlength: 500, default: '' },
    phone: { type: String, trim: true, maxlength: 30, default: '' },
    email: { type: String, trim: true, maxlength: 254, default: '' },
    website: { type: String, trim: true, maxlength: 300, default: '' },
    /** 0 = Sunday. */
    workingDays: { type: [Number], default: [1, 2, 3, 4, 5, 6] },
    /** Departments or faculties; a course can belong to one. */
    departments: { type: [String], default: [] },
    /** Terms or semesters. Dates are YYYY-MM-DD. */
    terms: { type: [new Schema({ name: { type: String, required: true, maxlength: 40 }, start: { type: String, required: true }, end: { type: String, required: true } })], default: [] },
    /** Grades from the highest down: a percentage of `from` or more gets the grade. Empty = DEFAULT_GRADES. */
    grades: { type: [new Schema({ name: { type: String, required: true, maxlength: 10 }, from: { type: Number, required: true, min: 0, max: 100 } }, { _id: false })], default: [] },
    /** Needed in each paper that has no pass marks of its own. */
    passPercent: { type: Number, default: 33, min: 0, max: 100 },
    /** Families can log in with their number and see their own children. Off until switched on. */
    portal: { type: Boolean, default: false },
    services: { reception: choice, transport: choice, library: choice, hostel: choice },
    /** For how many days a book is lent, what each late day costs, and how many books one student may have. */
    library: { days: { type: Number, default: 14, min: 1, max: 365 }, finePerDay: { type: Number, default: 0, min: 0 }, max: { type: Number, default: 3, min: 1, max: 50 } },
    /** Who may be admitted, and what happens when somebody leaves midway. minAge null = by the kind of institute. */
    admission: { minAge: { type: Number, default: null, min: 0, max: 30 }, needConsent: { type: Boolean, default: false }, refundDays: { type: Number, default: 10, min: 1, max: 90 }, refundKeep: { type: Number, default: 0, min: 0 } },
    /** Academic years or sessions. Dates are YYYY-MM-DD. */
    years: { type: [new Schema({ name: { type: String, required: true, maxlength: 40 }, start: { type: String, required: true }, end: { type: String, required: true }, current: { type: Boolean, default: false } })], default: [] },
  },
  { _id: false },
);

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
    institute: { type: instituteSchema, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

export type WorkspaceDoc = HydratedDocument<InferSchemaType<typeof workspaceSchema>>;
export const Workspace = model('Workspace', workspaceSchema);

export const DEFAULT_GRADES = [
  { name: 'A+', from: 90 },
  { name: 'A', from: 80 },
  { name: 'B+', from: 70 },
  { name: 'B', from: 60 },
  { name: 'C', from: 50 },
  { name: 'D', from: 33 },
  { name: 'E', from: 0 },
];
export function instituteOf(ws: Pick<WorkspaceDoc, 'institute'> & { country?: string }) {
  const i = ws.institute;
  return {
    mode: (i?.mode ?? 'coaching') as InstituteMode,
    newUi: i?.newUi ?? false,
    showCatalog: i?.showCatalog ?? false,
    requirePayment: i?.requirePayment ?? false,
    address: i?.address ?? '',
    phone: i?.phone ?? '',
    email: i?.email ?? '',
    website: i?.website ?? '',
    workingDays: [...(i?.workingDays ?? [1, 2, 3, 4, 5, 6])],
    departments: [...(i?.departments ?? [])],
    terms: (i?.terms ?? []).map((t) => ({ id: String(t._id), name: t.name, start: t.start, end: t.end })),
    grades: i?.grades?.length ? i.grades.map((g) => ({ name: g.name, from: g.from })) : DEFAULT_GRADES.map((g) => ({ ...g })),
    passPercent: i?.passPercent ?? 33,
    portal: i?.portal ?? false,
    services: Object.fromEntries(SERVICES.map((k) => [k, i?.services?.[k] ?? i?.mode === 'school'])) as Record<ServiceKey, boolean>,
    library: { days: i?.library?.days ?? 14, finePerDay: i?.library?.finePerDay ?? 0, max: i?.library?.max ?? 3 },
    // The guidelines for coaching centres in India: nobody under 16.
    admission: { minAge: i?.admission?.minAge ?? (i?.mode !== 'school' && ws.country === 'IN' ? 16 : 0), needConsent: i?.admission?.needConsent ?? false, refundDays: i?.admission?.refundDays ?? 10, refundKeep: i?.admission?.refundKeep ?? 0 },
    years: (i?.years ?? []).map((y) => ({ id: String(y._id), name: y.name, start: y.start, end: y.end, current: y.current })),
  };
}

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
    institute: ws.panel === 'education' ? instituteOf(ws) : null,
    createdAt: ws.createdAt,
  };
}
