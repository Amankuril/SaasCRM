import type { Types } from 'mongoose';
import { conflict, notFound } from '../../lib/errors.js';
import { wrap, writePdf, type PdfText } from '../../lib/pdf.js';
import { formatMoney } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice, type FeeInvoiceDoc } from '../fees/fees.model.js';
import { assertNoDebit, balanceOf, cancelInvoice, dayIn, dayLabel, editInvoice, recordRefund, type MoneyIn } from '../fees/fees.service.js';
import { sendPdfFile } from '../fees/receipt.service.js';
import { sendPanelMessage, type SendResult } from '../panel/panel.messages.js';
import { addDays, daysBetween } from '../reminders/schedule.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { invalid } from './access.js';
import { endEnrolment } from './admission.service.js';
import { Batch, Course, Enrolment, Student, type EnrolmentDoc } from './education.model.js';
import { Settlement, type SettlementDoc } from './settlement.model.js';

export interface FigureInput {
  leftOn: string;
  /** The last day the fee was for. Default: the end of the batch. */
  endsOn?: string;
  /** The fee of the whole course. Default: its bills. */
  fee?: number;
  /** Kept by the institute whatever happens, such as a registration charge. */
  keep?: number;
}
export const courseBills = (workspaceId: Types.ObjectId, enrolmentId: Types.ObjectId) => FeeInvoice.find({ workspaceId, sourceId: enrolmentId, status: { $ne: 'cancelled' } }).sort({ dueDate: 1, _id: 1 });

/** Fee for the days used, out of what was paid: the rest goes back. Nothing is changed here. */
export async function figures(ws: WorkspaceDoc, e: EnrolmentDoc, input: FigureInput) {
  const workspaceId = ws._id;
  const [bills, batch] = await Promise.all([courseBills(workspaceId, e._id), e.batchId ? Batch.findOne({ _id: e.batchId, workspaceId }).select('endDate').lean() : null]);
  const endsOn = input.endsOn ?? batch?.endDate ?? null;
  const lateFee = bills.reduce((n, b) => n + b.lateFee, 0);
  const billed = bills.reduce((n, b) => n + b.total, 0) - lateFee;
  const fee = input.fee ?? billed;
  const keep = input.keep ?? instituteOf(ws).admission.refundKeep;
  const paid = bills.reduce((n, b) => n + b.paid - b.refunded, 0);
  if (endsOn && endsOn < e.startedOn) throw invalid('endsOn', 'The course cannot end before it started.');
  const totalDays = endsOn ? daysBetween(e.startedOn, endsOn) + 1 : 0;
  const usedDays = Math.min(totalDays, Math.max(0, daysBetween(e.startedOn, input.leftOn) + 1));
  const used = totalDays ? Math.round((fee * usedDays) / totalDays) : 0;
  const rest = paid - used - keep - lateFee;
  return { startedOn: e.startedOn, endsOn, leftOn: input.leftOn, totalDays, usedDays, fee, billed, lateFee, paid, used, keep, refund: endsOn ? Math.max(0, rest) : 0, owed: endsOn ? Math.max(0, -rest) : 0 };
}

/** The money goes back on the latest bills first. */
function share(bills: FeeInvoiceDoc[], amount: number) {
  const shares: { invoiceId: Types.ObjectId; amount: number }[] = [];
  let left = amount;
  for (const b of [...bills].reverse()) {
    const part = Math.min(left, b.paid - b.refunded);
    if (part > 0) shares.push({ invoiceId: b._id, amount: part });
    left -= Math.max(0, part);
  }
  if (left > 0) throw invalid('amount', 'You can give back at most what was paid.');
  return shares;
}
const line = (text: string, by: string | null) => ({ at: new Date(), text, by });

/** Ends the course, drops what is no longer owed and fixes the amount to give back. Every step is safe to repeat. */
export async function confirmSettlement(ws: WorkspaceDoc, s: SettlementDoc, by: string): Promise<SettlementDoc> {
  const workspaceId = ws._id;
  if (s.status !== 'asked') throw conflict('ALREADY_DECIDED', 'This was already answered.');
  const e = await Enrolment.findOne({ _id: s.enrolmentId, workspaceId });
  if (!e) throw notFound('Course not found.');
  const bills = await courseBills(workspaceId, e._id);
  const shares = share(bills, s.amount);
  const open = bills.filter((b) => balanceOf(b) > 0);
  for (const b of open) await assertNoDebit(workspaceId, b._id, 'close it');
  if (e.status === 'active') await endEnrolment(ws, e, 'left', s.reason, by);
  let owed = s.amount ? 0 : s.owed;
  for (const b of open) {
    const stays = Math.min(owed, balanceOf(b));
    owed -= stays;
    const total = b.paid + stays;
    if (total === b.total) continue;
    if (!total) await cancelInvoice(workspaceId, b, by);
    else {
      const lateFee = Math.min(b.lateFee, total);
      await editInvoice(workspaceId, b, { lateFee, discount: b.subtotal + lateFee - total, reason: 'Left the course' }, by);
    }
  }
  const next = await Settlement.findOneAndUpdate({ _id: s._id, workspaceId, status: 'asked' }, { $set: { status: s.amount ? 'due' : 'settled', shares }, $push: { history: line(s.amount ? `Approved: ${formatMoney(s.amount, ws.currency)} to give back by ${dayLabel(s.dueBy)}` : 'Approved: nothing to give back', by) } }, { new: true });
  if (!next) throw conflict('ALREADY_DECIDED', 'This was already answered.');
  return next;
}

