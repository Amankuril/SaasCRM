import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { AiAgent } from '../ai/ai.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { bookingSettings } from '../appointments/slots.js';
import { FollowUp } from '../audience/followUp.model.js';
import { User } from '../auth/user.model.js';
import { hasAccess } from '../billing/billing.service.js';
import { isQuiet, afterQuiet, type Quiet } from '../collections/timing.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { Enquiry, Student } from '../education/education.model.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { FbLead, FbLeadForm } from '../fbads/fbleads.model.js';
import { nextNumber } from '../fees/fees.service.js';
import { Conversation } from '../inbox/conversation.model.js';
import { Message } from '../messages/message.model.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { Patient, Visit } from '../practice/practice.model.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import { RmRule } from '../rmdialer/rm.model.js';
import { membersWith } from '../roles.js';
import { Sequence, SequenceEnrollment } from '../sequences/sequence.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { claim, end, messageKey } from './log.js';
import { sendOffers } from './offers.service.js';
import { askForReviews } from './reviews.service.js';
import { AutomationLog, LeadRun, PanelAutomation, type LeadRunDoc, type PanelAutomationDoc } from './panelAutomation.model.js';

const HOUR = 3_600_000;
const across = { skipTenantScope: true };
const PANELS = ['education', 'clinic'];
/** Added by the team, imported, or only here to get a message: not someone who just asked something. */
const NOT_LEADS = new Set(['admission', 'clinic', 'appointment', 'manual', 'manual_send', 'import', 'csv_import', 'google_sheets', 'broadcast', 'date_reminder', 'sequence_test', 'rmdialer', 'calling']);
/** Someone who writes first may get an answer from a chatbot, the AI agent or the away message: wait and see. */
const WAIT_FOR_OTHERS_MS = 60_000;
const nameOf = (c: ContactDoc) => c.name || c.profileName || 'there';

export const quietOf = (s: PanelAutomationDoc): Quiet => ({ start: s.quiet?.start ?? '20:00', end: s.quiet?.end ?? '09:00' });
const anyLead = { $or: [{ 'leads.assign.enabled': true }, { 'leads.welcome.enabled': true }, { 'leads.callTask.enabled': true }, { 'leads.followUp.enabled': true }] };
/** The permission someone needs to work on new leads in this panel. */
export const leadPermission = (panel: string) => (panel === 'education' ? ('students:manage' as const) : ('patients:manage' as const));

/** Members who may take new leads: right role, and the account is not disabled. */
export async function leadTakers(ws: WorkspaceDoc) {
  const members = await WorkspaceMember.find({ workspaceId: ws._id, ...membersWith(leadPermission(ws.panel)) }).select('userId role').lean();
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) }, status: 'active' }).select('name').lean();
  return users.map((u) => ({ id: String(u._id), name: u.name, role: members.find((m) => m.userId.equals(u._id))!.role })).sort((a, b) => a.name.localeCompare(b.name));
}

onDomainEvents(
  async (workspaceId, events) => {
    const created = events.flatMap((e) => (e.type === 'contact.created' && !NOT_LEADS.has(e.source ?? '') ? [e] : []));
    if (!created.length) return;
    const [ws, s] = await Promise.all([Workspace.findById(workspaceId), PanelAutomation.findOne({ workspaceId, ...anyLead })]);
    if (!ws || !s || !PANELS.includes(ws.panel ?? 'general')) return;
    for (const e of created) {
      const contact = await Contact.findOne({ _id: e.contactId, workspaceId });
      if (!contact || contact.blocked) continue;
      // Known here already: a parent or patient on a new channel is not a new lead.
      if ((await Student.exists({ workspaceId, contactId: contact._id })) || (await Patient.exists({ workspaceId, contactId: contact._id }))) continue;
      await LeadRun.updateOne({ workspaceId, contactId: contact._id }, { $setOnInsert: { workspaceId, contactId: contact._id, source: e.source ?? '', status: 'new', runAt: new Date() } }, { upsert: true }).catch((err: { code?: number }) => {
        if (err.code !== 11000) throw err;
      });
      const run = await LeadRun.findOne({ workspaceId, contactId: contact._id });
      if (run?.status === 'new') await startLead(ws, s, run, new Date());
    }
  },
  async (workspaceId) => !!(await PanelAutomation.exists({ workspaceId, ...anyLead })),
);

