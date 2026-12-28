import { Schema, model, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const rowSchema = new Schema(
  {
    phone: { type: String, default: null },
    country: { type: String, default: null },
    type: { type: String, default: null },
    category: { type: String, default: null },
    volume: { type: Number, required: true },
    /** null = Meta returned no cost for it. */
    cost: { type: Number, default: null },
  },
  { _id: false },
);

/** What Meta reports it charged on one day (`pricing_analytics`). A stored day without rows had no messages. */
const metaCostDaySchema = new Schema({
  workspaceId: workspaceIdField,
  wabaId: { type: String, required: true },
  day: { type: String, required: true },
  rows: { type: [rowSchema], default: [] },
  syncedAt: { type: Date, required: true },
});
metaCostDaySchema.plugin(tenantScoped);
metaCostDaySchema.index({ workspaceId: 1, wabaId: 1, day: 1 }, { unique: true });

export type MetaCostRow = InferSchemaType<typeof rowSchema>;
export const MetaCostDay = model('MetaCostDay', metaCostDaySchema);

const metaCostSyncSchema = new Schema({
  workspaceId: workspaceIdField,
  wabaId: { type: String, required: true },
  currency: { type: String, default: null },
  lastAttemptAt: { type: Date, default: null },
  lastSyncedAt: { type: Date, default: null },
  lastError: { type: String, default: null },
});
metaCostSyncSchema.plugin(tenantScoped);
metaCostSyncSchema.index({ workspaceId: 1, wabaId: 1 }, { unique: true });
export const MetaCostSync = model('MetaCostSync', metaCostSyncSchema);
