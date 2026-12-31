import { Router } from 'express';
import { z } from 'zod';
import { AppError, badRequest, conflict } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { FbLeadForm } from '../fbads/fbleads.model.js';
import { requireConnection } from '../fbads/fbads.service.js';
import { RETARGET_KINDS, RetargetAudience, RetargetRun } from './leadsync.model.js';
import { CLINIC_REASON, memberCount, missedPeople, syncAudience } from './retarget.js';

/** Mounted at …/ads-hub/retargeting. Owner and admin only: details of people leave the app here. */
export const retargetRouter = Router({ mergeParams: true });
retargetRouter.use(requirePermission('ads:manage'));

const kindSchema = z.enum(RETARGET_KINDS);

retargetRouter.get('/', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [rows, runs, fb, forms] = await Promise.all([RetargetAudience.find({ workspaceId }).lean(), RetargetRun.find({ workspaceId }).sort({ createdAt: -1 }).limit(50).lean(), FbConnection.findOne({ workspaceId }).select('status adAccountId').lean(), FbLeadForm.countDocuments({ workspaceId })]);
  const clinic = req.workspace!.panel === 'clinic';
  const one = async (kind: (typeof RETARGET_KINDS)[number]) => {
    const r = rows.find((x) => x.kind === kind);
    const people = kind === 'no_show' && !clinic ? await missedPeople(req.workspace!, r?.days ?? 90) : null;
    return { kind, enabled: !!r?.enabled, days: r?.days ?? 90, confirmed: !!r?.confirmedAt, made: !!r?.metaId, forms: r?.forms ?? 0, onList: await memberCount(workspaceId, r?.metaId), ready: people?.hashes.size ?? null, left: people?.left ?? null, syncedAt: r?.syncedAt ?? null, error: r?.error ?? null, blocked: kind === 'no_show' && clinic ? CLINIC_REASON : null };
  };
  res.json({ connected: fb?.status === 'connected' && !!fb.adAccountId, forms, audiences: await Promise.all(RETARGET_KINDS.map(one)), runs: runs.map((x) => ({ id: String(x._id), kind: x.kind, added: x.added, removed: x.removed, total: x.total, error: x.error ?? null, by: x.by ?? null, at: x.createdAt })) });
});

retargetRouter.put('/:kind', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const kind = parse(kindSchema, req.params.kind);
  const v = parse(z.object({ enabled: z.boolean(), days: z.number().int().min(7).max(90), confirmed: z.boolean().default(false) }), req.body);
  const old = await RetargetAudience.findOne({ workspaceId, kind }).lean();
  if (v.enabled) {
    if (kind === 'no_show' && req.workspace!.panel === 'clinic') throw conflict('NOT_FOR_CLINICS', CLINIC_REASON);
    if (kind === 'no_show' && !v.confirmed) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { confirmed: ['Confirm this first.'] });
    if (kind === 'form_dropoff' && old?.metaId && old.enabled && old.days !== v.days) throw conflict('SWITCH_OFF_FIRST', 'Switch it off first, then choose the days and switch it on again.');
    await requireConnection(workspaceId);
  }
  await RetargetAudience.updateOne({ workspaceId, kind }, { $set: { enabled: v.enabled, days: v.days, confirmedAt: v.enabled && kind === 'no_show' ? (old?.confirmedAt ?? new Date()) : null } }, { upsert: true });
  await audit(req, { workspaceId, action: v.enabled ? 'fbads.retargeting_on' : 'fbads.retargeting_off', targetType: 'fb_audience', targetId: kind, metadata: { kind, days: v.days } });
  // Saved either way; what Meta said is shown, and the hourly run tries again.
  let error: string | null = null;
  if (v.enabled || old?.metaId) {
    try {
      await syncAudience(req.workspace!, kind, req.user!.name);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      error = err.message;
    }
  }
  res.json({ error });
});

retargetRouter.post('/:kind/sync', async (req, res) => {
  const kind = parse(kindSchema, req.params.kind);
  if (!(await RetargetAudience.exists({ workspaceId: req.workspace!._id, kind }))) throw conflict('NOT_ON', 'Switch it on first.');
  await syncAudience(req.workspace!, kind, req.user!.name);
  await audit(req, { workspaceId: req.workspace!._id, action: 'fbads.retargeting_synced', targetType: 'fb_audience', targetId: kind });
  res.status(204).end();
});
