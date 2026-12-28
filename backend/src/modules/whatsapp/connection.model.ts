import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

export const CONNECTION_STATUSES = ['connected', 'error'] as const;

/** A workspace's WhatsApp Business number. One per workspace for now. */
const connectionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    provider: { type: String, required: true },
    wabaId: { type: String, required: true, index: true },
    // Globally unique: incoming webhooks are routed to a workspace by this id.
    phoneNumberId: { type: String, required: true, unique: true },
    accessTokenEncrypted: { type: String, required: true, select: false },
    displayPhoneNumber: { type: String, default: null },
    verifiedName: { type: String, default: null },
    qualityRating: { type: String, default: null },
    messagingLimitTier: { type: String, default: null },
    status: { type: String, enum: CONNECTION_STATUSES, default: 'connected' },
    lastError: { type: String, default: null },
    // Why and when the connection last dropped: token_expired, access_revoked, number_changed or unknown.
    lastErrorReason: { type: String, default: null },
    lastErrorAt: { type: Date, default: null },
    lastSyncAt: { type: Date, default: null },
    lastWebhookAt: { type: Date, default: null },
    // Template status sync with Meta (see templates/templateSync.ts).
    templateSync: {
      lastAttemptAt: { type: Date, default: null },
      lastSuccessAt: { type: Date, default: null },
      lastSource: { type: String, default: null },
      lastError: { type: String, default: null },
      lastErrorCode: { type: String, default: null },
      lastWebhookAt: { type: Date, default: null },
      failures: { type: Number, default: 0 },
      lockedUntil: { type: Date, default: null },
    },
    // How the business connected: Embedded Signup ("Connect with Facebook") or pasted credentials.
    connectedVia: { type: String, enum: ['embedded_signup', 'manual'], default: 'manual' },
    // Set once we've registered the number for Cloud API (two-step PIN set by us or the business).
    registeredAt: { type: Date, default: null },
    // Coexistence: the number is also used in the WhatsApp Business app. Never register it (that
    // would take it off the phone).
    onBusinessApp: { type: Boolean, default: false },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

connectionSchema.plugin(tenantScoped);
connectionSchema.index({ workspaceId: 1 }, { unique: true });

export type ConnectionDoc = HydratedDocument<InferSchemaType<typeof connectionSchema>>;
export const ProviderConnection = model('ProviderConnection', connectionSchema);

export function toPublicConnection(c: ConnectionDoc) {
  return {
    id: c.id as string,
    provider: c.provider,
    wabaId: c.wabaId,
    phoneNumberId: c.phoneNumberId,
    displayPhoneNumber: c.displayPhoneNumber,
    verifiedName: c.verifiedName,
    qualityRating: c.qualityRating,
    messagingLimitTier: c.messagingLimitTier,
    status: c.status,
    lastError: c.lastError,
    lastErrorReason: c.lastErrorReason ?? null,
    lastErrorAt: c.lastErrorAt ?? null,
    lastSyncAt: c.lastSyncAt,
    lastWebhookAt: c.lastWebhookAt,
    connectedVia: c.connectedVia,
    registered: c.registeredAt != null,
    onBusinessApp: c.onBusinessApp,
    createdAt: c.createdAt,
  };
}
