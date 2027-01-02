import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { FollowUp } from '../audience/followUp.model.js';
import { afterQuiet } from '../collections/timing.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { contactPayload } from '../developer/serializers.js';
import { emitEvent } from '../developer/webhook.service.js';
import { publishDomainEvents } from '../events/domainEvents.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { bookingSettings } from '../appointments/slots.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { quietOf } from './leads.service.js';
import { claim, end, messageKey } from './log.js';
import { AutomationLog, LeadRun, PanelAutomation } from './panelAutomation.model.js';

const HOUR = 3_600_000;
/** Who decides about fees: the admission manager first, then managers, admins and the owner. */
async function seniorOf(workspaceId: Types.ObjectId): Promise<Types.ObjectId | null> {
  const order = ['admission_manager', 'manager', 'admin', 'owner'];
  const members = await WorkspaceMember.find({ workspaceId, role: { $in: order } }).select('userId role').sort({ joinedAt: 1 }).lean();
  return members.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))[0]?.userId ?? null;
}
/** After this many calls without an answer nobody is asked to call again. */
const MAX_TRIES = 3;

/**
 * What happens by itself after a caller marked a call. Off until the owner switches it on. Once for each
 * call, so correcting the result later does not do it twice. Returns what was done, for the caller to read.
 */
export async function afterCall(ws: WorkspaceDoc, contact: ContactDoc, call: { callId: string; outcome: string; planned: boolean; by: Types.ObjectId }): Promise<string | null> {
  const workspaceId = ws._id;
  try {
    if (['not_interested', 'do_not_call', 'converted', 'admission_confirmed', 'wrong_number'].includes(call.outcome)) {
      await LeadRun.updateOne({ workspaceId, contactId: contact._id, status: { $ne: 'done' } }, { $set: { status: 'done', stopReason: `A call was marked "${call.outcome.replace(/_/g, ' ')}".` } });
    }
    const s = await PanelAutomation.findOne({ workspaceId, 'calls.enabled': true });
    if (!s || !['callback', 'no_answer', 'wrong_number', 'demo_required', 'fees_issue'].includes(call.outcome)) return null;
    const l = await claim(workspaceId, 'call_result', `call_result:${call.callId}:${call.outcome}`, contact._id);
    if (!l) return null;
    const done = async (text: string, message = false) => {
      await end(l, 'done', text, message);
      publish(String(workspaceId), { type: 'panel.changed' });
      return text;
    };

    if (call.outcome === 'wrong_number') {
      const before = await Contact.findOneAndUpdate({ _id: contact._id, workspaceId }, { $set: { consent: { status: 'opted_out', scope: 'all', source: 'wrong_number', updatedAt: new Date() } } });
      if (before?.consent?.status !== 'opted_out') {
        await publishDomainEvents(workspaceId, [{ type: 'contact.opted_out', contactId: String(contact._id) }]);
        await emitEvent(workspaceId, 'contact.opted_out', async () => ({ contact: await contactPayload(workspaceId, contact._id), source: 'wrong_number' }));
      }
      await FollowUp.updateMany({ workspaceId, contactId: contact._id, status: 'open', source: 'automation' }, { $set: { status: 'done', completedAt: new Date() } });
      return await done('Wrong number: nothing is sent to it any more.');
    }

    const quiet = quietOf(s);
    const task = async (at: Date, note: string) => {
      if (call.planned || (await FollowUp.exists({ workspaceId, contactId: contact._id, status: 'open' }))) return false;
      await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: afterQuiet(at, ws.timezone, quiet), note, assigneeId: contact.ownerId ?? call.by, createdBy: call.by, source: 'automation' });
      return true;
    };
    if (call.outcome === 'callback') return await done((await task(new Date(Date.now() + 24 * HOUR), 'Call back, as they asked')) ? 'A task to call back tomorrow was made.' : 'The next call is already planned.');

    const name = contact.name || contact.profileName || 'there';
    if (call.outcome === 'demo_required') {
      const open = (await bookingSettings(workspaceId)).bookingEnabled;
      const sent = open ? await sendPanelMessage(ws, contact, 'offer_slot', { name, what: ws.panel === 'education' ? 'demo class' : 'visit', business: ws.name, link: bookingLink(workspaceId) }, messageKey(l)) : null;
      if (sent?.sent) return await done('They got the link to book a demo.', true);
      const made = await task(new Date(Date.now() + HOUR), 'Book a demo class with them');
      return await done(`${sent && !sent.sent ? `The booking link was not sent: ${sent.reason} ` : ''}${made ? 'A task to book the demo was made.' : 'The next call is already planned.'}`);
    }
    if (call.outcome === 'fees_issue') {
      const senior = await seniorOf(workspaceId);
      if (!senior) return await done('Nobody senior is in your team yet, so no task was made.');
      // For somebody else, so it does not matter that the caller planned their own next call.
      const note = 'Fees issue: talk about discount or instalments';
      if (await FollowUp.exists({ workspaceId, contactId: contact._id, status: 'open', note })) return await done('A senior already has a task for this.');
      await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: afterQuiet(new Date(Date.now() + HOUR), ws.timezone, quiet), note, assigneeId: senior, createdBy: call.by, source: 'automation' });
      return await done('A senior got a task to talk about the fees.');
    }

    const tries = await AutomationLog.countDocuments({ workspaceId, contactId: contact._id, kind: 'call_result', key: /:no_answer$/ });
    const again = tries < MAX_TRIES && (await task(new Date(Date.now() + 4 * HOUR), `Call again: no answer (${tries} of ${MAX_TRIES} tries)`));
    // One WhatsApp for the first missed call, not one for each.
    const wa = tries === 1 ? await sendPanelMessage(ws, contact, 'call_missed', { name, business: ws.name }, messageKey(l)) : null;
    return await done([again ? 'A task to call again was made.' : tries >= MAX_TRIES ? `No answer ${tries} times: no more calls are planned.` : 'The next call is already planned.', wa ? (wa.sent ? 'They got a WhatsApp message.' : `WhatsApp not sent: ${wa.reason}`) : ''].filter(Boolean).join(' '), !!wa?.sent);
  } catch (err) {
    // The result of the call is saved either way.
    logger.error({ err, workspaceId: String(workspaceId) }, 'The step after a call failed');
    return null;
  }
}
