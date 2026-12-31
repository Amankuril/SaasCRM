import express, { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission, requirePlanForChanges } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { graphAll } from '../fbads/fbads.graph.js';
import { asAppError, requireConnection } from '../fbads/fbads.service.js';
import { FbPage } from '../fbads/fbleads.model.js';
import { applySubscription, refreshPages } from '../fbads/fbleads.service.js';
import { StoredFile } from '../files/file.model.js';
import { toPublicFile } from '../files/file.routes.js';
import { storeFile } from '../files/file.service.js';
import { takeOver } from './social.ingest.js';
import { BrandKit, CreativeAsset, POST_STATUSES, SOCIAL_PLATFORMS, SocialEvent, SocialPerson, SocialPost, SocialRule, type SocialPostDoc, type SocialRuleDoc } from './social.model.js';
import { featureList, grantedPermissions, missingFor, type SocialFeature } from './social.permissions.js';
import { publishDue, refreshResults } from './social.posts.js';

/** Mounted at /api/workspaces/:workspaceId/social. */
export const socialRouter = Router({ mergeParams: true });
socialRouter.use(requirePlanForChanges);
const view = requirePermission('ads:view');
const manage = requirePermission('ads:manage');
const plan = requirePermission('campaigns:manage');
const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });
const pageIdSchema = z.string().regex(/^\d+$/, 'Choose a Page.');

// ---- setup ----

const publicPage = (p: { pageId: string; name?: string | null; socialActive?: boolean | null; igId?: string | null; igUsername?: string | null }) => ({ id: p.pageId, name: p.name || p.pageId, active: !!p.socialActive, instagram: p.igId ? { id: p.igId, username: p.igUsername ?? null } : null });

socialRouter.get('/setup', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [conn, pages] = await Promise.all([FbConnection.findOne({ workspaceId }).lean(), FbPage.find({ workspaceId, missing: false }).sort({ name: 1 }).lean()]);
  let features: ReturnType<typeof featureList> | null = null;
  let error: string | null = null;
  if (conn && conn.status !== 'disconnected') {
    try {
      features = featureList(await grantedPermissions(workspaceId));
    } catch (err) {
      error = (err as Error).message;
    }
  }
  res.json({ connected: conn?.status === 'connected', status: conn?.status ?? null, pages: pages.map(publicPage), features, error, businessLogin: !!env.META_ADS_CONFIG_ID, webhookUrl: `${env.PUBLIC_API_URL}/api/webhooks/meta/leadgen` });
});

/** Reads the Pages again, with the Instagram account linked to each. */
socialRouter.post('/pages/refresh', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  await refreshPages(workspaceId);
  const { ctx } = await requireConnection(workspaceId);
  const linked = await graphAll<{ id: string; instagram_business_account?: { id: string; username?: string } }>(ctx, '/me/accounts', { fields: 'id,instagram_business_account{id,username}' }).catch((err) => asAppError(workspaceId, err, 'Could not read the linked Instagram accounts'));
  for (const p of linked) await FbPage.updateOne({ workspaceId, pageId: p.id }, { igId: p.instagram_business_account?.id ?? null, igUsername: p.instagram_business_account?.username ?? null });
  res.json({ pages: (await FbPage.find({ workspaceId, missing: false }).sort({ name: 1 }).lean()).map(publicPage) });
});

/** Comments and messages of this Page start (or stop) reaching us. Rules decide what is answered. */
socialRouter.put('/pages/:pageId', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const pageId = parse(pageIdSchema, req.params.pageId);
  const { active } = parse(z.object({ active: z.boolean() }), req.body);
  const page = await FbPage.findOne({ workspaceId, pageId, missing: false });
  if (!page) throw notFound('Page not found. Refresh the page list.');
  if (active) {
    await requireConnection(workspaceId);
    if (await FbPage.exists({ pageId, socialActive: true, workspaceId: { $ne: workspaceId } }).setOptions({ skipTenantScope: true })) throw conflict('PAGE_IN_USE', 'Another workspace already answers for this Page. Switch it off there first.');
    const missing = missingFor('facebook_messages', await grantedPermissions(workspaceId));
    if (missing.length) throw conflict('PERMISSION_MISSING', `Facebook has not given these permissions yet: ${missing.join(', ')}. Allow them, then try again.`);
  }
  await applySubscription(workspaceId, pageId, { social: active });
  try {
    await FbPage.updateOne({ workspaceId, pageId }, { socialActive: active });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw conflict('PAGE_IN_USE', 'Another workspace already answers for this Page. Switch it off there first.');
    throw err;
  }
  await audit(req, { workspaceId, action: active ? 'fbads.social_on' : 'fbads.social_off', targetType: 'fb_page', targetId: pageId });
  res.status(204).end();
});

