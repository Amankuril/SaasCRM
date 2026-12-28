import { createHash, randomBytes } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { badRequest } from '../../lib/errors.js';
import { StoredFile, type StoredFileDoc } from './file.model.js';

export type FileKind = 'image' | 'video' | 'document';

/**
 * What each kind may be and how big (WhatsApp's own limits for sending: images 5 MB,
 * videos 16 MB, documents 100 MB; documents are capped lower here).
 */
const KINDS: Record<string, { kind: FileKind; maxMb: number }> = {
  'image/jpeg': { kind: 'image', maxMb: 5 },
  'image/png': { kind: 'image', maxMb: 5 },
  'video/mp4': { kind: 'video', maxMb: 16 },
  'application/pdf': { kind: 'document', maxMb: 40 },
  'application/vnd.ms-excel': { kind: 'document', maxMb: 40 },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'document', maxMb: 40 },
  'text/csv': { kind: 'document', maxMb: 40 },
  'application/msword': { kind: 'document', maxMb: 40 },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'document', maxMb: 40 },
  'application/vnd.ms-powerpoint': { kind: 'document', maxMb: 40 },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'document', maxMb: 40 },
  'text/plain': { kind: 'document', maxMb: 40 },
};
export const FILE_TYPES = Object.keys(KINDS);

export const fileBucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'files' });

/** The public https link WhatsApp downloads the file from. */
export function publicFileUrl(f: { id: string; token: string; name: string }): string {
  return `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/files/${f.id}/${f.token}/${encodeURIComponent(f.name)}`;
}

/** True when WhatsApp would accept this file in a message. */
export function isSendable(mimeType: string, size: number): boolean {
  const spec = KINDS[mimeType];
  return !!spec && size > 0 && size <= spec.maxMb * 1024 * 1024;
}

/** Keeps a file for good. The same bytes under the same name are stored once per workspace. */
export async function storeFile(
  workspaceId: Types.ObjectId,
  userId: Types.ObjectId | null,
  input: { data: unknown; mimeType: string; name: string },
): Promise<{ file: StoredFileDoc; created: boolean }> {
  const { data, mimeType, name } = input;
  const spec = KINDS[mimeType];
  if (!spec || !Buffer.isBuffer(data) || !data.length) {
    throw badRequest('INVALID_FILE', 'Wrong file type. Upload a JPG/PNG image, an MP4 video, or a PDF, Excel (.xlsx/.xls), CSV, Word or PowerPoint file.');
  }
  if (!isSendable(mimeType, data.length)) {
    throw badRequest('FILE_TOO_LARGE', `This ${spec.kind} is ${(data.length / 1024 / 1024).toFixed(1)} MB. WhatsApp allows up to ${spec.maxMb} MB.`);
  }
  const sha256 = createHash('sha256').update(data).digest('hex');
  const existing = await StoredFile.findOne({ workspaceId, sha256, name });
  if (existing) return { file: existing, created: false };

  const gridId = new Types.ObjectId();
  await new Promise<void>((resolve, reject) => {
    const stream = fileBucket().openUploadStreamWithId(gridId, name, { metadata: { workspaceId, mimeType } });
    stream.once('finish', () => resolve());
    stream.once('error', reject);
    stream.end(data);
  });
  const file = await StoredFile.create({ workspaceId, gridId, token: randomBytes(16).toString('hex'), name, mimeType, size: data.length, kind: spec.kind, sha256, uploadedBy: userId });
  return { file, created: true };
}
