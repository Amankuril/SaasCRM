import type { Types } from 'mongoose';
import { publish } from '../../realtime/bus.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { byId } from '../education/access.js';
import { Batch, Enquiry, Student } from '../education/education.model.js';
import { studentsIn } from '../education/notify.service.js';
import { dayIn, dayLabel } from '../fees/fees.service.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { sendPanelMessage, type PanelMessageKey, type SendResult } from '../panel/panel.messages.js';
import { addDays } from '../reminders/schedule.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { EduEvent, EventGuest, Notice, type EventDoc, type NoticeDoc } from './event.model.js';

type Target = Pick<EventDoc | NoticeDoc, 'batchIds' | 'branchId'>;
/** Contacts of the families in these batches (empty = all running ones), within a branch if one is set. */
export async function familiesOf(workspaceId: Types.ObjectId, t: Target): Promise<Types.ObjectId[]> {
  const batches = await Batch.find({ workspaceId, status: 'active', ...(t.batchIds.length ? { _id: { $in: t.batchIds } } : {}), ...(t.branchId ? { branchId: t.branchId } : {}) }).select('_id').lean();
  return Student.distinct('contactId', { workspaceId, _id: { $in: await studentsIn(workspaceId, batches.map((b) => b._id)) }, status: 'active', archivedAt: null });
}
async function enquirersOf(workspaceId: Types.ObjectId, e: EventDoc): Promise<Types.ObjectId[]> {
  return Enquiry.distinct('contactId', { workspaceId, status: 'open', archivedAt: null, ...(e.branchId ? { branchId: { $in: [null, e.branchId] } } : {}) });
}
export async function audienceOf(workspaceId: Types.ObjectId, e: EventDoc): Promise<{ families: Types.ObjectId[]; enquirers: Types.ObjectId[] }> {
  const families = e.families ? await familiesOf(workspaceId, e) : [];
  const have = new Set(families.map(String));
  return { families, enquirers: e.enquiries ? (await enquirersOf(workspaceId, e)).filter((c) => !have.has(String(c))) : [] };
}

export const whenOf = (e: Pick<EventDoc, 'from' | 'to' | 'start' | 'end'>) => `${e.from === e.to ? dayLabel(e.from) : `${dayLabel(e.from)} to ${dayLabel(e.to)}`}${e.start ? `, ${e.start}${e.end ? `-${e.end}` : ''}` : ''}`;
const valuesOf = (ws: WorkspaceDoc, e: EventDoc) => ({ title: e.title, date: whenOf(e), place: e.place || ws.name, business: ws.name });

export interface ToldResult {
  sent: number;
  failed: number;
  reason: string | null;
}
async function toAll(ws: WorkspaceDoc, ids: Types.ObjectId[], send: (c: ContactDoc | null, id: Types.ObjectId) => Promise<SendResult>): Promise<ToldResult> {
  const out: ToldResult = { sent: 0, failed: 0, reason: null };
  for (let i = 0; i < ids.length; i += 10) {
    const part = ids.slice(i, i + 10);
    const contacts = byId(await Contact.find({ workspaceId: ws._id, _id: { $in: part } }));
    for (const r of await Promise.all(part.map((c) => send(contacts.get(String(c)) ?? null, c)))) {
      if (r.sent) out.sent++;
      else {
        out.failed++;
        out.reason ??= r.reason;
      }
    }
  }
  return out;
}

const BUTTONS = (e: EventDoc) => [
  { id: `evt:${e.id as string}:yes`, title: 'Haan / Yes' },
  { id: `evt:${e.id as string}:no`, title: 'Nahi / No' },
];
/** Invites everybody who was not invited yet. */
async function invite(ws: WorkspaceDoc, e: EventDoc): Promise<ToldResult> {
  const workspaceId = ws._id;
  const { families, enquirers } = await audienceOf(workspaceId, e);
  const added = await EventGuest.distinct('contactId', { workspaceId, eventId: e._id, invitedAt: null });
  const leads = new Set(enquirers.map(String));
  const ids = [...new Map([...families, ...enquirers, ...added].map((c) => [String(c), c])).values()];
  if (!e.rsvp) return toAll(ws, ids, (c, id) => sendPanelMessage(ws, c, 'notice', { title: e.title, text: [`${whenOf(e)}${e.place ? `, ${e.place}` : ''}.`, e.text].filter(Boolean).join(' ').slice(0, 900), business: ws.name }, `edu-event:${e.id as string}:${String(id)}`));
  return toAll(ws, ids, async (c, id) => {
    const where = { workspaceId, eventId: e._id, contactId: id };
    if (await EventGuest.exists({ ...where, invitedAt: { $ne: null } })) return { sent: true };
    const key: PanelMessageKey = leads.has(String(id)) ? 'event_invite_lead' : 'event_invite';
    const r = await sendPanelMessage(ws, c, key, valuesOf(ws, e), `edu-event:${e.id as string}:${String(id)}`, BUTTONS(e));
    await EventGuest.updateOne(where, { $set: { invitedAt: r.sent ? new Date() : null } }, { upsert: true });
    return r;
  });
}