// ---- rules ----

const publicRule = (r: SocialRuleDoc) => ({ id: r.id as string, name: r.name, enabled: r.enabled, platforms: r.platforms, trigger: r.trigger, match: r.match, keywords: r.keywords, publicReply: r.publicReply, privateReply: r.privateReply, capHours: r.capHours });
const ruleSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the rule.').max(100),
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1, 'Choose Facebook or Instagram.').max(2),
    trigger: z.enum(['comment', 'message']),
    match: z.enum(['any', 'keywords']),
    keywords: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
    publicReply: z.string().trim().max(1000).default(''),
    privateReply: z.string().trim().max(1000).default(''),
    capHours: z.number({ invalid_type_error: 'Enter the hours.' }).int().min(1, 'At least 1 hour.').max(720, 'Up to 30 days.'),
  })
  .refine((v) => v.match === 'any' || v.keywords.length, { message: 'Add at least one word.', path: ['keywords'] })
  .refine((v) => (v.trigger === 'message' ? v.privateReply : v.publicReply || v.privateReply), { message: 'Write an answer.', path: ['privateReply'] });

/** What the login must allow before a rule can be switched on. */
function ruleNeeds(r: Pick<SocialRuleDoc, 'platforms' | 'trigger' | 'publicReply' | 'privateReply'>): SocialFeature[] {
  return (r.platforms as ('facebook' | 'instagram')[]).flatMap((p) => [...(r.trigger === 'comment' ? [`${p}_comments` as const] : []), ...(r.trigger === 'message' || r.privateReply ? [`${p}_messages` as const] : [])]);
}

socialRouter.get('/rules', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [rules, stats] = await Promise.all([SocialRule.find({ workspaceId }).sort({ createdAt: 1 }), SocialEvent.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, status: 'done', ruleId: { $ne: null } } }, { $group: { _id: '$ruleId', n: { $sum: 1 } } }])]);
  const n = new Map(stats.map((s) => [String(s._id), s.n]));
  res.json({ rules: rules.map((r) => ({ ...publicRule(r), answered: n.get(r.id as string) ?? 0 })) });
});

socialRouter.post('/rules', manage, async (req, res) => {
  const v = parse(ruleSchema, req.body);
  if ((await SocialRule.countDocuments({ workspaceId: req.workspace!._id })) >= 50) throw conflict('TOO_MANY_RULES', 'Up to 50 rules. Delete one you no longer need.');
  const rule = await SocialRule.create({ workspaceId: req.workspace!._id, ...v, publicReply: v.trigger === 'message' ? '' : v.publicReply, updatedBy: req.user!._id });
  await audit(req, { workspaceId: req.workspace!._id, action: 'auto_reply.social_created', targetType: 'social_rule', targetId: rule.id, metadata: { name: rule.name } });
  res.status(201).json({ rule: publicRule(rule) });
});

const findRule = async (workspaceId: Types.ObjectId, id: unknown) => {
  const rule = await SocialRule.findOne({ _id: objectId(id, 'Rule'), workspaceId });
  if (!rule) throw notFound('Rule not found.');
  return rule;
};
async function assertAllowed(workspaceId: Types.ObjectId, rule: SocialRuleDoc) {
  if (!(await FbPage.exists({ workspaceId, socialActive: true }))) throw conflict('NO_PAGE', 'Switch a Page on in Setup first.');
  const granted = await grantedPermissions(workspaceId);
  const missing = [...new Set(ruleNeeds(rule).flatMap((f) => missingFor(f, granted)))];
  if (missing.length) throw conflict('PERMISSION_MISSING', `Facebook has not given these permissions yet: ${missing.join(', ')}. See Setup.`);
}

