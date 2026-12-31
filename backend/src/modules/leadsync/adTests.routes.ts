import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { FbEntity } from '../fbads/fbads.model.js';
import { requireConnection } from '../fbads/fbads.service.js';
import { dayIn } from '../fees/fees.service.js';
import { adTestResult } from './adTests.js';
import { AdTest } from './leadsync.model.js';

/** Mounted at …/ads-hub/tests. */
export const adTestsRouter = Router({ mergeParams: true });
const view = requirePermission('ads:view');
const manage = requirePermission('ads:manage');

const find = async (workspaceId: Types.ObjectId, id: unknown) => {
  const t = await AdTest.findOne({ _id: objectId(id, 'Test'), workspaceId });
  if (!t) throw notFound('Test not found.');
  return t;
};

adTestsRouter.get('/', view, async (req, res) => {
  const list = await AdTest.find({ workspaceId: req.workspace!._id }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({ tests: list.map((t) => ({ id: String(t._id), name: t.name, campaign: t.campaignName, ads: t.ads.length, from: t.from, to: t.to ?? null })) });
});

/** Campaigns with at least two ads. */
adTestsRouter.get('/options', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { account } = await requireConnection(workspaceId);
  const rows = await FbEntity.find({ workspaceId, adAccountId: account, kind: { $in: ['campaign', 'ad'] }, deletedAt: null }).select('kind metaId name campaignMetaId effectiveStatus').lean();
  res.json({
    campaigns: rows
      .filter((c) => c.kind === 'campaign')
      .map((c) => ({ id: c.metaId, name: c.name, ads: rows.filter((a) => a.kind === 'ad' && a.campaignMetaId === c.metaId).map((a) => ({ id: a.metaId, name: a.name, status: a.effectiveStatus ?? null })) }))
      .filter((c) => c.ads.length > 1),
  });
});

adTestsRouter.get('/:testId', view, async (req, res) => {
  res.json({ test: await adTestResult(req.workspace!, await find(req.workspace!._id, req.params.testId)) });
});

adTestsRouter.post('/', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const v = parse(
    z.object({ name: z.string().trim().min(1, 'Name the test.').max(100), campaignId: z.string().regex(/^\d+$/, 'Choose a campaign.'), adIds: z.array(z.string().regex(/^\d+$/)).min(2, 'Choose two or three ads.').max(3, 'Choose two or three ads.'), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date.').refine((d) => !Number.isNaN(Date.parse(d)), 'Choose a date.') }),
    req.body,
  );
  const today = dayIn(req.workspace!.timezone);
  if (v.from > today || Date.parse(today) - Date.parse(v.from) > 180 * 86_400_000) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { from: ['Choose a day in the last 180 days.'] });
  const { account } = await requireConnection(workspaceId);
  const known = { workspaceId, adAccountId: account, deletedAt: null };
  const [campaign, ads] = await Promise.all([FbEntity.findOne({ ...known, kind: 'campaign', metaId: v.campaignId }).lean(), FbEntity.find({ ...known, kind: 'ad', campaignMetaId: v.campaignId, metaId: { $in: v.adIds } }).lean()]);
  if (!campaign || ads.length !== v.adIds.length) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { adIds: ['Choose two or three different ads of this campaign.'] });
  if ((await AdTest.countDocuments({ workspaceId })) >= 50) throw conflict('TOO_MANY_TESTS', 'Up to 50 tests. Delete one you no longer need.');
  const t = await AdTest.create({ workspaceId, name: v.name, adAccountId: account, campaignId: v.campaignId, campaignName: campaign.name ?? '', ads: v.adIds.map((id) => ({ id, name: ads.find((a) => a.metaId === id)!.name ?? id })), from: v.from, createdBy: req.user!._id });
  await audit(req, { workspaceId, action: 'fbads.ad_test_created', targetType: 'ad_test', targetId: t.id, metadata: { name: t.name } });
  res.status(201).json({ id: t.id });
});

/** Ends the comparison today. The ads go on as they are. */
adTestsRouter.post('/:testId/end', manage, async (req, res) => {
  const t = await find(req.workspace!._id, req.params.testId);
  if (!t.to) await AdTest.updateOne({ _id: t._id, workspaceId: req.workspace!._id }, { to: dayIn(req.workspace!.timezone) });
  res.status(204).end();
});

adTestsRouter.delete('/:testId', manage, async (req, res) => {
  const t = await find(req.workspace!._id, req.params.testId);
  await t.deleteOne();
  await audit(req, { workspaceId: req.workspace!._id, action: 'fbads.ad_test_deleted', targetType: 'ad_test', targetId: t.id, metadata: { name: t.name } });
  res.status(204).end();
});
