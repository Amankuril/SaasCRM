import { Types } from 'mongoose';
import { AppError, conflict } from '../../lib/errors.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { createInvoice, dayIn, nextNumber } from '../fees/fees.service.js';
import { Contact } from '../contacts/contact.model.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { invalid } from './access.js';
import { Admission, Batch, Course, Enrolment, Student, type AdmissionDoc, type BatchDoc, type CourseDoc, type EnrolmentDoc, type StudentDoc } from './education.model.js';

export interface FeePlan {
  /** Full fee before the discount. */
  fee: number;
  discount: number;
  discountReason: string;
  /** What the parent pays each time: together the fee minus the discount. */
  installments: { amount: number; dueDate: string }[];
}
export interface Actor {
  id: Types.ObjectId;
  name: string;
}

const LOCK_MS = 60_000;
const duplicate = (err: unknown) => (err as { code?: number }).code === 11000;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server's own check of a fee plan. Only people who manage fees may charge less than the course fee. */
export function checkPlan(plan: FeePlan, course: CourseDoc, mayDiscount: boolean): void {
  if (!mayDiscount && plan.discount > 0) throw new AppError(403, 'DISCOUNT_NOT_ALLOWED', 'You cannot give a discount here. Save it without one and ask the owner or an admin.');
  if (!mayDiscount && plan.fee !== course.fee) throw new AppError(403, 'DISCOUNT_NOT_ALLOWED', 'Only a manager, admin, accountant or the owner can change the course fee.');
  if (plan.fee <= 0) throw invalid('fee', 'This course has no fee. Admit without a fee plan.');
  if (plan.discount > plan.fee) throw invalid('discount', 'The discount is more than the fee.');
  if (plan.installments.reduce((n, i) => n + i.amount, 0) !== plan.fee - plan.discount) throw invalid('installments', 'The installments must add up to the fee after the discount.');
  if (plan.fee > plan.discount ? !plan.installments.length || plan.installments.some((i) => i.amount <= 0) : plan.installments.length > 1) throw invalid('installments', 'Every installment needs an amount.');
}

/** Frees seats kept by an admission that stopped half-way. */
async function freeStaleSeats(workspaceId: Types.ObjectId, batchId: Types.ObjectId): Promise<void> {
  const enrolled = await Enrolment.distinct('studentId', { workspaceId, batchId, status: 'active' });
  await Batch.updateOne({ _id: batchId, workspaceId }, { $pull: { seatHolders: { studentId: { $nin: enrolled }, at: { $lt: new Date(Date.now() - 2 * LOCK_MS) } } } });
}

/** Takes a seat if one is free. True when this call took it, false when the student already had it. */
export async function takeSeat(workspaceId: Types.ObjectId, batch: BatchDoc, studentId: Types.ObjectId): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const got = await Batch.updateOne(
      { _id: batch._id, workspaceId, status: 'active', 'seatHolders.studentId': { $ne: studentId }, $expr: { $lt: [{ $size: '$seatHolders' }, '$seats'] } },
      { $push: { seatHolders: { studentId, at: new Date() } } },
    );
    if (got.modifiedCount) return true;
    const now = await Batch.findOne({ _id: batch._id, workspaceId }).select('status seatHolders').lean();
    if (now?.status !== 'active') throw conflict('BATCH_CLOSED', 'This batch is closed. Choose another one.');
    if (now.seatHolders.some((s) => s.studentId.equals(studentId))) return false;
    if (!attempt) await freeStaleSeats(workspaceId, batch._id);
  }
  throw conflict('BATCH_FULL', `${batch.name} is full. Choose another batch or add seats.`);
}
export const releaseSeat = (workspaceId: Types.ObjectId, batchId: Types.ObjectId, studentId: Types.ObjectId) => Batch.updateOne({ _id: batchId, workspaceId }, { $pull: { seatHolders: { studentId } } });

/** One admission at a time per key; the second click waits for the first. */
async function withAdmission<T>(admission: AdmissionDoc, fn: () => Promise<T>): Promise<T> {
  const where = { _id: admission._id, workspaceId: admission.workspaceId };
  let until: Date | null = null;
  for (let i = 0; i < 100 && !until; i++) {
    const now = new Date();
    const mine = new Date(now.getTime() + LOCK_MS);
    if ((await Admission.updateOne({ ...where, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] }, { $set: { lockUntil: mine } })).modifiedCount) until = mine;
    else await pause(100);
  }
  if (!until) throw new AppError(503, 'BUSY', 'This admission is still being saved. Please try again in a minute.');
  try {
    return await fn();
  } finally {
    await Admission.updateOne({ ...where, lockUntil: until }, { $set: { lockUntil: null } });
  }
}

