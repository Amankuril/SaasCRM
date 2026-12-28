import express, { Router } from 'express';
import { Types } from 'mongoose';
import { conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { objectId } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Product } from '../commerce/commerce.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { StoredFile, type StoredFileDoc } from './file.model.js';
import { FILE_TYPES, fileBucket, publicFileUrl, storeFile } from './file.service.js';

export function toPublicFile(f: StoredFileDoc) {
  return { id: f.id as string, name: f.name, mimeType: f.mimeType, size: f.size, kind: f.kind, url: publicFileUrl({ id: f.id as string, token: f.token, name: f.name }), createdAt: f.createdAt };
}

/** Mounted at /api/workspaces/:workspaceId/files. */
export const fileRouter = Router({ mergeParams: true });

fileRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const files = await StoredFile.find({ workspaceId: req.workspace!._id }).sort({ createdAt: -1 }).limit(200);
  res.json({ files: files.map(toPublicFile) });
});

fileRouter.post('/', requirePermission('flows:manage'), express.raw({ type: FILE_TYPES, limit: '41mb' }), async (req, res) => {
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  const { file, created } = await storeFile(req.workspace!._id, req.user!._id, { data: req.body, mimeType, name: uploadFileName(req.headers['x-file-name'], 'file') });
  res.status(created ? 201 : 200).json({ file: toPublicFile(file) });
});

fileRouter.delete('/:fileId', requirePermission('flows:manage'), async (req, res) => {
  const file = await StoredFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: req.workspace!._id });
  if (!file) throw notFound('File not found.');
  // Templates send this file with every message: removing it would break them.
  const usedBy = await MessageTemplate.findOne({ workspaceId: file.workspaceId, $or: [{ 'savedMedia.header.fileId': file._id }, { 'savedMedia.cards.fileId': file._id }] }).select('name');
  if (usedBy) throw conflict('FILE_IN_USE', `The template "${usedBy.name}" sends this file. Change the template's media first.`);
  if (await Product.exists({ workspaceId: file.workspaceId, deletedAt: null, images: new RegExp(`^/api/files/${file.id}/`) })) throw conflict('FILE_IN_USE', 'A product in your catalog uses this photo. Change the product first.');
  if (req.workspace!.logoUrl?.startsWith(`/api/files/${file.id}/`)) throw conflict('FILE_IN_USE', 'This is your business logo. Change it in Settings first.');
  await fileBucket().delete(file.gridId).catch(() => undefined);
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
  fileBucket()
    .openDownloadStream(file.gridId)
    .on('error', () => res.destroy())
    .pipe(res);
});
