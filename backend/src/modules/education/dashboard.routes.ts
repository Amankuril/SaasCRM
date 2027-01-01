import { Router } from 'express';
import { z } from 'zod';
import { XLSX_TYPE, writeXlsx, type Cell } from '../../lib/sheet.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { daySchema, has, idSchema } from './access.js';
import { dashboard } from './dashboard.service.js';

/** Mounted at /education/dashboard. Everybody gets the parts their role may see; the rest is null, not hidden. */
export const dashboardRouter = Router({ mergeParams: true });
const query = z.object({ from: daySchema.optional(), to: daySchema.optional(), branchId: idSchema.optional(), batchId: idSchema.optional(), courseId: idSchema.optional() });

dashboardRouter.get('/', requirePermission('students:view'), async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await dashboard(req, parse(query, req.query)));
});

const keys = z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(40);
/** The person's own order and hidden cards. Both empty = the default of their role. */
dashboardRouter.put('/layout', requirePermission('students:view'), async (req, res) => {
  const layout = parse(z.object({ order: keys, hidden: keys }), req.body);
  await WorkspaceMember.updateOne({ _id: req.membership!._id, workspaceId: req.workspace!._id }, { $set: { dashboard: layout } });
  res.json({ layout });
});

const LABELS: Record<string, string> = { enquiries: 'Enquiries', admissions: 'Admissions', conversion: 'Conversion %', collected: 'Fee collected', refunds: 'Refunds', net: 'Net collection', attendance: 'Attendance %', marked: 'Attendance marks', absent: 'Absent', calls: 'Calls', messages: 'WhatsApp messages sent' };
const MONEY = new Set(['collected', 'refunds', 'net']);

/** The numbers on the screen, with the same filter, as an Excel file. */
dashboardRouter.get('/export', requirePermission('students:export'), async (req, res) => {
  const d = await dashboard(req, parse(query, req.query));
  const value = (k: string, v: number | null): Cell => (v === null ? null : MONEY.has(k) ? v / 100 : v);
  const fees = has(req, 'finance:view');
  const status: [string, number | null][] = [['Total students', d.status.students], ['Active students', d.status.active], ['Teachers', d.status.teachers], ['Other staff', d.status.staff], ['Open enquiries', d.status.pendingAdmissions], ['Pending fees', d.status.pendingFees === null ? null : d.status.pendingFees / 100], ['Overdue fees', d.status.overdueFees === null ? null : d.status.overdueFees / 100]];
  const sheets: { name: string; rows: Cell[][] }[] = [
    {
      name: 'Summary',
      rows: [['', `${d.range.from} to ${d.range.to}`, `${d.range.previous.from} to ${d.range.previous.to}`], ...Object.entries(d.period).map(([k, v]) => [LABELS[k] ?? k, value(k, v.now), value(k, v.before)]), [], [`As on ${d.range.to}`], ...status.filter(([, v]) => v !== null), ...(fees ? [['Currency', d.currency]] : [])],
    },
    { name: d.chart.unit === 'day' ? 'Daily' : 'Monthly', rows: [[d.chart.unit === 'day' ? 'Day' : 'Month', 'Enquiries', 'Admissions', ...(fees ? ['Fee collected', 'Refunds'] : [])], ...d.chart.rows.map((r) => [r.key, r.enquiries, r.admissions, ...(fees ? [value('collected', r.collected), value('refunds', r.refunds)] : [])])] },
  ];
  if (d.admissions) sheets.push({ name: 'Sources', rows: [['Source', 'Enquiries', 'Admitted'], ...d.admissions.sources.map((s) => [s.source.replace('_', ' '), s.enquiries, s.admitted])] });
  if (d.admissions?.counsellors) sheets.push({ name: 'Counsellors', rows: [['Name', 'Enquiries', 'Admitted', 'Conversion %', 'Open enquiries', 'Overdue follow-ups'], ...d.admissions.counsellors.map((c) => [c.name, c.enquiries, c.admitted, c.conversion, c.open, c.overdue])] });
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.dashboard_exported', metadata: { from: d.range.from, to: d.range.to } });
  res.set({ 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="dashboard-${d.range.from}-to-${d.range.to}.xlsx"`, 'Cache-Control': 'no-store' }).send(writeXlsx(sheets));
});
