import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { escapeHtml, getMailer } from '../../lib/mailer.js';
import { AuditLog } from '../audit/auditLog.model.js';
import { ownerEmails } from '../billing/billing.jobs.js';
import { hasAccess } from '../billing/billing.service.js';
import { formatMoney } from '../commerce/money.js';
import { updateEntity } from '../fbads/fbads.service.js';
import { dayIn } from '../fees/fees.service.js';
import { googleAdsClient } from '../googleads/googleads.client.js';
import { withAds } from '../googleads/googleads.service.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { addDays, leadsBetween } from './adsReport.js';
import { AdAlert, AdGuard, type AdGuardDoc } from './leadsync.model.js';
import { campaignSpend } from './onlineLeads.js';

type Guard = Pick<AdGuardDoc, 'limit' | 'days' | 'campaigns' | 'autoPause'>;
export interface OverLimit {
  key: string;
  platform: 'meta' | 'google';
  name: string;
  currency: string;
  spend: number;
  leads: number;
  limit: number;
}

/** Running campaigns whose leads cost more than allowed in the last days. */
export async function overLimit(workspace: WorkspaceDoc, guard: Guard, now = new Date()): Promise<{ over: OverLimit[]; warnings: string[] }> {
  const to = dayIn(workspace.timezone, now);
  const from = addDays(to, 1 - guard.days);
  const [{ rows, warnings }, leads] = await Promise.all([campaignSpend(workspace._id, from, to), leadsBetween(workspace, from, to)]);
  const count = new Map<string, number>();
  for (const l of leads) if (l.campaignKey) count.set(l.campaignKey, (count.get(l.campaignKey) ?? 0) + 1);
  const over: OverLimit[] = [];
  for (const r of rows) {
    if (r.status !== 'ACTIVE') continue;
    const own = guard.campaigns.find((c) => c.key === r.key)?.limit;
    const limit = own ?? guard.limit;
    if (!limit) continue;
    // The platform may count leads that never reached the CRM, and the other way round.
    const n = Math.max(r.platformLeads, count.get(r.key) ?? 0);
    // A campaign that is not made for leads has no cost per lead, unless the owner gave it a limit.
    if (!n && !own && !/LEAD/i.test(r.objective ?? '')) continue;
    if (r.spend > limit * Math.max(1, n)) over.push({ key: r.key, platform: r.platform, name: r.name, currency: r.currency, spend: r.spend, leads: n, limit });
  }
  return { over, warnings };
}

async function pause(workspaceId: Types.ObjectId, c: OverLimit): Promise<void> {
  const id = c.key.split(':')[1]!;
  if (c.platform === 'meta') await updateEntity(workspaceId, 'campaign', id, { status: 'PAUSED' }, 'Could not pause the campaign');
  else await withAds(workspaceId, (login) => googleAdsClient().setStatus(login, id, 'PAUSED'));
}

const said = (c: Pick<OverLimit, 'spend' | 'leads' | 'currency' | 'limit'>, days: number) =>
  `${formatMoney(c.spend, c.currency)} spent in ${days} day(s) for ${c.leads} lead(s)${c.leads ? `, ${formatMoney(Math.round(c.spend / c.leads), c.currency)} each` : ''}. Your limit is ${formatMoney(c.limit, c.currency)} per lead.`;

export async function checkWorkspace(workspace: WorkspaceDoc, guard: AdGuardDoc, now = new Date()): Promise<number> {
  const workspaceId = workspace._id;
  const { over, warnings } = await overLimit(workspace, guard, now);
  const day = dayIn(workspace.timezone, now);
  let made = 0;
  for (const c of over) {
    let alert;
    try {
      // Claimed first: one alert and at most one pause per campaign and day, however often this runs.
      alert = await AdAlert.create({ workspaceId, ...c, day, days: guard.days, pause: guard.autoPause ? 'failed' : 'off', pauseError: guard.autoPause ? 'The pause was not confirmed. Check the campaign.' : null });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) continue;
      throw err;
    }
    made++;
    if (guard.autoPause) {
      try {
        await pause(workspaceId, c);
        alert.set({ pause: 'done', pauseError: null });
        await AuditLog.create({ workspaceId, action: 'fbads.campaign_auto_paused', targetType: `${c.platform}_campaign`, targetId: c.key.split(':')[1]!, metadata: { name: c.name, spend: c.spend, leads: c.leads, limit: c.limit } });
      } catch (err) {
        alert.set({ pauseError: (err instanceof AppError ? err.message : 'Something went wrong on our side.').slice(0, 300) });
        if (!(err instanceof AppError)) logger.error({ err }, 'Campaign could not be paused');
      }
      await alert.save();
    }
    const action = !guard.autoPause ? 'The campaign is still running.' : alert.pause === 'done' ? 'The campaign was paused, as you asked in Cost alerts.' : `The campaign could not be paused: ${alert.pauseError}`;
    try {
      const emails = await ownerEmails(workspaceId);
      const text = `${workspace.name}: ${c.name}\n\n${said(c, guard.days)}\n${action}\n\n${env.APP_URL}/w/${String(workspaceId)}/ads-manager/all/alerts`;
      for (const to of emails) await getMailer().send({ to, subject: `Cost per lead is over your limit: ${c.name}`, text, html: `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>` });
      if (emails.length) await AdAlert.updateOne({ _id: alert._id, workspaceId }, { emailedAt: new Date() });
    } catch (err) {
      logger.warn({ err }, 'Cost alert email could not be sent');
    }
  }
  await AdGuard.updateOne({ workspaceId }, { checkedAt: now, error: warnings[0]?.slice(0, 300) ?? null });
  return made;
}

/** Job, every hour. */
export async function checkAllGuards(now = new Date()): Promise<void> {
  for (const g of await AdGuard.find({ enabled: true }).setOptions({ skipTenantScope: true })) {
    try {
      const workspace = await Workspace.findById(g.workspaceId);
      if (!workspace || workspace.status === 'suspended' || !(await hasAccess(g.workspaceId))) continue;
      await checkWorkspace(workspace, g, now);
    } catch (err) {
      logger.error({ err, workspaceId: String(g.workspaceId) }, 'Cost check failed');
      await AdGuard.updateOne({ workspaceId: g.workspaceId }, { error: err instanceof AppError ? err.message.slice(0, 300) : 'The last check failed. It runs again in an hour.' });
    }
  }
}
export { said as alertText };
