import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { StaffProfile } from '../staff/staff.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { byId } from './access.js';
import { Enrolment, Student, type BatchDoc } from './education.model.js';

export interface Told {
  sent: number;
  failed: number;
  /** Why the first one did not go out, in words for the screen. */
  reason: string | null;
}

/** One message to every family of a batch, and to its teacher (or `teachers`) if their number is known. `key` makes it go out once. */
export async function tellBatch(ws: WorkspaceDoc, batch: BatchDoc, change: string, key: string, teachers: Types.ObjectId[] = batch.teacherId ? [batch.teacherId] : []): Promise<Told> {
  const workspaceId = ws._id;
  const ids = await Enrolment.distinct('studentId', { workspaceId, batchId: batch._id, status: 'active' });
  const students = await Student.find({ workspaceId, _id: { $in: ids }, status: 'active' }).select('contactId').lean();
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: students.map((s) => s.contactId) } }));

  for (const p of await StaffProfile.find({ workspaceId, userId: { $in: teachers }, phone: { $ne: null } }).select('phone').lean()) {
    const c = await findOrCreateContact(workspaceId, p.phone!, 'manual_send');
    contacts.set(String(c._id), c);
  }
  const out: Told = { sent: 0, failed: 0, reason: null };
  const list = [...contacts.values()];
  for (let i = 0; i < list.length; i += 10) {
    const results = await Promise.all(list.slice(i, i + 10).map((c) => sendPanelMessage(ws, c, 'class_change', { batch: batch.name, change, business: ws.name }, `${key}:${String(c._id)}`)));
    for (const r of results) {
      if (r.sent) out.sent++;
      else {
        out.failed++;
        out.reason ??= r.reason;
      }
    }
  }
  return out;
}
