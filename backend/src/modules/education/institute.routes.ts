import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Invitation } from '../invitations/invitation.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Book, HostelRoom, TransportRoute, Vehicle, Visitor } from '../services/services.model.js';
import { INSTITUTE_MODES, SERVICES, instituteOf } from '../workspaces/workspace.model.js';
import { changed, daySchema, has, idSchema, invalid, moneySchema } from './access.js';
import { Branch, listBranches, type BranchDoc } from './branch.model.js';
import { Batch, Enquiry, Student } from './education.model.js';
import { addAdmissionStages } from './enquiry.service.js';

export const instituteRouter = Router({ mergeParams: true });
export const branchRouter = Router({ mergeParams: true });

/** The branch exists, is in use, and is one this person works in. */
export async function checkBranch(req: Request, id: string): Promise<void> {
  const own = (req.membership!.branchIds ?? []).map(String);
  const ok = (!own.length || own.includes(id)) && (await Branch.exists({ _id: id, workspaceId: req.workspace!._id, active: true }));
  if (!ok) throw invalid('branchId', 'Choose a branch from the list.');
}

const serialize = (b: BranchDoc) => ({ id: b.id as string, name: b.name, address: b.address, phone: b.phone, isMain: b.isMain, active: b.active });
const worksHere: RequestHandler = (req, _res, next) => {
  if (!has(req, 'students:view') && !has(req, 'transport:manage') && !has(req, 'library:manage')) throw forbidden();
  next();
};
/** Everybody who works with students: the header needs the names. People of certain branches see only those. */
instituteRouter.get('/', worksHere, async (req, res) => {
  const own = (req.membership!.branchIds ?? []).map(String);
  const branches = (await listBranches(req.workspace!._id)).filter((b) => !own.length || own.includes(b.id as string));
  res.json({ institute: instituteOf(req.workspace!), branches: branches.map(serialize) });
});

const yearSchema = z.object({ id: idSchema.optional(), name: z.string().trim().min(1, 'Enter a name.').max(40), start: daySchema, end: daySchema, current: z.boolean().default(false) });
const instituteSchema = z
  .object({
    mode: z.enum(INSTITUTE_MODES),
    newUi: z.boolean(),
    showCatalog: z.boolean(),
    requirePayment: z.boolean(),
    address: z.string().trim().max(500),
    phone: z.string().trim().max(30),
    email: z.string().trim().email('Enter a valid email address.').max(254).or(z.literal('')),
    website: z.string().trim().url('Enter the full https:// address.').max(300).or(z.literal('')),
    workingDays: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day.').max(7),
    years: z.array(yearSchema).max(20),
    departments: z.array(z.string().trim().min(1, 'Enter a name.').max(60)).max(50),
    terms: z.array(yearSchema.omit({ current: true })).max(40),
    grades: z.array(z.object({ name: z.string().trim().min(1, 'Enter a name.').max(10), from: z.number().min(0).max(100) })).min(1, 'Keep at least one grade.').max(20),
    passPercent: z.number().min(0).max(100),
    portal: z.boolean(),
    services: z.object({ reception: z.boolean(), transport: z.boolean(), library: z.boolean(), hostel: z.boolean() }).partial(),
    admission: z.object({ minAge: z.number().int().min(0).max(30), needConsent: z.boolean(), refundDays: z.number().int().min(1, 'At least one day.').max(90), refundKeep: moneySchema }).partial(),
    library: z.object({ days: z.number().int().min(1, 'At least one day.').max(365), finePerDay: moneySchema, max: z.number().int().min(1, 'At least one book.').max(50) }),
  })
  .partial();

