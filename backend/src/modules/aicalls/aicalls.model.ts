import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

export const CALL_KINDS = ['new_lead', 'appointment', 'fee_due', 're_engage'] as const;
export type CallKind = (typeof CALL_KINDS)[number];
export const KIND_LABEL: Record<CallKind, string> = { new_lead: 'New lead', appointment: 'Appointment reminder', fee_due: 'Fee due', re_engage: 'Old enquiry' };
/** Calls that sell something. The rest are service calls. */
export const PROMOTIONAL: readonly CallKind[] = ['new_lead', 're_engage'];

const off = { type: Boolean, default: false } as const;

/** A business's own Bolna account and its rules for AI calls. Everything is off until the owner turns it on. */
const accountSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    enabled: { type: Boolean, default: false },
    /** Why calls were stopped without the owner asking for it. */
    pausedReason: { type: String, default: null },

    apiKeyEnc: { type: String, default: null, select: false },
    apiKeyLast4: { type: String, default: null },
    agentId: { type: String, default: null },
    agentName: { type: String, default: null },
    /** Longest call the agent allows, as set at Bolna. */
    agentMaxSeconds: { type: Number, default: null },
    /** When our script and safety rules were last seen on the agent. */
    scriptAt: { type: Date, default: null },
    testedAt: { type: Date, default: null },
    lastError: { type: String, default: null },
    /** Numbers the calls come from; empty = the number of the Bolna account. */
    serviceNumber: { type: String, default: '' },
    promoNumber: { type: String, default: '' },
    /** Part of the webhook address. A webhook only says which call to look up. */
    webhookToken: { type: String, required: true },
    /** SHA-256 of the key the agent's tools send. */
    toolTokenHash: { type: String, default: null },
    toolBooking: { type: Boolean, default: false },

    /** Checklist item -> who confirmed it. */
    checklist: { type: Schema.Types.Mixed, default: () => ({}) },

    language: { type: String, enum: ['hinglish', 'hindi', 'english'], default: 'hinglish' },
    recorded: { type: Boolean, default: true },
    /** The business's own notes per kind of call, added to the fixed script. */
    notes: { type: Schema.Types.Mixed, default: () => ({}) },
    hours: { type: new Schema({ start: { type: String, default: '10:00' }, end: { type: String, default: '19:00' }, days: { type: [Number], default: [1, 2, 3, 4, 5, 6] } }, { _id: false }), default: () => ({}) },
    dailyLimit: { type: Number, default: 50, min: 1, max: 2000 },
    /** Most that may be spent in a calendar month, in the smallest unit. 0 = not chosen yet. */
    monthlyCap: { type: Number, default: 0, min: 0 },
    /** What a minute is expected to cost, in the smallest unit. Used to plan and to hold money back. */
    minuteRate: { type: Number, default: 0, min: 0 },
    /** Bolna reports costs in US cents. */
    usdRate: { type: Number, default: 0, min: 0 },
    retries: { type: Number, default: 1, min: 0, max: 2 },
    retryMinutes: { type: Number, default: 60, min: 15, max: 1440 },
    followUpTask: { type: Boolean, default: true },
    whatsappSummary: { type: Boolean, default: false },

    triggers: {
      type: new Schema(
        {
          newLead: { type: new Schema({ enabled: off, delayMinutes: { type: Number, default: 2, min: 0, max: 1440 }, /** Lead forms say that the person will be called. */ formConsent: off }, { _id: false }), default: () => ({}) },
          appointment: { type: new Schema({ enabled: off, hoursBefore: { type: Number, default: 24, min: 2, max: 72 } }, { _id: false }), default: () => ({}) },
          feeDue: { type: new Schema({ enabled: off, daysAfter: { type: Number, default: 0, min: 0, max: 30 } }, { _id: false }), default: () => ({}) },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    /** When each trigger was switched on: nothing from before is called. */
    since: { type: Schema.Types.Mixed, default: () => ({}) },
  },
  { timestamps: true, minimize: false },
);
accountSchema.plugin(tenantScoped);
accountSchema.index({ webhookToken: 1 }, { unique: true });
accountSchema.index({ toolTokenHash: 1 }, { sparse: true });
export type AiCallAccountDoc = HydratedDocument<InferSchemaType<typeof accountSchema>>;
export const AiCallAccount = model('AiCallAccount', accountSchema);

/** What a person said about AI calls. The latest answer counts. */
const consentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: id, ref: 'Contact', required: true },
    given: { type: Boolean, required: true },
    how: { type: String, trim: true, maxlength: 200, default: '' },
    by: { type: String, default: null },
    at: { type: Date, required: true },
  },
  { timestamps: true },
);
consentSchema.plugin(tenantScoped);
consentSchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
export const AiCallConsent = model('AiCallConsent', consentSchema);

