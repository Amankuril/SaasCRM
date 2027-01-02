import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { listStages } from '../audience/stage.service.js';
import { PipelineStage } from '../audience/stage.model.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { publish } from '../../realtime/bus.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { byId, namesOf } from './access.js';
import { Course, Enquiry, Student, openKeyOf, type EnquiryDoc, type EnquirySource } from './education.model.js';

/** The contact's own source, in the words of the admissions report. */
export function sourceOf(contact: Pick<ContactDoc, 'source' | 'attribution'>, eventSource?: string | null): EnquirySource {
  const s = eventSource ?? contact.source ?? '';
  if (/^(ig|instagram)/.test(s)) return 'instagram_ad';
  if (contact.attribution?.source === 'ad') return 'facebook_ad';
  if (/^(fb|facebook|meta)/.test(s)) return 'facebook_ad';
  if (s === 'justdial') return 'justdial';
  if (s.startsWith('google') && s !== 'google_sheets') return 'google_ad';
  if (s.startsWith('whatsapp') || s === 'direct') return 'whatsapp';
  if (['form', 'website', 'booking_page', 'api'].includes(s)) return 'website';
  if (['calling', 'rmdialer', 'call'].includes(s)) return 'call';
  if (s === 'appointment') return 'walk_in';
  return 'other';
}

/** Pipeline stages plus the two the panel always needs, even if the business deleted them. */
export async function admissionStages(workspaceId: Types.ObjectId) {
  const stages = (await listStages(workspaceId)).map((s) => ({ key: s.key, name: s.name, color: s.color as string }));
  for (const s of [{ key: 'admitted', name: 'Admitted', color: 'teal' }, { key: 'lost', name: 'Lost', color: 'gray' }]) if (!stages.some((x) => x.key === s.key)) stages.push(s);
  return stages;
}

/** Adds the steps the new admissions screen has and the business does not. Nothing is renamed, removed or moved. */
export async function addAdmissionStages(workspaceId: Types.ObjectId): Promise<void> {
  const stages = await listStages(workspaceId);
  const wanted = [
    { key: 'interested', name: 'Interested', color: 'indigo' as const, after: ['contacted', 'new'] },
    { key: 'application', name: 'Application', color: 'orange' as const, after: ['demo', 'counselling', 'interested', 'contacted', 'new'] },
  ];
  const order = stages.map((s) => s.key);
  for (const w of wanted) {
    if (order.includes(w.key) || stages.some((s) => s.name.trim().toLowerCase() === w.name.toLowerCase())) continue;
    const at = w.after.map((k) => order.indexOf(k)).find((i) => i >= 0) ?? 0;
    order.splice(at + 1, 0, w.key);
    await PipelineStage.updateOne({ workspaceId, key: w.key }, { $setOnInsert: { workspaceId, key: w.key, name: w.name, color: w.color, order: at + 1 } }, { upsert: true });
  }
  await Promise.all(order.map((key, i) => PipelineStage.updateOne({ workspaceId, key }, { $set: { order: i } })));
}

/** Shows the stage on the contact too, so stage automations and Audience agree. */
export async function mirrorStage(workspaceId: Types.ObjectId, enquiry: EnquiryDoc): Promise<void> {
  const stages = await listStages(workspaceId);
  if (!stages.some((s) => s.key === enquiry.stage)) return;
  // A parent with another open enquiry stays where that one is.
  if (enquiry.status !== 'open' && (await Enquiry.exists({ workspaceId, contactId: enquiry.contactId, status: 'open' }))) return;
  const contact = await Contact.findOne({ _id: enquiry.contactId, workspaceId });
  if (!contact || contact.lifecycleStage === enquiry.stage) return;
  contact.lifecycleStage = enquiry.stage;
  await contact.save();
}

export const DEMO_STATUSES = ['requested', 'scheduled', 'confirmed', 'checked_in', 'completed', 'no_show'] as const;

