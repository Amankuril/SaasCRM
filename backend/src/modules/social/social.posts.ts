import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { hasAccess } from '../billing/billing.service.js';
import { FbError, graph, type CallContext } from '../fbads/fbads.graph.js';
import { asAppError } from '../fbads/fbads.service.js';
import { FbPage } from '../fbads/fbleads.model.js';
import { pageContext } from '../fbads/fbleads.service.js';
import { StoredFile } from '../files/file.model.js';
import { publicFileUrl } from '../files/file.service.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { STUCK_MS, permissionError } from './social.engine.js';
import { SocialPost, type SocialPlatform, type SocialPostDoc } from './social.model.js';

const MINUTE = 60_000;
/** After an outage a post is not published hours after its moment without anybody knowing. */
export const LATE_MS = 6 * 60 * MINUTE;
const MAX_ATTEMPTS = 40;

type Target = SocialPostDoc['targets'][number];
const LOST = 'Meta did not answer, so the post may be out. Look at the Page before you try again.';
const PERMISSION = { facebook: 'pages_manage_posts', instagram: 'instagram_content_publish' } as const;

const set = (post: SocialPostDoc, platform: SocialPlatform, v: Record<string, unknown>) =>
  SocialPost.updateOne({ _id: post._id, workspaceId: post.workspaceId, 'targets.platform': platform }, { $set: Object.fromEntries(Object.entries({ lockedAt: null, ...v }).map(([k, x]) => [`targets.$.${k}`, x])) });

/** Takes one platform of a post for this run, or null when another run has it. */
async function claim(post: SocialPostDoc, platform: SocialPlatform, now: Date): Promise<{ target: Target; from: string } | null> {
  for (const from of ['waiting', 'container'] as const) {
    const old = await SocialPost.findOneAndUpdate(
      { _id: post._id, workspaceId: post.workspaceId, status: 'publishing', targets: { $elemMatch: { platform, status: from, $or: [{ nextAt: null }, { nextAt: { $lte: now } }] } } },
      { $set: { 'targets.$.status': 'sending', 'targets.$.lockedAt': now }, $inc: { 'targets.$.attempts': 1 } },
      { new: true },
    );
    if (old) return { target: old.targets.find((t) => t.platform === platform)!, from };
  }
  return null;
}

async function toFacebook(ctx: CallContext, post: SocialPostDoc, url: string | null) {
  const r = url
    ? await graph<{ id?: string; post_id?: string }>(ctx, { method: 'POST', path: `/${post.pageId}/photos`, params: { url, ...(post.text ? { caption: post.text } : {}) }, once: true })
    : await graph<{ id?: string; post_id?: string }>(ctx, { method: 'POST', path: `/${post.pageId}/feed`, params: { message: post.text }, once: true });
  await set(post, 'facebook', { status: 'sent', postId: r.post_id ?? r.id ?? null, sentAt: new Date(), error: null });
}

/** Meta takes 30 reels per Page in 24 hours. */
const REELS_PER_DAY = 30;
interface VideoStatus {
  status?: { video_status?: string; uploading_phase?: { status?: string }; processing_phase?: { status?: string; error?: { message?: string } }; publishing_phase?: { status?: string; publish_status?: string; error?: { message?: string } } };
}

/** Reads what became of a reel. Only `published` counts as out. */
async function reelState(ctx: CallContext, videoId: string): Promise<{ state: 'published' | 'error' | 'uploading' | 'uploaded'; error: string | null }> {
  const { status: s } = await graph<VideoStatus>(ctx, { method: 'GET', path: `/${videoId}`, params: { fields: 'status' }, once: true });
  if (s?.publishing_phase?.publish_status === 'published') return { state: 'published', error: null };
  const error = s?.publishing_phase?.error?.message ?? s?.processing_phase?.error?.message ?? null;
  if (['error', 'upload_failed', 'expired'].includes(s?.video_status ?? '') || s?.publishing_phase?.publish_status === 'error' || s?.publishing_phase?.status === 'error' || s?.processing_phase?.status === 'error') return { state: 'error', error };
  return { state: ['upload_complete', 'processing', 'ready'].includes(s?.video_status ?? '') || s?.uploading_phase?.status === 'complete' ? 'uploaded' : 'uploading', error: null };
}