/** Background: the messages of an event or notice. What came of it is kept on the record for the screen. */
export async function processEduTell(data: { workspaceId: string; kind: 'event' | 'cancelled' | 'notice'; id: string }): Promise<void> {
  const ws = await Workspace.findById(data.workspaceId);
  if (!ws) return;
  const where = { _id: data.id, workspaceId: ws._id };
  if (data.kind === 'notice') {
    const n = await Notice.findOne({ ...where, publishedAt: { $ne: null } });
    if (!n) return;
    const told = await toAll(ws, await familiesOf(ws._id, n), (c, id) => sendPanelMessage(ws, c, 'notice', { title: n.title, text: n.text, business: ws.name }, `edu-notice:${n.id as string}:${String(id)}`));
    await Notice.updateOne(where, { $set: { told: { ...told, at: new Date() } } });
  } else {
    const e = await EduEvent.findOne({ ...where, status: data.kind === 'event' ? 'published' : 'cancelled' });
    if (!e) return;
    const told =
      data.kind === 'event'
        ? await invite(ws, e)
        : await toAll(ws, e.rsvp ? await EventGuest.distinct('contactId', { workspaceId: ws._id, eventId: e._id, invitedAt: { $ne: null } }) : [...Object.values(await audienceOf(ws._id, e))].flat(), (c, id) => sendPanelMessage(ws, c, 'event_cancelled', { title: e.title, date: whenOf(e), business: ws.name }, `edu-event-off:${e.id as string}:${String(id)}`));
    await EduEvent.updateOne(where, { $set: { told: { ...told, at: new Date() } } });
  }
  publish(data.workspaceId, { type: 'panel.changed' });
}

const YES = ['yes', 'y', 'haan', 'han', 'ha', 'haa', 'ji haan', 'aayenge', 'हाँ', 'हां', 'जी हाँ'];
const NO = ['no', 'n', 'nahi', 'nahin', 'nhi', 'ji nahi', 'नहीं', 'नही'];

/** Keeps the answer of an invited person. False when there is nothing to answer. */
export async function answerEvent(ws: WorkspaceDoc, contactId: Types.ObjectId, eventId: string, answer: 'yes' | 'no', via: 'whatsapp' | 'portal'): Promise<EventDoc | null> {
  const e = await EduEvent.findOne({ _id: eventId, workspaceId: ws._id, status: 'published', rsvp: true, to: { $gte: dayIn(ws.timezone) } });
  if (!e) return null;
  const r = await EventGuest.updateOne({ workspaceId: ws._id, eventId: e._id, contactId }, { $set: { answer, answeredAt: new Date(), via } });
  if (!r.matchedCount) return null;
  publish(ws.id as string, { type: 'panel.changed' });
  return e;
}

/** A tapped button of an invitation, or YES / NO in words while an invitation waits for its answer. */
export async function handleEventAnswer(ws: WorkspaceDoc, contact: ContactDoc, tapped: unknown, text: string, key: string): Promise<boolean> {
  if (ws.panel !== 'education') return false;
  const say = (body: string) => queueOutboundMessage(ws, null, { to: contact.phoneE164, type: 'text', text: body }, key);
  const button = typeof tapped === 'string' ? /^evt:([a-f0-9]{24}):(yes|no)$/.exec(tapped) : null;
  let [eventId, answer] = button ? [button[1]!, button[2] as 'yes' | 'no'] : [null, null];
  if (!button) {
    const word = text.toLowerCase().replace(/[.!?।,]+$/g, '').trim();
    answer = YES.includes(word) ? 'yes' : NO.includes(word) ? 'no' : null;
    if (!answer) return false;
    const invites = await EventGuest.find({ workspaceId: ws._id, contactId: contact._id, $or: [{ answer: null }, { answer: 'no', mayChange: true, answeredAt: { $gt: new Date(Date.now() - 86_400_000) } }], invitedAt: { $gt: new Date(Date.now() - 14 * 86_400_000) } }).sort({ invitedAt: -1 }).limit(10).lean();
    const open = await EduEvent.find({ workspaceId: ws._id, _id: { $in: invites.map((i) => i.eventId) }, status: 'published', rsvp: true, to: { $gte: dayIn(ws.timezone) } }).select('_id').lean();
    eventId = String(invites.find((i) => open.some((o) => o._id.equals(i.eventId)))?.eventId ?? '') || null;
    if (!eventId) return false;
  }
  const e = await answerEvent(ws, contact._id, eventId!, answer!, 'whatsapp');
  if (!e) {
    if (button) await say('This event is over or was cancelled.');
    return !!button;
  }
  await say(answer === 'yes' ? `Thank you! We look forward to seeing you at ${e.title} on ${whenOf(e)}.` : `Thank you for telling us. You can still change your answer: reply YES for ${e.title}.`);
  // A "no" stays open to a YES in words for a day.
  if (answer === 'no') await EventGuest.updateOne({ workspaceId: ws._id, eventId: e._id, contactId: contact._id }, { $set: { mayChange: true } });
  return true;
}

/** Events of the next day, for the reminders: who should hear about each. */
export async function dueReminders(ws: WorkspaceDoc, today: string) {
  const workspaceId = ws._id;
  const events = await EduEvent.find({ workspaceId, status: 'published', from: addDays(today, 1), type: { $ne: 'holiday' } });
  return Promise.all(
    events.map(async (event) => ({
      event,
      contactIds: event.rsvp ? await EventGuest.distinct('contactId', { workspaceId, eventId: event._id, invitedAt: { $ne: null }, answer: { $ne: 'no' } }) : event.families ? await familiesOf(workspaceId, event) : [],
      values: valuesOf(ws, event),
    })),
  );
}
