import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { mayDiscount } from '../fees/approvals.js';
import { toPublicInvoice } from '../fees/fees.routes.js';
import { createInvoice, dayIn } from '../fees/fees.service.js';
import { allowed, careTeam, loadPatient } from './access.js';
import { advanceLead } from './leadStage.js';
import { daySchema } from './patients.routes.js';
import { PackagePlan, Patient, PatientPackage, Visit } from './practice.model.js';
import { billLines, changed, toPublicPackage } from './practice.service.js';

export const billRouter = Router({ mergeParams: true });
const oid = z.string().regex(/^[a-f0-9]{24}$/);
const minor = z.number().int().min(0).max(1_000_000_000_00);

const billSchema = z.object({
  patientId: oid,
  visitId: oid.nullable().default(null),
  title: z.string().trim().max(200).default(''),
  items: z.array(z.object({ serviceId: oid.nullable().optional(), name: z.string().trim().max(120).optional(), quantity: z.number().int().min(1).max(1000).default(1), price: minor.optional() })).min(1, 'Add at least one line.').max(50),
  discount: minor.default(0),
  dueDate: daySchema.optional(),
});

billRouter.post('/bills', requirePermission('patients:view'), requirePermission('fees:link'), async (req, res) => {
  const body = parse(billSchema, req.body);
  const workspace = req.workspace!;
  await assertFeature(workspace._id, 'fees');
  const trusted = allowed(req, 'fees:manage');
  if (body.discount && !(await mayDiscount(req))) throw forbidden(trusted ? 'A discount needs the approval of the owner or an admin. Save the bill without it, then ask for it there.' : 'Only a manager or accountant can give a discount.');
  const patient = await loadPatient(req, body.patientId);
  if (body.visitId && !(await Visit.exists({ _id: body.visitId, workspaceId: workspace._id, patientId: patient._id }))) throw notFound('Visit not found.');
  const items = await billLines(workspace, body.items, trusted);
  const invoice = await createInvoice(workspace, {
    subjectType: 'patient',
    subjectId: patient._id,
    subjectName: patient.name,
    contactId: patient.contactId,
    title: body.title || (items.length === 1 ? items[0]!.name : `${items[0]!.name} and ${items.length - 1} more`),
    items,
    discount: body.discount,
    dueDate: body.dueDate ?? dayIn(workspace.timezone),
    sourceId: body.visitId ? new Types.ObjectId(body.visitId) : null,
    by: req.user!.name,
    userId: req.user!._id,
  });
  res.status(201).json({ invoice: toPublicInvoice(invoice, dayIn(workspace.timezone)) });
});

// ---- Packages ----

const planSchema = z.object({ name: z.string().trim().min(1, 'Name the package.').max(120), sessions: z.number().int().min(1, 'At least one session.').max(200), price: minor.min(1, 'Enter a price.'), active: z.boolean().default(true) });
const toPublicPlan = (p: { _id: unknown; name: string; sessions: number; price: number; active: boolean }) => ({ id: String(p._id), name: p.name, sessions: p.sessions, price: p.price, active: p.active });

billRouter.get('/packages', requirePermission('patients:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { page, open } = parse(z.object({ page: z.coerce.number().int().min(1).default(1), open: z.enum(['true', 'false']).default('true') }), req.query);
  const filter = { workspaceId, ...(open === 'true' ? { status: 'active', $expr: { $lt: ['$used', '$total'] } } : {}) };
  const limit = 50;
  const [plans, sold, total] = await Promise.all([PackagePlan.find({ workspaceId }).sort({ active: -1, name: 1 }).limit(200).lean(), PatientPackage.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), PatientPackage.countDocuments(filter)]);
  const patients = new Map((await Patient.find({ workspaceId, _id: { $in: sold.map((s) => s.patientId) } }).select('name number').lean()).map((p) => [String(p._id), p]));
  res.json({ plans: plans.map(toPublicPlan), sold: sold.map((s) => ({ ...toPublicPackage(s), patient: { id: String(s.patientId), name: patients.get(String(s.patientId))?.name ?? 'Unknown', number: patients.get(String(s.patientId))?.number ?? 0 } })), total, pages: Math.max(1, Math.ceil(total / limit)) });
});

billRouter.post('/packages/plans', requirePermission('batches:manage'), async (req, res) => {
  const plan = await PackagePlan.create({ ...parse(planSchema, req.body), workspaceId: req.workspace!._id });
  changed(req.workspace!._id);
  res.status(201).json({ plan: toPublicPlan(plan) });
});

billRouter.patch('/packages/plans/:id', requirePermission('batches:manage'), async (req, res) => {
  const plan = await PackagePlan.findOneAndUpdate({ _id: objectId(req.params.id, 'Package'), workspaceId: req.workspace!._id }, { $set: parse(planSchema.partial(), req.body) }, { new: true });
  if (!plan) throw notFound('Package not found.');
  changed(req.workspace!._id);
  res.json({ plan: toPublicPlan(plan) });
});

