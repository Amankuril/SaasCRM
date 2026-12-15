import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * A file a workspace uploaded once to reuse in automations (images, PDFs, spreadsheets).
 * The bytes live in GridFS bucket `files`; WhatsApp downloads them from a public,
 * unguessable link (`/api/files/:id/:token/:name`) each time a message is sent.
 */
const storedFileSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    gridId: { type: Schema.Types.ObjectId, required: true },
    // Random secret in the public link, so files can't be found by guessing ids.
    token: { type: String, required: true },
    name: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    // What WhatsApp sends it as.
    kind: { type: String, enum: ['image', 'video', 'document'], required: true },
    sha256: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

storedFileSchema.plugin(tenantScoped);
storedFileSchema.index({ workspaceId: 1, sha256: 1 });
storedFileSchema.index({ workspaceId: 1, createdAt: -1 });

export type StoredFileDoc = HydratedDocument<InferSchemaType<typeof storedFileSchema>>;
export const StoredFile = model('StoredFile', storedFileSchema);
