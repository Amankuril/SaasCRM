import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { getMailer } from '../../lib/mailer.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { User } from '../auth/user.model.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { PanelAutomation } from '../panelAutomations/panelAutomation.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { recordStatus, setIngestHooks } from './rm.ingest.js';
import { RmBranch, RmCall, RmEmployee, RmIntegration, RmRule, RmRuleRun, type RmCallDoc, type RmIntegrationDoc, type RmRuleDoc, type RuleTrigger } from './rm.model.js';
import { queueLeadPush } from './rm.push.js';

/**
 * Call-driven WhatsApp automation: trigger -> conditions -> actions, per
 * workspace. Every message goes through the clinic's own WhatsApp number and
 * approved templates. Safety: a per-rule cooldown per number, a daily cap per
 * number, working hours, staff numbers and opted-out customers never messaged.
 */

const DAILY_CAP_PER_NUMBER = 3;

export interface RuleContext {
  contact: ContactDoc;
  eventKey: string;
  call?: RmCallDoc | null;
  status?: string | null;
  firstCall?: boolean;
  appointment?: { startAt: Date; service: string; doctor?: string | null } | null;
}

function istMinutes(d: Date): { minutes: number; day: number } {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return { minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes(), day: ist.getUTCDay() };
}

export function insideHours(i: Pick<RmIntegrationDoc, 'workingHours'>, at = new Date()): boolean {
  const wh = i.workingHours ?? { start: '09:00', end: '20:00', days: [1, 2, 3, 4, 5, 6] };
  const toMin = (s: string) => {
    const [h = 0, m = 0] = s.split(':').map(Number);
    return h * 60 + m;
  };
  const { minutes, day } = istMinutes(at);
  return (wh.days ?? []).includes(day) && minutes >= toMin(wh.start ?? '09:00') && minutes < toMin(wh.end ?? '20:00');
}

export function bookingLink(workspaceId: Types.ObjectId | string): string {
  return `${env.APP_URL.replace(/\/$/, '')}/book/${String(workspaceId)}`;
}

function fmtDate(d: Date, tz: string) {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: tz }).format(d);
}
function fmtTime(d: Date, tz: string) {
  return new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(d);
}

/** {{name}}, {{clinic}}, {{branch}}, {{doctor}}, {{date}}, {{time}}, {{booking_link}}, {{map_link}}, {{review_link}}, {{phone}}. */
export async function resolveVariables(workspace: WorkspaceDoc, integration: RmIntegrationDoc | null, ctx: RuleContext, values: string[]): Promise<string[]> {
  const branch = ctx.contact.rm?.branchId ? await RmBranch.findOne({ workspaceId: workspace._id, rmBranchId: ctx.contact.rm.branchId }).select('name').lean() : null;
  const at = ctx.appointment?.startAt ?? new Date();
  const vars: Record<string, string> = {
    name: ctx.contact.name || ctx.contact.profileName || 'there',
    clinic: workspace.name,
    branch: branch?.name ?? '',
    doctor: ctx.appointment?.doctor || integration?.links?.doctor || '',
    date: fmtDate(at, workspace.timezone),
    time: fmtTime(at, workspace.timezone),
    service: ctx.appointment?.service ?? '',
    booking_link: bookingLink(workspace._id),
    map_link: integration?.links?.map ?? '',
    review_link: integration?.links?.review ?? '',
    phone: ctx.contact.phoneE164,
    status: ctx.status ?? ctx.contact.rm?.status ?? '',
  };
  return values.map((v) => {
    const out = v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vars[k.toLowerCase()] ?? '');
    // Meta rejects empty template values.
    return out.trim() || '-';
  });
}

async function isStaffNumber(workspaceId: Types.ObjectId, phone: string): Promise<boolean> {
  const tail = phone.replace(/\D/g, '').slice(-10);
  if (tail.length < 10) return false;
  const staff = await RmEmployee.find({ workspaceId, mobile: { $ne: null } }).select('mobile').lean();
  return staff.some((e) => (e.mobile ?? '').replace(/\D/g, '').endsWith(tail));
}

