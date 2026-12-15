import { createHash, randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { objectId } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { StoredFile, type StoredFileDoc } from './file.model.js';

/**
 * What each kind may be and how big (WhatsApp's own limits for sending: images 5 MB,
 * videos 16 MB, documents 100 MB; documents are capped lower here).
 */
const KINDS: Record<string, { kind: 'image' | 'video' | 'document'; maxMb: number }> = {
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

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db!, { bucketName: 'files' });

/** The public https link WhatsApp downloads the file from. */
export function publicFileUrl(f: Pick<StoredFileDoc, 'id' | 'token' | 'name'>): string {
  return `${env.PUBLIC_API_URL.replace(/\/+$/, '')}/api/files/${f.id as string}/${f.token}/${encodeURIComponent(f.name)}`;
}

export function toPublicFile(f: StoredFileDoc) {
  return { id: f.id as string, name: f.name, mimeType: f.mimeType, size: f.size, kind: f.kind, url: publicFileUrl(f), createdAt: f.createdAt };
}

/** Mounted at /api/workspaces/:workspaceId/files. */
export const fileRouter = Router({ mergeParams: true });

fileRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const files = await StoredFile.find({ workspaceId: req.workspace!._id }).sort({ createdAt: -1 }).limit(200);
  res.json({ files: files.map(toPublicFile) });
});

fileRouter.post('/', requirePermission('flows:manage'), express.raw({ type: FILE_TYPES, limit: '41mb' }), async (req, res) => {
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  const spec = KINDS[mimeType];
  if (!spec || !Buffer.isBuffer(req.body) || !req.body.length) {
    throw badRequest('INVALID_FILE', 'Wrong file type. Upload a JPG/PNG image, an MP4 video, or a PDF, Excel (.xlsx/.xls), CSV, Word or PowerPoint file.');
  }
  if (req.body.length > spec.maxMb * 1024 * 1024) {
    throw badRequest('FILE_TOO_LARGE', `This ${spec.kind} is ${(req.body.length / 1024 / 1024).toFixed(1)} MB. WhatsApp allows up to ${spec.maxMb} MB.`);
  }
  const workspaceId = req.workspace!._id;
  const name = uploadFileName(req.headers['x-file-name'], 'file');
  const sha256 = createHash('sha256').update(req.body).digest('hex');

  // The same file uploaded again is reused, not stored twice.
  const existing = await StoredFile.findOne({ workspaceId, sha256, name });
  if (existing) return void res.status(200).json({ file: toPublicFile(existing) });

  const gridId = new Types.ObjectId();
  await new Promise<void>((resolve, reject) => {
    const stream = bucket().openUploadStreamWithId(gridId, name, { metadata: { workspaceId, mimeType } });
    stream.once('finish', () => resolve());
    stream.once('error', reject);
    stream.end(req.body);
  });
  const file = await StoredFile.create({
    workspaceId,
    gridId,
    token: randomBytes(16).toString('hex'),
    name,
    mimeType,
    size: req.body.length,
    kind: spec.kind,
    sha256,
    uploadedBy: req.user!._id,
  });
  res.status(201).json({ file: toPublicFile(file) });
});

fileRouter.delete('/:fileId', requirePermission('flows:manage'), async (req, res) => {
  const file = await StoredFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: req.workspace!._id });
  if (!file) throw notFound('File not found.');
  await bucket().delete(file.gridId).catch(() => undefined);
  await StoredFile.deleteOne({ _id: file._id, workspaceId: file.workspaceId });
  res.status(204).end();
});

/** Public download used by WhatsApp (and node previews): /api/files/:id/:token/:name. */
export const publicFileRouter = Router();

publicFileRouter.get('/:fileId/:token{/:name}', async (req, res) => {
  if (!Types.ObjectId.isValid(req.params.fileId)) throw notFound('File not found.');
  const file = await StoredFile.findOne({ _id: req.params.fileId, token: req.params.token }).setOptions({ skipTenantScope: true });
  if (!file) throw notFound('File not found.');
  res.set({
    'Content-Type': file.mimeType,
    'Content-Length': String(file.size),
    'Content-Disposition': `inline; filename="${file.name}"`,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  bucket()
    .openDownloadStream(file.gridId)
    .on('error', () => res.destroy())
    .pipe(res);
});
