import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { Course, Enquiry, Student, openKeyOf } from '../education/education.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import type { AnswerOutput } from './provider.js';

/** What the assistant may ask a new lead for. The phone number is known: they write from it. */
export const LEAD_FIELDS = ['name', 'course', 'class', 'city'] as const;
export type LeadField = (typeof LEAD_FIELDS)[number];
const ASK: Record<LeadField, string> = { name: "the student's or customer's name", course: 'the course or service they want', class: 'the class or qualification', city: 'their city or area' };

export function leadPrompt(fields: string[]): string {
  const ask = LEAD_FIELDS.filter((f) => fields.includes(f)).map((f) => ASK[f]);
  if (!ask.length) return '';
  return `Someone who asks about joining or buying is a lead. After you have answered their question, you may ask for one thing you do not know yet, in this order: ${ask.join('; ')}. Ask for one thing at a time, never again for something they already told you or did not want to tell, and never hold back an answer because of it. In lead, write only what the customer said about themselves in this chat.`;
}

const clean = (s: string | undefined, max: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Writes what a lead told the assistant into empty fields only: what the team entered is never changed. */
export async function collectLead(ws: WorkspaceDoc, contactId: Types.ObjectId, fields: string[], lead: NonNullable<AnswerOutput['lead']>): Promise<void> {
  const workspaceId = ws._id;
  const want = (f: LeadField, v: string) => (fields.includes(f) ? v : '');
  const name = want('name', clean(lead.student_name, 120));
  const course = want('course', clean(lead.course, 120));
  const qualification = want('class', clean(lead.class_or_qualification, 120));
  const city = want('city', clean(lead.city, 160));
  if (!name && !course && !qualification && !city) return;
  if (ws.panel !== 'education') {
    if (name) await Contact.updateOne({ _id: contactId, workspaceId, name: { $in: [null, ''] } }, { $set: { name } });
    return;
  }
  // A parent of a student is not a new lead.
  if (await Student.exists({ workspaceId, contactId })) return;
  const found = course ? (await Course.find({ workspaceId, active: true }).select('name').lean()).find((c) => c.name.toLowerCase() === course.toLowerCase()) : null;
  const open = await Enquiry.find({ workspaceId, contactId, status: 'open', archivedAt: null }).limit(2);
  // With two open enquiries it is not clear which one they mean.
  if (open.length > 1) return;
  const note = course && !found ? `Asked about: ${course}` : '';
  const event = { at: new Date(), text: `Told the AI assistant: ${[name, course, qualification, city].filter(Boolean).join(', ')}`.slice(0, 500), by: 'AI assistant' };
  const existing = open[0];
  try {
    if (existing) {
      const set: Record<string, unknown> = {};
      if (name && !existing.studentName) set.studentName = name;
      if (found && !existing.courseId) set.courseId = found._id;
      if (qualification && !existing.qualification) set.qualification = qualification;
      if (city && !existing.location) set.location = city;
      if (note && !existing.note) set.note = note;
      if (!Object.keys(set).length) return;
      if (set.studentName || set.courseId) set.openKey = openKeyOf(contactId, set.courseId ?? existing.courseId, String(set.studentName ?? existing.studentName));
      await Enquiry.updateOne({ _id: existing._id, workspaceId, status: 'open' }, { $set: set, $push: { events: event } });
    } else if (name || course) {
      const owner = await Contact.findOne({ _id: contactId, workspaceId }).select('ownerId').lean();
      await Enquiry.create({ workspaceId, contactId, studentName: name, courseId: found?._id ?? null, qualification, location: city, note, source: 'whatsapp', ownerId: owner?.ownerId ?? null, openKey: openKeyOf(contactId, found?._id, name), events: [event] });
    }
  } catch (err) {
    // The same enquiry is open already.
    if ((err as { code?: number }).code !== 11000) throw err;
  }
}