const lock = (r: LeadRunDoc, now: Date) =>
  LeadRun.findOneAndUpdate({ _id: r._id, workspaceId: r.workspaceId, status: r.status, runAt: { $lte: now }, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] }, { $set: { lockUntil: new Date(now.getTime() + 5 * 60_000) } }, { new: true });
const setRun = (r: LeadRunDoc, set: Record<string, unknown>) => LeadRun.updateOne({ _id: r._id, workspaceId: r.workspaceId }, { $set: { lockUntil: null, ...set } });

/** Owner, welcome and call task. Each is claimed on its own, so an interrupted run goes on where it stopped. */
async function startLead(ws: WorkspaceDoc, s: PanelAutomationDoc, row: LeadRunDoc, now: Date): Promise<void> {
  const run = await lock(row, now);
  if (!run) return;
  const workspaceId = ws._id;
  if (!(await hasAccess(workspaceId))) return void (await setRun(run, { status: 'done', stopReason: 'No active plan.' }));
  if (s.leads?.assign?.enabled) await assign(ws, s, run);
  const contact = await Contact.findOne({ _id: run.contactId, workspaceId });
  if (!contact) return void (await setRun(run, { status: 'done', stopReason: 'The contact was deleted.' }));
  if (s.leads?.callTask?.enabled) await callTask(ws, s, run, contact, now);

  if (s.leads?.welcome?.enabled && !(await AutomationLog.exists({ workspaceId, key: `welcome:${String(run.contactId)}` }))) {
    const wait = run.createdAt.getTime() + WAIT_FOR_OTHERS_MS;
    if (run.source === 'whatsapp_inbound' && now.getTime() < wait) return void (await setRun(run, { runAt: new Date(wait) }));
    await welcome(ws, run, contact);
  }
  const follow = s.leads?.followUp;
  if (follow?.enabled && run.source !== 'booking_page') await setRun(run, { status: 'waiting', runAt: new Date(run.createdAt.getTime() + (follow.days?.[0] ? follow.days[0] * 24 : follow.hours) * HOUR) });
  else await setRun(run, { status: 'done' });
}

async function assign(ws: WorkspaceDoc, s: PanelAutomationDoc, run: LeadRunDoc): Promise<void> {
  const { workspaceId, contactId } = run;
  const l = await claim(workspaceId, 'assign', `assign:${String(contactId)}`, contactId);
  if (!l) return;
  const [contact, takers] = await Promise.all([Contact.findOne({ _id: contactId, workspaceId }).select('ownerId').lean(), leadTakers(ws)]);
  if (contact?.ownerId) return void (await end(l, 'skipped', 'It already has an owner.'));
  const ids = (s.leads!.assign!.memberIds ?? []).map(String).filter((m) => takers.some((t) => t.id === m));
  if (!ids.length) return void (await end(l, 'skipped', 'None of the chosen team members can take leads now.'));
  // The counter moves on in one step, so leads that arrive together go to different people.
  const turn = await nextNumber(workspaceId, 'lead_turn');
  const to = takers.find((t) => t.id === ids[(turn - 1) % ids.length])!;
  const r = await Contact.updateOne({ _id: contactId, workspaceId, ownerId: null }, { $set: { ownerId: to.id } });
  if (!r.modifiedCount) return void (await end(l, 'skipped', 'It already has an owner.'));
  await Enquiry.updateMany({ workspaceId, contactId, status: 'open', ownerId: null }, { $set: { ownerId: to.id } });
  await Conversation.updateOne({ workspaceId, contactId, assigneeId: null }, { $set: { assigneeId: to.id, assignedAt: new Date() } });
  await end(l, 'done', `Given to ${to.name}`);
  for (const type of ['contacts.changed', 'panel.changed'] as const) publish(String(workspaceId), { type });
}

