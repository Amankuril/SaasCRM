import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** message: WhatsApp with a payment link; task: a call for the team; alert: email to the owners. */
export const STEP_KINDS = ['message', 'task', 'alert'] as const;
export type StepKind = (typeof STEP_KINDS)[number];
/** The steps are fixed; the business chooses which are on and on which day. Minus = before the due date. */
export const DEFAULT_STEPS = [
  { key: 'before', kind: 'message', days: -3 },
  { key: 'due', kind: 'message', days: 0 },
  { key: 'after', kind: 'message', days: 3 },
  { key: 'call', kind: 'task', days: 7 },
  { key: 'owner', kind: 'alert', days: 15 },
] as const satisfies readonly { key: string; kind: StepKind; days: number }[];
export type StepKey = (typeof DEFAULT_STEPS)[number]['key'];
/** Two more messages a business can switch on: a week before, and a week after. Off at first. */
export const EXTRA_STEPS = [
  { key: 'early', kind: 'message', days: -7 },
  { key: 'late', kind: 'message', days: 7 },
] as const satisfies readonly { key: string; kind: StepKind; days: number }[];
export const ALL_STEPS = [...DEFAULT_STEPS, ...EXTRA_STEPS];

const stepSchema = new Schema(
  {
    key: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    days: { type: Number, required: true, min: -30, max: 90 },
    /** Day the step was last switched on or moved (YYYY-MM-DD). Bills whose turn was earlier are left alone. */
    since: { type: String, default: null },
  },
  { _id: false },
);

const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    reminders: {
      enabled: { type: Boolean, default: false },
      steps: { type: [stepSchema], default: () => DEFAULT_STEPS.map((s) => ({ key: s.key, days: s.days })) },
    },
    /** Nothing automatic goes out between these times, in the workspace's timezone. The same time twice = no quiet hours. */
    quiet: { start: { type: String, default: '20:00' }, end: { type: String, default: '09:00' } },
    autopay: { enabled: { type: Boolean, default: false } },
    /** Discounts, refunds and cancelled bills wait for the owner or an admin. */
    approvals: { enabled: { type: Boolean, default: false } },
    /** The receipt also goes out as a PDF, when WhatsApp allows a file. */
    receiptFile: { enabled: { type: Boolean, default: false } },
  },
  { timestamps: true },
);
settingsSchema.plugin(tenantScoped);
settingsSchema.index({ 'reminders.enabled': 1 });
export type CollectionSettingsDoc = HydratedDocument<InferSchemaType<typeof settingsSchema>>;
export const CollectionSettings = model('CollectionSettings', settingsSchema);

/** One step for one bill and due date. Written before anything is sent, so a step never happens twice. */
const runSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    invoiceId: { type: id, ref: 'FeeInvoice', required: true },
    /** The due date, or the day they promised to pay. */
    anchor: { type: String, required: true },
    step: { type: String, required: true },
    kind: { type: String, enum: STEP_KINDS, required: true },
    status: { type: String, enum: ['running', 'retry', 'done', 'skipped', 'failed'], default: 'running' },
    reason: { type: String, default: '', maxlength: 300 },
    attempts: { type: Number, default: 1 },
    nextTryAt: { type: Date, default: null },
    startedAt: { type: Date, default: () => new Date() },
    /** The call task, closed by itself when the bill is paid. */
    followUpId: { type: id, default: null },
    taskOpen: { type: Boolean, default: false },
    subjectName: { type: String, default: '' },
    title: { type: String, default: '' },
  },
  { timestamps: true },
);
runSchema.plugin(tenantScoped);
runSchema.index({ workspaceId: 1, invoiceId: 1, anchor: 1, step: 1 }, { unique: true });
runSchema.index({ workspaceId: 1, createdAt: -1 });
runSchema.index({ status: 1, nextTryAt: 1 });
runSchema.index({ taskOpen: 1 }, { partialFilterExpression: { taskOpen: true } });
export type ReminderRunDoc = HydratedDocument<InferSchemaType<typeof runSchema>>;
export const ReminderRun = model('FeeReminderRun', runSchema);

export const MANDATE_STATUSES = ['creating', 'link_sent', 'pending', 'approved', 'paused', 'cancelling', 'cancelled', 'expired', 'failed'] as const;