function conditionsMatch(rule: RmRuleDoc, integration: RmIntegrationDoc | null, ctx: RuleContext): string | null {
  const c = rule.conditions ?? ({} as NonNullable<RmRuleDoc['conditions']>);
  if (ctx.call) {
    if (c.line === 'ads' && !ctx.call.isAdsLine) return 'not the ads line';
    if (c.line === 'clinic' && ctx.call.isAdsLine) return 'not the clinic line';
    if ((c.minDurationSeconds ?? 0) > 0 && ctx.call.durationSeconds < (c.minDurationSeconds ?? 0)) return 'call too short';
    if (c.firstCallOnly && ctx.firstCall === false) return 'not the first call from this number';
  }
  if (integration && c.hours && c.hours !== 'any') {
    const inside = insideHours(integration, ctx.call?.callAt ?? new Date());
    if (c.hours === 'inside' && !inside) return 'outside working hours';
    if (c.hours === 'outside' && inside) return 'inside working hours';
  }
  if (c.statuses?.length) {
    const s = (ctx.status ?? ctx.contact.rm?.status ?? '').toLowerCase();
    if (!c.statuses.some((x) => x.toLowerCase() === s)) return 'status does not match';
  }
  if (c.sources?.length) {
    const src = [ctx.contact.rm?.source, ctx.contact.rm?.subSource, ctx.contact.source, ctx.contact.attribution?.source].filter(Boolean).map((x) => String(x).toLowerCase());
    if (!c.sources.some((x) => src.some((s) => s.includes(x.toLowerCase())))) return 'source does not match';
  }
  return null;
}

async function assigneeUser(workspaceId: Types.ObjectId, contact: ContactDoc, call?: RmCallDoc | null): Promise<Types.ObjectId | null> {
  const ids = [contact.rm?.assignedTo?.id, call?.employee?.id].filter(Boolean) as string[];
  if (!ids.length) return null;
  const emp = await RmEmployee.findOne({ workspaceId, rmUserId: { $in: ids }, userId: { $ne: null } }).select('userId').lean();
  return emp?.userId ?? null;
}

/** Runs every active rule of one trigger for one event. Returns how many messages were queued. */
export async function runRules(workspaceId: Types.ObjectId, trigger: RuleTrigger, ctx: RuleContext): Promise<number> {
  const rules = await RmRule.find({ workspaceId, trigger, active: true }).sort({ priority: -1, createdAt: 1 });
  if (!rules.length) return 0;
  const [workspace, integration] = await Promise.all([Workspace.findById(workspaceId), RmIntegration.findOne({ workspaceId })]);
  if (!workspace) return 0;
  const phone = ctx.contact.phoneE164;
  const staff = await isStaffNumber(workspaceId, phone);
  let sent = 0;
  for (const rule of rules) {
    const log = async (result: 'sent' | 'skipped' | 'failed' | 'done', detail: string | null, messageId: Types.ObjectId | null = null) => {
      await RmRuleRun.updateOne({ workspaceId, ruleId: rule._id, eventKey: ctx.eventKey }, { $set: { result, detail, messageId } });
    };
    // Claim: one run per rule per event, even when the event is delivered twice.
    try {
      await RmRuleRun.create({ workspaceId, ruleId: rule._id, contactId: ctx.contact._id, phoneE164: phone, eventKey: ctx.eventKey, result: 'skipped', detail: 'running' });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) continue;
      throw err;
    }
    if (staff) {
      await log('skipped', 'staff number');
      continue;
    }
    if (ctx.contact.rm?.excluded || ctx.contact.blocked || ctx.contact.consent?.status === 'opted_out') {
      await log('skipped', 'customer excluded or opted out');
      continue;
    }
    const why = conditionsMatch(rule, integration, ctx);
    if (why) {
      await log('skipped', why);
      continue;
    }
    const a = rule.actions ?? ({} as NonNullable<RmRuleDoc['actions']>);
    const done: string[] = [];
    let messageId: Types.ObjectId | null = null;
    try {
      if (a.templateId) {
        const since = new Date(Date.now() - (rule.cooldownMinutes ?? 720) * 60_000);
        const recent = await RmRuleRun.exists({ workspaceId, ruleId: rule._id, phoneE164: phone, result: 'sent', createdAt: { $gte: since } });
        const today = await RmRuleRun.countDocuments({ workspaceId, phoneE164: phone, result: 'sent', createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60_000) } });
        if (recent) done.push('message skipped: cooldown');
        else if (today >= DAILY_CAP_PER_NUMBER) done.push('message skipped: daily limit for this number');
        else {
          const template = await MessageTemplate.findOne({ _id: a.templateId, workspaceId });
          if (!template) throw new Error('The template of this rule was deleted.');
          const need = sendRequirements(template.components as TemplateComponent[]);
          const values = await resolveVariables(workspace, integration, ctx, a.params?.length ? a.params : ['{{name}}', '{{clinic}}', '{{booking_link}}']);
          const bodyParams = Array.from({ length: need.body }, (_, i) => values[i] ?? values[values.length - 1] ?? '-');
          const headerParams = need.header ? [values[0] ?? '-'] : [];
          const { message } = await queueOutboundMessage(
            workspace,
            null,
            { to: phone, type: 'template', templateId: String(template._id), bodyParams, headerParams },
            `rm-rule-${rule._id}-${ctx.eventKey}`.slice(0, 200),
            { source: 'chatbot' },
          );
          messageId = message._id;
          sent++;
          done.push(`sent ${template.name}`);
        }
      }
      if (a.followupMinutes !== null && a.followupMinutes !== undefined && a.followupMinutes >= 0) {
        const assigneeId = await assigneeUser(workspaceId, ctx.contact, ctx.call);
        await FollowUp.create({ workspaceId, contactId: ctx.contact._id, dueAt: new Date(Date.now() + a.followupMinutes * 60_000), note: a.followupNote || `Call back (${rule.name})`, assigneeId, source: 'automation' });
        const { refreshNextFollowup } = await import('./rm.ingest.js');
        await refreshNextFollowup(workspaceId, ctx.contact._id);
        done.push('follow-up created');
      }
      if (a.setStatus && a.setStatus !== ctx.contact.rm?.status) {
        await setLeadStatus(workspaceId, ctx.contact, a.setStatus, 'automation', rule.name);
        done.push(`status set to ${a.setStatus}`);
      }
      await log(messageId ? 'sent' : 'done', done.join('; ') || 'nothing to do', messageId);
    } catch (err) {
      await log('failed', (err as Error).message.slice(0, 300));
      logger.warn({ err, ruleId: String(rule._id) }, 'RMDialer rule failed');
    }
  }
  return sent;
}

