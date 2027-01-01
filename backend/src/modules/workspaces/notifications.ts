import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { ReminderLog } from '../appointments/reminderFlow.model.js';
import { whenLabel } from '../appointments/clinic.service.js';
import { FollowUp } from '../audience/followUp.model.js';
import { getEntitlements } from '../billing/billing.service.js';
import { Campaign } from '../campaigns/campaign.model.js';
import { Order } from '../commerce/commerce.model.js';
import { Contact } from '../contacts/contact.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { ReminderSend } from '../reminders/reminder.model.js';
import { RmEmployee, RmIntegration } from '../rmdialer/rm.model.js';
import { can, seesOwnOnly, type Role } from '../roles.js';
import { MessageTemplate } from '../templates/template.model.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { AdAlert } from '../leadsync/leadsync.model.js';
import { SocialPost } from '../social/social.model.js';
import type { NoticeGroup } from './notificationGroups.js';
import type { WorkspaceDoc } from './workspace.model.js';

const DAY = 86_400_000;

export interface Notice {
  /** Changes when there is something new to look at. */
  id: string;
  group: NoticeGroup;
  /** For "3 chats waiting": only a higher number is news. */
  count?: number;
  tone: 'red' | 'amber' | 'blue';
  title: string;
  detail: string;
  path: string;
  at: Date | null;
}

