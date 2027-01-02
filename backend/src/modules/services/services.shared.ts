import type { Request, RequestHandler } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { conflict } from '../../lib/errors.js';
import { assertFeature } from '../billing/billing.service.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { byId, daySchema, invalid, studentScope } from '../education/access.js';
import { Batch, Enrolment, Student } from '../education/education.model.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { createInvoice, dayIn } from '../fees/fees.service.js';
import { instituteOf, type ServiceKey } from '../workspaces/workspace.model.js';

/** A service that is switched off answers nothing, whoever asks. */
export const serviceOn =
  (key: ServiceKey): RequestHandler =>
  (req, _res, next) => {
    if (!instituteOf(req.workspace!).services[key]) throw conflict('SERVICE_OFF', 'This service is switched off. The owner can switch it on in Settings > Institute.');
    next();
  };

export const PAGE = 50;
export const pageSchema = z.coerce.number().int().min(1).max(10_000).default(1);
export const searchSchema = z.string().trim().max(100).default('');
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');
export const pagesOf = (total: number) => Math.max(1, Math.ceil(total / PAGE));
export const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;

export function phoneOf(req: Request, field: string, raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const phone = normalizePhone(raw, req.workspace!.country);
  if (!phone) throw invalid(field, 'Enter a valid phone number.');
  return phone;
}

export interface Person {
  id: string;
  name: string;
  number: number | null;
  batch: string;
  /** Still studies here. Somebody who left may hold a seat, a bed or a book. */
  active: boolean;
}
/** Names of students for a list. Only what a driver's list or a library card needs. */
export async function peopleOf(workspaceId: Types.ObjectId, ids: Types.ObjectId[]): Promise<(id: Types.ObjectId) => Person> {
  const [students, enrolled] = await Promise.all([Student.find({ workspaceId, _id: { $in: ids } }).select('name number status archivedAt').lean(), Enrolment.find({ workspaceId, studentId: { $in: ids }, status: 'active', batchId: { $ne: null } }).select('studentId batchId').lean()]);
  const batches = byId(await Batch.find({ workspaceId, _id: { $in: enrolled.map((e) => e.batchId) } }).select('name').lean());
  const of = byId(students);
  const inBatches = new Map<string, string[]>();
  for (const e of enrolled) inBatches.set(String(e.studentId), [...(inBatches.get(String(e.studentId)) ?? []), batches.get(String(e.batchId))?.name ?? '']);
  return (id) => {
    const s = of.get(String(id));
    return { id: String(id), name: s?.name ?? 'Deleted student', number: s?.number ?? null, batch: (inBatches.get(String(id)) ?? []).filter(Boolean).join(', '), active: !!s && s.status === 'active' && !s.archivedAt };
  };
}
export async function activeStudent(req: Request, id: string) {
  const s = await Student.findOne({ ...studentScope(req), workspaceId: req.workspace!._id, _id: id, status: 'active', archivedAt: null });
  if (!s) throw invalid('studentId', 'Choose an active student.');
  return s;
}

// ---- Monthly fees ----

export const billSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month.'), dueDate: daySchema, /** Only count, make nothing. */ preview: z.boolean().default(false) });
const monthName = (m: string) => new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));

/**
 * One bill per student and month through the normal fee ledger. The key holds the month, so pressing the
 * button again, or after somebody joined late, bills only those who have no bill for that month yet.
 */
export async function billMonth(req: Request, service: 'transport' | 'hostel', head: string, list: { studentId: Types.ObjectId; fee: number }[], input: z.infer<typeof billSchema>) {
  const ws = req.workspace!;
  const workspaceId = ws._id;
  await assertFeature(workspaceId, 'fees');
  if (input.month > dayIn(ws.timezone).slice(0, 7) && Date.parse(`${input.month}-01`) - Date.now() > 370 * 86_400_000) throw invalid('month', 'Choose a month within one year.');
  const students = byId(await Student.find({ workspaceId, _id: { $in: list.map((l) => l.studentId) }, status: 'active', archivedAt: null }));
  const keyOf = (id: unknown) => `${service}:${input.month}:${String(id)}`;
  const have = new Set(await FeeInvoice.distinct('batchKey', { workspaceId, batchKey: { $in: list.map((l) => keyOf(l.studentId)) } }));
  const here = list.filter((l) => students.has(String(l.studentId)));
  const free = here.filter((l) => l.fee <= 0).length;
  const todo = here.filter((l) => l.fee > 0 && !have.has(keyOf(l.studentId)));
  const already = here.filter((l) => l.fee > 0).length - todo.length;
  const amount = todo.reduce((n, l) => n + l.fee, 0);
  if (input.preview) return { count: todo.length, amount, already, free };
  let created = 0;
  for (const l of todo) {
    const s = students.get(String(l.studentId))!;
    const title = `${head} ${monthName(input.month)}`;
    try {
      await createInvoice(ws, { subjectType: 'student', subjectId: s._id, subjectName: s.name, contactId: s.contactId, title, items: [{ name: title, quantity: 1, price: l.fee }], dueDate: input.dueDate, head, batchKey: keyOf(s._id), by: req.user!.name, userId: req.user!._id });
      created++;
    } catch (err) {
      if (!isDuplicate(err)) throw err;
    }
  }
  return { count: created, amount, already, free };
}
