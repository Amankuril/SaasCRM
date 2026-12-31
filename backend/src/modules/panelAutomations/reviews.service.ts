import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { Student } from '../education/education.model.js';
import { dayIn } from '../fees/fees.service.js';
import { panelSettings, sendPanelMessage } from '../panel/panel.messages.js';
import { Patient, Visit } from '../practice/practice.model.js';
import { addDays } from '../reminders/schedule.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { claim, end, messageKey, release } from './log.js';
import { sentByCalling } from './otherRules.js';
import { AutomationLog, type AutomationLogDoc, type PanelAutomationDoc } from './panelAutomation.model.js';

const DAY = 86_400_000;
/** Log lines are kept for 180 days, and that is how long nobody is asked twice. */
export const REVIEW_PERIOD_DAYS = 180;
export const defaultReviewDays = (panel: string) => (panel === 'education' ? 14 : 1);
const keyOf = (contactId: Types.ObjectId) => `review:${String(contactId)}`;

/** The right to ask this person now, or null when they were asked in the last 180 days, by hand or automatically. */
export async function claimReview(workspaceId: Types.ObjectId, contactId: Types.ObjectId, retryBefore: Date): Promise<AutomationLogDoc | null> {
  const key = keyOf(contactId);
  await release(workspaceId, key, retryBefore);
  // The database removes old lines only now and then.
  await AutomationLog.deleteOne({ workspaceId, key, createdAt: { $lt: new Date(Date.now() - REVIEW_PERIOD_DAYS * DAY) } });
  return claim(workspaceId, 'review', key, contactId);
}

/**
 * Asks everyone who was admitted or came in, some days later. Nothing here may look at how it went
 * (complaints, marks, someone who left): Google forbids asking only the happy ones.
 */
export async function askForReviews(ws: WorkspaceDoc, s: PanelAutomationDoc, now: Date): Promise<void> {
  const workspaceId = ws._id;
  const days = s.review?.days ?? defaultReviewDays(ws.panel ?? '');
  const today = dayIn(ws.timezone, now);
  // Today's turn, and yesterday's when it could not go out in time.
  const first = [addDays(today, -1), s.review?.since ?? today].sort()[1]!;
  if (first > today) return;
  const day = { $gte: addDays(first, -days), $lte: addDays(today, -days) };
  const people =
    ws.panel === 'education'
      ? (await Student.find({ workspaceId, joinedOn: day }).select('contactId').lean()).map((x) => ({ contactId: x.contactId, patientId: null }))
      : (await Visit.find({ workspaceId, day, status: { $ne: 'left' } }).select('contactId patientId').lean()).map((x) => ({ contactId: x.contactId, patientId: x.patientId }));
  if (!people.length) return;
  // One that could not be sent is tried again at the next visit, not every minute.
  const retryBefore = new Date(now.getTime() - 3 * DAY);
  const known = await AutomationLog.find({ workspaceId, key: { $in: people.map((p) => keyOf(p.contactId)) }, $or: [{ status: { $ne: 'skipped' } }, { updatedAt: { $gt: retryBefore } }] }).select('key').lean();
  const done = new Set(known.map((k) => k.key));
  const link = (await panelSettings(workspaceId)).reviewUrl;
  for (const p of people) {
    if (done.has(keyOf(p.contactId))) continue;
    done.add(keyOf(p.contactId));
    const l = await claimReview(workspaceId, p.contactId, retryBefore);
    if (!l) continue;
    const contact = await Contact.findOne({ _id: p.contactId, workspaceId });
    const patient = p.patientId ? await Patient.findOne({ _id: p.patientId, workspaceId }).select('name archived').lean() : null;
    if (patient?.archived) {
      await end(l, 'skipped', 'The patient is archived.');
      continue;
    }
    if (!link) {
      await end(l, 'skipped', 'There is no Google review link in the settings.');
      continue;
    }
    if (await sentByCalling(workspaceId, p.contactId, 'review_link', new Date(now.getTime() - REVIEW_PERIOD_DAYS * DAY))) {
      await end(l, 'skipped', 'A Calling automation already asked for a review.');
      continue;
    }
    const r = await sendPanelMessage(ws, contact, 'review', { name: patient?.name || contact?.name || contact?.profileName || 'there', business: ws.name, link }, messageKey(l));
    await end(l, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason, r.sent);
  }
}
