import { Router } from 'express';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId } from '../../lib/validate.js';
import { can } from '../roles.js';
import { PrivateFile } from './panel.model.js';
import { auditOpened, mayOpenClinicalFile } from '../practice/access.js';
import { privateBucket } from './privateFile.service.js';

/** Mounted at /api/workspaces/:workspaceId/private-files. Uploading and deleting live in the panel modules. */
export const privateFileRouter = Router({ mergeParams: true });

privateFileRouter.get('/:fileId', async (req, res) => {
  const file = await PrivateFile.findOne({ _id: objectId(req.params.fileId, 'File'), workspaceId: req.workspace!._id });
  if (!file) throw notFound('File not found.');
  // Teachers reach students, but not their identity papers.
  // Homework and study material open through their own pages, which know whose batch it is.
  if (file.scope === 'academic' || file.scope === 'homework') throw forbidden();
  const allowed = file.scope === 'staff' ? can(req.membership!, 'staff:manage') : file.scope === 'student' ? can(req.membership!, 'students:manage') : await mayOpenClinicalFile(req.membership!, file);
  if (!allowed) throw forbidden();
  if (file.scope === 'clinical') await auditOpened(req, 'clinical_file', file.id as string);
  res.set({
    'Content-Type': file.mimeType,
    'Content-Length': String(file.size),
    'Content-Disposition': `inline; filename="${encodeURIComponent(file.name)}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  privateBucket().openDownloadStream(file.gridId).once('error', () => res.destroy()).pipe(res);
});
