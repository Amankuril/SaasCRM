import mongoose, { Types } from 'mongoose';
import { badRequest } from '../../lib/errors.js';
import { PrivateFile, type PrivateFileDoc } from './panel.model.js';

export const PRIVATE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
export const PRIVATE_MAX = 10 * 1024 * 1024;

export const privateBucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'privateFiles' });

/** The first bytes must match the type, so a page or script cannot be stored as a picture. */
function looksRight(data: Buffer, type: string): boolean {
  if (type === 'application/pdf') return data.subarray(0, 5).toString('latin1') === '%PDF-';
  if (type === 'image/png') return data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return data[0] === 0xff && data[1] === 0xd8;
}

export async function storePrivateFile(input: { workspaceId: Types.ObjectId; userId: Types.ObjectId; scope: 'student' | 'patient' | 'clinical' | 'staff'; ownerId: Types.ObjectId; visitId?: Types.ObjectId | null; label: string; name: string; mimeType: string; data: unknown }): Promise<PrivateFileDoc> {
  const { workspaceId, userId, data, ...rest } = input;
  if (!Buffer.isBuffer(data) || !data.length || !PRIVATE_TYPES.includes(input.mimeType) || !looksRight(data, input.mimeType)) throw badRequest('INVALID_FILE', 'Upload a PDF, JPG or PNG file.');
  if (data.length > PRIVATE_MAX) throw badRequest('FILE_TOO_LARGE', 'Files can be up to 10 MB.');
  const gridId = new Types.ObjectId();
  await new Promise<void>((resolve, reject) => {
    const stream = privateBucket().openUploadStreamWithId(gridId, input.name, { metadata: { workspaceId } });
    stream.once('finish', () => resolve());
    stream.once('error', reject);
    stream.end(data);
  });
  return PrivateFile.create({ workspaceId, gridId, ...rest, size: data.length, uploadedBy: userId });
}

export async function deletePrivateFile(file: PrivateFileDoc): Promise<void> {
  await privateBucket().delete(file.gridId).catch(() => undefined);
  await PrivateFile.deleteOne({ _id: file._id, workspaceId: file.workspaceId });
}

export const toPublicPrivateFile = (f: PrivateFileDoc) => ({ id: f.id as string, scope: f.scope, label: f.label, name: f.name, mimeType: f.mimeType, size: f.size, visitId: f.visitId ? String(f.visitId) : null, createdAt: f.createdAt });