/** Everything in a workspace that needs this person's attention, computed fresh each time. */
export async function noticesFor(workspace: WorkspaceDoc, person: { userId: Types.ObjectId; role: Role; allowed?: readonly string[] | null }): Promise<Notice[]> {
  const workspaceId = workspace._id;
  const now = new Date();
  const week = new Date(now.getTime() - 7 * DAY);
  const [conn, e, unassigned, waiting, failedCampaigns, rejectedTemplates, failedReminders, appointments] = await Promise.all([
    getConnection(workspaceId),
    getEntitlements(workspaceId),
    Conversation.countDocuments({ workspaceId, status: { $ne: 'resolved' }, assigneeId: null, unreadCount: { $gt: 0 } }),
    Conversation.countDocuments({ workspaceId, status: { $ne: 'resolved' }, awaitingHuman: true }),
    Campaign.find({ workspaceId, status: 'failed', updatedAt: { $gte: week } }).sort({ updatedAt: -1 }).limit(3).select('name updatedAt').lean(),
    MessageTemplate.find({ workspaceId, status: 'REJECTED', updatedAt: { $gte: week } }).sort({ updatedAt: -1 }).limit(3).select('name updatedAt').lean(),
    ReminderSend.countDocuments({ workspaceId, status: 'failed', updatedAt: { $gte: week } }),
    Appointment.countDocuments({ workspaceId, status: { $in: ['scheduled', 'confirmed'] }, startAt: { $gte: now, $lte: new Date(now.getTime() + DAY) } }),
  ]);

  const items: Notice[] = [];
  const s = e.subscription;
  if (!conn) items.push({ group: 'account', id: 'wa-none', tone: 'amber', title: 'Connect your WhatsApp number', detail: 'Messages cannot be sent or received until a number is connected.', path: 'whatsapp', at: null });
  else if (conn.status === 'error') items.push({ group: 'account', id: 'wa-error', tone: 'red', title: 'WhatsApp is disconnected', detail: conn.lastError ?? 'Reconnect the number to resume messaging.', path: 'whatsapp', at: conn.updatedAt });
  else if (conn.qualityRating === 'RED' || conn.qualityRating === 'YELLOW') {
    items.push({ group: 'account', id: `wa-quality-${conn.qualityRating}`, tone: conn.qualityRating === 'RED' ? 'red' : 'amber', title: `Quality rating is ${conn.qualityRating === 'RED' ? 'low' : 'medium'}`, detail: 'Customers are blocking or reporting your messages. Review recent broadcasts.', path: '', at: conn.lastSyncAt ?? null });
  }
  if (conn?.status === 'connected' && conn.templateSync?.lastError) {
    items.push({ group: 'account', id: `template-sync-${conn.templateSync.lastErrorCode ?? 'error'}`, tone: 'amber', title: 'Template statuses could not be refreshed', detail: conn.templateSync.lastError, path: 'templates', at: conn.templateSync.lastAttemptAt ?? null });
  }
  if (failedReminders > 0) items.push({ group: 'marketing', count: failedReminders, id: `reminders-failed-${failedReminders}`, tone: 'amber', title: `${failedReminders} date reminder(s) failed this week`, detail: 'Open Date reminders to see the reason and send again.', path: 'reminders', at: null });
  if (!e.access) items.push({ group: 'account', id: `plan-${s.status}`, tone: 'red', title: 'Subscription inactive', detail: 'Sending, broadcasts and automations are paused. Choose a plan to resume.', path: 'billing', at: s.endedAt ?? null });
  else if (s.status === 'past_due') items.push({ group: 'account', id: 'plan-past-due', tone: 'amber', title: 'Payment failed', detail: 'Update your payment to keep the plan active.', path: 'billing', at: null });
  else if (s.status === 'trialing' && s.trialEndsAt && s.trialEndsAt.getTime() - now.getTime() < 5 * DAY) {
    items.push({ group: 'account', id: 'plan-trial', tone: 'amber', title: `Trial ends in ${Math.max(0, Math.ceil((s.trialEndsAt.getTime() - now.getTime()) / DAY))} day(s)`, detail: 'Choose a plan to keep sending.', path: 'billing', at: null });
  }
  if (waiting > 0) items.push({ group: 'chats', count: waiting, id: `chats-waiting-${waiting}`, tone: 'red', title: `${waiting} chat(s) waiting for a human`, detail: 'A flow or the AI agent handed these over to your team.', path: 'inbox?v=waiting', at: null });
  if (unassigned > 0) items.push({ group: 'chats', count: unassigned, id: `chats-unassigned-${unassigned}`, tone: 'blue', title: `${unassigned} unassigned chat(s) with new messages`, detail: 'Nobody has picked these up yet.', path: 'inbox?v=unassigned', at: null });
  for (const c of failedCampaigns) items.push({ group: 'marketing', id: `campaign-${c._id.toString()}`, tone: 'red', title: `Broadcast failed: ${c.name}`, detail: 'Open the broadcast to see why and retry.', path: `broadcast/campaigns/${c._id.toString()}`, at: c.updatedAt });
  for (const t of rejectedTemplates) items.push({ group: 'marketing', id: `template-${t._id.toString()}`, tone: 'amber', title: `Template rejected: ${t.name}`, detail: 'Meta did not approve this template. Edit and resubmit it.', path: 'templates', at: t.updatedAt });
  if (appointments > 0) items.push({ group: 'appointments', count: appointments, id: `appointments-${appointments}`, tone: 'blue', title: `${appointments} appointment(s) in the next 24 hours`, detail: 'See who is coming in.', path: 'flows?tab=appointments', at: null });

  // What customers booked, moved or cancelled themselves, and reminders that did not arrive after every try.
  const [changes, lost] = await Promise.all([
    Appointment.find({ workspaceId, 'customerChange.at': { $gte: new Date(now.getTime() - 2 * DAY) } }).sort({ 'customerChange.at': -1 }).limit(5).select('contactId service startAt customerChange').lean(),
    ReminderLog.find({ workspaceId, kind: 'before', status: 'failed', retryAt: null, createdAt: { $gte: new Date(now.getTime() - 2 * DAY) } }).sort({ createdAt: -1 }).limit(50).select('reason createdAt').lean(),
  ]);
  if (changes.length) {
    const people = await Contact.find({ workspaceId, _id: { $in: changes.map((a) => a.contactId) } }).select('name profileName phoneE164').lean();
    const WORD = { booked: 'New booking', rescheduled: 'Booking moved', cancelled: 'Booking cancelled' };
    for (const a of changes) {
      const c = people.find((p) => String(p._id) === String(a.contactId));
      const change = a.customerChange!;
      items.push({ group: 'appointments', id: `booking-${String(a._id)}-${change.at.getTime()}`, tone: change.kind === 'cancelled' ? 'amber' : 'blue', title: `${WORD[change.kind]}: ${a.service}`, detail: `${c?.name || c?.profileName || c?.phoneE164 || 'Customer'}, ${whenLabel(a.startAt, workspace.timezone)}`, path: 'audience/appointments', at: change.at });
    }
  }
  if (lost.length) items.push({ group: 'appointments', count: lost.length, id: `booking-reminders-${String(lost[0]!._id)}-${lost.length}`, tone: 'red', title: `${lost.length} booking reminder(s) could not be sent`, detail: `${lost[0]!.reason || 'WhatsApp did not take them.'} Please call these customers.`, path: 'reminder-flow', at: lost[0]!.createdAt });

  // Calling (RMDialer): sync health, overdue follow-ups, new leads nobody called.
  const rm = await RmIntegration.findOne({ workspaceId }).lean();
  if (rm && rm.status !== 'setup' && rm.status !== 'paused') {
    if (rm.status === 'error') {
      const expired = /expired|plan/i.test(rm.lastError ?? '');
      items.push({ group: 'account', id: `rm-${expired ? 'plan' : 'token'}`, tone: 'red', title: expired ? 'RMDialer plan expired' : 'RMDialer token stopped working', detail: rm.lastError ?? 'Open Calling → Settings and paste a fresh API token.', path: 'calling/settings', at: rm.lastErrorAt ?? null });
    } else if (rm.healthAlertAt && (!rm.lastEventAt || rm.healthAlertAt > rm.lastEventAt)) {
      items.push({ group: 'account', id: `rm-webhook-${rm.healthAlertAt.getTime()}`, tone: 'amber', title: 'No live call updates from RMDialer', detail: 'In RMDialer → Post Data, press Resume on any paused event. We keep catching up every night.', path: 'calling/settings', at: rm.healthAlertAt });
    }
  }
  // Leads and follow-ups in Calling, for whoever may see them. Agents hear about their own.
  if (can(person, 'calling:view')) {
    const own = seesOwnOnly(person.role);
    const employee = own ? await RmEmployee.findOne({ workspaceId, userId: person.userId }).select('rmUserId').lean() : null;
    const [due, uncalled] = await Promise.all([
      FollowUp.find({ workspaceId, status: 'open', dueAt: { $lt: now }, ...(own ? { assigneeId: person.userId } : {}) }).select('dueAt').sort({ dueAt: -1 }).limit(100).lean(),
      own && !employee ? 0 : Contact.countDocuments({ workspaceId, 'rm.origin': { $ne: null }, 'rm.callCount': { $in: [0, null] }, 'rm.excluded': { $ne: true }, 'rm.dnd': { $ne: true }, ...(employee ? { 'rm.assignedTo.id': employee.rmUserId } : {}), createdAt: { $gte: new Date(now.getTime() - DAY), $lt: new Date(now.getTime() - (rm?.speedToLeadMinutes ?? 5) * 60_000) } }),
    ]);
    // The id changes when another one falls due, so the bell lights up again.
    if (due.length) items.push({ group: 'leads', count: due.length, id: `followups-${due[0]!._id}-${due.length}`, tone: 'amber', title: `${due.length === 100 ? '100+' : due.length} follow-up(s) due`, detail: 'Call these people back.', path: 'calling/followups?bucket=overdue', at: due[0]!.dueAt });
    if (uncalled > 0) items.push({ group: 'leads', count: uncalled, id: `rm-uncalled-${uncalled}`, tone: 'red', title: `${uncalled} new lead(s) not called yet`, detail: `Nobody called them within ${rm?.speedToLeadMinutes ?? 5} minutes.`, path: 'calling/leads?called=no&range=today', at: null });
  }

  // Campaigns over the cost-per-lead limit, and planned posts that did not go out.
  if (can(person, 'ads:view')) {
    const [costly, posts] = await Promise.all([
      AdAlert.find({ workspaceId, createdAt: { $gte: new Date(now.getTime() - 2 * DAY) } }).sort({ createdAt: -1 }).limit(3).lean(),
      SocialPost.find({ workspaceId, status: { $in: ['failed', 'partly'] }, updatedAt: { $gte: week } }).sort({ updatedAt: -1 }).limit(3).select('updatedAt').lean(),
    ]);
    for (const a of costly) items.push({ group: 'marketing', id: `ad-cost-${String(a._id)}`, tone: 'red', title: `Cost per lead is over your limit: ${a.name}`, detail: a.pause === 'done' ? 'The campaign was paused.' : 'Open Cost alerts to see the numbers.', path: 'ads-manager/all/alerts', at: a.createdAt });
    for (const p of posts) items.push({ group: 'marketing', id: `post-${String(p._id)}`, tone: 'red', title: 'A planned post was not published everywhere', detail: 'Open the content calendar to see the reason.', path: 'ads-manager/social', at: p.updatedAt });
  }

  const fresh = await Order.find({ workspaceId, status: 'new' }).select('createdAt').sort({ createdAt: -1 }).limit(100).lean();
  if (fresh.length) items.push({ group: 'orders', count: fresh.length, id: `orders-${fresh[0]!._id}`, tone: 'blue', title: `${fresh.length === 100 ? '100+' : fresh.length} new order(s)`, detail: 'Confirm them so the customer knows.', path: 'orders?status=new', at: fresh[0]!.createdAt });

  return items;
}
