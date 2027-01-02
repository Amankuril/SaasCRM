import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

export const AI_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
export type AiModel = (typeof AI_MODELS)[number];

/** One AI agent per workspace: how it talks, what it may answer, when it hands off. */
const aiAgentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    enabled: { type: Boolean, default: false },
    // Answer customer messages that no flow handles. Off = only flows/inbox drafts use the AI.
    autoReply: { type: Boolean, default: false },
    name: { type: String, trim: true, maxlength: 60, default: 'Assistant' },
    tone: { type: String, enum: ['friendly', 'professional', 'concise'], default: 'friendly' },
    // "auto" replies in the customer's language.
    language: { type: String, default: 'auto' },
    businessContext: { type: String, trim: true, maxlength: 2000, default: '' },
    instructions: { type: String, trim: true, maxlength: 4000, default: '' },
    fallbackMessage: { type: String, trim: true, maxlength: 500, default: "Sorry, I couldn't find that. A teammate will get back to you shortly." },
    handoffMessage: { type: String, trim: true, maxlength: 500, default: 'Let me connect you with a teammate who can help.' },
    escalationKeywords: { type: [String], default: ['human', 'agent', 'complaint', 'refund'] },
    // Cap on automatic replies per conversation before a human must step in.
    maxRepliesPerConversation: { type: Number, min: 1, max: 50, default: 5 },
    model: { type: String, enum: AI_MODELS, default: 'claude-opus-5-5' },
    // Bring-your-own Anthropic key (encrypted). Falls back to the platform key when unset.
    apiKeyEncrypted: { type: String, default: null, select: false },
    apiKeyLast4: { type: String, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // ---- set by the training studio ----
    /** Published from the studio: answers must be backed by the knowledge and the platform safety rules apply. */
    strict: { type: Boolean, default: false },
    /** May tell people their own dues and appointment times (only for the number they write from). */
    shareRecords: { type: Boolean, default: false },
    neverSay: { type: [String], default: [] },
    handoffRules: { type: String, trim: true, maxlength: 2000, default: '' },
    profile: { type: Schema.Types.Mixed, default: () => ({}) },
    /** What to ask a new lead for (leadCapture). Empty: nothing is asked. */
    leadFields: { type: [String], default: [] },
    /** Changes not live yet. */
    draft: { type: Schema.Types.Mixed, default: null },
    publishedVersion: { type: Number, default: null },
  },
  { timestamps: true, minimize: false },
);

aiAgentSchema.plugin(tenantScoped);
aiAgentSchema.index({ workspaceId: 1 }, { unique: true });

export type AiAgentDoc = HydratedDocument<InferSchemaType<typeof aiAgentSchema>>;
export const AiAgent = model('AiAgent', aiAgentSchema);

/** One row per model call, for cost/quality reporting. Never stores message text. */
const aiUsageSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation', default: null },
    purpose: { type: String, enum: ['auto_reply', 'flow', 'draft', 'test', 'fb_lead', 'knowledge', 'import', 'insight'], required: true },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    outcome: { type: String, enum: ['answered', 'handoff', 'error', 'escalated', 'capped'], required: true },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    latencyMs: { type: Number, default: 0 },
    sourceCount: { type: Number, default: 0 },
    error: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

aiUsageSchema.plugin(tenantScoped);
aiUsageSchema.index({ workspaceId: 1, createdAt: -1 });

export type AiUsageAttrs = InferSchemaType<typeof aiUsageSchema>;
export const AiUsage = model('AiUsage', aiUsageSchema);

/** What was live, and when. Never edited: going back to an old version publishes a copy of it. */
const aiVersionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    config: { type: Schema.Types.Mixed, required: true },
    // initial: what was live before versions existed; settings: changed directly through the settings API.
    kind: { type: String, enum: ['initial', 'publish', 'settings', 'restore'], required: true },
    restoredFrom: { type: Number, default: null },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    by: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
aiVersionSchema.plugin(tenantScoped);
aiVersionSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
export type AiVersionDoc = HydratedDocument<InferSchemaType<typeof aiVersionSchema>>;
export const AiVersion = model('AiVersion', aiVersionSchema);

/** A customer question the AI could not answer. The owner's approved answer becomes knowledge. */
const aiQuestionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    /** The question without case and punctuation, so the same one is listed once. */
    key: { type: String, required: true },
    question: { type: String, required: true, maxlength: 500 },
    reason: { type: String, default: '', maxlength: 500 },
    count: { type: Number, default: 0 },
    lastAskedAt: { type: Date, required: true },
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation', default: null },
    status: { type: String, enum: ['open', 'answered', 'dismissed'], default: 'open' },
    /** Written but not approved yet, or the approved text. */
    answer: { type: String, default: '', maxlength: 5000 },
    sourceId: { type: Schema.Types.ObjectId, ref: 'KnowledgeSource', default: null },
    approvedBy: { type: String, default: null },
    approvedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
aiQuestionSchema.plugin(tenantScoped);
aiQuestionSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
aiQuestionSchema.index({ workspaceId: 1, status: 1, lastAskedAt: -1 });
export type AiQuestionDoc = HydratedDocument<InferSchemaType<typeof aiQuestionSchema>>;
export const AiQuestion = model('AiQuestion', aiQuestionSchema);
