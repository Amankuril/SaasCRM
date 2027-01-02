import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { publishDomainEvents, type DomainEvent } from '../events/domainEvents.js';

export const CONSENT_STATUSES = ['unknown', 'opted_in', 'opted_out'] as const;

/** The audience/identity layer shared by inbox, campaigns, flows and reports. */
/** RMDialer lead fields, kept as RMDialer sends them (status names are RMDialer's own). */
const rmLeadSchema = new Schema(
  {
    leadId: { type: String, default: null },
    status: { type: String, default: null },
    source: { type: String, default: null },
    subSource: { type: String, default: null },
    interest: { type: String, default: null },
    products: { type: [String], default: [] },
    budget: { type: String, default: null },
    dealValue: { type: Number, default: null },
    expectedCloseDate: { type: Date, default: null },
    company: { type: String, default: null },
    city: { type: String, default: null },
    note: { type: String, default: null },
    assignedTo: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    branchId: { type: String, default: null },
    dialerOutcome: { type: String, default: null },
    called: { type: Boolean, default: false },
    callCount: { type: Number, default: 0 },
    talkSeconds: { type: Number, default: 0 },
    lastCallAt: { type: Date, default: null },
    lastInteractionAt: { type: Date, default: null },
    nextFollowupAt: { type: Date, default: null },
    remarkCount: { type: Number, default: 0 },
    latestRemark: { type: String, default: null },
    noShowCount: { type: Number, default: 0 },
    extra: { type: Schema.Types.Mixed, default: {} },
    rmCreatedAt: { type: Date, default: null },
    rmUpdatedAt: { type: Date, default: null },
    origin: { type: String, enum: ['rmdialer', 'zeta'], default: 'rmdialer' },
    // Last values we pushed to RMDialer, so its "lead edited" echo is not treated as a new change.
    pushedStatus: { type: String, default: null },
    pushedAt: { type: Date, default: null },
    excluded: { type: Boolean, default: false },
    // Do not call: blocks click-to-call (asked by the customer, or on the DND registry).
    dnd: { type: Boolean, default: false },
    // Consent to be called and to have calls recorded, as the business noted it.
    callConsent: { type: String, enum: ['unknown', 'granted', 'refused'], default: 'unknown' },
    recordingConsent: { type: String, enum: ['unknown', 'granted', 'refused'], default: 'unknown' },
    lastOutcome: { type: String, default: null },
  },
  { _id: false },
);

const contactSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    phoneE164: { type: String, required: true },
    name: { type: String, trim: true, maxlength: 200, default: null },
    // WhatsApp profile name as last reported by the customer's app.
    profileName: { type: String, default: null },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: null },
    tags: { type: [{ type: Schema.Types.ObjectId, ref: 'Tag' }], default: [] },
    // Contact lists (Broadcast → Contacts List) this contact belongs to.
    lists: { type: [{ type: Schema.Types.ObjectId, ref: 'ContactList' }], default: [] },
    // Key of one of the workspace's pipeline stages (see audience/stage.service).
    lifecycleStage: { type: String, default: 'new' },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    customFields: { type: Schema.Types.Mixed, default: {} },
    consent: {
      status: { type: String, enum: CONSENT_STATUSES, default: 'unknown' },
      /** Only for opted_out. offers: no offers, but receipts and alerts still go (STOP). all, or empty as in old records: nothing goes (STOP ALL). */
      scope: { type: String, enum: ['offers', 'all', null], default: null },
      source: { type: String, default: null },
      updatedAt: { type: Date, default: null },
    },
    externalId: { type: String, trim: true, maxlength: 200, default: null },
    // Blocked from the inbox: their messages are kept but raise no alerts or automations, and nothing is sent to them.
    blocked: { type: Boolean, default: false },
    // Drives the 24-hour customer service window.
    lastInboundAt: { type: Date, default: null },
    lastOutboundAt: { type: Date, default: null },
    source: { type: String, default: null },
    // How their chat started ("Chat source" in Audience): a broadcast reply, an ad click or a direct message.
    attribution: {
      source: { type: String, enum: ['broadcast', 'ad', 'direct', null], default: null },
      campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', default: null },
      campaignName: { type: String, default: null },
      adTitle: { type: String, default: null },
      at: { type: Date, default: null },
    },
    // Lives only in Calling: hidden from Audience, lists, campaigns and contact counts until
    // someone moves it over, or the person writes on WhatsApp.
    callingOnly: { type: Boolean, default: false },
    // The matching RMDialer lead (calling app), when the workspace uses the RMDialer module.
    rm: { type: rmLeadSchema, default: null },
  },
  { timestamps: true },
);

