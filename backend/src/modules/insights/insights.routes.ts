import { Router } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { has, idSchema, loadStudent, today } from '../education/access.js';
import { listBranches } from '../education/branch.model.js';
import { counts, readPeriod, scopes, statusOn } from '../education/dashboard.service.js';
import { Enrolment } from '../education/education.model.js';
import { adviceFor, insightsOf } from './insights.service.js';

/** Mounted at /education/insights. Teachers see their own students only. */
export const insightRouter = Router({ mergeParams: true });
insightRouter.use(requirePermission('insights:view'));

const PAGE = 50;
insightRouter.get('/', async (req, res) => {
  const q = parse(z.object({ branchId: idSchema.optional(), batchId: idSchema.optional(), level: z.enum(['risk', 'high', 'watch', 'fine', 'unknown', 'all']).default('risk'), q: z.string().trim().max(100).default(''), page: z.coerce.number().int().min(1).max(1000).default(1) }), req.query);
  const all = await insightsOf(req, q);
  const count = (l: string) => all.filter((x) => x.level === l).length;
  const text = q.q.toLowerCase();
  const list = all.filter((x) => (q.level === 'all' || x.level === q.level || (q.level === 'risk' && (x.level === 'high' || x.level === 'watch'))) && (!text || x.name.toLowerCase().includes(text) || String(x.number) === text));
  res.json({ day: today(req), levels: { high: count('high'), watch: count('watch'), fine: count('fine'), unknown: count('unknown') }, students: list.slice((q.page - 1) * PAGE, q.page * PAGE), total: list.length, pages: Math.max(1, Math.ceil(list.length / PAGE)) });
});
insightRouter.post('/:studentId/advice', async (req, res) => {
  const s = await loadStudent(req, objectId(req.params.studentId, 'Student').toString());
  const [i] = await insightsOf(req, {}, s._id);
  if (!i) throw notFound('Student not found.');
  if (!i.reasons.length) throw conflict('NOTHING_TO_SAY', 'The records show nothing to work on.');
  res.json(await adviceFor(req, i));
});

/** Mounted at /education/branch-compare. The branches of this person side by side, in the same days. */
export const compareRouter = Router({ mergeParams: true });
compareRouter.get('/', requirePermission('batches:manage'), async (req, res) => {
  const q = parse(z.object({ from: z.string().optional(), to: z.string().optional() }), req.query);
  const p = readPeriod(req, q);
  const own = (req.membership!.branchIds ?? []).map(String);
  const branches = (await listBranches(req.workspace!._id)).filter((b) => b.active && (!own.length || own.includes(b.id as string)));
  const rows = [];
  // One after the other: every branch asks the database a dozen questions.
  for (const b of branches) {
    const s = await scopes(req, { branchId: b.id as string });
    const [n, now, filled] = await Promise.all([counts(req, s, p, []), statusOn(req, s, p.to), Enrolment.countDocuments({ workspaceId: s.workspaceId, status: 'active', batchId: { $in: s.batches.filter((x) => x.status === 'active').map((x) => x._id) } })]);
    rows.push({ id: b.id as string, name: b.name, active: now.active, batches: s.batches.filter((x) => x.status === 'active').length, filled, enquiries: n.enquiries, admissions: n.admissions, conversion: n.enquiries ? n.conversion : null, attendance: n.marked ? n.attendance : null, collected: n.collected, refunds: n.refunds, pending: now.pendingFees, overdue: now.overdueFees });
  }
  res.json({ from: p.from, to: p.to, currency: req.workspace!.currency, money: has(req, 'finance:view'), branches: rows });
});
