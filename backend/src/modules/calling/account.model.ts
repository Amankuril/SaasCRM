import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import type { CallingCredentials } from './provider/types.js';

/** A business's own account with one calling company. Each company keeps its own row, so switching loses nothing. */
const accountSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    provider: { type: String, enum: ['exotel', 'twilio', 'sandbox'], required: true },
    // JSON of every field the provider asks for, encrypted as one value.
    credentialsEnc: { type: String, required: true },
    testedAt: { type: Date, default: null },
    lastError: { type: String, default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
accountSchema.plugin(tenantScoped);
accountSchema.index({ workspaceId: 1, provider: 1 }, { unique: true });
export type CallingAccountDoc = HydratedDocument<InferSchemaType<typeof accountSchema>>;
export const CallingAccount = model('CallingAccount', accountSchema);

export const readCredentials = (a: { credentialsEnc: string }): CallingCredentials => JSON.parse(decryptSecret(a.credentialsEnc)) as CallingCredentials;
export const sealCredentials = (c: CallingCredentials): string => encryptSecret(JSON.stringify(c));