// Document saves report tag / stage / list / field changes as domain events
// (sequence triggers and goals). Bulk updates use contactEvents.ts instead.
function snapshot(doc: { tags?: unknown[]; lists?: unknown[]; lifecycleStage?: string | null; customFields?: unknown }) {
  return {
    tags: (doc.tags ?? []).map(String),
    lists: (doc.lists ?? []).map(String),
    lifecycleStage: doc.lifecycleStage ?? null,
    customFields: JSON.parse(JSON.stringify(doc.customFields ?? {})) as Record<string, unknown>,
  };
}
contactSchema.post('init', function () {
  this.$locals.original = snapshot(this);
});
contactSchema.pre('save', function () {
  const orig = (this.$locals.original ?? {}) as Record<string, unknown>;
  const events: DomainEvent[] = [];
  const id = String(this._id);
  if (this.isNew) events.push({ type: 'contact.created', contactId: id, source: this.source ?? null });
  const ids = (v: unknown) => new Set(((v as unknown[] | undefined) ?? []).map(String));
  if (this.isNew || this.isModified('tags')) {
    const had = ids(orig.tags);
    const added = [...ids(this.tags)].filter((t) => !had.has(t));
    if (added.length) events.push({ type: 'tag.added', contactId: id, tagIds: added });
  }
  if (this.isNew || this.isModified('lists')) {
    const had = ids(orig.lists);
    const added = [...ids(this.lists)].filter((t) => !had.has(t));
    if (added.length) events.push({ type: 'list.member_added', contactId: id, listIds: added });
  }
  if (!this.isNew && this.isModified('lifecycleStage') && orig.lifecycleStage !== this.lifecycleStage) {
    events.push({ type: 'lifecycle.changed', contactId: id, from: (orig.lifecycleStage as string) ?? null, to: this.lifecycleStage });
  }
  if (this.isNew || this.isModified('customFields')) {
    const before = (orig.customFields ?? {}) as Record<string, unknown>;
    const after = (this.customFields ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(after)) {
      if (JSON.stringify(after[key]) !== JSON.stringify(before[key]) && after[key] !== '' && after[key] != null) events.push({ type: 'field.changed', contactId: id, key, value: after[key] });
    }
  }
  if (!this.isNew && this.isModified('consent.status') && this.consent?.status === 'opted_out') events.push({ type: 'contact.opted_out', contactId: id });
  this.$locals.pendingEvents = events;
});
contactSchema.post('save', async function () {
  const events = (this.$locals.pendingEvents ?? []) as DomainEvent[];
  this.$locals.pendingEvents = [];
  this.$locals.original = snapshot(this);
  await publishDomainEvents(this.workspaceId, events);
});

contactSchema.plugin(tenantScoped);
contactSchema.index({ workspaceId: 1, phoneE164: 1 }, { unique: true });
contactSchema.index({ workspaceId: 1, tags: 1 });
contactSchema.index({ workspaceId: 1, lists: 1 });
contactSchema.index({ workspaceId: 1, lifecycleStage: 1 });
contactSchema.index({ workspaceId: 1, createdAt: -1 });
contactSchema.index({ workspaceId: 1, callingOnly: 1 });
// Search by name (search.routes.ts): the names are read from the index alone.
contactSchema.index({ workspaceId: 1, name: 1 });
contactSchema.index({ workspaceId: 1, profileName: 1 });
contactSchema.index({ workspaceId: 1, 'attribution.source': 1 });
contactSchema.index({ workspaceId: 1, 'rm.leadId': 1 }, { sparse: true });
contactSchema.index({ workspaceId: 1, 'rm.status': 1 });
contactSchema.index({ workspaceId: 1, 'rm.nextFollowupAt': 1 });

export type ContactDoc = HydratedDocument<InferSchemaType<typeof contactSchema>>;
export const Contact = model('Contact', contactSchema);

/** Add to every WhatsApp-side query (Audience, campaigns, reports): leaves out calling-only numbers. */
export const IN_AUDIENCE = { callingOnly: { $ne: true } } as const;

export function toPublicContact(c: ContactDoc | (InferSchemaType<typeof contactSchema> & { _id: unknown })) {
  return {
    id: String(c._id),
    phone: c.phoneE164,
    name: c.name ?? null,
    profileName: c.profileName ?? null,
    displayName: c.name || c.profileName || c.phoneE164,
    email: c.email ?? null,
    tags: (c.tags ?? []).map(String),
    lists: (c.lists ?? []).map(String),
    lifecycleStage: c.lifecycleStage,
    ownerId: c.ownerId ? String(c.ownerId) : null,
    customFields: (c.customFields ?? {}) as Record<string, string>,
    consent: { status: c.consent?.status ?? 'unknown', scope: c.consent?.status === 'opted_out' ? (c.consent.scope ?? 'all') : null, source: c.consent?.source ?? null, updatedAt: c.consent?.updatedAt ?? null },
    externalId: c.externalId ?? null,
    blocked: !!c.blocked,
    callingOnly: !!c.callingOnly,
    source: c.source ?? null,
    attribution: c.attribution?.source
      ? {
          source: c.attribution.source,
          campaignId: c.attribution.campaignId ? String(c.attribution.campaignId) : null,
          campaignName: c.attribution.campaignName ?? null,
          adTitle: c.attribution.adTitle ?? null,
          at: c.attribution.at ?? null,
        }
      : null,
    lastInboundAt: c.lastInboundAt ?? null,
    rm: c.rm?.status != null || c.rm?.leadId
      ? { leadId: c.rm.leadId ?? null, status: c.rm.status ?? null, source: c.rm.source ?? null, assignedTo: c.rm.assignedTo?.name ?? null, callCount: c.rm.callCount ?? 0, lastCallAt: c.rm.lastCallAt ?? null, nextFollowupAt: c.rm.nextFollowupAt ?? null }
      : null,
    createdAt: c.createdAt,
  };
}
