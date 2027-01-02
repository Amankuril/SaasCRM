import { Router, type Request, type RequestHandler } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { has, loadStudent } from '../education/access.js';
import { Student } from '../education/education.model.js';
import { env } from '../../config/env.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { loadPatient } from '../practice/access.js';
import { Patient } from '../practice/practice.model.js';
import type { Permission } from '../roles.js';
import { consentGaps, isMinor } from './consent.service.js';
import { erase, planErase } from './erase.service.js';
import { Exporter, toHtml } from './export.service.js';
import { CONSENT_METHODS, ParentConsent, PrivacyRequest, PrivacySettings, SUBJECT_KINDS, type PrivacyRequestDoc, type SubjectKind } from './privacy.model.js';

/** Parental consent, one person's data as a file, delete requests and how long things are kept: /api/workspaces/:workspaceId/privacy */
export const privacyRouter = Router({ mergeParams: true });

/** Platform support looks at a workspace to help; it does not take out or delete people's data. */
const notSupport: RequestHandler = (req, _res, next) => {
  if (req.supportAccess) throw forbidden('Only the business can do this.');
  next();
};
const kindSchema = z.enum(SUBJECT_KINDS);
const MANAGES: Record<SubjectKind, Permission> = { contact: 'contacts:manage', student: 'students:manage', patient: 'patients:manage' };
/** A finished run frees the request; one that died can be started again after this long. */
const STUCK_MS = 10 * 60_000;

// ---- Settings

const settingsOf = async (workspaceId: Types.ObjectId) => {
  const s = await PrivacySettings.findOne({ workspaceId }).lean();
  return { recordingDays: s?.recordingDays ?? null, medicalYears: s?.medicalYears ?? 3 };
};
privacyRouter.get('/settings', requirePermission('contacts:export'), async (req, res) => {
  res.json({ settings: await settingsOf(req.workspace!._id) });
});
privacyRouter.put('/settings', requirePermission('workspace:update'), async (req, res) => {
  const input = parse(z.object({ recordingDays: z.union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).nullable(), medicalYears: z.number().int().min(0).max(20) }).partial(), req.body);
  const workspaceId = req.workspace!._id;
  await PrivacySettings.updateOne({ workspaceId }, { $set: input }, { upsert: true });
  await audit(req, { workspaceId, action: 'privacy.settings_changed', metadata: input });
  res.json({ settings: await settingsOf(workspaceId) });
});

// ---- A parent's consent for students under 18

privacyRouter.get('/consents', requirePermission('students:manage'), async (req, res) => {
  res.json(await consentGaps(req.workspace!._id, req.workspace!.timezone));
});
privacyRouter.get('/students/:studentId/consent', requirePermission('students:manage'), async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const rows = await ParentConsent.find({ workspaceId: s.workspaceId, studentId: s._id }).sort({ _id: -1 }).lean();
  res.json({
    minor: isMinor(s.birthDate, req.workspace!.timezone),
    birthDateKnown: !!s.birthDate,
    consents: rows.map((c) => ({ id: String(c._id), given: c.given, at: c.at, guardianName: c.guardianName, relation: c.relation, method: c.method, note: c.note, by: c.byName })),
  });
});
privacyRouter.post('/students/:studentId/consent', requirePermission('students:manage'), async (req, res) => {
  const s = await loadStudent(req, req.params.studentId);
  const input = parse(
    z.object({
      given: z.boolean(),
      guardianName: z.string().trim().min(1, "Enter the parent's name.").max(120),
      relation: z.string().trim().max(40).default(''),
      method: z.enum(CONSENT_METHODS).refine((m) => m !== 'portal', 'Only the parent can answer in the portal.'),
      at: z.coerce.date().refine((d) => d.getTime() <= Date.now() + 60_000, 'The day cannot be in the future.').optional(),
      note: z.string().trim().max(300).default(''),
    }),
    req.body,
  );
  const c = await ParentConsent.create({ workspaceId: s.workspaceId, studentId: s._id, ...input, at: input.at ?? new Date(), byUserId: req.user!._id, byName: req.user!.name });
  await audit(req, { workspaceId: s.workspaceId, action: 'privacy.parent_consent', targetType: 'student', targetId: s.id as string, metadata: { given: input.given, method: input.method } });
  res.status(201).json({ id: c.id });
});

