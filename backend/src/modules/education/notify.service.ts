import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import { env } from '../../config/env.js';
import { sendPanelMessage, type PanelMessageKey, type SendResult } from '../panel/panel.messages.js';
import { StaffProfile } from '../staff/staff.model.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { byId } from './access.js';
import { Enrolment, Student, type BatchDoc } from './education.model.js';

export interface Told {
  sent: number;
  failed: number;
  /** Why the first one did not go out, in words for the screen. */
  reason: string | null;
}

const reached = (out: Told, results: SendResult[]) => {
  for (const r of results) {
    if (r.sent) out.sent++;
    else {
      out.failed++;
      out.reason ??= r.reason;
    }
  }
};

/** Students who are in any of these batches now. */
export const studentsIn = (workspaceId: Types.ObjectId, batchIds: Types.ObjectId[]) => Enrolment.distinct('studentId', { workspaceId, batchId: { $in: batchIds }, status: 'active' });

/** Where a family finds the details: the portal, or the institute when the portal is off. */
export const portalUrl = (ws: WorkspaceDoc): string | null => (instituteOf(ws).portal ? `${env.APP_URL.replace(/\/$/, '')}/portal/${ws.id as string}` : null);
export const whereToLook = (ws: WorkspaceDoc): string => portalUrl(ws) ?? `please ask ${ws.name}`;

/**
 * One message about each of these students to their family, ten at a time. `key` makes it go out once;
 * with `family`, brothers and sisters get one together. Returns who got it.
 */
export async function tellFamilies(ws: WorkspaceDoc, studentIds: Types.ObjectId[], message: PanelMessageKey, values: (student: { _id: Types.ObjectId; name: string }) => Record<string, string>, key: (id: string) => string, family = false): Promise<Told & { students: Types.ObjectId[] }> {
  const workspaceId = ws._id;
  const students = await Student.find({ workspaceId, _id: { $in: studentIds }, status: 'active', archivedAt: null }).select('name contactId').sort({ name: 1 }).lean();
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: students.map((s) => s.contactId) } }));
  const list = family ? students.filter((s, i) => students.findIndex((x) => x.contactId.equals(s.contactId)) === i) : students;
  const out = { sent: 0, failed: 0, reason: null as string | null, students: [] as Types.ObjectId[] };
  for (let i = 0; i < list.length; i += 10) {
    const part = list.slice(i, i + 10);
    const results = await Promise.all(part.map((s) => sendPanelMessage(ws, contacts.get(String(s.contactId)) ?? null, message, { ...values(s), business: ws.name }, key(String(family ? s.contactId : s._id)))));
    reached(out, results);
    results.forEach((r, n) => {
      if (r.sent) out.students.push(...students.filter((s) => (family ? s.contactId.equals(part[n]!.contactId) : s._id.equals(part[n]!._id))).map((s) => s._id));
    });
  }
  return out;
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
    reached(out, results);
  }
  return out;
}
