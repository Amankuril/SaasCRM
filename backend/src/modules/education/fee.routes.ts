import { Router, type Request } from 'express';
import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { z } from 'zod';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { createInvoice } from '../fees/fees.service.js';
import { branchLimit, changed, daySchema, idSchema, invalid, loadBatch, loadCourse, moneySchema, studentScope } from './access.js';
import { Enrolment, Student } from './education.model.js';

/** What the institute charges for: tuition, transport, exam... With a usual amount, so a bill takes two taps. */
export const FREQUENCIES = { once: 0, monthly: 1, quarterly: 3, annual: 12 } as const;
type Frequency = keyof typeof FREQUENCIES;
const headSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    amount: { type: Number, default: 0, min: 0 },
    frequency: { type: String, enum: Object.keys(FREQUENCIES), default: 'once' },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
headSchema.plugin(tenantScoped);
headSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
type HeadDoc = HydratedDocument<InferSchemaType<typeof headSchema>>;
export const FeeHead = model('FeeHead', headSchema);

/** Offered when there are none yet. Nothing is created until somebody chooses them. */
const SUGGESTED: { name: string; frequency: Frequency }[] = [
  { name: 'Admission fee', frequency: 'once' },
  { name: 'Tuition fee', frequency: 'monthly' },
  { name: 'Exam fee', frequency: 'once' },
  { name: 'Transport fee', frequency: 'monthly' },
  { name: 'Hostel fee', frequency: 'monthly' },
  { name: 'Library fee', frequency: 'annual' },
  { name: 'Annual fee', frequency: 'annual' },
  { name: 'Other', frequency: 'once' },
];
const view = (h: HeadDoc) => ({ id: h.id as string, name: h.name, amount: h.amount, frequency: h.frequency, active: h.active });
const bodySchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), amount: moneySchema, frequency: z.enum(['once', 'monthly', 'quarterly', 'annual']), active: z.boolean() });
const unique = (err: unknown): never => {
  throw (err as { code?: number }).code === 11000 ? invalid('name', 'You already have this one.') : err;
};

export const feeHeadRouter = Router({ mergeParams: true });
feeHeadRouter.get('/', requirePermission('fees:view'), async (req, res) => {
  const heads = await FeeHead.find({ workspaceId: req.workspace!._id }).sort({ active: -1, name: 1 });
  const have = new Set(heads.map((h) => h.name.toLowerCase()));
  res.json({ heads: heads.map(view), suggested: SUGGESTED.filter((s) => !have.has(s.name.toLowerCase())) });
});
feeHeadRouter.post('/', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(bodySchema.partial().extend({ name: bodySchema.shape.name }), req.body);
  const h = await FeeHead.create({ ...input, workspaceId: req.workspace!._id }).catch(unique);
  changed(req);
  res.status(201).json({ head: view(h as HeadDoc) });
});
feeHeadRouter.patch('/:headId', requirePermission('fees:manage'), async (req, res) => {
  const h = await FeeHead.findOneAndUpdate({ _id: objectId(req.params.headId, 'Fee'), workspaceId: req.workspace!._id }, { $set: parse(bodySchema.partial(), req.body) }, { new: true }).catch(unique);
  if (!h) throw notFound('Fee not found.');
  changed(req);
  res.json({ head: view(h as HeadDoc) });
});

// ---- bills for a whole batch or class ----

/** The same day some months later: 31 January → 28 February. */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
const MONTH = (day: string) => new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

const billSchema = z
  .object({
    headId: idSchema,
    title: z.string().trim().max(150).default(''),
    amount: moneySchema.min(1, 'Enter an amount.'),
    dueDate: daySchema,
    /** How many periods of a monthly, quarterly or yearly fee to bill at once. */
    times: z.number().int().min(1).max(12).default(1),
    batchId: idSchema.optional(),
    courseId: idSchema.optional(),
    studentIds: z.array(idSchema).max(1000).optional(),
    /** Made once per form: pressing the button twice, or again after a broken connection, bills nobody twice. */
    key: z.string().min(8).max(80),
  })
  .refine((v) => [v.batchId, v.courseId, v.studentIds?.length].filter(Boolean).length === 1, { path: ['batchId'], message: 'Choose a batch, a course or students.' });

async function who(req: Request, input: Pick<z.infer<typeof billSchema>, 'batchId' | 'courseId' | 'studentIds'>) {
  const workspaceId = req.workspace!._id;
  let ids: Types.ObjectId[];
  if (input.studentIds?.length) ids = input.studentIds.map((i) => new Types.ObjectId(i));
  else {
    if (input.batchId) await loadBatch(req, input.batchId);
    else await loadCourse(req, input.courseId);
    ids = await Enrolment.distinct('studentId', { workspaceId, status: 'active', ...(input.batchId ? { batchId: new Types.ObjectId(input.batchId) } : { courseId: new Types.ObjectId(input.courseId) }) });
  }
  return Student.find({ ...studentScope(req), ...branchLimit(req), workspaceId, _id: { $in: ids }, status: 'active' }).sort({ name: 1 });
}

export const feeBillRouter = Router({ mergeParams: true });
feeBillRouter.post('/', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(billSchema, req.body);
  const workspaceId = req.workspace!._id;
  await assertFeature(workspaceId, 'fees');
  const head = await FeeHead.findOne({ _id: input.headId, workspaceId, active: true });
  if (!head) throw invalid('headId', 'Choose a fee from the list.');
  const step = FREQUENCIES[head.frequency as Frequency];
  if (input.times > 1 && !step) throw invalid('times', 'This fee is charged once.');
  const students = await who(req, input);
  if (!students.length) throw conflict('NO_STUDENTS', 'There are no active students here.');
  let created = 0;
  let already = 0;
  for (const s of students) {
    for (let i = 0; i < input.times; i++) {
      const dueDate = addMonths(input.dueDate, i * step);
      const batchKey = `bulk:${input.key}:${s.id as string}:${i}`;
      if (await FeeInvoice.exists({ workspaceId, batchKey })) {
        already++;
        continue;
      }
      const title = `${input.title || head.name}${step ? ` ${MONTH(dueDate)}` : ''}`;
      try {
        await createInvoice(req.workspace!, { subjectType: 'student', subjectId: s._id, subjectName: s.name, contactId: s.contactId, title, items: [{ name: title, quantity: 1, price: input.amount }], dueDate, head: head.name, batchKey, by: req.user!.name, userId: req.user!._id });
        created++;
      } catch (err) {
        if ((err as { code?: number }).code !== 11000) throw err;
        already++;
      }
    }
  }
  await audit(req, { workspaceId, action: 'education.fees_billed', targetType: 'fee_head', targetId: head.id as string, metadata: { students: students.length, created, amount: input.amount } });
  changed(req);
  res.status(201).json({ students: students.length, created, already });
});
/** Who would be billed, before anything is made. */
feeBillRouter.post('/preview', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(z.object({ batchId: idSchema.optional(), courseId: idSchema.optional(), studentIds: z.array(idSchema).max(1000).optional() }), req.body);
  if (!input.batchId && !input.courseId && !input.studentIds?.length) throw invalid('batchId', 'Choose a batch, a course or students.');
  const students = await who(req, input);
  res.json({ count: students.length, students: students.slice(0, 200).map((s) => ({ id: s.id as string, name: s.name, number: s.number })) });
});
