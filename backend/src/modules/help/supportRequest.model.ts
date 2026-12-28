import { Schema, model } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** A message sent to our support team from the Help Center. Kept even if the email fails. */
const supportRequestSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    topic: { type: String, required: true },
    message: { type: String, required: true },
    phone: { type: String, default: null },
    emailedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
supportRequestSchema.plugin(tenantScoped);
supportRequestSchema.index({ workspaceId: 1, userId: 1, createdAt: -1 });

export const SupportRequest = model('SupportRequest', supportRequestSchema);