/** Asks the parents of these students on WhatsApp to answer in the portal. Once a day for a student. */
privacyRouter.post('/consents/ask', requirePermission('students:manage'), notSupport, async (req, res) => {
  const { studentIds } = parse(z.object({ studentIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1, 'Choose at least one student.').max(200) }), req.body);
  const ws = req.workspace!;
  if (ws.panel !== 'education' || !instituteOf(ws).portal) throw conflict('PORTAL_CLOSED', 'Open the parent portal first (Settings, Institute): the parent answers there.');
  const { missing } = await consentGaps(ws._id, ws.timezone);
  const open = new Set(missing.map((m) => m.id));
  const day = new Date().toISOString().slice(0, 10);
  let sent = 0;
  const failed: { name: string; reason: string }[] = [];
  for (const id of new Set(studentIds)) {
    if (!open.has(id)) continue;
    const s = await loadStudent(req, id);
    const contact = await Contact.findOne({ _id: s.contactId, workspaceId: ws._id });
    const r = await sendPanelMessage(ws, contact, 'consent_ask', { student: s.name, link: `${env.APP_URL}/portal/${ws.id as string}?child=${id}`, business: ws.name }, `consent-ask:${id}:${day}`);
    if (r.sent) sent++;
    else failed.push({ name: s.name, reason: r.reason });
  }
  await audit(req, { workspaceId: ws._id, action: 'privacy.consent_asked', metadata: { sent, failed: failed.length } });
  res.json({ sent, failed });
});

// ---- One person's data as a file