socialRouter.put('/rules/:ruleId', manage, async (req, res) => {
  const rule = await findRule(req.workspace!._id, req.params.ruleId);
  const v = parse(ruleSchema, req.body);
  rule.set({ ...v, publicReply: v.trigger === 'message' ? '' : v.publicReply, updatedBy: req.user!._id });
  if (rule.enabled) await assertAllowed(req.workspace!._id, rule);
  await rule.save();
  await audit(req, { workspaceId: req.workspace!._id, action: 'auto_reply.social_updated', targetType: 'social_rule', targetId: rule.id, metadata: { name: rule.name } });
  res.json({ rule: publicRule(rule) });
});

socialRouter.post('/rules/:ruleId/enabled', manage, async (req, res) => {
  const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
  const rule = await findRule(req.workspace!._id, req.params.ruleId);
  if (enabled) await assertAllowed(req.workspace!._id, rule);
  rule.enabled = enabled;
  await rule.save();
  await audit(req, { workspaceId: req.workspace!._id, action: enabled ? 'auto_reply.social_on' : 'auto_reply.social_off', targetType: 'social_rule', targetId: rule.id, metadata: { name: rule.name } });
  res.json({ rule: publicRule(rule) });
});

socialRouter.delete('/rules/:ruleId', manage, async (req, res) => {
  const rule = await findRule(req.workspace!._id, req.params.ruleId);
  await rule.deleteOne();
  await audit(req, { workspaceId: req.workspace!._id, action: 'auto_reply.social_deleted', targetType: 'social_rule', targetId: rule.id, metadata: { name: rule.name } });
  res.status(204).end();
});

// ---- log ----

