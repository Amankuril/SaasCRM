import { Router, type Request } from 'express';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { needsApproval } from '../fees/approvals.js';
import { FEE_METHODS } from '../fees/fees.model.js';
import { branchLimit, changed, daySchema, has, idSchema, invalid, loadStudent, moneySchema, studentScope, today } from './access.js';
import { Enrolment, Student, type EnrolmentDoc } from './education.model.js';
import { Settlement, type SettlementDoc } from './settlement.model.js';
import { changeAmount, confirmSettlement, figures, openSettlement, paySettlement, settlementFileName, settlementPdf, tellSettlement, toPublicSettlement } from './settlement.service.js';

/** What goes back to a student who leaves midway: /api/workspaces/:workspaceId/education/settlements */
export const settlementRouter = Router({ mergeParams: true });

async function load(req: Request): Promise<SettlementDoc> {
  const s = await Settlement.findOne({ _id: objectId(req.params.settlementId, 'Account'), workspaceId: req.workspace!._id });
  if (!s) throw notFound('Account not found.');
  await loadStudent(req, String(s.studentId));
  return s;
}
async function enrolmentOf(req: Request, id: string): Promise<EnrolmentDoc> {
  const e = await Enrolment.findOne({ _id: id, workspaceId: req.workspace!._id });
  if (!e) throw notFound('Course not found.');
  await loadStudent(req, String(e.studentId));
  if (e.status === 'completed') throw conflict('COURSE_COMPLETED', 'This course was completed, so there is nothing to give back.');
  return e;
}
const reply = (req: Request, s: SettlementDoc) => ({ settlement: toPublicSettlement(s, today(req)) });

settlementRouter.get('/', requirePermission('fees:view'), async (req, res) => {
  const input = parse(z.object({ status: z.enum(['open', 'done', 'all']).default('open'), studentId: idSchema.optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const mine = input.studentId ? { studentId: input.studentId } : Object.keys(branchLimit(req)).length ? { studentId: { $in: await Student.distinct('_id', { ...studentScope(req), workspaceId }) } } : {};
  const OPEN = { status: { $in: ['asked', 'due', 'paying'] } };
  const [rows, open] = await Promise.all([
    Settlement.find({ ...mine, workspaceId, ...(input.status === 'open' ? OPEN : input.status === 'done' ? { status: { $in: ['paid', 'settled', 'cancelled'] } } : {}) }).sort(input.status === 'open' ? { dueBy: 1, _id: 1 } : { _id: -1 }).limit(200),
    Settlement.countDocuments({ ...mine, workspaceId, ...OPEN }),
  ]);
  const ask = await needsApproval(req);
  res.json({ open, mayDecide: has(req, 'fees:manage') && !ask, needsApproval: ask, settlements: rows.map((s) => toPublicSettlement(s, today(req))) });
});

const figureFields = { leftOn: daySchema, endsOn: daySchema.optional(), fee: moneySchema.optional(), keep: moneySchema.optional() };
const notLater = (req: Request, day: string) => {
  if (day > today(req)) throw invalid('leftOn', 'The last day cannot be in the future.');
};
settlementRouter.post('/figures', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(z.object({ enrolmentId: idSchema, ...figureFields }), req.body);
  notLater(req, input.leftOn);
  const e = await enrolmentOf(req, input.enrolmentId);
  const old = await Settlement.findOne({ workspaceId: e.workspaceId, enrolmentId: e._id, live: true });
  res.json({ figures: await figures(req.workspace!, e, input), refundDays: req.workspace!.institute?.admission?.refundDays ?? 10, needsApproval: await needsApproval(req), existing: old ? toPublicSettlement(old, today(req)) : null });
});

settlementRouter.post('/', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(z.object({ enrolmentId: idSchema, ...figureFields, amount: moneySchema.optional(), reason: z.string().trim().min(1, 'Say why the student left.').max(300), note: z.string().trim().max(200).default('') }), req.body);
  notLater(req, input.leftOn);
  await assertFeature(req.workspace!._id, 'fees');
  const e = await enrolmentOf(req, input.enrolmentId);
  const ask = await needsApproval(req);
  let s = await openSettlement(req.workspace!, e, input, req.user!.name);
  await audit(req, { workspaceId: e.workspaceId, action: 'education.refund_worked_out', targetType: 'student', targetId: String(e.studentId), metadata: { refund: s.refund, amount: s.amount, asked: ask } });
  if (!ask) s = await confirmSettlement(req.workspace!, s, req.user!.name);
  changed(req);
  res.status(ask ? 202 : 201).json(reply(req, s));
});

const decides = async (req: Request) => {
  if (await needsApproval(req)) throw forbidden('Only the owner or an admin can decide this.');
};
settlementRouter.post('/:settlementId/decide', requirePermission('fees:manage'), async (req, res) => {
  const { approve, note } = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(200).default('') }), req.body);
  await decides(req);
  let s: SettlementDoc | null = await load(req);
  if (approve) s = await confirmSettlement(req.workspace!, s, req.user!.name);
  else s = await Settlement.findOneAndUpdate({ _id: s._id, workspaceId: s.workspaceId, status: 'asked' }, { $set: { status: 'cancelled', live: false }, $push: { history: { at: new Date(), text: `Turned down${note ? `: ${note}` : ''}`, by: req.user!.name } } }, { new: true });
  if (!s) throw conflict('ALREADY_DECIDED', 'This was already answered.');
  await audit(req, { workspaceId: s.workspaceId, action: approve ? 'education.refund_approved' : 'education.refund_turned_down', targetType: 'student', targetId: String(s.studentId), metadata: { amount: s.amount } });
  changed(req);
  res.json(reply(req, s));
});
settlementRouter.patch('/:settlementId', requirePermission('fees:manage'), async (req, res) => {
  const { amount, note } = parse(z.object({ amount: moneySchema, note: z.string().trim().min(1, 'Say why the amount changes.').max(200) }), req.body);
  await decides(req);
  const s = await changeAmount(req.workspace!, await load(req), amount, note, req.user!.name);
  await audit(req, { workspaceId: s.workspaceId, action: 'education.refund_changed', targetType: 'student', targetId: String(s.studentId), metadata: { amount, note } });
  changed(req);
  res.json(reply(req, s));
});
settlementRouter.post('/:settlementId/pay', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(z.object({ method: z.enum(FEE_METHODS), reference: z.string().trim().max(100).default(''), day: daySchema.optional() }), req.body);
  if (input.day && input.day > today(req)) throw invalid('day', 'The day cannot be in the future.');
  const s = await paySettlement(req.workspace!, await load(req), { method: input.method, reference: input.reference, ...(input.day ? { day: input.day } : {}) }, req.user!.name);
  await audit(req, { workspaceId: s.workspaceId, action: 'education.refund_paid', targetType: 'student', targetId: String(s.studentId), metadata: { amount: s.amount, method: input.method } });
  changed(req);
  res.json(reply(req, s));
});
settlementRouter.post('/:settlementId/tell', requirePermission('fees:manage'), async (req, res) => {
  const s = await load(req);
  if (['asked', 'cancelled'].includes(s.status)) throw conflict('NOT_APPROVED', 'This is not approved yet.');
  const message = await tellSettlement(req.workspace!, s);
  changed(req);
  res.json({ ...reply(req, (await Settlement.findOne({ _id: s._id, workspaceId: s.workspaceId }))!), message });
});
settlementRouter.get('/:settlementId/account.pdf', requirePermission('fees:view'), async (req, res) => {
  const s = await load(req);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${settlementFileName(s)}"`, 'Cache-Control': 'private, no-store' }).send(settlementPdf(req.workspace!, s));
});