/** Another amount was agreed with the family. */
export async function changeAmount(ws: WorkspaceDoc, s: SettlementDoc, amount: number, note: string, by: string): Promise<SettlementDoc> {
  const workspaceId = ws._id;
  if (!['asked', 'due', 'settled'].includes(s.status)) throw conflict('ALREADY_PAID', 'This money was already given back.');
  const shares = share(await courseBills(workspaceId, s.enrolmentId), amount);
  const next = await Settlement.findOneAndUpdate({ _id: s._id, workspaceId, status: s.status, amount: s.amount }, { $set: { amount, ...(s.status === 'asked' ? {} : { shares, status: amount ? 'due' : 'settled' }) }, $push: { history: line(`Amount changed from ${formatMoney(s.amount, ws.currency)} to ${formatMoney(amount, ws.currency)}: ${note}`, by) } }, { new: true });
  if (!next) throw conflict('TRY_AGAIN', 'This was just changed by someone else. Reload and try again.');
  return next;
}

/** Records that the institute gave the money back. A run that stopped halfway goes on from there. */
export async function paySettlement(ws: WorkspaceDoc, s: SettlementDoc, input: Pick<MoneyIn, 'method' | 'reference' | 'day'>, by: string): Promise<SettlementDoc> {
  const workspaceId = ws._id;
  const day = input.day ?? dayIn(ws.timezone);
  const held = await Settlement.findOneAndUpdate({ _id: s._id, workspaceId, status: { $in: ['due', 'paying'] } }, { $set: { status: 'paying' } }, { new: true });
  if (!held) throw conflict('NOTHING_TO_PAY', 'There is nothing to give back here.');
  for (const part of held.shares) {
    const bill = await FeeInvoice.findOne({ _id: part.invoiceId, workspaceId });
    if (!bill) throw notFound('Bill not found.');
    await recordRefund(ws, bill, { amount: part.amount, method: input.method, reference: input.reference ?? '', note: `Left ${held.course}`, day, key: `settle:${held.id as string}:${String(part.invoiceId)}`, by });
  }
  const done = await Settlement.findOneAndUpdate({ _id: s._id, workspaceId, status: 'paying' }, { $set: { status: 'paid', paidOn: day, method: input.method, reference: input.reference ?? '' }, $push: { history: line(`Gave back ${formatMoney(held.amount, ws.currency)} (${input.method})`, by) } }, { new: true });
  return done ?? (await Settlement.findOne({ _id: s._id, workspaceId }))!;
}

/** Tells the family the result, with the account as a PDF when their chat is open. */
export async function tellSettlement(ws: WorkspaceDoc, s: SettlementDoc): Promise<SendResult> {
  const workspaceId = ws._id;
  const student = await Student.findOne({ _id: s.studentId, workspaceId }).select('contactId').lean();
  const contact = student ? await Contact.findOne({ _id: student.contactId, workspaceId }) : null;
  const money = (n: number) => formatMoney(n, ws.currency);
  const paid = s.status === 'paid';
  const key = `settlement:${s.id as string}:${paid ? 'paid' : s.amount}`;
  const r = paid
    ? await sendPanelMessage(ws, contact, 'refund_paid', { student: s.studentName, amount: money(s.amount), method: s.method ?? '', date: dayLabel(s.paidOn!), reference: s.reference || '-', business: ws.name }, key)
    : await sendPanelMessage(ws, contact, 'refund_ready', { student: s.studentName, course: s.course, used: money(s.used + s.keep + s.lateFee), paid: money(s.paid), refund: money(s.amount), date: dayLabel(s.dueBy), business: ws.name }, key);
  if (r.sent) {
    await Settlement.updateOne({ _id: s._id, workspaceId }, { $set: { toldAt: new Date() } });
    await sendPdfFile(ws, contact!, { data: () => settlementPdf(ws, s), fileName: settlementFileName(s), caption: `Fee account of ${s.studentName}` }, `${key}:file`);
  }
  return r;
}

