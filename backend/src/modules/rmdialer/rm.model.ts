import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * RMDialer module: the clinic's calling app (staff phones) feeding Zeta Connect.
 * One integration per workspace; every RMDialer object is upserted by its RMDialer id.
 */

/** RMDialer's own lead statuses (12 default + the clinic's custom ones), in RMDialer's order. */
export const DEFAULT_RM_STATUSES: { name: string; color: string }[] = [
  { name: 'No status', color: 'gray' },
  { name: 'New', color: 'blue' },
  { name: 'Contacted', color: 'indigo' },
  { name: 'NPC', color: 'amber' },
  { name: 'Follow-Up', color: 'orange' },
  { name: 'Interested', color: 'teal' },
  { name: 'Qualified', color: 'violet' },
  { name: 'Proposal Sent', color: 'pink' },
  { name: 'Negotiation', color: 'yellow' },
  { name: 'Won', color: 'green' },
  { name: 'Lost', color: 'red' },
  { name: 'Not Interested', color: 'red' },
  { name: 'No Response / Unreachable', color: 'gray' },
  { name: 'On Hold / Future Prospect', color: 'gray' },
  { name: 'Clinic', color: 'green' },
];

/** The Post Data events RMDialer can send us (one URL each). */
export const RM_EVENTS = [
  'calls-synced',
  'recording-uploaded',
  'lead-added',
  'lead-edited',
  'assigned-lead-called',
  'remark-added',
  'lead-transferred',
  'followup-scheduled',
  'followup-changed',
  'paid-client-added',
  'paid-client-edited',
] as const;
export type RmEventName = (typeof RM_EVENTS)[number];

export const RM_RESOURCES = ['leads', 'call-logs', 'followups', 'remarks', 'recordings'] as const;
export type RmResource = (typeof RM_RESOURCES)[number];

const syncStateSchema = new Schema(
  {
    resource: { type: String, enum: RM_RESOURCES, required: true },
    lastUpdatedSince: { type: Date, default: null },
    lastRunAt: { type: Date, default: null },
    lastResult: { type: String, default: null },
    count: { type: Number, default: 0 },
  },
  { _id: false },
);

const integrationSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    apiTokenEnc: { type: String, default: null },
    clickToCallKeyEnc: { type: String, default: null },
    customWebhookUrlEnc: { type: String, default: null },
    // Long random secret in every Post Data URL (RMDialer can't sign requests).
    webhookSecret: { type: String, required: true },
    // connected: token works; error: token rejected / plan expired; paused: owner switched sync off.
    status: { type: String, enum: ['setup', 'connected', 'paused', 'error'], default: 'setup' },
    lastError: { type: String, default: null },
    lastErrorAt: { type: Date, default: null },
    lastEventAt: { type: Date, default: null },
    lastFullSyncAt: { type: Date, default: null },
    lastDeltaSyncAt: { type: Date, default: null },
    syncRunning: { type: Boolean, default: false },
    syncState: { type: [syncStateSchema], default: [] },
    planExpiresAt: { type: Date, default: null },
    statuses: { type: [new Schema({ name: String, color: String }, { _id: false })], default: () => DEFAULT_RM_STATUSES },
    // SIM slot -> line name ("Clinic number" / "Ads number"); the ads line gets ad-specific rules.
    lineLabels: {
      type: new Schema({ sim0: { type: String, default: 'Clinic number' }, sim1: { type: String, default: 'Ads number' }, adsSim: { type: String, default: '1' } }, { _id: false }),
      default: () => ({}),
    },
    workingHours: {
      type: new Schema({ start: { type: String, default: '09:00' }, end: { type: String, default: '20:00' }, days: { type: [Number], default: [1, 2, 3, 4, 5, 6] } }, { _id: false }),
      default: () => ({}),
    },
    // Message variables: {{map_link}}, {{review_link}}, {{doctor}}.
    links: {
      type: new Schema({ map: { type: String, default: '' }, review: { type: String, default: '' }, doctor: { type: String, default: '' } }, { _id: false }),
      default: () => ({}),
    },
    pushNewLeads: { type: Boolean, default: true },
    pushStatusChanges: { type: Boolean, default: true },
    // Phase 7 extras.
    speedToLeadMinutes: { type: Number, default: 5 },
    dailySummary: {
      type: new Schema({ enabled: { type: Boolean, default: false }, phone: { type: String, default: '' }, templateId: { type: String, default: null }, hour: { type: Number, default: 20 }, lastSentOn: { type: String, default: null } }, { _id: false }),
      default: () => ({}),
    },
    healthAlertAt: { type: Date, default: null },
    // Rules for calls placed through Exotel or Twilio.
    voice: {
      type: new Schema(
        {
          record: { type: Boolean, default: false },
          // Who confirmed that customers are told about recording, and when.
          recordingConfirmedBy: { type: String, default: null },
          recordingConfirmedAt: { type: Date, default: null },
          announcementText: { type: String, default: 'This call may be recorded for quality and training.' },
          announcementAudioUrl: { type: String, default: '' },
          requireConsent: { type: Boolean, default: false },
          hours: { type: new Schema({ enabled: { type: Boolean, default: true }, start: { type: String, default: '09:00' }, end: { type: String, default: '21:00' } }, { _id: false }), default: () => ({}) },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
integrationSchema.plugin(tenantScoped);
integrationSchema.index({ workspaceId: 1 }, { unique: true });
integrationSchema.index({ webhookSecret: 1 });
export type RmIntegrationDoc = HydratedDocument<InferSchemaType<typeof integrationSchema>>;
export const RmIntegration = model('RmIntegration', integrationSchema);

/** RMDialer staff, mapped to Zeta Connect users. */
const employeeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmUserId: { type: String, required: true },
    name: { type: String, default: '' },
    mobile: { type: String, default: null },
    rmBranchId: { type: String, default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
employeeSchema.plugin(tenantScoped);
employeeSchema.index({ workspaceId: 1, rmUserId: 1 }, { unique: true });
export const RmEmployee = model('RmEmployee', employeeSchema);

const branchSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmBranchId: { type: String, required: true },
    name: { type: String, default: '' },
  },
  { timestamps: true },
);
branchSchema.plugin(tenantScoped);
branchSchema.index({ workspaceId: 1, rmBranchId: 1 }, { unique: true });
export const RmBranch = model('RmBranch', branchSchema);

export const CALL_TYPES = ['incoming', 'outgoing', 'missed', 'rejected', 'voicemail', 'blocked', 'answered_elsewhere'] as const;

const callSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmCallId: { type: String, required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    rmLeadId: { type: String, default: null },
    phoneE164: { type: String, default: null },
    rawNumber: { type: String, default: null },
    contactName: { type: String, default: null },
    callType: { type: String, default: 'outgoing' },
    callAt: { type: Date, required: true },
    durationSeconds: { type: Number, default: 0 },
    connected: { type: Boolean, default: false },
    spam: { type: Boolean, default: false },
    video: { type: Boolean, default: false },
    lostLead: { type: Boolean, default: false },
    missedLead: { type: Boolean, default: false },
    simSlot: { type: String, default: null },
    lineLabel: { type: String, default: null },
    isAdsLine: { type: Boolean, default: false },
    location: { type: String, default: null },
    employee: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    via: { type: String, default: null },
    channel: { type: String, default: 'sim' },
    leadStatus: { type: String, default: null },
    recordingUrl: { type: String, default: null },
    syncedAt: { type: Date, default: null },
    // Automations already run for this call (so a re-sent call never triggers twice).
    automatedAt: { type: Date, default: null },
    // What the caller noted after the call.
    outcome: { type: String, default: null },
    outcomeNote: { type: String, default: null },
    outcomeAt: { type: Date, default: null },
    outcomeBy: { type: String, default: null },
    // Calls placed from here through Exotel or Twilio (null for calls synced from RMDialer).
    voice: {
      type: new Schema(
        {
          provider: { type: String, required: true },
          providerCallId: { type: String, default: null },
          state: { type: String, default: 'ringing' },
          // In every callback link of this call, so nobody else can report on it.
          token: { type: String, required: true },
          agentPhone: { type: String, required: true },
          callerId: { type: String, default: '' },
          record: { type: Boolean, default: false },
          announcementText: { type: String, default: null },
          error: { type: String, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    raw: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);
callSchema.plugin(tenantScoped);
callSchema.index({ workspaceId: 1, rmCallId: 1 }, { unique: true });
callSchema.index({ workspaceId: 1, callAt: -1 });
callSchema.index({ workspaceId: 1, contactId: 1, callAt: -1 });
callSchema.index({ workspaceId: 1, 'employee.id': 1, callAt: -1 });
callSchema.index({ workspaceId: 1, phoneE164: 1, callAt: -1 });
callSchema.index({ 'voice.state': 1, callAt: 1 }, { sparse: true });
export type RmCallDoc = HydratedDocument<InferSchemaType<typeof callSchema>>;
export const RmCall = model('RmCall', callSchema);

const recordingSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmRecordingId: { type: String, required: true },
    rmCallId: { type: String, default: null },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    phoneE164: { type: String, default: null },
    recordingUrl: { type: String, default: null },
    fileName: { type: String, default: null },
    mimeType: { type: String, default: null },
    durationSeconds: { type: Number, default: 0 },
    sizeBytes: { type: Number, default: 0 },
    recordedAt: { type: Date, default: null },
    recordedBy: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    uploadedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
recordingSchema.plugin(tenantScoped);
recordingSchema.index({ workspaceId: 1, rmRecordingId: 1 }, { unique: true });
recordingSchema.index({ workspaceId: 1, recordedAt: -1 });
recordingSchema.index({ workspaceId: 1, rmCallId: 1 });
export const RmRecording = model('RmRecording', recordingSchema);

const remarkSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmRemarkId: { type: String, default: null },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    text: { type: String, default: '' },
    writtenBy: { type: new Schema({ id: String, name: String }, { _id: false }), default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    source: { type: String, enum: ['rmdialer', 'zeta'], default: 'rmdialer' },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
remarkSchema.plugin(tenantScoped);
remarkSchema.index({ workspaceId: 1, rmRemarkId: 1 }, { unique: true, partialFilterExpression: { rmRemarkId: { $type: 'string' } } });
remarkSchema.index({ workspaceId: 1, contactId: 1, at: -1 });
export const RmRemark = model('RmRemark', remarkSchema);

/** Every status change, from either side, for the lead timeline and reports. */
const statusChangeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    from: { type: String, default: null },
    to: { type: String, default: null },
    source: { type: String, enum: ['rmdialer', 'zeta', 'automation', 'appointment'], default: 'rmdialer' },
    by: { type: String, default: null },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
statusChangeSchema.plugin(tenantScoped);
statusChangeSchema.index({ workspaceId: 1, contactId: 1, at: -1 });
statusChangeSchema.index({ workspaceId: 1, at: -1 });
export const RmStatusChange = model('RmStatusChange', statusChangeSchema);

const transferSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    rmLeadId: { type: String, default: null },
    fromName: { type: String, default: null },
    toName: { type: String, default: null },
    at: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);
transferSchema.plugin(tenantScoped);
transferSchema.index({ workspaceId: 1, contactId: 1, at: -1 });
export const RmTransfer = model('RmTransfer', transferSchema);

const paidClientSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    rmPaidClientId: { type: String, required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    name: { type: String, default: null },
    phoneE164: { type: String, default: null },
    packageName: { type: String, default: null },
    finalAmount: { type: Number, default: 0 },
    paidAmount: { type: Number, default: 0 },
    status: { type: String, default: null },
    expiryDate: { type: Date, default: null },
    addedBy: { type: String, default: null },
    raw: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true },
);
paidClientSchema.plugin(tenantScoped);
paidClientSchema.index({ workspaceId: 1, rmPaidClientId: 1 }, { unique: true });
export const RmPaidClient = model('RmPaidClient', paidClientSchema);

/** Raw Post Data deliveries, stored before parsing (the exact bodies are not documented). */
const eventSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    event: { type: String, required: true },
    method: { type: String, default: 'POST' },
    headers: { type: Schema.Types.Mixed, default: {} },
    body: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['received', 'processed', 'ignored', 'failed'], default: 'received' },
    result: { type: String, default: null },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ workspaceId: 1, createdAt: -1 });
eventSchema.index({ workspaceId: 1, event: 1, createdAt: -1 });
// Raw bodies are only needed for debugging: kept 60 days.
eventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });
export type RmEventDoc = HydratedDocument<InferSchemaType<typeof eventSchema>>;
export const RmEvent = model('RmEvent', eventSchema);