/** Calls per day, and money per month. Both are taken before a call and in one step, so two calls cannot share the last of it. */
const counterSchema = new Schema({ workspaceId: workspaceIdField, key: { type: String, required: true }, calls: { type: Number, default: 0 }, held: { type: Number, default: 0 }, spent: { type: Number, default: 0 } }, { timestamps: true });
counterSchema.plugin(tenantScoped);
counterSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
export const AiCallCounter = model('AiCallCounter', counterSchema);

/** Calls to a chosen list. It starts as a preview with the people already fixed. */
const runSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    kind: { type: String, enum: CALL_KINDS, required: true },
    name: { type: String, trim: true, maxlength: 120, default: '' },
    status: { type: String, enum: ['preview', 'running', 'stopped'], default: 'preview' },
    contactIds: { type: [id], default: [] },
    /** How these people agreed to be called, as the owner stated. */
    consentHow: { type: String, trim: true, maxlength: 200, default: '' },
    by: { type: String, default: null },
    startedAt: { type: Date, default: null },
    stoppedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
runSchema.plugin(tenantScoped);
runSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
export type AiCallRunDoc = HydratedDocument<InferSchemaType<typeof runSchema>>;
export const AiCallRun = model('AiCallRun', runSchema);

/** placing: handed to Bolna, answer not seen yet; calling: Bolna has it. */
export const CALL_STATUSES = ['queued', 'placing', 'calling', 'done', 'failed', 'skipped', 'stopped'] as const;
export const CALL_OUTCOMES = ['booked', 'interested', 'callback', 'wants_person', 'emergency', 'not_interested', 'do_not_call', 'talked', 'voicemail', 'no_answer'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** One reason to call one person. Retries belong to the same call. */
const callSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: id, ref: 'Contact', required: true },
    phone: { type: String, required: true },
    name: { type: String, default: null },
    kind: { type: String, enum: CALL_KINDS, required: true },
    /** The same reason never makes a second call. */
    triggerKey: { type: String, required: true },
    runId: { type: id, ref: 'AiCallRun', default: null },
    /** The bill or appointment the call is about. */
    refId: { type: id, default: null },
    /** The appointment's time when the call was planned: moved appointments get a new call. */
    refAt: { type: Date, default: null },
    /** What the agent sends back with every tool request. */
    ref: { type: String, required: true },
    status: { type: String, enum: CALL_STATUSES, default: 'queued' },
    /** Why it waits, was skipped or failed. */
    reason: { type: String, default: null },
    nextAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    /** Set while a call to this phone may be going on. */
    live: { type: Boolean, default: undefined },
    claimedAt: { type: Date, default: null },
    stopRequested: { type: Boolean, default: false },
    executionId: { type: String, default: null },
    /** Money held back for the attempt in progress, and the month it was taken from. */
    held: { type: Number, default: 0 },
    heldKey: { type: String, default: null },
    attempts: {
      type: [new Schema({ at: { type: Date, required: true }, executionId: { type: String, required: true }, result: { type: String, default: null }, seconds: { type: Number, default: 0 }, cost: { type: Number, default: 0 } }, { _id: false })],
      default: [],
    },
    seconds: { type: Number, default: 0 },
    cost: { type: Number, default: 0 },
    transcript: { type: String, default: '', select: false },
    summary: { type: String, default: '', select: false },
    hasRecording: { type: Boolean, default: false },
    outcome: { type: String, enum: [...CALL_OUTCOMES, null], default: null },
    /** Said by the agent through its tools during the call. */
    toolOutcome: { type: String, default: null },
    toolNote: { type: String, default: '', maxlength: 500 },
    bookingAt: { type: Date, default: null },
    appointmentId: { type: id, default: null },
    taskId: { type: id, default: null },
    /** What the WhatsApp message after the call came to. */
    whatsapp: { type: String, default: null },
    followedUp: { type: Boolean, default: false },
    endedAt: { type: Date, default: null },
    by: { type: String, default: null },
  },
  { timestamps: true },
);
callSchema.plugin(tenantScoped);
callSchema.index({ workspaceId: 1, triggerKey: 1 }, { unique: true });
callSchema.index({ workspaceId: 1, ref: 1 }, { unique: true });
callSchema.index({ workspaceId: 1, phone: 1, live: 1 }, { unique: true, partialFilterExpression: { live: true } });
callSchema.index({ workspaceId: 1, 'attempts.executionId': 1 });
callSchema.index({ workspaceId: 1, status: 1, nextAt: 1 });
callSchema.index({ workspaceId: 1, createdAt: -1 });
callSchema.index({ workspaceId: 1, contactId: 1 });
callSchema.index({ workspaceId: 1, runId: 1, status: 1 });
callSchema.index({ status: 1, nextAt: 1 });
export type AiCallDoc = HydratedDocument<InferSchemaType<typeof callSchema>>;
export const AiCall = model('AiCall', callSchema);