/** A payer's permission to collect the bills of one student or patient by UPI AutoPay, in the business's own Razorpay account. */
const mandateSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    subjectId: { type: id, required: true },
    subjectName: { type: String, required: true },
    contactId: { type: id, ref: 'Contact', required: true },
    /** The bill it was set up from: collected even if it was already late. */
    firstInvoiceId: { type: id, required: true },
    /** Bills due from this day on are collected; older ones are not. */
    coversFrom: { type: String, required: true },
    phone: { type: String, required: true },
    /** Razorpay asks for one with every debit. */
    email: { type: String, required: true },
    /** The most one debit may be, in paise. */
    maxAmount: { type: Number, required: true, min: 100 },
    expireAt: { type: Date, required: true },
    status: { type: String, enum: MANDATE_STATUSES, default: 'creating' },
    /** The subject while the mandate is not over: one at a time for each student or patient. */
    liveKey: { type: String, default: null },
    linkId: { type: String, default: null },
    linkUrl: { type: String, default: null },
    linkExpireAt: { type: Date, default: null },
    customerId: { type: String, default: null },
    tokenId: { type: String, default: null },
    /** The payment made to approve. */
    approvalPaymentId: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    error: { type: String, default: null },
    checkedAt: { type: Date, default: null },
    createdBy: { type: String, default: null },
    history: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
mandateSchema.plugin(tenantScoped);
mandateSchema.index({ workspaceId: 1, liveKey: 1 }, { unique: true, partialFilterExpression: { liveKey: { $type: 'string' } } });
mandateSchema.index({ workspaceId: 1, subjectId: 1, createdAt: -1 });
mandateSchema.index({ workspaceId: 1, tokenId: 1 });
mandateSchema.index({ workspaceId: 1, linkId: 1 });
mandateSchema.index({ status: 1, checkedAt: 1 });
export type MandateDoc = HydratedDocument<InferSchemaType<typeof mandateSchema>>;
export const Mandate = model('FeeMandate', mandateSchema);

/** planned: notice not yet given; notified: Razorpay tells the payer; debiting: asked for the money, result not known. */
export const CHARGE_STATUSES = ['planned', 'notified', 'debiting', 'paid', 'failed', 'cancelled'] as const;

/** One try to collect one bill. */
const chargeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    mandateId: { type: id, ref: 'FeeMandate', required: true },
    invoiceId: { type: id, ref: 'FeeInvoice', required: true },
    anchor: { type: String, required: true },
    attempt: { type: Number, required: true },
    amount: { type: Number, required: true, min: 100 },
    currency: { type: String, required: true },
    status: { type: String, enum: CHARGE_STATUSES, default: 'planned' },
    /** The mandate while this charge is under way: Razorpay wants the result of one debit before the next starts. */
    activeKey: { type: String, default: null },
    orderId: { type: String, default: null },
    paymentId: { type: String, default: null },
    /** Not before this moment: the payer must have had the notice for 24 hours. */
    debitAfter: { type: Date, default: null },
    debitAt: { type: Date, default: null },
    lockUntil: { type: Date, default: null },
    tries: { type: Number, default: 0 },
    reason: { type: String, default: '', maxlength: 300 },
    /** Cancelled only because the bill changed: a new notice may be given. */
    replan: { type: Boolean, default: false },
    /** After a failed debit the payer gets a payment link instead. */
    fallback: { type: String, enum: ['none', 'due', 'running', 'sent', 'not_sent'], default: 'none' },
    fallbackReason: { type: String, default: '', maxlength: 300 },
    fallbackTries: { type: Number, default: 0 },
  },
  { timestamps: true },
);
chargeSchema.plugin(tenantScoped);
chargeSchema.index({ workspaceId: 1, activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: 'string' } } });
chargeSchema.index({ workspaceId: 1, invoiceId: 1, anchor: 1, attempt: 1 }, { unique: true });
chargeSchema.index({ workspaceId: 1, orderId: 1 });
chargeSchema.index({ workspaceId: 1, mandateId: 1, createdAt: -1 });
chargeSchema.index({ status: 1, lockUntil: 1 });
chargeSchema.index({ fallback: 1 });
export type ChargeDoc = HydratedDocument<InferSchemaType<typeof chargeSchema>>;
export const AutopayCharge = model('FeeAutopayCharge', chargeSchema);
