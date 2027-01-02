import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

export const FEE_STATUSES = ['open', 'partial', 'paid', 'cancelled', 'refunded'] as const;
export const FEE_METHODS = ['cash', 'upi', 'card', 'bank', 'online', 'cheque'] as const;
export type FeeMethod = (typeof FEE_METHODS)[number];

/** A student's installment or a patient's bill. Money is in the currency's smallest unit. */
const invoiceSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    subjectType: { type: String, enum: ['student', 'patient'], required: true },
    subjectId: { type: Schema.Types.ObjectId, required: true },
    subjectName: { type: String, required: true },
    /** Who pays and gets the messages (the parent, or the patient). */
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    items: { type: [new Schema({ name: { type: String, required: true }, quantity: { type: Number, required: true, min: 1 }, price: { type: Number, required: true, min: 0 } }, { _id: false })], required: true },
    subtotal: { type: Number, required: true },
    discount: { type: Number, default: 0, min: 0 },
    lateFee: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    /** Sum of payments (without those entered by mistake), and of refunds, recalculated from FeePayment. */
    paid: { type: Number, default: 0 },
    refunded: { type: Number, default: 0 },
    currency: { type: String, required: true },
    status: { type: String, enum: FEE_STATUSES, default: 'open' },
    /** Calendar day in the workspace's timezone, YYYY-MM-DD. */
    dueDate: { type: String, required: true },
    /** What made it: an enrolment, a visit, a package. */
    sourceId: { type: Schema.Types.ObjectId, default: null },
    /** What kind of fee: Tuition, Transport... */
    head: { type: String, default: '', maxlength: 80 },
    /** Bills made for many students at once: the same key bills nobody twice. */
    batchKey: { type: String, default: null },
    /** Every payment link made for it, newest last: a customer may pay an older one. */
    links: { type: [new Schema({ id: { type: String, default: null }, url: { type: String, required: true }, amount: { type: Number, required: true }, at: { type: Date, required: true }, settled: { type: Boolean, default: false } }, { _id: false })], default: [] },
    remindedAt: { type: Date, default: null },
    /** Automatic reminders and AutoPay wait: paused (until a day, or until someone resumes), or until the day they promised to pay. */
    hold: {
      type: new Schema({ paused: { type: Boolean, default: false }, until: { type: String, default: null }, promise: { type: String, default: null }, note: { type: String, trim: true, default: '', maxlength: 300 }, by: { type: String, default: null }, at: { type: Date, default: null } }, { _id: false }),
      default: null,
    },
    history: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
invoiceSchema.plugin(tenantScoped);
invoiceSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
invoiceSchema.index({ workspaceId: 1, status: 1, dueDate: 1 });
invoiceSchema.index({ workspaceId: 1, subjectId: 1, dueDate: 1 });
invoiceSchema.index({ workspaceId: 1, sourceId: 1 });
invoiceSchema.index({ workspaceId: 1, batchKey: 1 }, { unique: true, partialFilterExpression: { batchKey: { $type: 'string' } } });
invoiceSchema.index({ workspaceId: 1, 'links.id': 1 });
invoiceSchema.index({ workspaceId: 1, status: 1, 'hold.promise': 1 });
export type FeeInvoiceDoc = HydratedDocument<InferSchemaType<typeof invoiceSchema>>;
export const FeeInvoice = model('FeeInvoice', invoiceSchema);

/** Money received or given back. Never edited or deleted. */
const paymentSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    invoiceId: { type: Schema.Types.ObjectId, ref: 'FeeInvoice', required: true },
    subjectId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, enum: ['payment', 'refund'], required: true },
    /** A refund that undoes a payment entered by mistake: the amount is due again. */
    mistake: { type: Boolean, default: false },
    amount: { type: Number, required: true, min: 1 },
    method: { type: String, enum: FEE_METHODS, required: true },
    reference: { type: String, default: '', maxlength: 100 },
    note: { type: String, default: '', maxlength: 300 },
    receipt: { type: Number, required: true },
    /** Day the money moved, YYYY-MM-DD in the workspace's timezone. */
    day: { type: String, required: true },
    /** Same key = same payment: a double click or a repeated webhook counts once. */
    key: { type: String, required: true },
    by: { type: String, default: null },
  },
  { timestamps: true },
);
paymentSchema.plugin(tenantScoped);
paymentSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
paymentSchema.index({ workspaceId: 1, invoiceId: 1 });
paymentSchema.index({ workspaceId: 1, day: 1 });
export type FeePaymentDoc = HydratedDocument<InferSchemaType<typeof paymentSchema>>;
export const FeePayment = model('FeePayment', paymentSchema);