instituteRouter.patch('/', requirePermission('workspace:update'), async (req, res) => {
  const input = parse(instituteSchema, req.body);
  const workspace = req.workspace!;
  if (input.years) {
    if (input.years.some((y) => y.end <= y.start)) throw invalid('years', 'A year must end after it starts.');
    if (input.years.filter((y) => y.current).length > 1) throw invalid('years', 'Only one year can be the current one.');
    if (new Set(input.years.map((y) => y.name.toLowerCase())).size !== input.years.length) throw invalid('years', 'Two years have the same name.');
  }
  if (input.terms?.some((y) => y.end <= y.start)) throw invalid('terms', 'A term must end after it starts.');
  if (input.grades) {
    input.grades.sort((a, b) => b.from - a.from);
    if (input.grades.at(-1)!.from !== 0) throw invalid('grades', 'The lowest grade must start at 0%.');
    if (new Set(input.grades.map((g) => g.from)).size !== input.grades.length) throw invalid('grades', 'Two grades start at the same percentage.');
  }
  const before = instituteOf(workspace);
  const { years, terms, services, admission, ...fields } = input;
  // What nobody chose stays open, so it still follows the kind of institute.
  const chosen = Object.fromEntries(SERVICES.map((k) => [k, services?.[k] ?? workspace.institute?.services?.[k] ?? null]));
  const withId = <T extends { id?: string | undefined }>({ id, ...y }: T) => ({ ...y, _id: id ? new Types.ObjectId(id) : new Types.ObjectId() });
  const old = workspace.institute?.admission;
  const rules = { minAge: old?.minAge ?? null, needConsent: old?.needConsent ?? false, refundDays: old?.refundDays ?? 10, refundKeep: old?.refundKeep ?? 0, ...admission };
  const next = { ...before, ...fields, services: chosen, admission: rules, years: (years ?? before.years).map(withId), terms: (terms ?? before.terms).map(withId) };
  workspace.set('institute', next);
  await workspace.save();
  if (input.newUi && !before.newUi) await addAdmissionStages(workspace._id);
  await audit(req, { workspaceId: workspace._id, action: 'education.institute_updated', targetType: 'workspace', targetId: workspace.id as string, metadata: { before, after: input } });
  changed(req);
  res.json({ institute: instituteOf(workspace) });
});

const branchSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), address: z.string().trim().max(500).default(''), phone: z.string().trim().max(30).default('') });
const taken = (err: unknown): never => {
  if ((err as { code?: number }).code === 11000) throw conflict('BRANCH_EXISTS', 'There is already a branch with this name.');
  throw err;
};
branchRouter.post('/', requirePermission('workspace:update'), async (req, res) => {
  const input = parse(branchSchema, req.body);
  await listBranches(req.workspace!._id);
  const branch = (await Branch.create({ ...input, workspaceId: req.workspace!._id }).catch(taken)) as BranchDoc;
  await audit(req, { workspaceId: branch.workspaceId, action: 'education.branch_created', targetType: 'branch', targetId: branch.id as string, metadata: { name: branch.name } });
  changed(req);
  res.status(201).json({ branch: serialize(branch) });
});
async function load(req: Request): Promise<BranchDoc> {
  const branch = await Branch.findOne({ _id: objectId(req.params.branchId, 'Branch'), workspaceId: req.workspace!._id });
  if (!branch) throw notFound('Branch not found.');
  return branch;
}
branchRouter.patch('/:branchId', requirePermission('workspace:update'), async (req, res) => {
  const input = parse(branchSchema.partial().extend({ active: z.boolean().optional() }), req.body);
  const branch = await load(req);
  if (branch.isMain && input.active === false) throw conflict('MAIN_BRANCH', 'The main branch is always active.');
  for (const key of Object.keys(req.body as object) as (keyof typeof input)[]) if (input[key] !== undefined) branch.set(key, input[key]);
  await branch.save().catch(taken);
  await audit(req, { workspaceId: branch.workspaceId, action: 'education.branch_updated', targetType: 'branch', targetId: branch.id as string, metadata: { name: branch.name, active: branch.active } });
  changed(req);
  res.json({ branch: serialize(branch) });
});
branchRouter.delete('/:branchId', requirePermission('workspace:update'), async (req, res) => {
  const branch = await load(req);
  const workspaceId = branch.workspaceId;
  if (branch.isMain) throw conflict('MAIN_BRANCH', 'The main branch cannot be deleted.');
  const where = { workspaceId, branchId: branch._id };
  const used = (await Promise.all([Vehicle.exists(where), TransportRoute.exists(where), Book.exists(where), HostelRoom.exists(where), Visitor.exists(where), Batch.exists(where), Student.exists(where), Enquiry.exists(where), WorkspaceMember.exists({ workspaceId, branchIds: branch._id }), Invitation.exists({ workspaceId, branchIds: branch._id, acceptedAt: null, revokedAt: null })])).some(Boolean);
  if (used) throw conflict('BRANCH_IN_USE', 'This branch has batches, students, enquiries, people or school services. Turn it off instead.');
  await Branch.deleteOne({ _id: branch._id, workspaceId });
  await audit(req, { workspaceId, action: 'education.branch_deleted', targetType: 'branch', targetId: branch.id as string, metadata: { name: branch.name } });
  changed(req);
  res.status(204).end();
});
