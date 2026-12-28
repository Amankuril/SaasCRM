import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * Prepaid balance for this platform's own fees. It has nothing to do with what Meta
 * charges for WhatsApp messages. All amounts are in paise.
 */
const walletSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    balance: { type: Number, default: 0, min: 0 },
    currency: { type: String, default: 'INR' },
    /** Email the owner when the balance falls below this; null = no alert. */
    lowBalanceAt: { type: Number, default: null, min: 0 },
    lowBalanceNotifiedAt: { type: Date, default: null },
    /**
     * Transactions already counted in `balance`, changed in the same write as the balance:
     * a transaction can never be applied twice, and a crash in between can be repaired.
     */
    applied: { type: [new Schema({ id: Schema.Types.ObjectId, balance: Number }, { _id: false })], default: [], select: false },
  },
  { timestamps: true },
);
walletSchema.plugin(tenantScoped);
walletSchema.index({ workspaceId: 1 }, { unique: true });
export const Wallet = model('Wallet', walletSchema);

export const WALLET_TYPES = ['recharge', 'plan_payment', 'refund'] as const;

const walletTransactionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    type: { type: String, enum: WALLET_TYPES, required: true },
    /** Positive adds to the balance, negative takes from it. */
    amount: { type: Number, required: true },
    status: { type: String, enum: ['pending', 'success', 'failed'], default: 'pending' },
    balanceAfter: { type: Number, default: null },
    description: { type: String, required: true, maxlength: 200 },
    provider: { type: String, default: null },
    providerOrderId: { type: String, default: null },
    providerPaymentId: { type: String, default: null },
    /** One charge per key, e.g. one renewal period. */
    key: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
walletTransactionSchema.plugin(tenantScoped);
walletTransactionSchema.index({ workspaceId: 1, createdAt: -1 });
walletTransactionSchema.index({ status: 1, createdAt: 1 });
walletTransactionSchema.index({ workspaceId: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
walletTransactionSchema.index({ providerOrderId: 1 }, { unique: true, partialFilterExpression: { providerOrderId: { $type: 'string' } } });

export type WalletTransactionDoc = HydratedDocument<InferSchemaType<typeof walletTransactionSchema>>;
export const WalletTransaction = model('WalletTransaction', walletTransactionSchema);