/** Makes the bills of the plan that do not exist yet. Only call while holding the admission. */
async function bill(workspace: WorkspaceDoc, enrolment: EnrolmentDoc, student: StudentDoc, actor: Actor): Promise<void> {
  if (enrolment.billed) return;
  const plan = enrolment.plan as FeePlan | null;
  if (plan) {
    const course = await Course.findOne({ _id: enrolment.courseId, workspaceId: workspace._id });
    const name = course?.name ?? 'Course';
    const made = new Set((await FeeInvoice.find({ workspaceId: workspace._id, sourceId: enrolment._id }).select('title').lean()).map((i) => i.title));
    const list = plan.installments.length ? plan.installments : [{ amount: 0, dueDate: enrolment.startedOn }];
    const net = plan.fee - plan.discount;
    let given = 0;
    for (const [i, part] of list.entries()) {
      const title = list.length === 1 ? `${name} fee` : `${name} fee, installment ${i + 1} of ${list.length}`;
      // The discount is spread over the installments; the last one takes the rounding.
      const discount = i === list.length - 1 ? plan.discount - given : Math.floor((plan.discount * part.amount) / net);
      given += discount;
      if (made.has(title)) continue;
      await createInvoice(workspace, { subjectType: 'student', subjectId: student._id, subjectName: student.name, contactId: student.contactId, title, items: [{ name: title, quantity: 1, price: part.amount + discount }], discount, dueDate: part.dueDate, sourceId: enrolment._id, by: actor.name, userId: actor.id });
    }
  }
  enrolment.billed = true;
  await Enrolment.updateOne({ _id: enrolment._id, workspaceId: workspace._id }, { $set: { billed: true } });
}

export interface AdmitInput {
  /** The same key continues the same admission. */
  key: string;
  course: CourseDoc;
  batch: BatchDoc | null;
  plan: FeePlan | null;
  startedOn: string;
  welcome: boolean;
  actor: Actor;
  /** An existing student (next course, renewal), or the details of a new one. */
  student: StudentDoc | { name: string; contactId: Types.ObjectId; guardianName?: string; guardianRelation?: string; phone?: string | null; birthDate?: string | null; address?: string; enquiryId?: Types.ObjectId | null; referredBy?: Types.ObjectId | null; branchId?: Types.ObjectId | null; gender?: 'male' | 'female' | 'other' | null; email?: string; rollNo?: string; emergencyName?: string; emergencyPhone?: string | null; importId?: Types.ObjectId | null };
}
export interface Admitted {
  student: StudentDoc;
  enrolment: EnrolmentDoc;
  /** False when this admission had already been made. */
  created: boolean;
  /** Null when no message was asked for. */
  message: SendResult | null;
}

/** Seat, student, enrolment, bills: in that order, each step safe to repeat. */
export async function admit(workspace: WorkspaceDoc, input: AdmitInput): Promise<Admitted> {
  const workspaceId = workspace._id;
  const { course, batch, actor } = input;
  const existing = input.student instanceof Student ? (input.student as StudentDoc) : null;
  const start = () => Admission.findOneAndUpdate({ workspaceId, key: input.key }, { $setOnInsert: { workspaceId, key: input.key, studentId: existing?._id ?? new Types.ObjectId(), enrolmentId: new Types.ObjectId() } }, { upsert: true, new: true });
  const admission = (await start().catch((err: unknown) => {
    if (duplicate(err)) return start();
    throw err;
  }))!;

  return withAdmission(admission, async () => {
    const { studentId, enrolmentId } = admission;
    const already = !!(await Admission.exists({ _id: admission._id, workspaceId, done: true }));
    let enrolment = await Enrolment.findOne({ _id: enrolmentId, workspaceId });
    if (!enrolment) {
      if (await Enrolment.exists({ workspaceId, studentId, courseId: course._id, status: 'active' })) throw conflict('ALREADY_IN_COURSE', `This student is already in ${course.name}.`);
      const took = batch ? await takeSeat(workspaceId, batch, studentId) : false;
      try {
        if (!existing && !(await Student.exists({ _id: studentId, workspaceId }))) {
          await Student.create({ ...input.student, _id: studentId, workspaceId, number: await nextNumber(workspaceId, 'edu_student'), joinedOn: input.startedOn, events: [{ at: new Date(), kind: 'event', text: `Admitted in ${course.name}${batch ? `, ${batch.name}` : ''}`, by: actor.name }] });
        }
        enrolment = await Enrolment.create({ _id: enrolmentId, workspaceId, studentId, courseId: course._id, batchId: batch?._id ?? null, startedOn: input.startedOn, plan: input.plan });
      } catch (err) {
        if (batch && took) await releaseSeat(workspaceId, batch._id, studentId);
        if (duplicate(err)) throw conflict('ALREADY_IN_COURSE', `This student is already in ${course.name}.`);
        throw err;
      }
      if (existing) await Student.updateOne({ _id: studentId, workspaceId }, { $set: { status: 'active' }, $push: { events: { at: new Date(), kind: 'event', text: `Joined ${course.name}${batch ? `, ${batch.name}` : ''}`, by: actor.name } } });
    }
    const student = (await Student.findOne({ _id: studentId, workspaceId }))!;
    await bill(workspace, enrolment, student, actor);
    await Admission.updateOne({ _id: admission._id, workspaceId }, { $set: { done: true } });

    let message: SendResult | null = null;
    if (!already && input.welcome) {
      const contact = await Contact.findOne({ _id: student.contactId, workspaceId });
      message = await sendPanelMessage(workspace, contact, 'welcome', { student: student.name, course: course.name, batch: batch?.name ?? 'to be confirmed', business: workspace.name }, `edu-welcome:${String(enrolmentId)}`);
    }
    return { student, enrolment, created: !already, message };
  });
}

