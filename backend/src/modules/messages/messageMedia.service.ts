import type { Response } from 'express';
import mongoose, { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { AppError, notFound } from '../../lib/errors.js';
import { credentialsOf, getConnection } from '../whatsapp/connection.service.js';
import { ProviderError, whatsappProvider } from '../whatsapp/provider/index.js';
import { Message } from './message.model.js';

/**
 * Photos, videos, voice notes and documents of chats. Meta deletes them after some weeks, so a copy is kept
 * here. Never public: the inbox reads them through the signed-in API.
 */
const mediaSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    messageId: { type: Schema.Types.ObjectId, required: true },
    contactId: { type: Schema.Types.ObjectId, required: true },
    gridId: { type: Schema.Types.ObjectId, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { timestamps: true },
);
mediaSchema.plugin(tenantScoped);
mediaSchema.index({ workspaceId: 1, messageId: 1 }, { unique: true });
mediaSchema.index({ workspaceId: 1, contactId: 1 });
type MessageMediaDoc = HydratedDocument<InferSchemaType<typeof mediaSchema>>;
export const MessageMedia = model('MessageMedia', mediaSchema);

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'chatMedia' });
/** Bigger files are passed on while Meta still has them, but no copy is kept. */
export const KEEP_MAX = 30 * 1024 * 1024;
/** Meta's own limit for a document. */
const SHOW_MAX = 100 * 1024 * 1024;

/** WhatsApp's id of the file in this message, if it has one. */
export function mediaIdOf(m: { type: string; content?: unknown }): string | null {
  const c = (m.content ?? {}) as { mediaId?: unknown; id?: unknown; extras?: { headerMedia?: { id?: unknown } } };
  const id = c.mediaId ?? (m.type === 'media' ? c.id : m.type === 'template' ? c.extras?.headerMedia?.id : null);
  return typeof id === 'string' && /^[\w.-]{1,200}$/.test(id) ? id : null;
}

interface StoredMessage {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  contactId: Types.ObjectId;
  type: string;
  content?: unknown;
}

async function keep(m: StoredMessage, data: Buffer, mimeType: string): Promise<void> {
  const gridId = new Types.ObjectId();
  await new Promise<void>((resolve, reject) => {
    const stream = bucket().openUploadStreamWithId(gridId, String(m._id), { metadata: { workspaceId: m.workspaceId } });
    stream.once('finish', () => resolve());
    stream.once('error', reject);
    stream.end(data);
  });
  try {
    await MessageMedia.create({ workspaceId: m.workspaceId, messageId: m._id, contactId: m.contactId, gridId, mimeType, size: data.length });
  } catch (err) {
    await bucket().delete(gridId).catch(() => undefined);
    // The background job and a person opening the chat did it at the same moment.
    if ((err as { code?: number }).code !== 11000) throw err;
  }
}

async function load(m: StoredMessage, max: number) {
  const id = mediaIdOf(m);
  const conn = id ? await getConnection(m.workspaceId, true) : null;
  if (!id || !conn) return null;
  return whatsappProvider().downloadMedia(credentialsOf(conn), id, max);
}

/** Background: keeps a copy of the file of a new message. */
export async function saveMessageMedia(data: { workspaceId: string; messageId: string }): Promise<void> {
  const m = await Message.findOne({ _id: data.messageId, workspaceId: data.workspaceId }).select('workspaceId contactId type content').lean();
  if (!m || (await MessageMedia.exists({ workspaceId: m.workspaceId, messageId: m._id }))) return;
  try {
    const file = await load(m, KEEP_MAX);
    if (file) await keep(m, file.data, file.mimeType);
  } catch (err) {
    // A file that is gone or too big stays away; a network problem is tried again by the queue.
    if (!(err instanceof ProviderError) || err.retryable) throw err;
  }
}

/** Types a browser may show. Everything else is only offered as a download, so a sent web page can never run here. */
const SHOWN = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/3gpp', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'application/pdf']);
function head(res: Response, mimeType: string, size: number): void {
  res.set({ 'Content-Type': SHOWN.has(mimeType) ? mimeType : 'application/octet-stream', 'Content-Length': String(size), 'Content-Disposition': 'attachment', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" });
}

/** Answers with the file of a message: our copy, or straight from WhatsApp. */
export async function sendMessageMedia(res: Response, m: StoredMessage): Promise<void> {
  const own: MessageMediaDoc | null = await MessageMedia.findOne({ workspaceId: m.workspaceId, messageId: m._id });
  if (own) {
    head(res, own.mimeType, own.size);
    bucket().openDownloadStream(own.gridId).once('error', () => res.destroy()).pipe(res);
    return;
  }
  if (!mediaIdOf(m)) throw notFound('This message has no file.');
  let file;
  try {
    file = await load(m, SHOW_MAX);
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    if (err.retryable) throw new AppError(502, 'MEDIA_UNREACHABLE', 'WhatsApp is not answering right now. Try again in a minute.');
    throw new AppError(410, 'MEDIA_GONE', 'WhatsApp does not have this file any more. Ask the person to send it again.');
  }
  if (!file) throw new AppError(409, 'WHATSAPP_NOT_CONNECTED', 'Connect the WhatsApp number to open this file.');
  if (file.data.length <= KEEP_MAX) await keep(m, file.data, file.mimeType);
  head(res, file.mimeType, file.data.length);
  res.send(file.data);
}

export async function deleteChatMedia(workspaceId: Types.ObjectId, contactIds: Types.ObjectId[]): Promise<void> {
  const q = { workspaceId, contactId: { $in: contactIds } };
  for (const f of await MessageMedia.find(q).select('gridId').lean()) await bucket().delete(f.gridId).catch(() => undefined);
  await MessageMedia.deleteMany(q);
}