socialRouter.get('/activity', view, async (req, res) => {
  const v = parse(z.object({ status: z.enum(['received', 'processing', 'done', 'skipped', 'failed']).optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const filter = { workspaceId, ...(v.status ? { status: v.status } : {}) };
  const [rows, total] = await Promise.all([SocialEvent.find(filter).sort({ createdAt: -1 }).skip((v.page - 1) * 50).limit(50).lean(), SocialEvent.countDocuments(filter)]);
  const people = new Map((await SocialPerson.find({ workspaceId, personId: { $in: rows.map((r) => r.personId) } }).lean()).map((p) => [`${p.platform}:${p.pageId}:${p.personId}`, p]));
  const now = new Date();
  res.json({
    total,
    events: rows.map((e) => {
      const p = people.get(`${e.platform}:${e.pageId}:${e.personId}`);
      return { id: String(e._id), platform: e.platform, kind: e.kind, person: e.personName ?? p?.name ?? null, text: e.text, at: e.at, status: e.status, reason: e.reason, rule: e.ruleName, actions: e.actions.map((a) => ({ kind: a.kind, status: a.status, text: a.text, error: a.error })), stopped: !!p?.stopped, humanUntil: p?.humanUntil && p.humanUntil > now ? p.humanUntil : null };
    }),
  });
});

/** "I will answer this person myself", or hand them back to the rules. */
socialRouter.post('/activity/:eventId/takeover', requirePermission('messages:send'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { on } = parse(z.object({ on: z.boolean() }), req.body);
  const e = await SocialEvent.findOne({ _id: objectId(req.params.eventId, 'Entry'), workspaceId }).lean();
  if (!e) throw notFound('Entry not found.');
  await takeOver(workspaceId, { platform: e.platform, pageId: e.pageId, personId: e.personId }, on ? new Date(Date.now() + 7 * 86_400_000) : null);
  await audit(req, { workspaceId, action: on ? 'auto_reply.social_paused_person' : 'auto_reply.social_resumed_person' });
  res.status(204).end();
});

// ---- content calendar ----

const publicPost = (p: SocialPostDoc, files: Map<string, ReturnType<typeof toPublicFile>>) => ({
  id: p.id as string,
  type: p.type,
  text: p.text,
  file: p.fileId ? (files.get(String(p.fileId)) ?? null) : null,
  pageId: p.pageId,
  platforms: p.platforms,
  scheduledAt: p.scheduledAt,
  status: p.status,
  rev: p.rev,
  targets: p.targets.map((t) => ({ platform: t.platform, status: t.status, error: t.error, permalink: t.permalink, likes: t.likes, comments: t.comments, resultsAt: t.resultsAt, sentAt: t.sentAt })),
  history: p.history.map((h) => ({ at: h.at, text: h.text, by: h.by })),
  createdAt: p.createdAt,
});
async function withFiles(workspaceId: Types.ObjectId, ids: unknown[]) {
  return new Map((await StoredFile.find({ workspaceId, _id: { $in: ids.filter(Boolean) } })).map((f) => [f.id as string, toPublicFile(f)]));
}
const onePost = async (p: SocialPostDoc) => ({ post: publicPost(p, await withFiles(p.workspaceId, [p.fileId])) });

const postSchema = z
  .object({
    type: z.enum(['text', 'image', 'reel']),
    text: z.string().trim().max(5000).default(''),
    fileId: z.string().nullable().default(null),
    pageId: pageIdSchema,
    platforms: z.array(z.enum(SOCIAL_PLATFORMS)).min(1, 'Choose where to publish.').max(2).transform((v) => [...new Set(v)]),
    scheduledAt: z.coerce.date().nullable().default(null),
  })
  .refine((v) => v.type !== 'text' || v.text, { message: 'Write the post.', path: ['text'] })
  .refine((v) => v.type === 'text' || v.fileId, { message: 'Add a file.', path: ['fileId'] })
  .refine((v) => v.type !== 'text' || !v.platforms.includes('instagram'), { message: 'Instagram needs a picture or a video.', path: ['platforms'] })
  .refine((v) => !v.platforms.includes('instagram') || v.text.length <= 2200, { message: 'Instagram allows up to 2,200 letters.', path: ['text'] });

async function readPost(workspaceId: Types.ObjectId, body: unknown) {
  const v = parse(postSchema, body);
  const page = await FbPage.findOne({ workspaceId, pageId: v.pageId, missing: false }).lean();
  if (!page) throw invalid('pageId', 'Choose a Page.');
  if (v.platforms.includes('instagram') && !page.igId) throw invalid('platforms', 'No Instagram business account is linked to this Page. Link it on Facebook, then refresh in Setup.');
  if (v.type === 'text') return { ...v, fileId: null };
  const file = await StoredFile.findOne({ _id: objectId(v.fileId, 'File'), workspaceId }).lean();
  if (!file) throw invalid('fileId', 'File not found.');
  if (file.kind !== (v.type === 'reel' ? 'video' : 'image')) throw invalid('fileId', v.type === 'reel' ? 'A reel needs an MP4 video.' : 'Choose a picture.');
  if (v.platforms.includes('instagram') && v.type === 'image' && file.mimeType !== 'image/jpeg') throw invalid('fileId', 'Instagram takes JPG pictures only. Save this one as JPG.');
  return { ...v, fileId: file._id };
}
const note = (text: string, by: string | null) => ({ at: new Date(), text, by });

socialRouter.get('/posts', view, async (req, res) => {
  const v = parse(z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), status: z.enum(POST_STATUSES).optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const posts = await SocialPost.find({
    workspaceId,
    ...(v.status ? { status: v.status } : {}),
    // Ideas without a date are always listed.
    ...(v.from && v.to ? { $or: [{ scheduledAt: { $gte: v.from, $lt: v.to } }, { scheduledAt: null }] } : {}),
  }).sort({ scheduledAt: 1, createdAt: -1 }).limit(500);
  const files = await withFiles(workspaceId, posts.map((p) => p.fileId));
  res.json({ posts: posts.map((p) => publicPost(p, files)) });
});

socialRouter.post('/posts', plan, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const v = await readPost(workspaceId, req.body);
  const post = await SocialPost.create({ workspaceId, ...v, createdBy: req.user!._id, history: [note('Created', req.user!.name)] });
  res.status(201).json(await onePost(post));
});

const findPost = async (workspaceId: Types.ObjectId, id: unknown) => {
  const post = await SocialPost.findOne({ _id: objectId(id, 'Post'), workspaceId });
  if (!post) throw notFound('Post not found.');
  return post;
};
const MOVED = 'This post changed in the meantime. Reload and look at it again.';
/** Changes a post only while it still is what the person saw. */
async function change(post: SocialPostDoc, rev: number, from: readonly string[], update: Record<string, unknown>) {
  const next = await SocialPost.findOneAndUpdate({ _id: post._id, workspaceId: post.workspaceId, rev, status: { $in: from } }, update, { new: true });
  if (!next) throw conflict('POST_CHANGED', MOVED);
  return next;
}
const revSchema = z.object({ rev: z.number().int() });

/** An edit after approval needs a new approval. */
socialRouter.put('/posts/:postId', plan, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const post = await findPost(workspaceId, req.params.postId);
  const { rev } = parse(revSchema, req.body);
  if (post.targets.some((t) => t.status === 'sent')) throw conflict('ALREADY_OUT', 'This post is already out on one platform, so it cannot be changed here.');
  const v = await readPost(workspaceId, req.body);
  const status = post.status === 'draft' ? 'draft' : 'pending';
  const next = await change(post, rev, ['draft', 'pending', 'scheduled', 'failed'], { $set: { ...v, status, targets: [], approvedBy: null }, $inc: { rev: 1 }, $push: { history: note(post.status === 'scheduled' ? 'Changed, needs approval again' : 'Changed', req.user!.name) } });
  res.json(await onePost(next));
});

socialRouter.post('/posts/:postId/submit', plan, async (req, res) => {
  const post = await findPost(req.workspace!._id, req.params.postId);
  const next = await change(post, parse(revSchema, req.body).rev, ['draft'], { $set: { status: 'pending' }, $push: { history: note('Sent for approval', req.user!.name) } });
  res.json(await onePost(next));
});

/** Back to draft, from approval or from the plan. */
socialRouter.post('/posts/:postId/withdraw', plan, async (req, res) => {
  const post = await findPost(req.workspace!._id, req.params.postId);
  const next = await change(post, parse(revSchema, req.body).rev, ['pending', 'scheduled'], { $set: { status: 'draft', approvedBy: null }, $push: { history: note('Taken back to draft', req.user!.name) } });
  res.json(await onePost(next));
});

async function assertCanPublish(workspaceId: Types.ObjectId, post: SocialPostDoc) {
  await requireConnection(workspaceId);
  const granted = await grantedPermissions(workspaceId);
  const missing = [...new Set((post.platforms as ('facebook' | 'instagram')[]).flatMap((p) => missingFor(`${p}_posts`, granted)))];
  if (missing.length) throw conflict('PERMISSION_MISSING', `Facebook has not given these permissions yet: ${missing.join(', ')}. See Setup.`);
}

socialRouter.post('/posts/:postId/approve', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { rev, now } = parse(revSchema.extend({ now: z.boolean().default(false) }), req.body);
  const post = await findPost(workspaceId, req.params.postId);
  if (!now && (!post.scheduledAt || post.scheduledAt.getTime() < Date.now() - 60_000)) throw conflict('NO_TIME', 'Choose a time in the future, or publish it now.');
  await assertCanPublish(workspaceId, post);
  const next = await change(post, rev, ['draft', 'pending'], { $set: { status: 'scheduled', approvedBy: req.user!._id, ...(now ? { scheduledAt: new Date() } : {}) }, $push: { history: note(now ? 'Approved, publish now' : 'Approved', req.user!.name) } });
  await audit(req, { workspaceId, action: 'campaign.social_post_approved', targetType: 'social_post', targetId: next.id, metadata: { platforms: next.platforms, now } });
  if (now) await publishDue(new Date(), next._id);
  res.json(await onePost((await SocialPost.findOne({ _id: next._id, workspaceId }))!));
});