privacyRouter.get('/export/:kind/:id', requirePermission('contacts:export'), notSupport, async (req, res) => {
  const kind = parse(kindSchema, req.params.kind);
  const { format } = parse(z.object({ format: z.enum(['html', 'json']).default('html') }), req.query);
  const workspaceId = req.workspace!._id;
  const exporter = new Exporter(req.workspace!, has(req, 'clinical:view'));
  let data;
  let name;
  if (kind === 'student') {
    const s = await loadStudent(req, req.params.id);
    [data, name] = [await exporter.student(s), `student-${s.number}`];
  } else if (kind === 'patient') {
    const p = await loadPatient(req, req.params.id);
    [data, name] = [await exporter.patient(p), `patient-${p.number}`];
  } else {
    const c = await Contact.findOne({ workspaceId, _id: objectId(req.params.id, 'Contact') });
    if (!c) throw notFound('Contact not found.');
    [data, name] = [await exporter.contact(c), `contact-${c.phoneE164.replace(/\D/g, '')}`];
  }
  await audit(req, { workspaceId, action: 'privacy.exported', targetType: kind, targetId: String(req.params.id), metadata: { format } });
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename="${name}.${format}"` });
  if (format === 'json') res.json(data);
  else res.type('html').send(toHtml(data));
});

// ---- Delete requests

const isDecider = requirePermission('contacts:delete');
const mayApprove = (req: Request, r: PrivacyRequestDoc) => has(req, 'contacts:delete') && (req.membership!.role === 'owner' || !r.requestedBy.equals(req.user!._id));
const toPublic = (req: Request, r: PrivacyRequestDoc) => ({
  id: r.id as string,
  kind: r.kind,
  subjectId: String(r.subjectId),
  label: r.label,
  reason: r.reason,
  status: r.status,
  requestedBy: r.requestedByName,
  mine: r.requestedBy.equals(req.user!._id),
  mayApprove: mayApprove(req, r),
  createdAt: r.createdAt,
  decidedBy: r.decidedBy,
  decidedAt: r.decidedAt,
  decisionNote: r.decisionNote,
  deleted: r.deleted,
  kept: r.kept,
});

/** The person's label now, and once deleted. */
async function labels(req: Request, kind: SubjectKind, id: unknown): Promise<{ subjectId: Types.ObjectId; now: string }> {
  if (kind === 'student') {
    const s = await loadStudent(req, id);
    return { subjectId: s._id, now: s.name };
  }
  if (kind === 'patient') {
    const p = await loadPatient(req, id);
    return { subjectId: p._id, now: p.name };
  }
  const c = await Contact.findOne({ workspaceId: req.workspace!._id, _id: objectId(id, 'Contact') }).select('name profileName phoneE164').lean();
  if (!c) throw notFound('Contact not found.');
  return { subjectId: c._id, now: c.name || c.profileName || c.phoneE164 };
}
async function labelAfter(workspaceId: Types.ObjectId, kind: SubjectKind, _id: Types.ObjectId): Promise<string> {
  if (kind === 'student') return `Student #${(await Student.findOne({ workspaceId, _id }).select('number').lean())?.number ?? ''}`;
  if (kind === 'patient') return `Patient #${(await Patient.findOne({ workspaceId, _id }).select('number').lean())?.number ?? ''}`;
  return 'Contact';
}
async function loadRequest(req: Request): Promise<PrivacyRequestDoc> {
  const r = await PrivacyRequest.findOne({ workspaceId: req.workspace!._id, _id: objectId(req.params.requestId, 'Request') });
  if (!r) throw notFound('Request not found.');
  return r;
}
const changed = () => conflict('REQUEST_CHANGED', 'This request was already decided. Reload the page.');

/** Deciders see every request; others the ones they made. */
privacyRouter.get('/requests', requirePermission('contacts:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const rows = await PrivacyRequest.find({ workspaceId, ...(has(req, 'contacts:delete') ? {} : { requestedBy: req.user!._id }) }).sort({ createdAt: -1 }).limit(200);
  res.json({ requests: rows.map((r) => toPublic(req, r)) });
});
privacyRouter.post('/requests', requirePermission('contacts:manage'), notSupport, async (req, res) => {
  const input = parse(z.object({ kind: kindSchema, subjectId: z.string(), reason: z.string().trim().max(300).default('') }), req.body);
  if (!has(req, MANAGES[input.kind])) throw forbidden();
  const workspaceId = req.workspace!._id;
  const { subjectId, now } = await labels(req, input.kind, input.subjectId);
  const openKey = `${input.kind}:${String(subjectId)}`;
  if (await PrivacyRequest.exists({ workspaceId, openKey })) throw conflict('ALREADY_REQUESTED', 'There is already a request to delete this person.');
  const r = await PrivacyRequest.create({ workspaceId, kind: input.kind, subjectId, label: now, reason: input.reason, openKey, requestedBy: req.user!._id, requestedByName: req.user!.name }).catch((err: { code?: number }) => {
    throw err.code === 11000 ? conflict('ALREADY_REQUESTED', 'There is already a request to delete this person.') : err;
  });
  await audit(req, { workspaceId, action: 'privacy.delete_requested', targetType: input.kind, targetId: String(subjectId) });
  res.status(201).json({ request: toPublic(req, r) });
});
privacyRouter.get('/requests/:requestId/preview', isDecider, async (req, res) => {
  const r = await loadRequest(req);
  if (r.status !== 'pending' && r.status !== 'running') throw changed();
  res.json(await planErase(req.workspace!, r.kind, r.subjectId));
});
privacyRouter.post('/requests/:requestId/approve', isDecider, notSupport, async (req, res) => {
  const r = await loadRequest(req);
  if (!mayApprove(req, r)) throw forbidden('Someone else must approve your own request.');
  const workspaceId = req.workspace!._id;
  const mine = await PrivacyRequest.findOneAndUpdate({ _id: r._id, workspaceId, $or: [{ status: 'pending' }, { status: 'running', startedAt: { $lt: new Date(Date.now() - STUCK_MS) } }] }, { $set: { status: 'running', startedAt: new Date() } }, { new: true });
  if (!mine) throw changed();
  try {
    const label = await labelAfter(workspaceId, mine.kind, mine.subjectId);
    const plan = await erase(req.workspace!, mine.kind, mine.subjectId);
    mine.set({ status: 'done', openKey: null, label, reason: '', deleted: plan.deletes, kept: plan.keeps, decidedBy: req.user!.name, decidedAt: new Date() });
    await mine.save();
  } catch (err) {
    await PrivacyRequest.updateOne({ _id: r._id, workspaceId, status: 'running' }, { $set: { status: 'pending', startedAt: null } });
    throw err;
  }
  await audit(req, { workspaceId, action: 'privacy.deleted', targetType: mine.kind, targetId: String(mine.subjectId), metadata: { requestId: mine.id as string } });
  res.json({ request: toPublic(req, mine) });
});
async function close(req: Request, r: PrivacyRequestDoc, status: 'rejected' | 'cancelled', decisionNote: string) {
  const workspaceId = req.workspace!._id;
  const saved = await PrivacyRequest.findOneAndUpdate({ _id: r._id, workspaceId, status: 'pending' }, { $set: { status, decisionNote, openKey: null, decidedBy: req.user!.name, decidedAt: new Date() } }, { new: true });
  if (!saved) throw changed();
  await audit(req, { workspaceId, action: `privacy.delete_${status}`, targetType: saved.kind, targetId: String(saved.subjectId) });
  return toPublic(req, saved);
}
privacyRouter.post('/requests/:requestId/reject', isDecider, async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(1, 'Say why.').max(300) }), req.body);
  res.json({ request: await close(req, await loadRequest(req), 'rejected', reason) });
});
privacyRouter.post('/requests/:requestId/cancel', requirePermission('contacts:manage'), async (req, res) => {
  const r = await loadRequest(req);
  if (!r.requestedBy.equals(req.user!._id) && !has(req, 'contacts:delete')) throw notFound('Request not found.');
  res.json({ request: await close(req, r, 'cancelled', '') });
});