/** Sells a package: the sessions and the bill are made together. */
billRouter.post('/packages/sell', requirePermission('patients:manage'), requirePermission('fees:link'), async (req, res) => {
  const body = parse(z.object({ patientId: oid, planId: oid, discount: minor.default(0), dueDate: daySchema.optional() }), req.body);
  const workspace = req.workspace!;
  const workspaceId = workspace._id;
  await assertFeature(workspaceId, 'fees');
  if (body.discount && !(await mayDiscount(req))) throw forbidden(allowed(req, 'fees:manage') ? 'A discount needs the approval of the owner or an admin. Sell it without one, then ask for it on the bill.' : 'Only a manager or accountant can give a discount.');
  const patient = await loadPatient(req, body.patientId);
  const plan = await PackagePlan.findOne({ _id: body.planId, workspaceId, active: true }).lean();
  if (!plan) throw notFound('Package not found.');
  const sold = await PatientPackage.create({ workspaceId, patientId: patient._id, name: plan.name, total: plan.sessions });
  try {
    const invoice = await createInvoice(workspace, { subjectType: 'patient', subjectId: patient._id, subjectName: patient.name, contactId: patient.contactId, title: `${plan.name} (${plan.sessions} sessions)`, items: [{ name: plan.name, quantity: 1, price: plan.price }], discount: body.discount, dueDate: body.dueDate ?? dayIn(workspace.timezone), sourceId: sold._id, by: req.user!.name, userId: req.user!._id });
    sold.invoiceId = invoice._id;
    await sold.save();
  } catch (err) {
    if (!sold.invoiceId) await PatientPackage.deleteOne({ _id: sold._id, workspaceId });
    throw err;
  }
  await advanceLead(workspaceId, patient.contactId, 'converted');
  changed(workspaceId);
  res.status(201).json({ package: toPublicPackage(sold), invoiceId: String(sold.invoiceId) });
});

billRouter.post('/packages/:id/use', careTeam, async (req, res) => {
  const body = parse(z.object({ key: z.string().min(8).max(80), visitId: oid.nullable().default(null) }), req.body);
  const workspaceId = req.workspace!._id;
  const sold = await PatientPackage.findOne({ _id: objectId(req.params.id, 'Package'), workspaceId });
  if (!sold) throw notFound('Package not found.');
  await loadPatient(req, String(sold.patientId));
  if (body.visitId && !(await Visit.exists({ _id: body.visitId, workspaceId, patientId: sold.patientId }))) throw notFound('Visit not found.');
  const visitId = body.visitId ? new Types.ObjectId(body.visitId) : null;
  // One atomic step: never past the total, never twice for a click or a visit.
  const next = await PatientPackage.findOneAndUpdate(
    { _id: sold._id, workspaceId, status: 'active', $expr: { $lt: ['$used', '$total'] }, 'uses.key': { $ne: body.key }, ...(visitId ? { 'uses.visitId': { $ne: visitId } } : {}) },
    { $inc: { used: 1 }, $push: { uses: { key: body.key, visitId, at: new Date(), by: req.user!.name } } },
    { new: true },
  );
  if (!next) {
    const now = (await PatientPackage.findOne({ _id: sold._id, workspaceId }))!;
    if (now.uses.some((u) => u.key === body.key)) return void res.json({ package: toPublicPackage(now) });
    if (visitId && now.uses.some((u) => u.visitId?.equals(visitId))) throw conflict('ALREADY_USED', 'A session was already used for this visit.');
    throw conflict('NO_SESSIONS_LEFT', now.status === 'cancelled' ? 'This package was cancelled.' : 'All sessions of this package are used.');
  }
  changed(workspaceId);
  res.json({ package: toPublicPackage(next) });
});

/** Takes back a session that was marked by mistake. */
billRouter.post('/packages/:id/undo', requirePermission('patients:manage'), async (req, res) => {
  const { useId } = parse(z.object({ useId: oid }), req.body);
  const workspaceId = req.workspace!._id;
  const next = await PatientPackage.findOneAndUpdate({ _id: objectId(req.params.id, 'Package'), workspaceId, 'uses._id': useId }, { $inc: { used: -1 }, $pull: { uses: { _id: new Types.ObjectId(useId) } } }, { new: true });
  if (!next) throw notFound('Session not found.');
  await audit(req, { workspaceId, action: 'clinic.package_session_undone', targetType: 'patient', targetId: String(next.patientId), metadata: { packageId: next.id as string } });
  changed(workspaceId);
  res.json({ package: toPublicPackage(next) });
});

billRouter.post('/packages/:id/cancel', requirePermission('batches:manage'), async (req, res) => {
  const workspaceId = req.workspace!._id;
  const next = await PatientPackage.findOneAndUpdate({ _id: objectId(req.params.id, 'Package'), workspaceId }, { $set: { status: 'cancelled' } }, { new: true });
  if (!next) throw notFound('Package not found.');
  await audit(req, { workspaceId, action: 'clinic.package_cancelled', targetType: 'patient', targetId: String(next.patientId), metadata: { packageId: next.id as string } });
  changed(workspaceId);
  res.json({ package: toPublicPackage(next) });
});
