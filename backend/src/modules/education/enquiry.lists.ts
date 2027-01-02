import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { canViewAll, messagePreview, visibilityFilter } from '../inbox/conversation.service.js';
import { Message } from '../messages/message.model.js';
import { PrivateFile } from '../panel/panel.model.js';
import { toPublicPrivateFile } from '../panel/privateFile.service.js';
import { RmCall, RmEmployee } from '../rmdialer/rm.model.js';
import { enquiryScope, has } from './access.js';
import { Enquiry, type EnquiryDoc } from './education.model.js';

export type EnquiryList = 'all' | 'not_contacted' | 'follow_up' | 'demo_scheduled' | 'demo_completed' | 'applications' | 'duplicates' | 'archived';

/** Adds the conditions of a ready-made list. Archived enquiries are only in their own list. */
export async function applyList(req: Request, list: EnquiryList, and: Record<string, unknown>[]): Promise<void> {
  const workspaceId = req.workspace!._id;
  and.push({ archivedAt: list === 'archived' ? { $ne: null } : null });
  if (list === 'all' || list === 'archived') return;
  if (list === 'applications') return void and.push({ status: 'open', 'application.status': { $in: ['draft', 'review', 'approved', 'rejected'] } });
  and.push({ status: 'open' });
  if (list === 'not_contacted') return void and.push({ stage: 'new' });
  let ids: Types.ObjectId[];
  if (list === 'follow_up') ids = await FollowUp.distinct('contactId', { workspaceId, status: 'open', dueAt: { $lte: new Date() } });
  else if (list === 'duplicates') {
    const rows = await Enquiry.aggregate<{ _id: Types.ObjectId }>([{ $match: { ...enquiryScope(req), workspaceId, status: 'open', archivedAt: null } }, { $group: { _id: '$contactId', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
    ids = rows.map((r) => r._id);
  } else ids = await Appointment.distinct('contactId', { workspaceId, ...(list === 'demo_completed' ? { status: { $in: ['completed', 'checked_in'] } } : { status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gte: new Date(Date.now() - 2 * 3600_000) } }) });
  and.push({ contactId: { $in: ids } });
}

const ITEMS = 30;
/** Everything that happened with this lead: changes, chats, calls, follow-ups, demo classes, documents. */
export async function enquiryTimeline(req: Request, e: EnquiryDoc) {
  const workspaceId = req.workspace!._id;
  const { contactId } = e;
  const own = canViewAll(req.membership!) ? null : (await RmEmployee.find({ workspaceId, userId: req.user!._id }).select('rmUserId').lean()).map((x) => x.rmUserId);
  const chat = await Conversation.findOne({ workspaceId, contactId, ...visibilityFilter(req.membership!) }).select('_id').lean();
  const [messages, calls, visits, followUps, files, others] = await Promise.all([
    chat ? Message.find({ workspaceId, contactId }).sort({ createdAt: -1 }).limit(ITEMS).select('direction type content createdAt').lean() : [],
    has(req, 'calling:view') ? RmCall.find({ workspaceId, contactId, ...(own ? { 'employee.id': { $in: own } } : {}) }).sort({ callAt: -1 }).limit(ITEMS).select('callType callAt durationSeconds connected outcome employee').lean() : [],
    Appointment.find({ workspaceId, contactId }).sort({ startAt: -1 }).limit(ITEMS).select('service startAt status').lean(),
    FollowUp.find({ workspaceId, contactId, status: 'done' }).sort({ completedAt: -1 }).limit(ITEMS).select('note completedAt').lean(),
    PrivateFile.find({ workspaceId, ownerId: e._id, scope: 'student' }).sort({ createdAt: -1 }).limit(50),
    Enquiry.find({ ...enquiryScope(req), workspaceId, contactId, _id: { $ne: e._id }, archivedAt: null }).sort({ createdAt: -1 }).limit(10).select('studentName status stage createdAt').lean(),
  ]);
  const timeline = [
    ...(e.events ?? []).map((x) => ({ at: x.at, kind: 'event', text: x.text, by: x.by ?? null })),
    ...messages.map((m) => ({ at: m.createdAt, kind: m.direction === 'inbound' ? 'message_in' : 'message_out', text: messagePreview(m.type, (m.content ?? {}) as Record<string, unknown>), by: null })),
    ...calls.map((c) => ({ at: c.callAt, kind: 'call', text: `${c.connected ? `Call, ${Math.max(1, Math.round(c.durationSeconds / 60))} min` : 'Call not answered'}${c.outcome ? ` · ${c.outcome}` : ''}`, by: c.employee?.name ?? null })),
    ...visits.map((a) => ({ at: a.startAt, kind: 'visit', text: `${a.service} (${a.status.replace('_', ' ')})`, by: null })),
    ...followUps.map((f) => ({ at: f.completedAt ?? f._id.getTimestamp(), kind: 'follow_up', text: `Done: ${f.note}`, by: null })),
  ];
  if (!(e.events ?? []).length) timeline.push({ at: e.createdAt, kind: 'event', text: 'Enquiry added', by: null });
  return {
    chatId: chat ? String(chat._id) : null,
    timeline: timeline.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 100),
    files: files.map(toPublicPrivateFile),
    others: others.map((o) => ({ id: String(o._id), name: o.studentName, status: o.status, createdAt: o.createdAt })),
  };
}