/** Status change made in Zeta Connect (lead page, kanban, automation): history + push to RMDialer. */
export async function setLeadStatus(workspaceId: Types.ObjectId, contact: ContactDoc, to: string, source: 'zeta' | 'automation' | 'appointment', by: string | null): Promise<void> {
  const from = contact.rm?.status ?? null;
  if (from === to) return;
  await Contact.updateOne({ _id: contact._id, workspaceId }, contact.rm ? { $set: { 'rm.status': to } } : { $set: { rm: { status: to, origin: 'zeta', products: [], extra: {} } } });
  await recordStatus(workspaceId, contact._id, from, to, source, by);
  await queueLeadPush(workspaceId, contact._id, contact.rm?.leadId ? 'update' : 'create', { status: to });
  if (source !== 'automation') {
    const fresh = await Contact.findOne({ _id: contact._id, workspaceId });
    if (fresh) await runRules(workspaceId, 'status_changed', { contact: fresh, eventKey: `status-${contact._id}-${Date.now()}`, status: to });
  }
}

async function onNewCall(contact: ContactDoc | null, call: RmCallDoc): Promise<void> {
  if (!contact || call.spam) return;
  const workspaceId = call.workspaceId;
  // Old calls (backfill) never trigger messages.
  if (Date.now() - call.callAt.getTime() > 3 * 60 * 60_000) return;
  const claimed = await RmCall.updateOne({ _id: call._id, workspaceId, automatedAt: null }, { $set: { automatedAt: new Date() } });
  if (!claimed.modifiedCount) return;
  const ctx: RuleContext = { contact, call, eventKey: `call-${call.rmCallId}` };
  const missed = ['missed', 'rejected'].includes(call.callType) || (call.callType === 'incoming' && !call.connected);
  if (missed) {
    await runRules(workspaceId, 'missed_call', ctx);
    return;
  }
  if (call.callType === 'incoming' && call.connected) {
    const first = (await RmCall.countDocuments({ workspaceId, phoneE164: call.phoneE164, callAt: { $lt: call.callAt } })) === 0;
    await runRules(workspaceId, 'incoming_answered', { ...ctx, firstCall: first });
    return;
  }
  if (call.callType === 'outgoing' && call.connected) {
    await runRules(workspaceId, 'outgoing_ended', ctx);
    return;
  }
  if (call.callType === 'outgoing' && !call.connected) {
    // N unanswered outgoing attempts in a row (since the last connected call).
    const lastConnected = await RmCall.findOne({ workspaceId, phoneE164: call.phoneE164, connected: true }).sort({ callAt: -1 }).select('callAt').lean();
    const attempts = await RmCall.countDocuments({ workspaceId, phoneE164: call.phoneE164, callType: 'outgoing', connected: false, ...(lastConnected ? { callAt: { $gt: lastConnected.callAt } } : {}) });
    const rules = await RmRule.find({ workspaceId, trigger: 'no_answer', active: true }).select('conditions').lean();
    if (rules.some((r) => (r.conditions?.attempts ?? 3) === attempts)) {
      await runRules(workspaceId, 'no_answer', { ...ctx, eventKey: `noanswer-${call.phoneE164}-${attempts}-${lastConnected?.callAt?.getTime() ?? 0}` });
    }
  }
}