/** Tries again where it did not go out. `checked`: somebody looked at the Page and the post is not there. */
socialRouter.post('/posts/:postId/retry', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { rev, checked } = parse(revSchema.extend({ checked: z.boolean().default(false) }), req.body);
  const post = await findPost(workspaceId, req.params.postId);
  if (!checked && post.targets.some((t) => t.status === 'unconfirmed')) throw conflict('CHECK_FIRST', 'This post may already be out. Look at the Page first, then confirm that it is not there.');
  await assertCanPublish(workspaceId, post);
  const next = await change(post, rev, ['failed', 'partly'], { $set: { status: 'scheduled', scheduledAt: new Date(), targets: post.targets.filter((t) => t.status === 'sent') }, $inc: { rev: 1 }, $push: { history: note('Tried again', req.user!.name) } });
  await audit(req, { workspaceId, action: 'campaign.social_post_retried', targetType: 'social_post', targetId: next.id });
  await publishDue(new Date(), next._id);
  res.json(await onePost((await SocialPost.findOne({ _id: next._id, workspaceId }))!));
});

socialRouter.post('/posts/:postId/results', view, async (req, res) => {
  const post = await findPost(req.workspace!._id, req.params.postId);
  await refreshResults(post);
  res.json(await onePost(post));
});

