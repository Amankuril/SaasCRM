import { Router, type Request } from 'express';
import { z } from 'zod';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { collectionsRouter } from '../collections/collections.routes.js';
import { Student } from '../education/education.model.js';
import { can } from '../roles.js';
import { FEE_METHODS, FeeInvoice, FeePayment, type FeeInvoiceDoc, type FeePaymentDoc } from './fees.model.js';
import { balanceOf, cancelInvoice, dayIn, editInvoice, paymentLinkFor, recordPayment, recordRefund, remind } from './fees.service.js';

/** Mounted at /api/workspaces/:workspaceId/fees. Bills are created by the Education and Clinic modules. */
export const feesRouter = Router({ mergeParams: true });

// Fees and billing is a Growth feature: what exists stays readable on a smaller plan.
feesRouter.use(async (req, _res, next) => {
  if (req.method !== 'GET') await assertFeature(req.workspace!._id, 'fees');
  next();
});

// Automatic reminders, promises, UPI AutoPay and the recovery view.
feesRouter.use('/collections', collectionsRouter);

const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.').refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'Choose a date.');
const money = z.number().int().max(1_000_000_000_00);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const toPublicInvoice = (i: FeeInvoiceDoc, today: string) => ({
  id: i.id as string,
  number: i.number,
  subjectType: i.subjectType,
  subjectId: String(i.subjectId),
  subjectName: i.subjectName,
  contactId: i.contactId ? String(i.contactId) : null,
  title: i.title,
  items: i.items.map((x) => ({ name: x.name, quantity: x.quantity, price: x.price })),
  subtotal: i.subtotal,
  discount: i.discount,
  lateFee: i.lateFee,
  total: i.total,
  paid: i.paid,
  refunded: i.refunded,
  balance: balanceOf(i),
  currency: i.currency,
  status: i.status,
  overdue: balanceOf(i) > 0 && i.dueDate < today,
  dueDate: i.dueDate,
  sourceId: i.sourceId ? String(i.sourceId) : null,
  linkUrl: i.links.at(-1)?.url ?? null,
  remindedAt: i.remindedAt ?? null,
  hold: i.hold && (i.hold.paused || i.hold.promise) ? { paused: i.hold.paused, until: i.hold.until ?? null, promise: i.hold.promise ?? null, note: i.hold.note, by: i.hold.by ?? null } : null,
  history: i.history.map((h) => ({ at: h.at, text: h.text, by: h.by ?? null })),
  createdAt: i.createdAt,
});
export const toPublicPayment = (p: FeePaymentDoc) => ({ id: p.id as string, invoiceId: String(p.invoiceId), type: p.type, mistake: !!p.mistake, amount: p.amount, method: p.method, reference: p.reference, note: p.note, receipt: p.receipt, day: p.day, by: p.by ?? null, createdAt: p.createdAt });

const today = (req: Request) => dayIn(req.workspace!.timezone);
/** People who belong to certain branches reach only the bills of students there. */
async function ofBranch(req: Request): Promise<Record<string, unknown>> {
  const own = req.membership!.branchIds ?? [];
  if (!own.length) return {};
  return { subjectId: { $in: await Student.distinct('_id', { workspaceId: req.workspace!._id, branchId: { $in: [null, ...own] } }) } };
}
/** In the new layout the totals of the institute are for those who see its finances, not for everybody who sends payment links. */
function totalsOnly(req: Request): void {
  if (req.workspace!.institute?.newUi && !can(req.membership!, 'finance:view')) throw forbidden('You can see single bills, but not the totals of the institute.');
}
async function load(req: Request): Promise<FeeInvoiceDoc> {
  const invoice = await FeeInvoice.findOne({ _id: objectId(req.params.id, 'Bill'), workspaceId: req.workspace!._id, $and: [await ofBranch(req)] });
  if (!invoice) throw notFound('Bill not found.');
  return invoice;
}

