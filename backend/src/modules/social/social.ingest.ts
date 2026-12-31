import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { enqueue } from '../../jobs/queue.js';
import { FbPage } from '../fbads/fbleads.model.js';
import { SocialEvent, SocialPerson, SocialRule, type SocialPlatform } from './social.model.js';

/** Somebody from the team wrote: automatic answers wait this long. */
export const HUMAN_MS = 24 * 3_600_000;

interface Change {
  field?: string;
  value?: { item?: string; verb?: string; comment_id?: string; id?: string; post_id?: string; parent_id?: string; from?: { id?: string; name?: string; username?: string }; message?: string; text?: string; media?: { id?: string }; created_time?: number };
}
interface Messaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; is_self?: boolean; app_id?: string | number };
}
interface Entry extends Change {
  id?: string;
  time?: number;
  changes?: Change[];
  messaging?: Messaging[];
}
type Page = { workspaceId: Types.ObjectId; pageId: string; igId?: string | null };

/** Meta sends seconds in some places and milliseconds in others. */
const when = (t: number | undefined) => new Date(!t ? Date.now() : t < 1e12 ? t * 1000 : t);

/**
 * Comments and messages from the (already verified) Page webhook. Stores what a rule could
 * answer and queues it; nothing is sent from here.
 */
export async function ingestSocialWebhook(payload: unknown): Promise<number> {
  const body = payload as { object?: string; entry?: Entry[] };
  const platform: SocialPlatform | null = body?.object === 'page' ? 'facebook' : body?.object === 'instagram' ? 'instagram' : null;
  if (!platform) return 0;
  let queued = 0;
  for (const entry of body.entry ?? []) {
    const changes = [...(entry.changes ?? []), ...(entry.field && entry.value ? [{ field: entry.field, value: entry.value }] : [])].filter((c) => c.field === 'feed' || c.field === 'comments');
    if (!entry.id || (!changes.length && !entry.messaging?.length)) continue;
    const page: Page | null = await FbPage.findOne({ [platform === 'facebook' ? 'pageId' : 'igId']: String(entry.id), socialActive: true, missing: false }).select('workspaceId pageId igId').setOptions({ skipTenantScope: true }).lean();
    // Without a rule that is on, nobody's words are stored.
    if (!page || !(await SocialRule.exists({ workspaceId: page.workspaceId, enabled: true }))) continue;
    for (const c of changes) if (await comment(platform, page, c, entry.time)) queued++;
    for (const m of entry.messaging ?? []) if (await message(platform, page, m)) queued++;
  }
  return queued;
}

const isOwn = (page: Page, id: string) => id === page.pageId || id === page.igId;

async function comment(platform: SocialPlatform, page: Page, c: Change, time?: number): Promise<boolean> {
  const v = c.value ?? {};
  const commentId = v.comment_id ?? v.id;
  const from = v.from?.id ? String(v.from.id) : null;
  if (!commentId || !from) return false;
  if (platform === 'facebook' && (v.item !== 'comment' || v.verb !== 'add')) return false;
  // Our own comments and answers under comments: replying to those could go on for ever.
  if (isOwn(page, from)) return false;
  if (v.parent_id && String(v.parent_id) !== String(v.post_id ?? '')) return false;
  return store(platform, page, { key: `comment:${commentId}`, kind: 'comment', commentId: String(commentId), postId: String(v.post_id ?? v.media?.id ?? '') || null, personId: from, personName: v.from?.name ?? v.from?.username ?? null, text: v.message ?? v.text ?? '', at: when(v.created_time ?? time) });
}

async function message(platform: SocialPlatform, page: Page, m: Messaging): Promise<boolean> {
  const msg = m.message;
  if (!msg?.mid) return false;
  const [sender, recipient] = [String(m.sender?.id ?? ''), String(m.recipient?.id ?? '')];
  if (msg.is_self || !sender) return false;
  if (msg.is_echo || isOwn(page, sender)) {
    await echo(platform, page, recipient, msg.mid, msg.app_id);
    return false;
  }
  return store(platform, page, { key: `message:${msg.mid}`, kind: 'message', commentId: null, postId: null, personId: sender, personName: null, text: msg.text ?? '', at: when(m.timestamp) });
}

/** A message sent from the Page. Not one of ours: a person is answering, so automatic answers wait. */
async function echo(platform: SocialPlatform, page: Page, personId: string, mid: string, appId?: string | number) {
  if (!personId || (appId && env.META_APP_ID && String(appId) === env.META_APP_ID)) return;
  const { workspaceId, pageId } = page;
  const ours = await SocialEvent.exists({
    workspaceId,
    // Sent by us, or being sent right now: the echo can arrive before Meta's answer to our call.
    $or: [{ 'actions.metaId': mid }, { personId, actions: { $elemMatch: { kind: { $ne: 'public' }, status: 'sending', at: { $gte: new Date(Date.now() - 120_000) } } } }],
  });
  if (!ours) await takeOver(workspaceId, { platform, pageId, personId }, new Date(Date.now() + HUMAN_MS));
}

export async function takeOver(workspaceId: Types.ObjectId, who: { platform: SocialPlatform; pageId: string; personId: string }, until: Date | null): Promise<void> {
  await SocialPerson.updateOne({ workspaceId, ...who }, { $set: { humanUntil: until } }, { upsert: true });
}

async function store(platform: SocialPlatform, page: Page, v: { key: string; kind: 'comment' | 'message'; commentId: string | null; postId: string | null; personId: string; personName: string | null; text: string; at: Date }): Promise<boolean> {
  try {
    const e = await SocialEvent.create({ workspaceId: page.workspaceId, platform, pageId: page.pageId, ...v, text: v.text.slice(0, 2000), nextAt: new Date() });
    await enqueue('social.event', { workspaceId: String(page.workspaceId), eventId: String(e._id) }, { jobId: `social-${String(e._id)}` });
    return true;
  } catch (err) {
    // Meta repeats webhooks for up to 36 hours.
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
}