setIngestHooks({
  onNewCall,
  onStatusChanged: async (contact, _from, to) => {
    await runRules(contact.workspaceId, 'status_changed', { contact, eventKey: `status-${contact._id}-${to}-${Date.now()}`, status: to });
  },
  onNewLead: async (contact) => {
    await runRules(contact.workspaceId, 'new_lead', { contact, eventKey: `lead-${contact._id}` });
  },
});

/** Appointment events (booked / completed / no-show) feed the same rules. */
export async function appointmentEvent(workspaceId: Types.ObjectId, trigger: 'appointment_booked' | 'appointment_completed' | 'appointment_no_show', appt: { _id: Types.ObjectId; contactId: Types.ObjectId; startAt: Date; service: string; doctor?: string | null }): Promise<void> {
  const contact = await Contact.findOne({ _id: appt.contactId, workspaceId });
  if (!contact) return;
  await runRules(workspaceId, trigger, { contact, eventKey: `${trigger}-${appt._id}`, appointment: appt });
}

/** Every minute: follow-ups that just became due, and recall campaigns. */
export async function rmAutomationTick(now = new Date()): Promise<void> {
  const workspaces = await RmRule.distinct('workspaceId', { active: true, trigger: { $in: ['followup_due', 'recall'] } }).setOptions({ skipTenantScope: true });
  for (const workspaceId of workspaces as Types.ObjectId[]) {
    const hasFollowupRule = await RmRule.exists({ workspaceId, active: true, trigger: 'followup_due' });
    if (hasFollowupRule) {
      const due = await FollowUp.find({ workspaceId, status: 'open', reminderSentAt: null, dueAt: { $lte: now, $gte: new Date(now.getTime() - 60 * 60_000) } }).limit(100);
      for (const f of due) {
        const claimed = await FollowUp.updateOne({ _id: f._id, workspaceId, reminderSentAt: null }, { $set: { reminderSentAt: now } });
        if (!claimed.modifiedCount) continue;
        const contact = await Contact.findOne({ _id: f.contactId, workspaceId });
        if (contact) await runRules(workspaceId, 'followup_due', { contact, eventKey: `followup-${f._id}` });
      }
    }
    const recallRules = await RmRule.find({ workspaceId, active: true, trigger: 'recall' });
    for (const rule of recallRules) {
      const days = rule.conditions?.days ?? 180;
      const from = new Date(now.getTime() - (days + 1) * 86_400_000);
      const to = new Date(now.getTime() - days * 86_400_000);
      const visits = await Appointment.find({ workspaceId, status: 'completed', startAt: { $gte: from, $lt: to } }).limit(200).lean();
      for (const v of visits) {
        // Only if no visit since.
        const later = await Appointment.exists({ workspaceId, contactId: v.contactId, startAt: { $gt: v.startAt }, status: { $in: ['scheduled', 'confirmed', 'completed', 'checked_in'] } });
        if (later) continue;
        const contact = await Contact.findOne({ _id: v.contactId, workspaceId });
        if (contact) await runRules(workspaceId, 'recall', { contact, eventKey: `recall-${v._id}-${days}`, appointment: { startAt: v.startAt, service: v.service } });
      }
    }
  }
  await sendDailySummaries(now);
}

