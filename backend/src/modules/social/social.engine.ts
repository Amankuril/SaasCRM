import { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { hasAccess } from '../billing/billing.service.js';
import { FbError, graph } from '../fbads/fbads.graph.js';
import { FbPage } from '../fbads/fbleads.model.js';
import { pageContext } from '../fbads/fbleads.service.js';
import { dayIn } from '../fees/fees.service.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { SocialEvent, SocialPerson, SocialRule, type SocialEventDoc, type SocialRuleDoc } from './social.model.js';

const HOUR = 3_600_000;
/** Meta: one private message per comment within 7 days; an answer to a message within 24 hours. */
const COMMENT_WINDOW = 7 * 24 * HOUR;
const MESSAGE_WINDOW = 24 * HOUR;
/** Automatic answers to one person per day, over all rules. */
export const DAILY_CAP = 10;
const MAX_ATTEMPTS = 5;
export const STUCK_MS = 10 * 60_000;

const STOP = new Set(['stop', 'stop karo', 'unsubscribe', 'band karo', 'message mat karo', 'बंद करो', 'बंद', 'रुको']);
const START = new Set(['start', 'shuru karo', 'शुरू करो']);
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

export function ruleMatches(rule: Pick<SocialRuleDoc, 'match' | 'keywords'>, text: string): boolean {
  if (rule.match === 'any') return true;
  const words = ` ${plain(text)} `;
  return rule.keywords.some((k) => plain(k) && words.includes(` ${plain(k)} `));
}

const fill = (text: string, name: string | null | undefined, business: string) => text.replace(/\{name\}/g, name?.trim().split(' ')[0] || 'there').replace(/\{business\}/g, business);

type Kind = 'public' | 'private' | 'message';
const need = (platform: string, kind: Kind) => (platform === 'facebook' ? (kind === 'public' ? 'pages_manage_engagement' : 'pages_messaging') : kind === 'public' ? 'instagram_manage_comments' : 'instagram_manage_messages');
export const permissionError = (err: FbError) => err.code === 10 || err.code === 3 || (err.code !== null && err.code >= 200 && err.code < 300);

/** One answer, at most once: the claim is written before Meta is called. Returns false when it should be tried later. */
async function act(ev: SocialEventDoc, igId: string | null, kind: Kind, text: string): Promise<{ later: number } | null> {
  const where = { _id: ev._id, workspaceId: ev.workspaceId };
  const set = (v: Record<string, unknown>) => SocialEvent.updateOne({ ...where, 'actions.kind': kind }, { $set: Object.fromEntries(Object.entries(v).map(([k, x]) => [`actions.$.${k}`, x])) });
  const fresh = await SocialEvent.updateOne({ ...where, 'actions.kind': { $ne: kind } }, { $push: { actions: { kind, status: 'sending', text, at: new Date() } } });
  if (!fresh.modifiedCount) {
    const again = await SocialEvent.updateOne({ ...where, actions: { $elemMatch: { kind, status: 'retry' } } }, { $set: { 'actions.$.status': 'sending', 'actions.$.at': new Date(), 'actions.$.error': null } });
    if (!again.modifiedCount) {
      // Claimed by a run that died: it may have gone out.
      await SocialEvent.updateOne({ ...where, actions: { $elemMatch: { kind, status: 'sending' } } }, { $set: { 'actions.$.status': 'unconfirmed', 'actions.$.error': 'The answer from Meta was lost. Check before sending it again.' } });
      return null;
    }
  }
  try {
    const ctx = await pageContext(ev.workspaceId, ev.pageId);
    const req =
      kind === 'public'
        ? { path: `/${ev.commentId}/${ev.platform === 'facebook' ? 'comments' : 'replies'}`, params: { message: text } }
        : kind === 'private'
          ? { path: `/${ev.platform === 'facebook' ? ev.pageId : igId}/messages`, params: { recipient: { comment_id: ev.commentId }, message: { text } } }
          : { path: `/${ev.pageId}/messages`, params: { recipient: { id: ev.personId }, messaging_type: 'RESPONSE', message: { text } } };
    const r = await graph<{ id?: string; message_id?: string }>(ctx, { method: 'POST', ...req, once: true });
    await set({ status: 'sent', metaId: r.message_id ?? r.id ?? null });
  } catch (err) {
    if (err instanceof FbError && err.kind === 'rate_limit' && ev.attempts < MAX_ATTEMPTS) {
      await set({ status: 'retry', error: err.message });
      return { later: Math.max(err.retryAfterMs ?? 0, ev.attempts * 5 * 60_000) };
    }
    if (err instanceof FbError && err.kind === 'transient') await set({ status: 'unconfirmed', error: 'Meta did not answer, so it may or may not have been sent. It is not sent again.' });
    else {
      const message = (err as Error).message;
      await set({ status: 'failed', error: (err instanceof FbError && permissionError(err) ? `Meta says a permission is missing (${need(ev.platform, kind)}): ${message}` : message).slice(0, 500) });
    }
  }
  return null;
}

/** Claims this person's turn for a rule; two events at the same moment cannot both pass. */
async function claimTurn(ev: SocialEventDoc, rule: Pick<SocialRuleDoc, '_id' | 'capHours'>, timezone: string, now: Date): Promise<boolean> {
  const today = dayIn(timezone, now);
  const field = `last.${String(rule._id)}`;
  const r = await SocialPerson.updateOne(
    {
      workspaceId: ev.workspaceId,
      platform: ev.platform,
      pageId: ev.pageId,
      personId: ev.personId,
      $and: [{ $or: [{ [field]: null }, { [field]: { $lt: new Date(now.getTime() - rule.capHours * HOUR) } }] }, { $or: [{ day: { $ne: today } }, { dayCount: { $lt: DAILY_CAP } }] }],
    },
    [{ $set: { [field]: now, dayCount: { $cond: [{ $eq: ['$day', today] }, { $add: ['$dayCount', 1] }, 1] }, day: today } }],
  );
  return r.modifiedCount > 0;
}

async function decide(ev: SocialEventDoc, workspace: WorkspaceDoc, now: Date): Promise<{ skip: string } | { rule: SocialRuleDoc; igId: string | null }> {
  const { workspaceId, platform, pageId, personId } = ev;
  const page = await FbPage.findOne({ workspaceId, pageId, socialActive: true }).lean();
  if (!page) return { skip: 'Answers for this Page were switched off.' };
  const who = { workspaceId, platform, pageId, personId };
  await SocialPerson.updateOne(who, { $setOnInsert: { last: {} }, ...(ev.personName ? { $set: { name: ev.personName } } : {}) }, { upsert: true }).catch((err: { code?: number }) => {
    if (err.code !== 11000) throw err;
  });
  const said = plain(ev.text);
  if (STOP.has(said)) {
    await SocialPerson.updateOne(who, { stopped: true });
    return { skip: 'Asked to stop. This person gets no automatic answers any more.' };
  }
  if (START.has(said)) await SocialPerson.updateOne(who, { stopped: false });
  const person = await SocialPerson.findOne(who).lean();
  if (person?.stopped) return { skip: 'This person asked to stop.' };
  if (person?.humanUntil && person.humanUntil > now) return { skip: 'Somebody from your team is answering this person.' };
  if (now.getTime() - ev.at.getTime() > (ev.kind === 'comment' ? COMMENT_WINDOW : MESSAGE_WINDOW)) return { skip: ev.kind === 'comment' ? 'Older than 7 days: Meta no longer allows an answer.' : 'Older than 24 hours: Meta no longer allows an answer.' };
  if (!said && ev.kind === 'message') return { skip: 'No text to answer (a photo, sticker or voice message).' };
  if (workspace.status === 'suspended' || !(await hasAccess(workspaceId))) return { skip: 'Your plan is not active.' };
  // Picked before (Meta asked to slow down): the same answer goes on.
  if (ev.ruleId) {
    const rule = await SocialRule.findOne({ _id: ev.ruleId, workspaceId, enabled: true });
    return rule ? { rule, igId: page.igId ?? null } : { skip: 'The rule was switched off.' };
  }
  const rules = (await SocialRule.find({ workspaceId, enabled: true, trigger: ev.kind, platforms: platform }).sort({ createdAt: 1 })).filter((r) => ruleMatches(r, ev.text));
  const rule = rules.find((r) => r.match === 'keywords') ?? rules[0];
  if (!rule) return { skip: 'No rule fits.' };
  if (!(await claimTurn(ev, rule, workspace.timezone, now))) return { skip: `This person already got this answer in the last ${rule.capHours} hours, or ${DAILY_CAP} answers today.` };
  await SocialEvent.updateOne({ _id: ev._id, workspaceId }, { ruleId: rule._id, ruleName: rule.name });
  return { rule, igId: page.igId ?? null };
}

/** Job: one comment or message. */
export async function processSocialEvent(data: { workspaceId: string; eventId: string }): Promise<void> {
  const now = new Date();
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const ev = await SocialEvent.findOneAndUpdate({ _id: data.eventId, workspaceId, status: 'received', nextAt: { $lte: now } }, { $set: { status: 'processing', lockedAt: now }, $inc: { attempts: 1 } }, { new: true });
  if (!ev) return;
  const finish = (v: Record<string, unknown>) => SocialEvent.updateOne({ _id: ev._id, workspaceId }, { $set: { lockedAt: null, ...v } });
  try {
    const workspace = await Workspace.findById(workspaceId);
    if (!workspace) return;
    const d = await decide(ev, workspace, now);
    if ('skip' in d) {
      await finish({ status: 'skipped', reason: d.skip });
      return;
    }
    const wanted: [Kind, string][] = ev.kind === 'message' ? [['message', d.rule.privateReply]] : [['public', d.rule.publicReply], ['private', d.rule.privateReply]];
    let later = 0;
    for (const [kind, text] of wanted) if (text) later = Math.max(later, (await act(ev, d.igId, kind, fill(text, ev.personName, workspace.name).slice(0, 1000)))?.later ?? 0);
    if (later) {
      await finish({ status: 'received', reason: 'Meta asked us to wait. It is tried again.', nextAt: new Date(Date.now() + later) });
      return;
    }
    const done = (await SocialEvent.findOne({ _id: ev._id, workspaceId }).select('actions').lean())!.actions;
    const bad = done.find((a) => a.status !== 'sent');
    await finish({ status: bad ? 'failed' : 'done', reason: bad?.error ?? null });
  } catch (err) {
    logger.error({ err, eventId: data.eventId }, 'Social event failed');
    await finish({ status: 'failed', reason: 'Something went wrong on our side. Nothing more is sent for it.' });
  }
}
