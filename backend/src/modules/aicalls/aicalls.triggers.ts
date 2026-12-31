import { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { anchorOf } from '../collections/reminders.service.js';
import { Contact } from '../contacts/contact.model.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { dayIn } from '../fees/fees.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { AiCall, AiCallAccount, type AiCallAccountDoc } from './aicalls.model.js';
import { queueCalls, queueCall, recordConsent } from './aicalls.service.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Contacts that come from staff, imports or sends are not new leads. */
const NOT_LEADS = new Set(['rmdialer', 'calling', 'manual', 'manual_send', 'date_reminder', 'google_sheets', 'import', 'csv_import', 'broadcast', 'admission', 'clinic', 'appointment', 'sequence_test', 'booking_page']);
/** Filled in by the person on a lead form, where the business can ask for consent. */
const FORM_LEADS = new Set(['fb_lead', 'google_lead']);

onDomainEvents(
  async (workspaceId, events) => {
    const account = await AiCallAccount.findOne({ workspaceId, enabled: true, 'triggers.newLead.enabled': true });
    if (!account) return;
    for (const e of events) {
      if (e.type !== 'contact.created' || NOT_LEADS.has(e.source ?? '')) continue;
      const contact = await Contact.findOne({ _id: new Types.ObjectId(e.contactId), workspaceId });
      if (!contact) continue;
      if (account.triggers.newLead.formConsent && FORM_LEADS.has(e.source ?? '')) await recordConsent(workspaceId, [contact._id], true, 'Lead form', null);
      const now = Date.now();
      await queueCall(workspaceId, { contact, kind: 'new_lead', triggerKey: `lead:${contact._id}`, nextAt: new Date(now + account.triggers.newLead.delayMinutes * 60_000), expiresAt: new Date(now + 2 * DAY) });
    }
  },
  async (workspaceId) => !!(await AiCallAccount.exists({ workspaceId, enabled: true, 'triggers.newLead.enabled': true })),
);

const planned = async (workspaceId: Types.ObjectId, keys: string[]) => new Set(await AiCall.distinct('triggerKey', { workspaceId, triggerKey: { $in: keys } }));

/** Plans the reminders and fee calls that became due. Nothing from before the trigger was switched on. */
export async function queueDueCalls(workspace: WorkspaceDoc, account: AiCallAccountDoc, now = new Date()): Promise<void> {
  const workspaceId = workspace._id;
  const { appointment, feeDue } = account.triggers;
  if (appointment.enabled) {
    const rows = await Appointment.find({ workspaceId, status: { $in: ['scheduled', 'confirmed'] }, reply: { $ne: 'confirmed' }, startAt: { $gt: new Date(now.getTime() + HOUR), $lte: new Date(now.getTime() + appointment.hoursBefore * HOUR) } }).limit(500).select('contactId startAt createdAt').lean();
    // Booked just now: they know.
    const due = rows.filter((a) => now.getTime() - a.createdAt.getTime() > 2 * HOUR).map((a) => ({ a, key: `appointment:${a._id}:${a.startAt.getTime()}` }));
    const done = await planned(workspaceId, due.map((d) => d.key));
    const fresh = due.filter((d) => !done.has(d.key));
    const contacts = new Map((await Contact.find({ workspaceId, _id: { $in: fresh.map((d) => d.a.contactId) } })).map((c) => [String(c._id), c]));
    await queueCalls(workspaceId, fresh.flatMap(({ a, key }) => {
      const contact = contacts.get(String(a.contactId));
      return contact ? [{ contact, kind: 'appointment' as const, triggerKey: key, refId: a._id, refAt: a.startAt, expiresAt: new Date(a.startAt.getTime() - HOUR) }] : [];
    }));
  }
  if (feeDue.enabled) {
    const on = dayIn('UTC', new Date(Date.parse(`${dayIn(workspace.timezone, now)}T00:00:00Z`) - feeDue.daysAfter * DAY));
    // Counted from the day they promised to pay, if they did. Three days to catch up after a pause; older bills are left to people.
    const from = dayIn('UTC', new Date(Date.parse(`${on}T00:00:00Z`) - 3 * DAY));
    const since = String((account.since as Record<string, string> | null)?.feeDue ?? '');
    const rows = await FeeInvoice.find({ workspaceId, status: { $in: ['open', 'partial'] }, contactId: { $ne: null }, $or: [{ dueDate: { $lte: on, $gte: from }, 'hold.promise': null }, { 'hold.promise': { $lte: on, $gte: from } }] }).limit(500).select('contactId dueDate hold').lean();
    const firstDay = since ? dayIn('UTC', new Date(Date.parse(`${since}T00:00:00Z`) - feeDue.daysAfter * DAY)) : '';
    const due = rows.map((i) => ({ i, day: anchorOf(i) })).filter((d) => d.day >= firstDay).map(({ i, day }) => ({ i, key: `fee:${i._id}:${day}` }));
    const done = await planned(workspaceId, due.map((d) => d.key));
    const fresh = due.filter((d) => !done.has(d.key));
    const contacts = new Map((await Contact.find({ workspaceId, _id: { $in: fresh.map((d) => d.i.contactId) } })).map((c) => [String(c._id), c]));
    await queueCalls(workspaceId, fresh.flatMap(({ i, key }) => {
      const contact = contacts.get(String(i.contactId));
      return contact ? [{ contact, kind: 'fee_due' as const, triggerKey: key, refId: i._id, expiresAt: new Date(now.getTime() + 3 * DAY) }] : [];
    }));
  }
}
