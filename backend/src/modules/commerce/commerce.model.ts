import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

export const ORDER_STATUSES = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Moments a WhatsApp update can go out: every status, and a payment coming in. */
export const UPDATE_KEYS = [...ORDER_STATUSES, 'paid'] as const;
export type UpdateKey = (typeof UPDATE_KEYS)[number];

/** Prices are in the currency's smallest unit (paise, cents). */
const productSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    /** Meta calls it the retailer id: what WhatsApp sends back in a cart. Never changes. */
    sku: { type: String, required: true, trim: true, maxlength: 100 },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, default: '', maxlength: 5000 },
    category: { type: String, default: '', trim: true, maxlength: 60 },
    price: { type: Number, required: true, min: 0 },
    salePrice: { type: Number, default: null, min: 0 },
    // Null: not counted, always in stock.
    stock: { type: Number, default: null, min: 0 },
    // Full https links, or paths of files uploaded here (/api/files/...).
    images: { type: [String], default: [] },
    link: { type: String, default: '' },
    active: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    sync: {
      type: new Schema({ status: { type: String, enum: ['pending', 'processing', 'synced', 'error'], default: 'pending' }, error: { type: String, default: null }, at: { type: Date, default: null } }, { _id: false }),
      default: () => ({}),
    },
  },
  { timestamps: true },
);
productSchema.plugin(tenantScoped);
productSchema.index({ workspaceId: 1, sku: 1 }, { unique: true });
productSchema.index({ workspaceId: 1, deletedAt: 1, createdAt: -1 });
export type ProductDoc = HydratedDocument<InferSchemaType<typeof productSchema>>;
export const Product = model('Product', productSchema);

const updateRule = new Schema(
  {
    enabled: { type: Boolean, default: true },
    text: { type: String, default: '' },
    // Used when the customer has not written in the last 24 hours.
    templateId: { type: Schema.Types.ObjectId, ref: 'MessageTemplate', default: null },
  },
  { _id: false },
);

const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    catalogId: { type: String, default: null },
    catalogName: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    storeUrl: { type: String, default: '' },
    lastSyncAt: { type: Date, default: null },
    syncError: { type: String, default: null },
    batches: { type: [new Schema({ handle: String, at: Date, skus: [String] }, { _id: false })], default: [] },
    codEnabled: { type: Boolean, default: true },
    // Online payment: Razorpay links made per order, or one fixed link of the business.
    online: { type: String, enum: ['none', 'razorpay', 'link'], default: 'none' },
    paymentLink: { type: String, default: '' },
    razorpayKeyId: { type: String, default: '' },
    razorpaySecretEnc: { type: String, default: null },
    razorpayWebhookSecretEnc: { type: String, default: null },
    askAddress: { type: Boolean, default: true },
    updates: { type: new Schema(Object.fromEntries(UPDATE_KEYS.map((k) => [k, { type: updateRule, default: () => ({}) }])), { _id: false }), default: () => ({}) },
    lastOrderNumber: { type: Number, default: 1000 },
  },
  { timestamps: true },
);
settingsSchema.plugin(tenantScoped);
export type CommerceSettingsDoc = HydratedDocument<InferSchemaType<typeof settingsSchema>>;
export const CommerceSettings = model('CommerceSettings', settingsSchema);

const orderSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    // The WhatsApp cart it came from; null for orders typed in by staff.
    messageId: { type: Schema.Types.ObjectId, ref: 'Message', default: undefined },
    items: {
      type: [new Schema({ sku: { type: String, required: true }, name: { type: String, required: true }, quantity: { type: Number, required: true, min: 1 }, price: { type: Number, required: true, min: 0 }, /** Taken from stock, given back on cancel. */ stockTaken: { type: Number, default: 0 }, short: { type: Boolean, default: false } }, { _id: false })],
      required: true,
    },
    currency: { type: String, required: true },
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, default: 'new' },
    customerNote: { type: String, default: '' },
    address: { type: String, default: '' },
    trackingUrl: { type: String, default: '' },
    payment: {
      type: new Schema(
        { method: { type: String, enum: ['cod', 'online', null], default: null }, status: { type: String, enum: ['unpaid', 'paid', 'refunded'], default: 'unpaid' }, linkId: { type: String, default: null }, linkUrl: { type: String, default: null }, paymentId: { type: String, default: null }, paidAt: { type: Date, default: null } },
        { _id: false },
      ),
      default: () => ({}),
    },
    deliveredAt: { type: Date, default: null },
    history: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true }, by: { type: String, default: null } }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
orderSchema.plugin(tenantScoped);
orderSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
orderSchema.index({ workspaceId: 1, messageId: 1 }, { unique: true, partialFilterExpression: { messageId: { $type: 'objectId' } } });
orderSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });
orderSchema.index({ workspaceId: 1, contactId: 1, createdAt: -1 });
orderSchema.index({ 'payment.linkId': 1 }, { sparse: true });
export type OrderDoc = HydratedDocument<InferSchemaType<typeof orderSchema>>;
export const Order = model('Order', orderSchema);