export const settlementFileName = (s: SettlementDoc) => `fee-account-${s.studentName.replace(/[^\w-]+/g, '-').slice(0, 40)}.pdf`;
/** How the amount was worked out, for the family. */
export function settlementPdf(ws: WorkspaceDoc, s: SettlementDoc): Buffer {
  const money = (n: number) => formatMoney(n, ws.currency);
  const place = instituteOf(ws);
  const t: PdfText[] = [];
  const lines: { y: number }[] = [];
  let y = 60;
  for (const l of wrap(ws.name, 420, 18).slice(0, 2)) {
    t.push({ x: 50, y, text: l, size: 18, bold: true });
    y += 22;
  }
  for (const l of [...wrap(place.address, 480, 9).slice(0, 3), [place.phone, place.email].filter(Boolean).join('   ')].filter(Boolean)) {
    t.push({ x: 50, y, text: l, size: 9, grey: true });
    y += 13;
  }
  lines.push({ y: y + 8 });
  y += 36;
  t.push({ x: 50, y, text: 'FEE ACCOUNT ON LEAVING', size: 13, bold: true });
  y += 26;
  const row = (label: string, value: string, bold = false) => {
    const parts = wrap(value, 300);
    t.push({ x: 50, y, text: label, grey: !bold, bold });
    for (const [i, part] of (parts.length ? parts : ['-']).entries()) t.push({ x: 260, y: y + i * 14, text: part, bold });
    y += 18 + Math.max(0, parts.length - 1) * 14;
  };
  row('Student', s.studentName, true);
  row('Course', s.course);
  row('Course period', `${dayLabel(s.startedOn)} to ${dayLabel(s.endsOn)} (${s.totalDays} days)`);
  row('Last day', dayLabel(s.leftOn));
  row('Reason', s.reason);
  lines.push({ y });
  y += 22;
  row('Fee of the course', money(s.fee));
  row(`Used: ${s.usedDays} of ${s.totalDays} days`, money(s.used));
  if (s.keep) row('Charge not returned', money(s.keep));
  if (s.lateFee) row('Late fee', money(s.lateFee));
  row('Paid by the family', money(s.paid));
  lines.push({ y });
  y += 22;
  if (s.amount !== s.refund) row('By the calculation', money(s.refund));
  if (s.owed && !s.amount) row('Still to be paid', money(s.owed), true);
  else row(s.status === 'paid' ? 'Given back' : 'To be given back', money(s.amount), true);
  if (s.status === 'paid') row('On', `${dayLabel(s.paidOn!)}${s.reference ? `, reference ${s.reference}` : ''}`);
  else if (s.amount) row('By', dayLabel(s.dueBy));
  y += 14;
  t.push({ x: 50, y, text: 'Fee for the days used = fee of the course x days used / days of the course. The rest of what was paid is given back.', size: 8, grey: true });
  return writePdf(`Fee account ${s.studentName}`, t, lines);
}

/** Starts the account. Nothing else changes until it is approved. */
export async function openSettlement(ws: WorkspaceDoc, e: EnrolmentDoc, input: FigureInput & { amount?: number; reason: string; note: string }, by: string): Promise<SettlementDoc> {
  const workspaceId = ws._id;
  const f = await figures(ws, e, input);
  if (!f.endsOn) throw invalid('endsOn', 'Enter the last day of the course: the fee is divided over its days.');
  if (input.fee === undefined && !f.fee) throw conflict('NO_BILLS', 'There are no bills for this course, so there is nothing to work out.');
  const amount = input.amount ?? f.refund;
  if (amount > f.paid) throw invalid('amount', 'You can give back at most what was paid.');
  if (amount !== f.refund && !input.note) throw invalid('note', 'Say why the amount is not the one worked out.');
  const [student, course] = await Promise.all([Student.findOne({ _id: e.studentId, workspaceId }).select('name').lean(), Course.findOne({ _id: e.courseId, workspaceId }).select('name').lean()]);
  const { billed: _, endsOn, ...rest } = f;
  try {
    return await Settlement.create({
      ...rest,
      endsOn,
      amount,
      workspaceId,
      studentId: e.studentId,
      enrolmentId: e._id,
      studentName: student?.name ?? 'Student',
      course: course?.name ?? 'Course',
      reason: input.reason,
      dueBy: addDays(dayIn(ws.timezone), instituteOf(ws).admission.refundDays),
      history: [line(`Worked out: ${formatMoney(f.refund, ws.currency)}${amount !== f.refund ? `, agreed: ${formatMoney(amount, ws.currency)} (${input.note})` : ''}`, by)],
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw conflict('SETTLEMENT_EXISTS', 'The account of this course was already made. Open it under Fees, Refunds.');
    throw err;
  }
}

export const toPublicSettlement = (s: SettlementDoc, today: string) => ({
  id: s.id as string,
  studentId: String(s.studentId),
  enrolmentId: String(s.enrolmentId),
  studentName: s.studentName,
  course: s.course,
  status: s.status === 'paying' ? ('due' as const) : s.status,
  startedOn: s.startedOn,
  endsOn: s.endsOn,
  leftOn: s.leftOn,
  totalDays: s.totalDays,
  usedDays: s.usedDays,
  fee: s.fee,
  lateFee: s.lateFee,
  paid: s.paid,
  used: s.used,
  keep: s.keep,
  refund: s.refund,
  amount: s.amount,
  owed: s.owed,
  reason: s.reason,
  dueBy: s.dueBy,
  late: ['due', 'paying'].includes(s.status) && s.dueBy < today,
  paidOn: s.paidOn ?? null,
  method: s.method ?? null,
  reference: s.reference,
  toldAt: s.toldAt ?? null,
  history: s.history.map((h) => ({ at: h.at, text: h.text, by: h.by ?? null })),
});