socialRouter.delete('/posts/:postId', plan, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const post = await findPost(workspaceId, req.params.postId);
  // The record of what went out stays.
  const r = await SocialPost.deleteOne({ _id: post._id, workspaceId, status: { $in: ['draft', 'pending', 'scheduled', 'failed'] } });
  if (!r.deletedCount) throw conflict('POST_OUT', 'A published post cannot be deleted here. Delete it on Facebook or Instagram.');
  await audit(req, { workspaceId, action: 'campaign.social_post_deleted', targetType: 'social_post', targetId: post.id });
  res.status(204).end();
});

// ---- brand kit and creative library ----

socialRouter.get('/brand', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [kit, items] = await Promise.all([BrandKit.findOne({ workspaceId }).lean(), CreativeAsset.find({ workspaceId }).sort({ createdAt: -1 }).limit(300).lean()]);
  const files = await withFiles(workspaceId, [kit?.logoFileId, ...items.map((i) => i.fileId)]);
  res.json({
    kit: { logo: kit?.logoFileId ? (files.get(String(kit.logoFileId)) ?? null) : null, colors: (kit?.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })), font: kit?.font ?? '', notes: kit?.notes ?? '' },
    creatives: items.flatMap((i) => {
      const file = files.get(String(i.fileId));
      return file ? [{ id: String(i._id), name: i.name, kind: i.kind, label: i.label, file, createdAt: i.createdAt }] : [];
    }),
  });
});

socialRouter.put('/brand', plan, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const v = parse(z.object({ logoFileId: z.string().nullable().default(null), colors: z.array(z.object({ name: z.string().trim().max(40).default(''), hex: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1A7F5A.') })).max(12), font: z.string().trim().max(80), notes: z.string().trim().max(2000) }), req.body);
  if (v.logoFileId && !(await StoredFile.exists({ _id: objectId(v.logoFileId, 'File'), workspaceId, kind: 'image' }))) throw invalid('logoFileId', 'Choose a picture.');
  await BrandKit.updateOne({ workspaceId }, { $set: v }, { upsert: true });
  res.status(204).end();
});

/** Uploads into the library. `library=no` keeps a one-off (the logo) out of it. */
socialRouter.post('/files', plan, express.raw({ type: ['image/jpeg', 'image/png', 'video/mp4'], limit: '17mb' }), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (!Buffer.isBuffer(req.body)) throw badRequest('INVALID_FILE', 'Upload a JPG or PNG picture, or an MP4 video.');
  const { file } = await storeFile(workspaceId, req.user!._id, { data: req.body, mimeType, name: uploadFileName(req.headers['x-file-name'], 'file') });
  if (req.query.library !== 'no') await CreativeAsset.updateOne({ workspaceId, fileId: file._id }, { $setOnInsert: { name: file.name.slice(0, 120), kind: file.kind, createdBy: req.user!._id } }, { upsert: true });
  res.status(201).json({ file: toPublicFile(file) });
});

socialRouter.patch('/creatives/:creativeId', plan, async (req, res) => {
  const v = parse(z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), label: z.string().trim().max(40).default('') }), req.body);
  const r = await CreativeAsset.updateOne({ _id: objectId(req.params.creativeId, 'Creative'), workspaceId: req.workspace!._id }, v);
  if (!r.matchedCount) throw notFound('Creative not found.');
  res.status(204).end();
});

/** Out of the library only: posts that use the file keep it. */
socialRouter.delete('/creatives/:creativeId', plan, async (req, res) => {
  const r = await CreativeAsset.deleteOne({ _id: objectId(req.params.creativeId, 'Creative'), workspaceId: req.workspace!._id });
  if (!r.deletedCount) throw notFound('Creative not found.');
  res.status(204).end();
});
