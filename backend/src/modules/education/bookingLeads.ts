import type { Types } from 'mongoose';
import { publish } from '../../realtime/bus.js';
import type { AppointmentDoc } from '../appointments/appointment.model.js';
import { ClinicService, Doctor } from '../appointments/clinic.model.js';
import { listStages } from '../audience/stage.service.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Contact } from '../contacts/contact.model.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { mirrorStage, sourceOf } from './enquiry.service.js';
import { Batch, Enquiry, Enrolment, Student, openKeyOf } from './education.model.js';

/** A booking only moves an enquiry forward through these, never back. */
const BEFORE: Record<'counselling' | 'demo', string[]> = { counselling: ['new', 'contacted'], demo: ['new', 'contacted', 'counselling'] };
const DAY = 86_400_000;

/**
 * Education: every booking belongs to an enquiry in the admission pipeline. Someone new, or someone
 * whose last enquiry is closed, gets one; an open one moves on. Parents of present students are not leads.
 */
export async function enquiryFollowsAppointment(workspaceId: Types.ObjectId, appt: AppointmentDoc, isNew: boolean): Promise<void> {
  if (!isNew && appt.status !== 'completed') return;
  if (!(await Workspace.exists({ _id: workspaceId, panel: 'education' }))) return;
  const [contact, service] = await Promise.all([Contact.findOne({ _id: appt.contactId, workspaceId }), appt.serviceId ? ClinicService.findOne({ _id: appt.serviceId, workspaceId }).select('kind').lean() : null]);
  if (!contact || contact.blocked || service?.kind === 'parent_meeting') return;
  const find = () => Enquiry.findOne({ workspaceId, contactId: contact._id, status: 'open' }).sort({ createdAt: -1 });
  let enquiry = await find();

  if (isNew) {
    if (!enquiry) {
      if (await Student.exists({ workspaceId, contactId: contact._id, status: 'active' })) return;
      // The same key as an enquiry made from the new contact, so the two can never both exist.
      await Enquiry.updateOne(
        { workspaceId, openKey: openKeyOf(contact._id, null, '') },
        { $setOnInsert: { workspaceId, contactId: contact._id, source: sourceOf(contact, appt.source === 'flow' ? 'whatsapp' : appt.source), ownerId: contact.ownerId ?? null, stage: 'new', status: 'open' } },
        { upsert: true },
      ).catch((err: { code?: number }) => {
        if (err.code !== 11000) throw err;
      });
      enquiry = await find();
    }
    const to = service?.kind === 'demo' || service?.kind === 'counselling' ? service.kind : null;
    if (enquiry && to && BEFORE[to].includes(enquiry.stage) && (await listStages(workspaceId)).some((s) => s.key === to)) {
      const moved = await Enquiry.findOneAndUpdate({ _id: enquiry._id, workspaceId, status: 'open', stage: enquiry.stage }, { $set: { stage: to, stageAt: new Date() } }, { new: true });
      if (moved) await mirrorStage(workspaceId, moved);
    }
  } else if (enquiry && !(await FollowUp.exists({ workspaceId, contactId: contact._id, status: 'open' }))) {
    // They came: someone has to ask how it was.
    await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: new Date(Date.now() + DAY), note: `Follow up after the ${appt.service}`, assigneeId: enquiry.ownerId ?? null, source: 'automation' });
  }
  publish(String(workspaceId), { type: 'panel.changed' });
}

/** Who a parent may meet: the teachers of their own children's present batches, as staff of the booking setup. */
export async function teachersForParent(workspaceId: Types.ObjectId, contactId: Types.ObjectId): Promise<{ id: string; name: string; specialty: string; children: string[] }[]> {
  const students = await Student.find({ workspaceId, contactId, status: 'active' }).select('name').lean();
  if (!students.length) return [];
  const enrolments = await Enrolment.find({ workspaceId, studentId: { $in: students.map((s) => s._id) }, status: 'active', batchId: { $ne: null } }).select('studentId batchId').lean();
  const batches = await Batch.find({ workspaceId, _id: { $in: enrolments.map((e) => e.batchId) }, teacherId: { $ne: null } }).select('teacherId').lean();
  const staff = await Doctor.find({ workspaceId, active: true, userId: { $in: batches.map((b) => b.teacherId) } }).sort({ name: 1 }).lean();
  return staff.map((d) => {
    const theirs = batches.filter((b) => String(b.teacherId) === String(d.userId)).map((b) => String(b._id));
    const children = students.filter((s) => enrolments.some((e) => String(e.studentId) === String(s._id) && theirs.includes(String(e.batchId)))).map((s) => s.name);
    return { id: String(d._id), name: d.name, specialty: d.specialty, children };
  });
}
