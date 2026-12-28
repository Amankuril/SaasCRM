import { Schema, Types, model } from 'mongoose';
import { env } from '../../config/env.js';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { logger } from '../../lib/logger.js';
import { escapeHtml, getMailer } from '../../lib/mailer.js';
import { branding } from '../admin/admin.service.js';
import { User } from '../auth/user.model.js';
import type { Role } from '../roles.js';
import { WorkspaceMember } from './member.model.js';
import { noticesFor, type Notice } from './notifications.js';
import { Workspace } from './workspace.model.js';

/** What a person was last told by email, so the same thing is not sent twice. */
const noticeEmailSchema = new Schema({
  workspaceId: workspaceIdField,
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  seen: { type: Schema.Types.Mixed, default: {} },
  sentAt: { type: Date, default: null },
});
noticeEmailSchema.plugin(tenantScoped);
noticeEmailSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });
export const NoticeEmail = model('NoticeEmail', noticeEmailSchema);

/** At most one email per workspace in this time; what happens meanwhile goes into the next one. */
const PAUSE = 30 * 60_000;

/** "4 chats waiting" and "5 chats waiting" are the same subject with another number. */
const subjectOf = (n: Notice) => (n.count === undefined ? n.id : `${n.group}:${n.title.replace(/[\d+.]+/g, '').trim()}`);

/** Emails people about the groups they switched on in Settings > Notifications. */
export async function sendNoticeEmails(now = new Date()): Promise<number> {
  let sent = 0;
  const users = await User.find({ status: 'active', 'notify.email.0': { $exists: true } });
  for (const user of users) {
    const wanted = new Set<string>(user.notify?.email ?? []);
    const members = await WorkspaceMember.find({ userId: user._id }).setOptions({ skipTenantScope: true }).lean();
    for (const m of members) {
      try {
        if (await emailOne(user, m.workspaceId, m.role as Role, wanted, now)) sent++;
      } catch (err) {
        logger.error({ err, userId: user.id, workspaceId: String(m.workspaceId) }, 'Notification email failed');
      }
    }
  }
  return sent;
}

async function emailOne(user: { _id: Types.ObjectId; name: string; email: string }, workspaceId: Types.ObjectId, role: Role, wanted: Set<string>, now: Date): Promise<boolean> {
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace || workspace.status === 'suspended') return false;
  const state = await NoticeEmail.findOne({ workspaceId, userId: user._id }).lean();
  if (state?.sentAt && now.getTime() - state.sentAt.getTime() < PAUSE) return false;
  const before = (state?.seen ?? {}) as Record<string, { count: number; at: number }>;
  const items = (await noticesFor(workspace, { userId: user._id, role })).filter((n) => wanted.has(n.group));
  const news = items.filter((n) => {
    const old = before[subjectOf(n)];
    // More of them, or a newer one while the number stayed the same.
    return !old || (n.count ?? 0) > old.count || (n.count !== undefined && (n.at?.getTime() ?? 0) > old.at);
  });
  const seen = Object.fromEntries(items.map((n) => [subjectOf(n), { count: n.count ?? 0, at: n.at?.getTime() ?? 0 }]));
  if (news.length) await getMailer().send(noticeEmail(user, workspace.name, workspace.id as string, news, await branding()));
  // Saved after sending: a failed email is tried again on the next run.
  await NoticeEmail.updateOne({ workspaceId, userId: user._id }, { $set: { seen, ...(news.length ? { sentAt: now } : {}) } }, { upsert: true });
  return news.length > 0;
}

function noticeEmail(user: { name: string; email: string }, business: string, workspaceId: string, news: Notice[], brand: { appName: string; brandColor: string }) {
  const url = (path: string) => `${env.APP_URL}/w/${workspaceId}${path ? `/${path}` : ''}`;
  const settings = url('settings?tab=notifications');
  return {
    to: user.email,
    subject: `${business}: ${news[0]!.title}${news.length > 1 ? ` and ${news.length - 1} more` : ''}`.replace(/[\r\n]+/g, ' '),
    text: `Hi ${user.name},\n\n${news.map((n) => `${n.title}\n${n.detail}\n${url(n.path)}`).join('\n\n')}\n\nYou get this because you switched on email for these in ${brand.appName}. Change it: ${settings}`,
    html: `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;padding:32px"><tr><td style="font-size:18px;font-weight:bold;color:${brand.brandColor}">${escapeHtml(business)}</td></tr>${news
      .map((n) => `<tr><td style="padding-top:20px;font-size:15px"><a href="${escapeHtml(url(n.path))}" style="color:#0f172a;font-weight:bold">${escapeHtml(n.title)}</a><br><span style="color:#475569;font-size:14px">${escapeHtml(n.detail)}</span></td></tr>`)
      .join('')}<tr><td style="padding-top:24px;font-size:13px;color:#64748b">You get this because you switched on email for these in ${escapeHtml(brand.appName)}. <a href="${escapeHtml(settings)}" style="color:#64748b">Change it</a></td></tr></table></td></tr></table></body></html>`,
  };
}