/** Adds the fee plan later, for a student admitted without one. */
export async function addPlan(workspace: WorkspaceDoc, enrolment: EnrolmentDoc, plan: FeePlan, actor: Actor): Promise<void> {
  const workspaceId = workspace._id;
  const admission = await Admission.findOne({ workspaceId, enrolmentId: enrolment._id });
  if (!admission) throw conflict('NO_ADMISSION', 'This admission cannot be changed.');
  await withAdmission(admission, async () => {
    const saved = await Enrolment.findOneAndUpdate({ _id: enrolment._id, workspaceId, plan: null }, { $set: { plan, billed: false } }, { new: true });
    const now = saved ?? (await Enrolment.findOne({ _id: enrolment._id, workspaceId }))!;
    if (!saved && now.billed) throw conflict('HAS_PLAN', 'This student already has a fee plan. Change the bills under Fees.');
    await bill(workspace, now, (await Student.findOne({ _id: enrolment.studentId, workspaceId }))!, actor);
  });
}

export async function moveBatch(workspace: WorkspaceDoc, enrolment: EnrolmentDoc, to: BatchDoc, by: string): Promise<void> {
  const workspaceId = workspace._id;
  const from = enrolment.batchId ?? null;
  if (from && to._id.equals(from)) return;
  if (!to.courseId.equals(enrolment.courseId)) throw invalid('batchId', 'Choose a batch of the same course.');
  const took = await takeSeat(workspaceId, to, enrolment.studentId);
  const moved = await Enrolment.updateOne({ _id: enrolment._id, workspaceId, status: 'active', batchId: from }, { $set: { batchId: to._id } });
  if (!moved.modifiedCount) {
    // Someone else moved or ended it. Keep the seat only if they moved it to this same batch.
    if (took && !(await Enrolment.exists({ _id: enrolment._id, workspaceId, status: 'active', batchId: to._id }))) await releaseSeat(workspaceId, to._id, enrolment.studentId);
    throw conflict('ENROLMENT_CHANGED', 'This student was just changed by someone else. Reload and try again.');
  }
  if (from) await releaseSeat(workspaceId, from, enrolment.studentId);
  const old = from ? await Batch.findOne({ _id: from, workspaceId }).select('name').lean() : null;
  await Student.updateOne({ _id: enrolment.studentId, workspaceId }, { $push: { events: { at: new Date(), kind: 'event', text: old ? `Moved from ${old.name} to ${to.name}` : `Added to ${to.name}`, by } } });
}

/** Marks a course as completed, or the student as left. Bills are not touched. */
export async function endEnrolment(workspace: WorkspaceDoc, enrolment: EnrolmentDoc, as: 'completed' | 'left', reason: string, by: string): Promise<void> {
  const workspaceId = workspace._id;
  const { studentId } = enrolment;
  const ended = await Enrolment.findOneAndUpdate({ _id: enrolment._id, workspaceId, status: 'active' }, { $set: { status: as, endedOn: dayIn(workspace.timezone), endReason: reason } }, { new: true });
  if (!ended) return;
  if (ended.batchId) await releaseSeat(workspaceId, ended.batchId, studentId);
  const course = await Course.findOne({ _id: ended.courseId, workspaceId }).select('name').lean();
  const active = await Enrolment.exists({ workspaceId, studentId, status: 'active' });
  await Student.updateOne({ _id: studentId, workspaceId }, { ...(active ? {} : { $set: { status: as } }), $push: { events: { at: new Date(), kind: 'event', text: `${as === 'completed' ? 'Completed' : 'Left'} ${course?.name ?? 'the course'}${reason ? `: ${reason}` : ''}`, by } } });
}
