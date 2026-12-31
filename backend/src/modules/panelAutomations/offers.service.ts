import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { Appointment } from '../appointments/appointment.model.js';
import { bookingSettings } from '../appointments/slots.js';
import { listStages } from '../audience/stage.service.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { Student } from '../education/education.model.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { Patient } from '../practice/practice.model.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import { Sequence, SequenceEnrollment } from '../sequences/sequence.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { claim, end, messageKey, release } from './log.js';
import { sentByCalling } from './otherRules.js';
import { AutomationLog, PanelAutomation, type PanelAutomationDoc } from './panelAutomation.model.js';

/** A wrong tap can be put right, and another feature that answers the same step goes first. */
const WAIT_MS = 60_000;
const keyOf = (contactId: Types.ObjectId) => `offer:${String(contactId)}`;

/** The step a lead counts as qualified at, until the owner chooses another one. */
export async function defaultOfferStage(workspaceId: Types.ObjectId, panel: string): Promise<string> {
  const keys = (await listStages(workspaceId)).map((s) => s.key);
  return ['qualified', panel === 'education' ? 'counselling' : 'contacted'].find((k) => keys.includes(k)) ?? '';
}

onDomainEvents(
  async (workspaceId, events) => {
    const moved = events.flatMap((e) => (e.type === 'lifecycle.changed' ? [e] : []));
    if (!moved.length) return;
    const [ws, s] = await Promise.all([Workspace.findById(workspaceId), PanelAutomation.findOne({ workspaceId, 'offer.enabled': true })]);
    if (!s?.offer?.stage || !['education', 'clinic'].includes(ws?.panel ?? 'general')) return;
    for (const e of moved.filter((x) => x.to === s.offer!.stage)) {
      const contact = await Contact.findOne({ _id: e.contactId, workspaceId }).select('_id').lean();
      if (!contact) continue;
      // Not sent the last time (moved by mistake, booking was off): it may be tried again now.
      await release(workspaceId, keyOf(contact._id));
      const l = await claim(workspaceId, 'offer', keyOf(contact._id), contact._id, new Date(Date.now() + WAIT_MS));
      if (!l) logger.debug({ workspaceId: String(workspaceId) }, 'The offer was already made');
    }
  },
  async (workspaceId) => !!(await PanelAutomation.exists({ workspaceId, 'offer.enabled': true })),
);

async function whyNot(ws: WorkspaceDoc, stage: string, contact: ContactDoc | null, now: Date): Promise<string | null> {
  const workspaceId = ws._id;
  if (!contact) return 'The contact was deleted.';
  const q = { workspaceId, contactId: contact._id };
  if (contact.lifecycleStage !== stage) return 'The lead moved to another step.';
  if (await Student.exists(q)) return 'They are a student already.';
  if (await Patient.exists(q)) return 'They are a patient already.';
  if (await Appointment.exists({ ...q, startAt: { $gt: now }, status: { $in: ['requested', 'scheduled', 'confirmed'] } })) return 'They already have an appointment.';
  if (!(await bookingSettings(workspaceId)).bookingEnabled) return 'Online booking is switched off, so there is no link to send.';
  if (await SequenceEnrollment.exists({ ...q, active: true })) return 'A sequence writes to this person.';
  if (await Sequence.exists({ workspaceId, status: 'active', 'trigger.type': 'lifecycle_changed', 'trigger.stages': stage })) return 'A sequence starts at this step.';
  if (await sentByCalling(workspaceId, contact._id, 'booking_link', new Date(now.getTime() - 86_400_000))) return 'A Calling automation already sent the booking link.';
  return null;
}

/** Offers whose time has come. Called outside quiet hours only. */
export async function sendOffers(ws: WorkspaceDoc, s: PanelAutomationDoc, now: Date): Promise<void> {
  const workspaceId = ws._id;
  const stage = s.offer?.stage ?? '';
  for (const row of await AutomationLog.find({ workspaceId, kind: 'offer', status: 'waiting', runAt: { $lte: now } }).sort({ runAt: 1 }).limit(200)) {
    const l = await AutomationLog.findOneAndUpdate({ _id: row._id, workspaceId, status: 'waiting' }, { $set: { status: 'running', runAt: null } }, { new: true });
    if (!l) continue;
    const contact = await Contact.findOne({ _id: l.contactId, workspaceId });
    const why = await whyNot(ws, stage, contact, now);
    if (why) {
      await end(l, 'skipped', why);
      continue;
    }
    const r = await sendPanelMessage(ws, contact, 'offer_slot', { name: contact!.name || contact!.profileName || 'there', what: ws.panel === 'education' ? 'demo class' : 'visit', business: ws.name, link: bookingLink(workspaceId) }, messageKey(l));
    await end(l, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason, r.sent);
  }
}