/** Owner's evening summary: calls, missed, called back, new leads, appointments, no-shows, top staff. */
export async function buildDailySummary(workspaceId: Types.ObjectId, now = new Date()): Promise<{ lines: string[]; values: string[] }> {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000);
  const [calls, missed, newLeads, booked, noShows, staff] = await Promise.all([
    RmCall.countDocuments({ workspaceId, callAt: { $gte: start, $lte: now } }),
    RmCall.find({ workspaceId, callAt: { $gte: start, $lte: now }, callType: { $in: ['missed', 'rejected'] } }).select('phoneE164 callAt').lean(),
    Contact.countDocuments({ workspaceId, 'rm.origin': { $exists: true }, createdAt: { $gte: start, $lte: now } }),
    Appointment.countDocuments({ workspaceId, createdAt: { $gte: start, $lte: now } }),
    Appointment.countDocuments({ workspaceId, status: 'no_show', startAt: { $gte: start, $lte: now } }),
    RmCall.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, callAt: { $gte: start, $lte: now }, 'employee.name': { $ne: null } } }, { $group: { _id: '$employee.name', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 }]),
  ]);
  let calledBack = 0;
  for (const m of missed) {
    if (await RmCall.exists({ workspaceId, phoneE164: m.phoneE164, callType: 'outgoing', callAt: { $gt: m.callAt } })) calledBack++;
  }
  const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(now);
  const top = staff[0] ? `${staff[0]._id} (${staff[0].n} calls)` : '-';
  const values = [date, String(calls), String(missed.length), String(calledBack), String(newLeads), String(booked), String(noShows), top];
  const lines = [
    `Summary for ${date}`,
    `Calls: ${calls}`,
    `Missed: ${missed.length} (called back: ${calledBack})`,
    `New leads: ${newLeads}`,
    `Appointments booked: ${booked}`,
    `No-shows: ${noShows}`,
    `Top staff: ${top}`,
  ];
  return { lines, values };
}

async function sendDailySummaries(now: Date): Promise<void> {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const today = ist.toISOString().slice(0, 10);
  const list = await RmIntegration.find({ 'dailySummary.enabled': true, 'dailySummary.lastSentOn': { $ne: today } }).setOptions({ skipTenantScope: true });
  for (const i of list) {
    if (ist.getUTCHours() < (i.dailySummary?.hour ?? 20)) continue;
    const claimed = await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId, 'dailySummary.lastSentOn': { $ne: today } }, { $set: { 'dailySummary.lastSentOn': today } });
    if (!claimed.modifiedCount) continue;
    // The summary of the Education or Clinic panel has these call numbers too.
    if (await PanelAutomation.exists({ workspaceId: i.workspaceId, 'summary.enabled': true })) continue;
    try {
      const workspace = await Workspace.findById(i.workspaceId);
      if (!workspace) continue;
      const { lines, values } = await buildDailySummary(i.workspaceId, now);
      const phone = i.dailySummary?.phone;
      if (phone && i.dailySummary?.templateId) {
        const template = await MessageTemplate.findOne({ _id: i.dailySummary.templateId, workspaceId: i.workspaceId });
        if (template) {
          const need = sendRequirements(template.components as TemplateComponent[]).body;
          await queueOutboundMessage(workspace, null, { to: phone, type: 'template', templateId: String(template._id), bodyParams: Array.from({ length: need }, (_, k) => values[k] ?? '-') }, `rm-summary-${i.workspaceId}-${today}`, { source: 'chatbot' });
        }
      }
      // Always email the owners too.
      const owners = await WorkspaceMember.find({ workspaceId: i.workspaceId, role: 'owner' }).select('userId').lean();
      const users = await User.find({ _id: { $in: owners.map((o) => o.userId) } }).select('email').lean();
      const mailer = getMailer();
      for (const u of users) {
        if (!u.email) continue;
        await mailer
          .send({ to: u.email, subject: `${workspace.name}: calls summary for ${values[0]}`, text: lines.join('\n'), html: `<p>${lines.map((l) => l.replace(/[<>&]/g, '')).join('<br>')}</p>` })
          .catch((err: unknown) => logger.warn({ err }, 'Daily summary email failed'));
      }
    } catch (err) {
      logger.warn({ err, workspaceId: String(i.workspaceId) }, 'Daily summary failed');
    }
  }
}