export async function serializeEnquiries(workspaceId: Types.ObjectId, rows: EnquiryDoc[]) {
  const contactIds = rows.map((r) => r.contactId);
  const [contacts, courses, owners, followUps, demos, referrers] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: contactIds } }).select('name profileName phoneE164 email').lean(),
    Course.find({ workspaceId, _id: { $in: rows.map((r) => r.courseId) } }).select('name fee').lean(),
    namesOf(rows.map((r) => r.ownerId)),
    FollowUp.find({ workspaceId, contactId: { $in: contactIds }, status: 'open' }).sort({ dueAt: 1 }).select('contactId dueAt note').lean(),
    Appointment.find({ workspaceId, contactId: { $in: contactIds }, status: { $in: [...DEMO_STATUSES] } }).sort({ startAt: -1 }).select('contactId startAt status service createdAt').lean(),
    Student.find({ workspaceId, _id: { $in: rows.map((r) => r.referredBy) } }).select('name').lean(),
  ]);
  const [contactOf, courseOf, referrerOf] = [byId(contacts), byId(courses), byId(referrers)];
  return rows.map((e) => {
    const c = contactOf.get(String(e.contactId));
    const course = courseOf.get(String(e.courseId));
    const next = followUps.find((f) => f.contactId.equals(e.contactId));
    // Demo classes are ordinary appointments of this person, booked since the enquiry.
    const demo = demos.find((a) => a.contactId.equals(e.contactId) && a.createdAt >= e.createdAt);
    const contactName = c ? c.name || c.profileName || '' : '';
    return {
      id: String(e._id),
      name: e.studentName || contactName || c?.phoneE164 || 'Deleted contact',
      studentName: e.studentName,
      contact: c ? { id: String(c._id), name: contactName || c.phoneE164, phone: c.phoneE164, email: c.email ?? null } : null,
      branchId: e.branchId ? String(e.branchId) : null,
      interest: e.interest ?? null,
      parentName: e.parentName ?? '',
      parentPhone: e.parentPhone ?? null,
      qualification: e.qualification ?? '',
      school: e.school ?? '',
      location: e.location ?? '',
      expectedOn: e.expectedOn ?? null,
      application: e.application
        ? { number: e.application.number, status: e.application.status, note: e.application.note, decidedBy: e.application.decidedBy ?? null, decidedAt: e.application.decidedAt ?? null, documents: e.application.documents.map((d) => ({ id: String(d._id), name: d.name, status: d.status, note: d.note, fileId: d.fileId ? String(d.fileId) : null })) }
        : null,
      archived: !!e.archivedAt,
      course: course ? { id: String(course._id), name: course.name, fee: course.fee } : null,
      source: e.source,
      owner: e.ownerId ? { id: String(e.ownerId), name: owners.get(String(e.ownerId)) ?? 'Former member' } : null,
      stage: e.stage,
      status: e.status,
      note: e.note,
      lostReason: e.lostReason,
      referredBy: e.referredBy ? { id: String(e.referredBy), name: referrerOf.get(String(e.referredBy))?.name ?? 'Student' } : null,
      studentId: e.studentId ? String(e.studentId) : null,
      nextAction: next && e.status === 'open' ? { id: String(next._id), dueAt: next.dueAt, note: next.note } : null,
      demo: demo ? { id: String(demo._id), startAt: demo.startAt, status: demo.status, service: demo.service } : null,
      stageAt: e.stageAt,
      createdAt: e.createdAt,
    };
  });
}

/** Contacts that are not enquiries: lists, imports, staff sends, and people the panel itself adds. */
const NOT_ENQUIRIES = new Set(['admission', 'import', 'csv_import', 'google_sheets', 'manual', 'manual_send', 'broadcast', 'date_reminder']);

/** A new lead from WhatsApp, an ad, a form or a booking becomes an enquiry; a stage changed in Audience follows here. */
onDomainEvents(
  async (workspaceId, events) => {
    const relevant = events.filter((e) => e.type === 'contact.created' || e.type === 'lifecycle.changed');
    if (!relevant.length || !(await Workspace.exists({ _id: workspaceId, panel: 'education' }))) return;
    let touched = false;
    for (const e of relevant) {
      const contact = await Contact.findOne({ _id: e.contactId, workspaceId });
      if (!contact) continue;
      if (e.type === 'contact.created') {
        if (NOT_ENQUIRIES.has(e.source ?? '') || contact.blocked) continue;
        if ((await Enquiry.exists({ workspaceId, contactId: contact._id })) || (await Student.exists({ workspaceId, contactId: contact._id }))) continue;
        await Enquiry.updateOne(
          { workspaceId, openKey: openKeyOf(contact._id, null, '') },
          { $setOnInsert: { workspaceId, contactId: contact._id, source: sourceOf(contact, e.source), ownerId: contact.ownerId ?? null, stage: contact.lifecycleStage || 'new', status: 'open' } },
          { upsert: true },
        ).catch((err: { code?: number }) => {
          if (err.code !== 11000) throw err;
        });
        touched = true;
      } else if (e.type === 'lifecycle.changed' && e.to !== 'admitted') {
        // Admitted needs a student, so it is only set by an admission. With several open enquiries it is unclear which one moved.
        const open = await Enquiry.find({ workspaceId, contactId: contact._id, status: 'open' }).limit(2);
        if (open.length !== 1 || open[0]!.stage === e.to || contact.lifecycleStage !== e.to) continue;
        const lost = e.to === 'lost';
        await Enquiry.updateOne({ _id: open[0]!._id, workspaceId, status: 'open' }, { $set: { stage: e.to, stageAt: new Date(), ...(lost ? { status: 'lost', closedAt: new Date(), openKey: null } : {}) } });
        touched = true;
      }
    }
    if (touched) publish(String(workspaceId), { type: 'panel.changed' });
  },
  async (workspaceId) => !!(await Workspace.exists({ _id: workspaceId, panel: 'education' })),
);