async function callTask(ws: WorkspaceDoc, s: PanelAutomationDoc, run: LeadRunDoc, contact: ContactDoc, now: Date): Promise<void> {
  const { workspaceId } = run;
  const l = await claim(workspaceId, 'call_task', `call_task:${String(contact._id)}`, contact._id);
  if (!l) return;
  if (run.source === 'booking_page') return void (await end(l, 'skipped', 'They booked an appointment.'));
  if (await RmRule.exists({ workspaceId, trigger: 'new_lead', active: true, 'actions.followupMinutes': { $ne: null } })) return void (await end(l, 'skipped', 'A Calling automation makes this task.'));
  if (await FollowUp.exists({ workspaceId, contactId: contact._id, status: 'open' })) return void (await end(l, 'skipped', 'There is already an open follow-up.'));
  // A lead at night is called first thing in the morning.
  const dueAt = new Date(afterQuiet(now, ws.timezone, quietOf(s)).getTime() + (s.leads?.callTask?.minutes ?? 5) * 60_000);
  await FollowUp.create({ workspaceId, contactId: contact._id, dueAt, note: 'Call this new lead', assigneeId: contact.ownerId ?? null, source: 'automation' });
  await end(l, 'done', '');
  publish(String(workspaceId), { type: 'panel.changed' });
}

/** Which other feature already greets this person, or null. */
async function greetedElsewhere(ws: WorkspaceDoc, run: LeadRunDoc, contact: ContactDoc): Promise<string | null> {
  const workspaceId = ws._id;
  if (run.source === 'booking_page') return 'They booked an appointment, which has its own messages.';
  if (await Message.exists({ workspaceId, contactId: contact._id, direction: 'outbound', createdAt: { $gte: new Date(run.createdAt.getTime() - 60_000) } })) return 'They already got a message from another feature or a teammate.';
  if (await RmRule.exists({ workspaceId, trigger: 'new_lead', active: true, 'actions.templateId': { $ne: null } })) return 'A Calling automation writes to new leads.';
  if (await SequenceEnrollment.exists({ workspaceId, contactId: contact._id, active: true })) return 'A sequence writes to this person.';
  const starts = await Sequence.find({ workspaceId, status: 'active', $or: [{ 'trigger.type': 'new_contact', 'trigger.sources': { $in: [run.source] } }, { 'trigger.type': 'new_contact', 'trigger.sources': { $size: 0 } }, { 'trigger.type': 'tag_added', 'trigger.tagIds': { $in: contact.tags } }] }).select('_id').limit(1).lean();
  if (starts.length) return 'A sequence starts for new contacts.';
  if (run.source === 'fb_lead') {
    const lead = await FbLead.findOne({ workspaceId, normalizedPhone: contact.phoneE164 }).sort({ createdAt: -1 }).select('formId').lean();
    if (lead?.formId && (await FbLeadForm.exists({ workspaceId, formId: lead.formId, mode: 'auto' }))) return 'The Facebook lead form sends its own message.';
  }
  if (run.source === 'whatsapp_inbound' && (await AiAgent.exists({ workspaceId, enabled: true, autoReply: true }))) return 'The AI agent answers first messages.';
  return null;
}

async function welcome(ws: WorkspaceDoc, run: LeadRunDoc, contact: ContactDoc): Promise<void> {
  const l = await claim(ws._id, 'welcome', `welcome:${String(contact._id)}`, contact._id);
  if (!l) return;
  const other = await greetedElsewhere(ws, run, contact);
  if (other) return void (await end(l, 'skipped', other));
  const r = await sendPanelMessage(ws, contact, 'lead_welcome', { name: nameOf(contact), business: ws.name }, messageKey(l));
  await end(l, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason, r.sent);
  if (r.sent) await LeadRun.updateOne({ _id: run._id, workspaceId: ws._id }, { $set: { welcomeAt: new Date() } });
}

// ---- no answer ----

