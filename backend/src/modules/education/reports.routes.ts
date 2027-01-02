import { Router } from 'express';
import { z } from 'zod';
import { csvCell } from '../../lib/csv.js';
import { forbidden } from '../../lib/errors.js';
import { tablesPdf } from '../../lib/pdf.js';
import { XLSX_TYPE, writeXlsx, type Cell } from '../../lib/sheet.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { formatMoney } from '../commerce/money.js';
import { dayLabel } from '../fees/fees.service.js';
import { addDays } from '../reminders/schedule.js';
import { daySchema, idSchema, today } from './access.js';
import { Branch } from './branch.model.js';
import { readPeriod } from './dashboard.service.js';
import { Batch, Course } from './education.model.js';
import { REPORT_KINDS, buildReport, mayRead, type Column, type ReportKind, type Row } from './reports.service.js';

/** Mounted at /education/institute-reports. The numbers are those of the dashboard; each report needs the permission of its subject. */
export const instituteReportRouter = Router({ mergeParams: true });
instituteReportRouter.use(requirePermission('students:view'));

const TITLES: Record<ReportKind, string> = { admission: 'Admission report', student: 'Student report', finance: 'Finance report', teacher: 'Teacher report', communication: 'Communication report', counselling: 'Counsellor report', marketing: 'Marketing report' };
instituteReportRouter.get('/', (req, res) => {
  res.json({ kinds: REPORT_KINDS.filter((k) => mayRead(req, k)) });
});

const querySchema = z.object({ from: daySchema.optional(), to: daySchema.optional(), branchId: idSchema.optional(), courseId: idSchema.optional(), batchId: idSchema.optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') });
/** The messages and marketing of a whole institute have no batch. */
const FILTERS: Record<ReportKind, ('branchId' | 'courseId' | 'batchId')[]> = { admission: ['branchId', 'courseId'], student: ['branchId', 'courseId', 'batchId'], finance: ['branchId', 'courseId', 'batchId'], teacher: ['branchId', 'courseId', 'batchId'], communication: [], counselling: ['branchId'], marketing: ['branchId', 'courseId'] };

instituteReportRouter.get('/:kind', async (req, res) => {
  const kind = parse(z.enum(REPORT_KINDS), req.params.kind);
  if (!mayRead(req, kind)) throw forbidden();
  const { format, ...q } = parse(querySchema, req.query);
  const p = readPeriod(req, { from: q.from ?? addDays(q.to ?? today(req), -29), to: q.to ?? today(req) });
  const input = Object.fromEntries(FILTERS[kind].flatMap((k) => (q[k] ? [[k, q[k]]] : []))) as { branchId?: string; courseId?: string; batchId?: string };
  const report = await buildReport(req, kind, p, input);
  const workspace = req.workspace!;
  if (format === 'json') return void res.json({ kind, ...p, currency: workspace.currency, filters: FILTERS[kind], ...report });

  const workspaceId = workspace._id;
  const names = await Promise.all([input.branchId ? Branch.findOne({ _id: input.branchId, workspaceId }).select('name').lean() : null, input.courseId ? Course.findOne({ _id: input.courseId, workspaceId }).select('name').lean() : null, input.batchId ? Batch.findOne({ _id: input.batchId, workspaceId }).select('name').lean() : null]);
  const about = [workspace.name, `${dayLabel(p.from)} to ${dayLabel(p.to)}`, ...names.flatMap((n) => (n ? [n.name] : []))].join(' | ');
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: workspace.currency }).resolvedOptions().maximumFractionDigits ?? 2;
  /** Numbers stay numbers in a sheet, so they can be added up. */
  const plain = (c: Column, r: Row): Cell => (r[c.key] === null || r[c.key] === undefined ? '' : c.type === 'money' ? Number(r[c.key]) / 10 ** digits : c.type === 'day' ? dayLabel(String(r[c.key])) : r[c.key]!);
  const shown = (c: Column, r: Row) => (r[c.key] === null || r[c.key] === undefined ? '-' : c.type === 'money' ? formatMoney(Number(r[c.key]), workspace.currency) : c.type === 'pct' ? `${r[c.key]}%` : String(plain(c, r)));
  const head = (c: Column) => `${c.label}${c.type === 'money' ? ` (${workspace.currency})` : c.type === 'pct' ? ' (%)' : c.type === 'minutes' ? ' (minutes)' : ''}`;
  const tiles = { title: 'Overview', columns: [{ key: 'label', label: 'What', type: 'text' as const }, { key: 'value', label: 'Value', type: 'text' as const }], rows: report.tiles.map((x) => ({ label: x.label, value: x.value === null ? '-' : x.type === 'money' ? formatMoney(x.value, workspace.currency) : x.type === 'pct' ? `${x.value}%` : x.value })) };
  const all: { title: string; columns: Column[]; rows: Row[] }[] = [tiles, ...report.tables];
  await audit(req, { workspaceId, action: 'education.report_exported', metadata: { kind, format, ...p } });
  const file = `${kind}-report-${p.from}-to-${p.to}.${format}`;
  res.set({ 'Content-Disposition': `attachment; filename="${file}"`, 'Cache-Control': 'private, no-store' });
  if (format === 'pdf') return void res.type('application/pdf').send(tablesPdf(TITLES[kind], about, all.map((x) => ({ title: x.title, columns: x.columns.map((c) => c.label), rows: x.rows.map((r) => x.columns.map((c) => shown(c, r))) }))));
  if (format === 'xlsx') return void res.type(XLSX_TYPE).send(writeXlsx(all.map((x) => ({ name: x.title, rows: [[about], x.columns.map(head), ...x.rows.map((r) => x.columns.map((c) => plain(c, r)))] }))));
  const lines = [[TITLES[kind]], [about], [], ...all.flatMap((x) => [[x.title], x.columns.map(head), ...x.rows.map((r) => x.columns.map((c) => plain(c, r))), []])];
  res.type('text/csv; charset=utf-8').send(`\uFEFF${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`);
});