const listSchema = z.object({ status: z.enum(['all', 'due', 'overdue', 'paid', 'closed']).default('all'), q: z.string().trim().max(100).default(''), subjectId: z.string().optional(), sourceId: z.string().optional(), page: z.coerce.number().int().min(1).default(1) });
feesRouter.get('/invoices', requirePermission('fees:view'), async (req, res) => {
  const { status, q, subjectId, sourceId, page } = parse(listSchema, req.query);
  const filter: Record<string, unknown> = { workspaceId: req.workspace!._id, $and: [await ofBranch(req)] };
  if (status === 'due' || status === 'overdue') filter.status = { $in: ['open', 'partial'] };
  if (status === 'overdue') filter.dueDate = { $lt: today(req) };
  if (status === 'paid') filter.status = 'paid';
  if (status === 'closed') filter.status = { $in: ['cancelled', 'refunded'] };
  if (subjectId) filter.subjectId = objectId(subjectId, 'Person');
  if (sourceId) filter.sourceId = objectId(sourceId, 'Source');
  if (q) filter.$or = [{ subjectName: { $regex: escapeRe(q), $options: 'i' } }, { title: { $regex: escapeRe(q), $options: 'i' } }, ...(/^\d{1,9}$/.test(q) ? [{ number: Number(q) }] : [])];
  const limit = 50;
  const due = status === 'due' || status === 'overdue' || !!sourceId;
  const [rows, total] = await Promise.all([FeeInvoice.find(filter).sort(due ? { dueDate: 1, _id: 1 } : { createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit), FeeInvoice.countDocuments(filter)]);
  res.json({ invoices: rows.map((i) => toPublicInvoice(i, today(req))), total, pages: Math.max(1, Math.ceil(total / limit)) });
});

/** Dashboard numbers: due, overdue by age, and what came in today and this month. */
feesRouter.get('/summary', requirePermission('fees:view'), async (req, res) => {
  totalsOnly(req);
  const workspaceId = req.workspace!._id;
  const branch = await ofBranch(req);
  const day = today(req);
  const ago = (n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const left = { $subtract: ['$total', '$paid'] };
  const sumIf = (cond: object) => ({ $sum: { $cond: [cond, left, 0] } });
  const [due] = await FeeInvoice.aggregate<Record<string, number>>([
    { $match: { ...branch, workspaceId, status: { $in: ['open', 'partial'] } } },
    { $group: { _id: null, total: { $sum: left }, today: sumIf({ $eq: ['$dueDate', day] }), overdue: sumIf({ $lt: ['$dueDate', day] }), overdueCount: { $sum: { $cond: [{ $lt: ['$dueDate', day] }, 1, 0] } }, d30: sumIf({ $and: [{ $lt: ['$dueDate', day] }, { $gte: ['$dueDate', ago(30)] }] }), d60: sumIf({ $and: [{ $lt: ['$dueDate', ago(30)] }, { $gte: ['$dueDate', ago(60)] }] }), older: sumIf({ $lt: ['$dueDate', ago(60)] }) } },
  ]);
  const signed = { $cond: [{ $eq: ['$type', 'refund'] }, { $multiply: ['$amount', -1] }, '$amount'] };
  const [byMethod, month] = await Promise.all([
    FeePayment.aggregate<{ _id: string; n: number }>([{ $match: { ...branch, workspaceId, day } }, { $group: { _id: '$method', n: { $sum: signed } } }]),
    FeePayment.aggregate<{ n: number }>([{ $match: { ...branch, workspaceId, day: { $gte: `${day.slice(0, 7)}-01`, $lte: `${day.slice(0, 7)}-31` } } }, { $group: { _id: null, n: { $sum: signed } } }]),
  ]);
  res.json({
    currency: req.workspace!.currency,
    due: { total: due?.total ?? 0, today: due?.today ?? 0, overdue: due?.overdue ?? 0, overdueCount: due?.overdueCount ?? 0, ageing: { upTo30: due?.d30 ?? 0, upTo60: due?.d60 ?? 0, older: due?.older ?? 0 } },
    collected: { today: byMethod.reduce((n, m) => n + m.n, 0), month: month[0]?.n ?? 0, byMethod: Object.fromEntries(byMethod.map((m) => [m._id, m.n])) },
  });
});

/** Daily closing: every payment and refund of a day. */
feesRouter.get('/payments', requirePermission('fees:view'), async (req, res) => {
  const { day } = parse(z.object({ day: daySchema.optional() }), req.query);
  totalsOnly(req);
  const workspaceId = req.workspace!._id;
  const rows = await FeePayment.find({ ...(await ofBranch(req)), workspaceId, day: day ?? today(req) }).sort({ createdAt: -1 }).limit(1000);
  const bills = new Map((await FeeInvoice.find({ workspaceId, _id: { $in: rows.map((r) => r.invoiceId) } }).select('subjectName title number').lean()).map((i) => [String(i._id), i]));
  res.json({ day: day ?? today(req), currency: req.workspace!.currency, payments: rows.map((p) => ({ ...toPublicPayment(p), subjectName: bills.get(String(p.invoiceId))?.subjectName ?? '', title: bills.get(String(p.invoiceId))?.title ?? '', number: bills.get(String(p.invoiceId))?.number ?? null })) });
});

async function detail(req: Request, invoice: FeeInvoiceDoc) {
  const payments = await FeePayment.find({ workspaceId: req.workspace!._id, invoiceId: invoice._id }).sort({ createdAt: 1 });
  return { invoice: toPublicInvoice(invoice, today(req)), payments: payments.map(toPublicPayment) };
}
feesRouter.get('/invoices/:id', requirePermission('fees:view'), async (req, res) => {
  res.json(await detail(req, await load(req)));
});

const editSchema = z.object({ discount: money.min(0), lateFee: money.min(0), dueDate: daySchema, title: z.string().trim().min(1).max(200) }).partial();
feesRouter.patch('/invoices/:id', requirePermission('fees:manage'), async (req, res) => {
  const change = parse(editSchema, req.body);
  const next = await editInvoice(req.workspace!._id, await load(req), change, req.user!.name);
  await audit(req, { workspaceId: req.workspace!._id, action: 'fees.invoice_edited', targetType: 'fee_invoice', targetId: next.id as string, metadata: change });
  res.json(await detail(req, next));
});

const moneySchema = z.object({ amount: money.min(1, 'Enter an amount.'), method: z.enum(FEE_METHODS), reference: z.string().trim().max(100).default(''), note: z.string().trim().max(300).default(''), day: daySchema.optional(), /** Made by the screen once per form, so a double click counts once. */ key: z.string().min(8).max(80) });
feesRouter.post('/invoices/:id/payments', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(moneySchema, req.body);
  const r = await recordPayment(req.workspace!, await load(req), { ...input, key: `staff:${input.key}`, by: req.user!.name });
  await audit(req, { workspaceId: req.workspace!._id, action: 'fees.payment_recorded', targetType: 'fee_invoice', targetId: r.invoice.id as string, metadata: { amount: input.amount, method: input.method } });
  res.status(201).json({ ...(await detail(req, r.invoice)), receipt: r.receipt });
});

feesRouter.post('/invoices/:id/refunds', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(moneySchema.extend({ mistake: z.boolean().default(false) }), req.body);
  const invoice = await recordRefund(req.workspace!, await load(req), { ...input, key: `refund:${input.key}`, by: req.user!.name });
  await audit(req, { workspaceId: req.workspace!._id, action: 'fees.refund_recorded', targetType: 'fee_invoice', targetId: invoice.id as string, metadata: { amount: input.amount, method: input.method, note: input.note, mistake: input.mistake } });
  res.status(201).json(await detail(req, invoice));
});

feesRouter.post('/invoices/:id/cancel', requirePermission('fees:manage'), async (req, res) => {
  const invoice = await cancelInvoice(req.workspace!._id, await load(req), req.user!.name);
  await audit(req, { workspaceId: req.workspace!._id, action: 'fees.invoice_cancelled', targetType: 'fee_invoice', targetId: invoice.id as string });
  res.json(await detail(req, invoice));
});

/** The link to copy. */
feesRouter.post('/invoices/:id/link', requirePermission('fees:link'), async (req, res) => {
  res.json({ url: await paymentLinkFor(req.workspace!, await load(req)) });
});

/** Sends the reminder on WhatsApp, with the payment link. */
feesRouter.post('/invoices/:id/remind', requirePermission('fees:link'), async (req, res) => {
  res.json(await remind(req.workspace!, await load(req), req.user!.name));
});