/** Leads and updates we send to RMDialer's Custom Webhook. */
const pushSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    kind: { type: String, enum: ['create', 'update', 'test'], default: 'create' },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
    httpStatus: { type: Number, default: null },
    response: { type: String, default: null },
    // RMDialer's request log result: NEW / UPD / SAME / DUP / BAD.
    result: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: null },
  },
  { timestamps: true },
);
pushSchema.plugin(tenantScoped);
pushSchema.index({ workspaceId: 1, createdAt: -1 });
pushSchema.index({ status: 1, nextAttemptAt: 1 });
export const RmPush = model('RmPush', pushSchema);

export const RULE_TRIGGERS = [
  'missed_call',
  'incoming_answered',
  'outgoing_ended',
  'no_answer',
  'status_changed',
  'new_lead',
  'followup_due',
  'appointment_booked',
  'appointment_completed',
  'appointment_no_show',
  'recall',
] as const;
export type RuleTrigger = (typeof RULE_TRIGGERS)[number];

const ruleSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    trigger: { type: String, enum: RULE_TRIGGERS, required: true },
    conditions: {
      type: new Schema(
        {
          line: { type: String, enum: ['any', 'clinic', 'ads'], default: 'any' },
          hours: { type: String, enum: ['any', 'inside', 'outside'], default: 'any' },
          minDurationSeconds: { type: Number, default: 0 },
          firstCallOnly: { type: Boolean, default: false },
          statuses: { type: [String], default: [] },
          sources: { type: [String], default: [] },
          attempts: { type: Number, default: 3 },
          days: { type: Number, default: 180 },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    actions: {
      type: new Schema(
        {
          templateId: { type: Schema.Types.ObjectId, ref: 'MessageTemplate', default: null },
          // Template variables in order, e.g. ["{{name}}", "{{clinic}}", "{{booking_link}}"].
          params: { type: [String], default: [] },
          followupMinutes: { type: Number, default: null },
          followupNote: { type: String, default: '' },
          setStatus: { type: String, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    cooldownMinutes: { type: Number, default: 12 * 60 },
    active: { type: Boolean, default: true },
    priority: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
ruleSchema.plugin(tenantScoped);
ruleSchema.index({ workspaceId: 1, trigger: 1, active: 1 });
export type RmRuleDoc = HydratedDocument<InferSchemaType<typeof ruleSchema>>;
export const RmRule = model('RmRule', ruleSchema);

const ruleRunSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    ruleId: { type: Schema.Types.ObjectId, ref: 'RmRule', required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    phoneE164: { type: String, default: null },
    // The thing that fired it (call id, appointment id...), so the same event never runs a rule twice.
    eventKey: { type: String, required: true },
    result: { type: String, enum: ['sent', 'skipped', 'failed', 'done'], required: true },
    detail: { type: String, default: null },
    messageId: { type: Schema.Types.ObjectId, ref: 'Message', default: null },
  },
  { timestamps: true },
);
ruleRunSchema.plugin(tenantScoped);
ruleRunSchema.index({ workspaceId: 1, ruleId: 1, eventKey: 1 }, { unique: true });
ruleRunSchema.index({ workspaceId: 1, phoneE164: 1, createdAt: -1 });
ruleRunSchema.index({ workspaceId: 1, createdAt: -1 });
export const RmRuleRun = model('RmRuleRun', ruleRunSchema);