/** A Facebook reel: make a place for it, let Meta fetch the video, then publish. Only the last step must not happen twice. */
async function reelToFacebook(ctx: CallContext, post: SocialPostDoc, target: Target, url: string, now: Date) {
  const later = new Date(now.getTime() + MINUTE);
  if (!target.containerId) {
    const today = await SocialPost.countDocuments({ workspaceId: post.workspaceId, pageId: post.pageId, type: 'reel', targets: { $elemMatch: { platform: 'facebook', status: 'sent', sentAt: { $gt: new Date(now.getTime() - 24 * 60 * MINUTE) } } } });
    if (today >= REELS_PER_DAY) return void (await set(post, 'facebook', { status: 'failed', error: 'Facebook takes 30 reels per Page in 24 hours. Try again later.' }));
    const r = await graph<{ video_id: string }>(ctx, { method: 'POST', path: `/${post.pageId}/video_reels`, params: { upload_phase: 'start' }, once: true });
    return void (await set(post, 'facebook', { status: 'container', containerId: String(r.video_id), phase: 'upload', nextAt: now }));
  }
  const videoId = target.containerId;
  if (target.phase === 'upload') {
    await graph(ctx, { method: 'POST', path: `/${videoId}`, hosted: { fileUrl: url }, once: true });
    return void (await set(post, 'facebook', { status: 'container', phase: 'finish', nextAt: now }));
  }
  const s = await reelState(ctx, videoId);
  if (s.state === 'published') return void (await set(post, 'facebook', { status: 'sent', postId: videoId, sentAt: now, error: null }));
  if (s.state === 'error') return void (await set(post, 'facebook', { status: 'failed', error: `Facebook could not use the video${s.error ? `: ${s.error}` : '. It needs 3 to 90 seconds, upright, at least 540 x 960.'}`.slice(0, 500) }));
  if (target.phase === 'finishing' || s.state === 'uploading') return void (await set(post, 'facebook', { status: 'container', nextAt: later }));
  // Written down first: after a crash or a lost answer we only look, and never publish again.
  await SocialPost.updateOne({ _id: post._id, workspaceId: post.workspaceId, 'targets.platform': 'facebook' }, { $set: { 'targets.$.phase': 'finishing' } });
  target.phase = 'finishing';
  await graph(ctx, { method: 'POST', path: `/${post.pageId}/video_reels`, params: { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', ...(post.text ? { description: post.text } : {}) }, once: true });
  await set(post, 'facebook', { status: 'container', nextAt: later, error: null });
}

/** Instagram in two steps: it prepares the file first, then publishes it. Preparing again is harmless; publishing is not. */
async function toInstagram(ctx: CallContext, post: SocialPostDoc, target: Target, igId: string, url: string, now: Date) {
  if (!target.containerId) {
    const r = await graph<{ id: string }>(ctx, { method: 'POST', path: `/${igId}/media`, params: { ...(post.type === 'reel' ? { media_type: 'REELS', video_url: url } : { image_url: url }), ...(post.text ? { caption: post.text } : {}) }, once: true });
    await set(post, 'instagram', { status: 'container', containerId: r.id, nextAt: post.type === 'reel' ? new Date(now.getTime() + MINUTE) : now });
    return;
  }
  const c = await graph<{ status_code?: string; status?: string }>(ctx, { method: 'GET', path: `/${target.containerId}`, params: { fields: 'status_code,status' }, once: true });
  // Published by an earlier try whose answer was lost.
  if (c.status_code === 'PUBLISHED') return void (await set(post, 'instagram', { status: 'sent', sentAt: now, error: null }));
  if (c.status_code === 'ERROR' || c.status_code === 'EXPIRED') return void (await set(post, 'instagram', { status: 'failed', containerId: null, error: `Instagram could not use the file${c.status ? `: ${c.status}` : '.'}`.slice(0, 500) }));
  if (c.status_code !== 'FINISHED') return void (await set(post, 'instagram', { status: 'container', nextAt: new Date(now.getTime() + MINUTE) }));
  const r = await graph<{ id?: string }>(ctx, { method: 'POST', path: `/${igId}/media_publish`, params: { creation_id: target.containerId }, once: true });
  await set(post, 'instagram', { status: 'sent', postId: r.id ?? null, sentAt: new Date(), error: null });
}

async function publishTarget(post: SocialPostDoc, platform: SocialPlatform, now: Date): Promise<boolean> {
  const taken = await claim(post, platform, now);
  if (!taken) return false;
  const { target } = taken;
  const fail = (error: string) => set(post, platform, { status: 'failed', error: error.slice(0, 500) });
  try {
    const { workspaceId } = post;
    if (target.attempts > MAX_ATTEMPTS) {
      if (target.phase === 'finishing') await set(post, platform, { status: 'unconfirmed', error: 'Facebook took the reel but never said that it is out. Look at the Page before you try again.' });
      else await fail(target.error ?? 'Meta did not finish it in time.');
      return true;
    }
    const page = await FbPage.findOne({ workspaceId, pageId: post.pageId, missing: false }).lean();
    if (!page) {
      await fail('The Page is no longer connected.');
      return true;
    }
    const file = post.fileId ? await StoredFile.findOne({ _id: post.fileId, workspaceId }) : null;
    if (post.type !== 'text' && !file) {
      await fail('The file was deleted.');
      return true;
    }
    const url = file ? publicFileUrl({ id: file.id as string, token: file.token, name: file.name }) : null;
    const ctx = await pageContext(workspaceId, post.pageId);
    if (platform === 'facebook' && post.type === 'reel') await reelToFacebook(ctx, post, target, url!, now);
    else if (platform === 'facebook') await toFacebook(ctx, post, url);
    else if (!page.igId) await fail('No Instagram business account is linked to this Page.');
    else await toInstagram(ctx, post, target, page.igId, url!, now);
  } catch (err) {
    if (err instanceof FbError && err.kind === 'rate_limit') await set(post, platform, { status: target.containerId ? 'container' : 'waiting', ...(target.phase === 'finishing' ? { phase: 'finish' } : {}), error: err.message, nextAt: new Date(now.getTime() + Math.max(err.retryAfterMs ?? 0, 5 * MINUTE)) });
    else if (err instanceof FbError && err.kind === 'transient') {
      // Instagram and a reel can be asked later whether they went out; another Facebook post cannot.
      if (platform === 'instagram' || post.type === 'reel') await set(post, platform, { status: target.containerId ? 'container' : 'waiting', error: err.message, nextAt: new Date(now.getTime() + 2 * MINUTE) });
      else await set(post, platform, { status: 'unconfirmed', error: LOST });
    } else if (err instanceof FbError || err instanceof AppError) await fail(err instanceof FbError && permissionError(err) ? `Meta says a permission is missing (${PERMISSION[platform]}): ${err.message}` : err.message);
    else {
      logger.error({ err, postId: String(post._id) }, 'Post could not be published');
      await set(post, platform, { status: 'unconfirmed', error: 'Something went wrong on our side. Look at the Page before you try again.' });
    }
  }
  return true;
}

/** Sums the platforms up once none of them is still under way. */
async function settle(id: Types.ObjectId, workspaceId: Types.ObjectId) {
  const post = await SocialPost.findOne({ _id: id, workspaceId, status: 'publishing' });
  if (!post || post.targets.length < post.platforms.length || post.targets.some((t) => ['waiting', 'sending', 'container'].includes(t.status))) return;
  const sent = post.targets.filter((t) => t.status === 'sent').length;
  const status = sent === post.targets.length ? 'published' : sent ? 'partly' : 'failed';
  const text = status === 'published' ? 'Published' : status === 'partly' ? 'Published on one platform only' : 'Not published';
  await SocialPost.updateOne({ _id: id, workspaceId, status: 'publishing' }, { $set: { status, ...(sent ? { publishedAt: new Date() } : {}) }, $push: { history: { at: new Date(), text, by: null } } });
}

export async function publishDue(now = new Date(), only?: Types.ObjectId): Promise<void> {
  const all = { skipTenantScope: true };
  const which = only ? { _id: only } : {};
  // A process that died in the middle. Instagram can tell us what happened; a Facebook post may be out.
  const old = { status: 'sending', lockedAt: { $lt: new Date(now.getTime() - STUCK_MS) } };
  await SocialPost.updateMany({ ...which, type: { $ne: 'reel' }, status: 'publishing', targets: { $elemMatch: { ...old, platform: 'facebook' } } }, { $set: { 'targets.$.status': 'unconfirmed', 'targets.$.lockedAt': null, 'targets.$.error': LOST } }).setOptions(all);
  // Whatever is left can be asked: Instagram, and reels.
  const stuck = old;
  await SocialPost.updateMany({ ...which, status: 'publishing', targets: { $elemMatch: { ...stuck, containerId: null } } }, { $set: { 'targets.$.status': 'waiting', 'targets.$.lockedAt': null } }).setOptions(all);
  await SocialPost.updateMany({ ...which, status: 'publishing', targets: { $elemMatch: { ...stuck, containerId: { $ne: null } } } }, { $set: { 'targets.$.status': 'container', 'targets.$.lockedAt': null } }).setOptions(all);
  await SocialPost.updateMany({ ...which, status: 'scheduled', scheduledAt: { $lte: now } }, { status: 'publishing' }).setOptions(all);

  for (const post of await SocialPost.find({ ...which, status: 'publishing' }).sort({ scheduledAt: 1 }).limit(200).setOptions(all)) {
    const { workspaceId } = post;
    const platforms = post.platforms as SocialPlatform[];
    // First time here. A platform it already went out on (a second try) stays as it is.
    const missing = platforms.filter((p) => !post.targets.some((t) => t.platform === p));
    if (missing.length) {
      const workspace = await Workspace.findById(workspaceId).select('status').lean();
      const why = !workspace || workspace.status === 'suspended' || !(await hasAccess(workspaceId)) ? 'Your plan was not active at this time.' : now.getTime() - post.scheduledAt!.getTime() > LATE_MS ? 'Its time passed more than 6 hours ago, so it was not published. Choose a new time.' : null;
      for (const platform of missing) await SocialPost.updateOne({ _id: post._id, workspaceId, status: 'publishing', 'targets.platform': { $ne: platform } }, { $push: { targets: { platform, status: why ? 'failed' : 'waiting', error: why } } });
    }
    for (const platform of platforms) {
      // A picture is usually ready at once: prepare and publish in one go. A reel needs three steps.
      for (let i = 0; i < 3 && (await publishTarget(post, platform, now)); i++);
    }
    await settle(post._id, workspaceId);
  }
}

/** Likes, comments and the link of a published post, read when somebody asks. */
export async function refreshResults(post: SocialPostDoc): Promise<void> {
  const ctx = await pageContext(post.workspaceId, post.pageId);
  for (const t of post.targets) {
    if (t.status !== 'sent' || !t.postId) continue;
    try {
      if (t.platform === 'facebook') {
        const r = await graph<{ permalink_url?: string; likes?: { summary?: { total_count?: number } }; comments?: { summary?: { total_count?: number } } }>(ctx, { method: 'GET', path: `/${t.postId}`, params: { fields: 'permalink_url,likes.limit(0).summary(true),comments.limit(0).summary(true)' } });
        t.set({ permalink: r.permalink_url ? new URL(r.permalink_url, 'https://www.facebook.com').href : t.permalink, likes: r.likes?.summary?.total_count ?? null, comments: r.comments?.summary?.total_count ?? null, resultsAt: new Date() });
      } else {
        const r = await graph<{ permalink?: string; like_count?: number; comments_count?: number }>(ctx, { method: 'GET', path: `/${t.postId}`, params: { fields: 'permalink,like_count,comments_count' } });
        t.set({ permalink: r.permalink ?? t.permalink, likes: r.like_count ?? null, comments: r.comments_count ?? null, resultsAt: new Date() });
      }
    } catch (err) {
      await asAppError(post.workspaceId, err, 'Could not read the results');
    }
  }
  await post.save();
}
