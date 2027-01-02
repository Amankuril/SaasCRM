import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { FEE_METHODS } from '../fees/fees.model.js';

const id = Schema.Types.ObjectId;
/** asked: waits for the owner's yes; due: money has to go back; paying: being recorded; paid: given back; settled: nothing to give back. */
export const SETTLEMENT_STATUSES = ['asked', 'due', 'paying', 'paid', 'settled', 'cancelled'] as const;

/** The account of a student who leaves a course midway: what was used, what goes back and until when. */
const settlementSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    studentId: { type: id, required: true },
    enrolmentId: { type: id, required: true },
    studentName: { type: String, required: true },
    course: { type: String, required: true },
    status: { type: String, enum: SETTLEMENT_STATUSES, default: 'asked' },
    /** Only one account for a course; taken off when this one is turned down. */
    live: { type: Boolean, default: true },
    // ---- How it was worked out. Days are YYYY-MM-DD, money is in the smallest unit.
    startedOn: { type: String, required: true },
    endsOn: { type: String, required: true },
    leftOn: { type: String, required: true },
    totalDays: { type: Number, required: true },
    usedDays: { type: Number, required: true },
    fee: { type: Number, required: true },
    lateFee: { type: Number, default: 0 },
    paid: { type: Number, required: true },
    used: { type: Number, required: true },
    keep: { type: Number, default: 0 },
    /** By the calculation, and what was agreed in the end. */
    refund: { type: Number, required: true },
    amount: { type: Number, required: true },
    /** Still to be paid by the family, when they used more than they paid. */
    owed: { type: Number, default: 0 },
    reason: { type: String, required: true, maxlength: 300 },
    dueBy: { type: String, required: true },
    /** Which bills the money goes back on. */
    shares: { type: [new Schema({ invoiceId: { type: id, required: true }, amount: { type: Number, required: true } }, { _id: false })], default: [] },
    paidOn: { type: String, default: null },
    method: { type: String, enum: [...FEE_METHODS, null], default: null },
    reference: { type: String, default: '', maxlength: 100 },
    toldAt: { type: Date, default: null },
    history: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
settlementSchema.plugin(tenantScoped);
settlementSchema.index({ workspaceId: 1, enrolmentId: 1 }, { unique: true, partialFilterExpression: { live: true } });
settlementSchema.index({ workspaceId: 1, status: 1, dueBy: 1 });
settlementSchema.index({ workspaceId: 1, studentId: 1 });
export type SettlementDoc = HydratedDocument<InferSchemaType<typeof settlementSchema>>;
export const Settlement = model('EduSettlement', settlementSchema);
