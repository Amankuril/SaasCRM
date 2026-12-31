import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { assertStage, stageKeySchema } from '../audience/stage.service.js';
import { User } from '../auth/user.model.js';
import { ContactEvent } from '../contacts/contactEvent.model.js';
import { Contact, IN_AUDIENCE } from '../contacts/contact.model.js';
import { seesOwnOnly } from '../roles.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { roleOf } from './access.js';
import { ClinicLead, Patient } from './practice.model.js';
import { changed, invalid } from './practice.service.js';

export const leadRouter = Router({ mergeParams: true });
leadRouter.use(requirePermission('patients:manage'));
const oid = z.string().regex(/^[a-f0-9]{24}$/);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SOURCES: Record<string, string> = { fb_lead: 'Facebook lead form', google_lead: 'Google Ads', whatsapp_inbound: 'WhatsApp', booking_page: 'Booking page', google_sheets: 'Google Sheet', appointment: 'Appointment', clinic: 'Front desk', manual: 'Added by the team', import: 'Import', csv_import: 'Import', rmdialer: 'Calling', calling: 'Calling' };
/** Where someone came from, in words. */
export function sourceLabel(c: { source?: string | null; attribution?: { source?: string | null } | null }): string {
  if (c.source && ['fb_lead', 'google_lead'].includes(c.source)) return SOURCES[c.source]!;
  if (c.attribution?.source === 'ad') return 'Ad';
  if (c.attribution?.source === 'broadcast') return 'Broadcast';
  return SOURCES[c.source ?? ''] ?? (c.source ? c.source.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase()) : 'Other');
}

leadRouter.get('/', async (req, res) => {
  const { stage, ads, owner, q, page } = parse(z.object({ stage: stageKeySchema.optional(), ads: z.enum(['true', 'false']).default('false'), owner: z.union([oid, z.enum(['me', 'none'])]).optional(), q: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const digits = q.replace(/\D/g, '');
  const and: Record<string, unknown>[] = [];
  if (seesOwnOnly(roleOf(req))) and.push({ ownerId: { $in: [req.user!._id, null] } });
  if (owner) and.push({ ownerId: owner === 'none' ? null : owner === 'me' ? req.user!._id : new Types.ObjectId(owner) });
  if (ads === 'true') and.push({ $or: [{ 'attribution.source': 'ad' }, { source: { $in: ['fb_lead', 'google_lead'] } }] });
  if (q) and.push({ $or: [{ name: { $regex: escapeRe(q), $options: 'i' } }, { profileName: { $regex: escapeRe(q), $options: 'i' } }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] });
  const filter = { workspaceId, ...IN_AUDIENCE, ...(stage ? { lifecycleStage: stage } : {}), ...(and.length ? { $and: and } : {}) };
  const limit = 30;
  const [rows, total] = await Promise.all([Contact.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(), Contact.countDocuments(filter)]);
  const contactId = { $in: rows.map((c) => c._id) };
  const [owners, followUps, lost, patients, appointments] = await Promise.all([
    User.find({ _id: { $in: rows.map((c) => c.ownerId).filter(Boolean) } }).select('name').lean(),
    FollowUp.find({ workspaceId, contactId, status: 'open' }).sort({ dueAt: 1 }).lean(),
    ClinicLead.find({ workspaceId, contactId }).lean(),
    Patient.find({ workspaceId, contactId, archived: false }).select('name number contactId').lean(),
    Appointment.find({ workspaceId, contactId, startAt: { $gt: new Date() }, status: { $in: ['requested', 'scheduled', 'confirmed'] } }).sort({ startAt: 1 }).select('contactId startAt').lean(),
  ]);
  const referrers = await Patient.find({ workspaceId, _id: { $in: lost.map((l) => l.referredBy).filter(Boolean) } }).select('name number').lean();
  res.json({
    leads: rows.map((c) => {
      const next = followUps.find((f) => f.contactId.equals(c._id));
      return {
        id: String(c._id),
        name: c.name || c.profileName || c.phoneE164,
        phone: c.phoneE164,
        stage: c.lifecycleStage,
        source: sourceLabel(c),
        campaign: c.attribution?.campaignName || c.attribution?.adTitle || null,
        owner: c.ownerId ? { id: String(c.ownerId), name: owners.find((u) => u._id.equals(c.ownerId!))?.name ?? 'Former member' } : null,
        next: next ? { id: String(next._id), dueAt: next.dueAt, note: next.note } : null,
        lostReason: c.lifecycleStage === 'lost' ? (lost.find((l) => l.contactId.equals(c._id))?.lostReason ?? '') : '',
        referredBy: (() => {
          const by = lost.find((l) => l.contactId.equals(c._id))?.referredBy;
          const p = by && referrers.find((r) => r._id.equals(by));
          return p ? { id: String(p._id), name: p.name, number: p.number } : null;
        })(),
        patients: patients.filter((p) => p.contactId.equals(c._id)).map((p) => ({ id: String(p._id), name: p.name, number: p.number })),
        appointmentAt: appointments.find((a) => a.contactId.equals(c._id))?.startAt ?? null,
        createdAt: c.createdAt,
      };
    }),
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
  });
});

leadRouter.patch('/:contactId', async (req, res) => {
  const body = parse(z.object({ stage: stageKeySchema.optional(), lostReason: z.string().trim().max(200).optional(), ownerId: oid.nullable().optional() }), req.body);
  const workspaceId = req.workspace!._id;
  const contact = await Contact.findOne({ _id: objectId(req.params.contactId, 'Lead'), workspaceId });
  const own = seesOwnOnly(roleOf(req));
  if (!contact || (own && contact.ownerId && !contact.ownerId.equals(req.user!._id))) throw notFound('Lead not found.');
  if (body.stage) await assertStage(workspaceId, body.stage, 'stage');
  if (body.stage === 'lost' && !body.lostReason) throw invalid('lostReason', 'Say why the lead was lost.');
  if (body.ownerId !== undefined) {
    if (own && body.ownerId && body.ownerId !== String(req.user!._id)) throw forbidden('Only a manager can give a lead to someone else.');
    if (body.ownerId && !(await WorkspaceMember.exists({ workspaceId, userId: body.ownerId }))) throw invalid('ownerId', 'Choose a teammate.');
    contact.ownerId = body.ownerId ? new Types.ObjectId(body.ownerId) : null;
  }
  const from = contact.lifecycleStage;
  if (body.stage) contact.lifecycleStage = body.stage;
  await contact.save();
  if (body.stage && body.stage !== from) await ContactEvent.create({ workspaceId, contactId: contact._id, type: 'stage_changed', from, to: body.stage, byUserId: req.user!._id });
  if (body.lostReason !== undefined) await ClinicLead.updateOne({ workspaceId, contactId: contact._id }, { $set: { lostReason: body.lostReason } }, { upsert: true });
  publish(String(workspaceId), { type: 'contacts.changed' });
  changed(workspaceId);
  res.json({ ok: true });
});