/** Why this lead gets no more follow-ups, or null. */
async function settled(ws: WorkspaceDoc, run: LeadRunDoc, contact: ContactDoc | null): Promise<string | null> {
  const workspaceId = ws._id;
  if (!contact) return 'The contact was deleted.';
  if (contact.blocked || contact.consent?.status === 'opted_out') return 'They do not want messages.';
  // For someone who wrote first, their opening messages are not an answer.
  const from = run.welcomeAt ?? new Date(run.createdAt.getTime() + (run.source === 'whatsapp_inbound' ? 2 * 60_000 : 0));
  if (contact.lastInboundAt && contact.lastInboundAt > from) return 'They replied.';
  if (ws.panel === 'education') {
    if (await Student.exists({ workspaceId, contactId: contact._id })) return 'They are a student now.';
    const all = await Enquiry.find({ workspaceId, contactId: contact._id }).select('status stage interest').lean();
    if (all.length && all.every((e) => e.interest === 'not_interested')) return 'They are not interested.';
    if (all.length && !all.some((e) => e.status === 'open' && ['new', 'contacted'].includes(e.stage))) return 'The enquiry moved on.';
  } else {
    if (await Patient.exists({ workspaceId, contactId: contact._id })) return 'They are a patient now.';
    if (!['new', 'contacted'].includes(contact.lifecycleStage)) return 'The lead moved on.';
  }
  if (await Appointment.exists({ workspaceId, contactId: contact._id, status: { $in: ['requested', 'scheduled', 'confirmed', 'checked_in', 'completed'] } })) return 'They have an appointment.';
  return null;
}

async function followUp(ws: WorkspaceDoc, s: PanelAutomationDoc, row: LeadRunDoc, now: Date): Promise<void> {
  const conf = s.leads!.followUp!;
  // Switched on later: leads from before are left alone.
  if (conf.since && row.createdAt < conf.since) return void (await setRun(row, { status: 'done', stopReason: 'It came before follow-ups were switched on.' }));
  const run = await lock(row, now);
  if (!run) return;
  const workspaceId = ws._id;
  const contact = await Contact.findOne({ _id: run.contactId, workspaceId });
  const why = (await settled(ws, run, contact)) ?? ((await SequenceEnrollment.exists({ workspaceId, contactId: run.contactId, active: true })) ? 'A sequence writes to this person.' : null) ?? (now.getTime() - run.createdAt.getTime() > 21 * 24 * HOUR ? 'It is too long ago.' : null);
  if (why) return void (await setRun(run, { status: 'done', stopReason: why }));
  const days = conf.days ?? [];
  const total = days.length || conf.max;
  const wait = days.length ? 24 * HOUR : conf.hours * HOUR;
  // Anyone's last message counts: 24 hours of silence, not 24 hours since the lead came in.
  const last = contact!.lastOutboundAt?.getTime() ?? 0;
  if (now.getTime() - last < wait - 5 * 60_000) return void (await setRun(run, { runAt: new Date(last + wait) }));
  if (run.followUps >= total) {
    const t = await claim(workspaceId, 'call_task', `call_task:silent:${String(run.contactId)}`, run.contactId);
    if (t && (await FollowUp.exists({ workspaceId, contactId: run.contactId, status: 'open' }))) await end(t, 'skipped', 'There is already an open follow-up.');
    else if (t) {
      await FollowUp.create({ workspaceId, contactId: run.contactId, dueAt: now, note: `Call this lead: no reply to ${run.followUps} ${run.followUps === 1 ? 'message' : 'messages'}`, assigneeId: contact!.ownerId ?? null, source: 'automation' });
      await end(t, 'done', 'No reply to the follow-ups');
      publish(String(workspaceId), { type: 'panel.changed' });
    }
    return void (await setRun(run, { status: 'done', stopReason: 'No reply after the last follow-up.' }));
  }
  const n = run.followUps + 1;
  const l = await claim(workspaceId, 'follow_up', `follow_up:${String(run.contactId)}:${n}`, run.contactId);
  if (l) {
    if (run.source === 'whatsapp_inbound' && !contact!.lastOutboundAt) await end(l, 'skipped', 'Nobody has answered their first message yet.');
    else {
      const r = await sendPanelMessage(ws, contact, 'lead_follow_up', { name: nameOf(contact!), business: ws.name }, messageKey(l));
      await end(l, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason, r.sent);
    }
  }
  const next = days[n] ? Math.max(run.createdAt.getTime() + days[n] * 24 * HOUR, now.getTime() + 24 * HOUR) : now.getTime() + wait;
  await setRun(run, n >= total && !conf.thenCall ? { followUps: n, status: 'done', stopReason: 'No reply after the last follow-up.' } : { followUps: n, runAt: new Date(next) });
}

