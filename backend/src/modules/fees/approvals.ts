import type { Request } from 'express';
import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { badRequest, conflict } from '../../lib/errors.js';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { CollectionSettings } from '../collections/collections.model.js';
import { formatMoney } from '../commerce/money.js';
import { can } from '../roles.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { FEE_METHODS, FeeInvoice, type FeeInvoiceDoc } from './fees.model.js';
import { cancelInvoice, editInvoice, recordRefund } from './fees.service.js';

/** discount: also a scholarship or waiver; refund: money given back or a payment undone; cancel: the bill is dropped. */
export const APPROVAL_KINDS = ['discount', 'refund', 'cancel'] as const;
const schema = new Schema(
  {
    workspaceId: workspaceIdField,
    kind: { type: String, enum: APPROVAL_KINDS, required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'FeeInvoice', required: true },
    /** discount: the new discount of the bill; refund: the amount to give back. */
    amount: { type: Number, default: 0, min: 0 },
    /** discount: what it was when this was asked for. Changed since then = ask again. */
    was: { type: Number, default: 0 },
    method: { type: String, enum: [...FEE_METHODS, null], default: null },
    reference: { type: String, default: '', maxlength: 100 },
    day: { type: String, default: null },
    mistake: { type: Boolean, default: false },
    reason: { type: String, default: '', maxlength: 300 },
    status: { type: String, enum: ['pending', 'deciding', 'approved', 'rejected'], default: 'pending' },
    by: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    note: { type: String, default: '', maxlength: 300 },
  },
  { timestamps: true },
);
schema.plugin(tenantScoped);
schema.index({ workspaceId: 1, status: 1, createdAt: -1 });
// One open request of a kind for a bill.
schema.index({ workspaceId: 1, invoiceId: 1, kind: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });
export type FeeApprovalDoc = HydratedDocument<InferSchemaType<typeof schema>>;
export const FeeApproval = model('FeeApproval', schema);

/** This person has to ask before they give a discount, refund or cancel. Off until the owner switches it on. */
export async function needsApproval(req: Request): Promise<boolean> {
  if (can(req.membership!, 'fees:approve')) return false;
  return !!(await CollectionSettings.exists({ workspaceId: req.workspace!._id, 'approvals.enabled': true }));
}
/** May give a discount while making a bill. */
export const mayDiscount = async (req: Request) => can(req.membership!, 'fees:manage') && !(await needsApproval(req));

export async function ask(req: Request, invoice: FeeInvoiceDoc, input: Partial<Pick<FeeApprovalDoc, 'amount' | 'method' | 'reference' | 'day' | 'mistake' | 'reason'>> & { kind: (typeof APPROVAL_KINDS)[number] }): Promise<FeeApprovalDoc> {
  if (!input.reason?.trim()) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { reason: ['Write the reason: this needs the approval of the owner or an admin.'] });
  if (input.kind === 'refund' && input.amount! > invoice.paid - invoice.refunded) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { amount: ['You can give back at most what was paid.'] });
  if (input.kind === 'discount' && input.amount! > invoice.subtotal) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { discount: ['The discount is more than the bill.'] });
  try {
    return await FeeApproval.create({ ...input, workspaceId: invoice.workspaceId, invoiceId: invoice._id, was: invoice.discount, by: req.user!.name, userId: req.user!._id });
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    throw conflict('ALREADY_ASKED', 'This is already waiting for approval.');
  }
}

/** Carries out what was asked for, or turns it down. Only one of two people deciding at once does it. */
export async function decide(ws: WorkspaceDoc, id: Types.ObjectId, approve: boolean, note: string, by: string): Promise<FeeApprovalDoc> {
  const workspaceId = ws._id;
  const a = await FeeApproval.findOneAndUpdate({ _id: id, workspaceId, $or: [{ status: 'pending' }, { status: 'deciding', decidedAt: { $lt: new Date(Date.now() - 5 * 60_000) } }] }, { $set: { status: approve ? 'deciding' : 'rejected', note, decidedBy: by, decidedAt: new Date() } }, { new: true });
  if (!a) throw conflict('ALREADY_DECIDED', 'This request was already answered.');
  if (!approve) return a;
  try {
    const invoice = await FeeInvoice.findOne({ _id: a.invoiceId, workspaceId });
    if (!invoice) throw conflict('BILL_GONE', 'The bill no longer exists.');
    const who = `${a.by}, approved by ${by}`;
    if (a.kind === 'discount') {
      if (invoice.discount !== a.was) throw conflict('INVOICE_CHANGED', 'The discount of this bill was changed since this was asked for. Reject it and ask again.');
      await editInvoice(workspaceId, invoice, { discount: a.amount, reason: a.reason }, who);
    } else if (a.kind === 'refund') await recordRefund(ws, invoice, { amount: a.amount, method: a.method ?? 'cash', reference: a.reference, note: a.reason, ...(a.day ? { day: a.day } : {}), mistake: a.mistake, key: `approval:${a.id as string}`, by: who });
    else await cancelInvoice(workspaceId, invoice, who);
  } catch (err) {
    // Not carried out: it waits again, with the reason on the screen.
    await FeeApproval.updateOne({ _id: a._id, workspaceId }, { $set: { status: 'pending', decidedBy: null, decidedAt: null } });
    throw err;
  }
  return (await FeeApproval.findOneAndUpdate({ _id: a._id, workspaceId }, { $set: { status: 'approved' } }, { new: true }))!;
}

export const toPublicApproval = (a: FeeApprovalDoc, bill?: { subjectName: string; title: string; number: number; currency: string } | null) => ({
  id: a.id as string,
  kind: a.kind,
  invoiceId: String(a.invoiceId),
  subjectName: bill?.subjectName ?? '',
  title: bill?.title ?? '',
  number: bill?.number ?? null,
  amount: a.amount,
  was: a.was,
  text: bill ? formatMoney(a.amount, bill.currency) : '',
  method: a.method ?? null,
  mistake: a.mistake,
  reason: a.reason,
  status: a.status === 'deciding' ? 'pending' : a.status,
  by: a.by,
  at: a.createdAt,
  decidedBy: a.decidedBy ?? null,
  decidedAt: a.decidedAt ?? null,
  note: a.note,
});
