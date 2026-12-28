import express, { Router } from 'express';
import { z } from 'zod';
import { csvCell } from '../../lib/csv.js';
import { badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { uploadFileName } from '../../lib/fileName.js';
import { storeFile } from '../files/file.service.js';
import { messagePreview } from '../inbox/conversation.service.js';
import { Message } from '../messages/message.model.js';
import { messagingRules, messagingRulesSchema } from './messagingRules.js';
import { toPublicWorkspace } from './workspace.model.js';

/** Settings that belong to the whole workspace, at /api/workspaces/:id/settings. */
export const settingsRouter = Router({ mergeParams: true });

settingsRouter.get('/messaging', requirePermission('workspace:read'), (req, res) => {
  res.json(messagingRules(req.workspace!));
});

settingsRouter.put('/messaging', requirePermission('workspace:update'), async (req, res) => {
  const rules = parse(messagingRulesSchema, req.body);
  const workspace = req.workspace!;
  workspace.set('messaging', rules);
  workspace.markModified('messaging');
  await workspace.save();
  await audit(req, { workspaceId: workspace._id, action: 'workspace.messaging_rules_updated', metadata: { hours: rules.hours.enabled, away: rules.away.enabled, optOutWords: rules.optOut.words } });
  res.json(rules);
});

settingsRouter.post('/logo', requirePermission('workspace:update'), express.raw({ type: ['image/jpeg', 'image/png'], limit: '2mb' }), async (req, res) => {
  const mimeType = String(req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') throw badRequest('INVALID_FILE', 'Upload a JPG or PNG logo.');
  const { file } = await storeFile(req.workspace!._id, req.user!._id, { data: req.body, mimeType, name: uploadFileName(req.headers['x-file-name'], 'logo') });
  req.workspace!.logoUrl = `/api/files/${file.id}/${file.token}/${encodeURIComponent(file.name)}`;
  await req.workspace!.save();
  await audit(req, { workspaceId: req.workspace!._id, action: 'workspace.logo_changed' });
  res.status(201).json({ workspace: toPublicWorkspace(req.workspace!) });
});

settingsRouter.delete('/logo', requirePermission('workspace:update'), async (req, res) => {
  req.workspace!.logoUrl = null;
  await req.workspace!.save();
  await audit(req, { workspaceId: req.workspace!._id, action: 'workspace.logo_removed' });
  res.json({ workspace: toPublicWorkspace(req.workspace!) });
});

/** Every chat message of the last days as one CSV, written out as it is read. */
settingsRouter.get('/export/messages', requirePermission('contacts:export'), async (req, res) => {
  const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(366).default(90) }), req.query);
  const workspaceId = req.workspace!._id;
  const people = new Map((await Contact.find({ workspaceId }).select('phoneE164 name profileName').lean()).map((c) => [String(c._id), c]));
  await audit(req, { workspaceId, action: 'messages.exported', metadata: { days } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="messages-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.write('time,phone,name,direction,type,message,status\n');
  const cursor = Message.find({ workspaceId, createdAt: { $gte: new Date(Date.now() - days * 86_400_000) } }).select('contactId createdAt direction type content status').sort({ createdAt: 1 }).lean().cursor();
  for await (const m of cursor) {
    if (res.destroyed) break; // the browser went away
    const c = people.get(String(m.contactId));
    const row = [m.createdAt.toISOString(), c?.phoneE164, c?.name ?? c?.profileName, m.direction, m.type, messagePreview(m.type, (m.content ?? {}) as Record<string, unknown>), m.status].map(csvCell).join(',');
    if (!res.write(`${row}\n`)) await new Promise<void>((next) => {
      const go = () => (res.off('drain', go), res.off('close', go), next());
      res.once('drain', go).once('close', go);
    });
  }
  res.end();
});