// ---- missed appointments ----

async function noShows(ws: WorkspaceDoc, s: PanelAutomationDoc, now: Date): Promise<void> {
  const workspaceId = ws._id;
  const dayAgo = new Date(now.getTime() - 24 * HOUR);
  const since = s.noShow?.since && s.noShow.since > dayAgo ? s.noShow.since : dayAgo;
  // Two minutes, so a wrong tap can be put right.
  const rows = await Appointment.find({ workspaceId, status: 'no_show', statusChangedAt: { $gte: since, $lte: new Date(now.getTime() - 2 * 60_000) }, startAt: { $gte: new Date(now.getTime() - 48 * HOUR), $lte: now } }).limit(200);
  if (!rows.length) return;
  const calling = await RmRule.exists({ workspaceId, trigger: 'appointment_no_show', active: true, 'actions.templateId': { $ne: null } });
  const link = (await bookingSettings(workspaceId)).bookingEnabled ? bookingLink(workspaceId) : 'reply to this message';
  for (const a of rows) {
    const l = await claim(workspaceId, 'no_show', `no_show:${String(a._id)}:${a.startAt.getTime()}`, a.contactId);
    if (!l) continue;
    if (calling) await end(l, 'skipped', 'A Calling automation writes about missed appointments.');
    else if (await Visit.exists({ workspaceId, appointmentId: a._id })) await end(l, 'skipped', 'They came in but left before the visit.');
    else if (await Appointment.exists({ workspaceId, contactId: a.contactId, startAt: { $gt: now }, status: { $in: ['requested', 'scheduled', 'confirmed'] } })) await end(l, 'skipped', 'They already have a new appointment.');
    else if (!(await Appointment.exists({ _id: a._id, workspaceId, status: 'no_show' }))) await end(l, 'skipped', 'The appointment was changed.');
    else {
      const contact = await Contact.findOne({ _id: a.contactId, workspaceId });
      const date = new Intl.DateTimeFormat('en-IN', { timeZone: ws.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(a.startAt);
      const r = await sendPanelMessage(ws, contact, 'no_show', { name: contact ? nameOf(contact) : 'there', date, business: ws.name, link }, messageKey(l));
      await end(l, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason, r.sent);
    }
  }
}

/** Every minute: leads whose next step has come, and missed appointments. */
export async function leadAutomationTick(now = new Date()): Promise<void> {
  await AutomationLog.updateMany({ status: 'running', updatedAt: { $lt: new Date(now.getTime() - 15 * 60_000) } }, { $set: { status: 'failed', detail: 'Interrupted. Check the chat before you do it by hand.' } }).setOptions(across);
  const all = await PanelAutomation.find({ $or: [...anyLead.$or, { 'noShow.enabled': true }, { 'offer.enabled': true }, { 'review.enabled': true }] }).setOptions(across);
  for (const s of all) {
    try {
      const { workspaceId } = s;
      const ws = await Workspace.findById(workspaceId);
      if (!ws || ws.status === 'suspended' || !(await hasAccess(workspaceId))) continue;
      for (const r of await LeadRun.find({ workspaceId, status: 'new', runAt: { $lte: now } }).sort({ runAt: 1 }).limit(200)) await startLead(ws, s, r, now);
      if (isQuiet(now, ws.timezone, quietOf(s))) continue;
      if (s.leads?.followUp?.enabled) for (const r of await LeadRun.find({ workspaceId, status: 'waiting', runAt: { $lte: now } }).sort({ runAt: 1 }).limit(200)) await followUp(ws, s, r, now);
      if (s.noShow?.enabled) await noShows(ws, s, now);
      if (s.offer?.enabled) await sendOffers(ws, s, now);
      if (s.review?.enabled) await askForReviews(ws, s, now);
    } catch (err) {
      logger.error({ err, workspaceId: String(s.workspaceId) }, 'Lead automation failed');
    }
  }
}

