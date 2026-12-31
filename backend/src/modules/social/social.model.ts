import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

export const SOCIAL_PLATFORMS = ['facebook', 'instagram'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
const id = Schema.Types.ObjectId;

/** Automatic answer to comments or messages. Off until somebody switches it on. */
const ruleSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 100 },
    enabled: { type: Boolean, default: false },
    platforms: { type: [{ type: String, enum: SOCIAL_PLATFORMS }], required: true },
    trigger: { type: String, enum: ['comment', 'message'], required: true },
    match: { type: String, enum: ['any', 'keywords'], required: true },
    keywords: { type: [String], default: [] },
    /** Written under the comment, where everybody sees it. */
    publicReply: { type: String, trim: true, maxlength: 1000, default: '' },
    /** The private message; for the message trigger, the answer. */
    privateReply: { type: String, trim: true, maxlength: 1000, default: '' },
    /** The same person gets this answer once in this many hours. */
    capHours: { type: Number, default: 24, min: 1, max: 720 },
    updatedBy: { type: id, ref: 'User', default: null },
  },
  { timestamps: true },
);
ruleSchema.plugin(tenantScoped);
ruleSchema.index({ workspaceId: 1, enabled: 1, trigger: 1, createdAt: 1 });
export type SocialRuleDoc = HydratedDocument<InferSchemaType<typeof ruleSchema>>;
export const SocialRule = model('SocialRule', ruleSchema);

/**
 * sending: claimed. unconfirmed: Meta did not answer, so it may have gone out; never sent again by itself.
 * retry: Meta clearly refused for now (too many calls), so sending again is safe.
 */
const actionSchema = new Schema(
  {
    kind: { type: String, enum: ['public', 'private', 'message'], required: true },
    status: { type: String, enum: ['sending', 'sent', 'failed', 'unconfirmed', 'retry'], required: true },
    text: { type: String, required: true },
    error: { type: String, default: null },
    metaId: { type: String, default: null },
    at: { type: Date, required: true },
  },
  { _id: false },
);

/** One comment or message and what was done with it: the log. Kept 90 days. */
const eventSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    /** "comment:<id>" or "message:<id>": a repeated webhook is the same event. */
    key: { type: String, required: true },
    platform: { type: String, enum: SOCIAL_PLATFORMS, required: true },
    kind: { type: String, enum: ['comment', 'message'], required: true },
    pageId: { type: String, required: true },
    commentId: { type: String, default: null },
    postId: { type: String, default: null },
    personId: { type: String, required: true },
    personName: { type: String, default: null },
    text: { type: String, default: '', maxlength: 2000 },
    at: { type: Date, required: true },
    status: { type: String, enum: ['received', 'processing', 'done', 'skipped', 'failed'], default: 'received' },
    reason: { type: String, default: null },
    ruleId: { type: id, ref: 'SocialRule', default: null },
    ruleName: { type: String, default: null },
    actions: { type: [actionSchema], default: [] },
    attempts: { type: Number, default: 0 },
    nextAt: { type: Date, required: true },
    lockedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
eventSchema.plugin(tenantScoped);
eventSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
eventSchema.index({ workspaceId: 1, createdAt: -1 });
eventSchema.index({ workspaceId: 1, personId: 1 });
eventSchema.index({ status: 1, nextAt: 1 });
eventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });
export type SocialEventDoc = HydratedDocument<InferSchemaType<typeof eventSchema>>;
export const SocialEvent = model('SocialEvent', eventSchema);

/** Somebody on Facebook or Instagram: asked to stop, talks with a person, or was answered recently. */
const personSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    platform: { type: String, enum: SOCIAL_PLATFORMS, required: true },
    pageId: { type: String, required: true },
    personId: { type: String, required: true },
    name: { type: String, default: null },
    stopped: { type: Boolean, default: false },
    humanUntil: { type: Date, default: null },
    /** Rule id -> when it last answered this person. */
    last: { type: Schema.Types.Mixed, default: {} },
    day: { type: String, default: null },
    dayCount: { type: Number, default: 0 },
  },
  { timestamps: true, minimize: false },
);
personSchema.plugin(tenantScoped);
personSchema.index({ workspaceId: 1, platform: 1, pageId: 1, personId: 1 }, { unique: true });
export const SocialPerson = model('SocialPerson', personSchema);

export const POST_STATUSES = ['draft', 'pending', 'scheduled', 'publishing', 'published', 'partly', 'failed'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

const targetSchema = new Schema(
  {
    platform: { type: String, enum: SOCIAL_PLATFORMS, required: true },
    /** container: Instagram is preparing the picture or video. */
    status: { type: String, enum: ['waiting', 'sending', 'container', 'sent', 'failed', 'unconfirmed'], default: 'waiting' },
    containerId: { type: String, default: null },
    /** Facebook reel: upload -> finish -> finishing. Once `finishing` is written, publishing is never asked for again. */
    phase: { type: String, enum: ['upload', 'finish', 'finishing', null], default: null },
    postId: { type: String, default: null },
    permalink: { type: String, default: null },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    nextAt: { type: Date, default: null },
    lockedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
    likes: { type: Number, default: null },
    comments: { type: Number, default: null },
    resultsAt: { type: Date, default: null },
  },
  { _id: false },
);

/** A planned post: draft, waiting for approval, scheduled, out. */
const postSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    type: { type: String, enum: ['text', 'image', 'reel'], required: true },
    text: { type: String, trim: true, maxlength: 5000, default: '' },
    fileId: { type: id, ref: 'StoredFile', default: null },
    pageId: { type: String, required: true },
    platforms: { type: [{ type: String, enum: SOCIAL_PLATFORMS }], required: true },
    scheduledAt: { type: Date, default: null },
    status: { type: String, enum: POST_STATUSES, default: 'draft' },
    /** Goes up with every edit: an approval covers exactly what was read. */
    rev: { type: Number, default: 1 },
    targets: { type: [targetSchema], default: [] },
    history: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
    createdBy: { type: id, ref: 'User', default: null },
    approvedBy: { type: id, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
postSchema.plugin(tenantScoped);
postSchema.index({ workspaceId: 1, scheduledAt: -1 });
postSchema.index({ workspaceId: 1, status: 1, updatedAt: -1 });
postSchema.index({ status: 1, scheduledAt: 1 });
export type SocialPostDoc = HydratedDocument<InferSchemaType<typeof postSchema>>;
export const SocialPost = model('SocialPost', postSchema);

const brandSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    logoFileId: { type: id, ref: 'StoredFile', default: null },
    colors: { type: [new Schema({ name: { type: String, trim: true, maxlength: 40, default: '' }, hex: { type: String, required: true } }, { _id: false })], default: [] },
    font: { type: String, trim: true, maxlength: 80, default: '' },
    notes: { type: String, trim: true, maxlength: 2000, default: '' },
  },
  { timestamps: true },
);
brandSchema.plugin(tenantScoped);
export const BrandKit = model('BrandKit', brandSchema);

/** Pictures and videos kept for posts and ads. */
const creativeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    fileId: { type: id, ref: 'StoredFile', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    kind: { type: String, enum: ['image', 'video'], required: true },
    label: { type: String, trim: true, maxlength: 40, default: '' },
    createdBy: { type: id, ref: 'User', default: null },
  },
  { timestamps: true },
);
creativeSchema.plugin(tenantScoped);
creativeSchema.index({ workspaceId: 1, fileId: 1 }, { unique: true });
creativeSchema.index({ workspaceId: 1, createdAt: -1 });
export const CreativeAsset = model('CreativeAsset', creativeSchema);
