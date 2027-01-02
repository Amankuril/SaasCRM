import mongoose, { type Types } from 'mongoose';
import { conflict, notFound } from '../../lib/errors.js';
import { Appointment } from '../appointments/appointment.model.js';
import { MaterialOpen, Remark, Submission } from '../academics/academics.model.js';
import { Punch } from '../checkin/checkin.model.js';
import { LectureView } from '../learning/learning.model.js';
import { Attempt } from '../quiz/quiz.model.js';
import { Exam } from '../exams/exam.model.js';
import { deleteContactsData } from '../audience/audience.service.js';
import { Order } from '../commerce/commerce.model.js';
import { Contact } from '../contacts/contact.model.js';
import { Admission, Attendance, Batch, Enquiry, Enrolment, Student, Test } from '../education/education.model.js';
import { Settlement } from '../education/settlement.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { Message } from '../messages/message.model.js';
import { PrivateFile } from '../panel/panel.model.js';
import { deletePrivateFile } from '../panel/privateFile.service.js';
import { ClinicLead, Patient, PatientPackage, Visit } from '../practice/practice.model.js';
import { RmCall } from '../rmdialer/rm.model.js';
import { Certificate } from '../certificates/certificate.model.js';
import { HostelRoll, HostelStay, Loan, Rider, Visitor } from '../services/services.model.js';
import { Testimonial } from '../testimonials/testimonial.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { ParentConsent, PrivacySettings, type SubjectKind } from './privacy.model.js';

export interface ErasePlan {
  /** What stands in the way. Nothing is deleted while this is not empty. */
  blockers: string[];
  deletes: string[];
  keeps: string[];
}

/**
 * Collections that hold nothing but a contact's own history: deleted with the contact.
 * privacy.test.ts fails when a collection with a contactId is in none of these lists.
 */
export const DELETED_WITH_CONTACT = ['ContactEvent', 'ReminderLog', 'AutoReplyFire', 'FlowExecution', 'SequenceEnrollment', 'SequenceMessage', 'CampaignRecipient', 'FormSubmission', 'RmRecording', 'RmRemark', 'RmStatusChange', 'RmTransfer', 'RmPush', 'RmRuleRun', 'EduEnquiry', 'EduGuardian', 'ClinicLead', 'LeadEvent', 'LeadQuality', 'PanelLeadRun', 'PanelAutomationLog', 'ParentWordAsk', 'EduEventGuest'];
/** Kept without anything that says who it was: totals and reports stay right, and an import does not bring the person back. */
export const EMPTIED_WITH_CONTACT: Record<string, Record<string, unknown>> = {
  RmCall: { contactId: null, phoneE164: null, rawNumber: null, contactName: null, location: null, recordingUrl: null, outcomeNote: null, raw: null },
  FbLead: { contactId: null, fieldData: null, name: null, email: null, normalizedPhone: null, spamReason: null, qualityReason: null, aiDraft: null },
  GoogleAdsLead: { contactId: null, fields: [], name: null, email: null, phoneE164: null },
  SheetRow: { contactId: null, values: {} },
  Task: { contactId: null },
};
/** Deleted by deleteContactsData (and past appointments below), or records of money and people that stay. */
export const HANDLED_ELSEWHERE = ['Message', 'MessageMedia', 'ConversationNote', 'Conversation', 'FollowUp', 'AiCall', 'AiCallConsent', 'Appointment', 'Order', 'FeeInvoice', 'FeeMandate', 'RmPaidClient', 'EduStudent', 'Patient', 'Visit'];

const OPEN = { status: { $in: ['open', 'partial'] } };
const count = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);

async function moneyOf(workspaceId: Types.ObjectId, subjectId: Types.ObjectId) {
  const q = { workspaceId, subjectId };
  const [open, bills, payments, autopay] = await Promise.all([FeeInvoice.countDocuments({ ...q, ...OPEN }), FeeInvoice.countDocuments(q), FeePayment.countDocuments(q), mongoose.models.FeeMandate?.exists({ ...q, liveKey: { $type: 'string' } }) ?? null]);
  return {
    blockers: [...(open ? [`${open} ${open === 1 ? 'bill is' : 'bills are'} still open. Collect or cancel ${open === 1 ? 'it' : 'them'} first.`] : []), ...(autopay ? ['AutoPay is still on. Cancel it first.'] : [])],
    keeps: bills || payments ? [`${[...count(bills, 'bill'), ...count(payments, 'payment')].join(' and ')}, with the name on them, for your accounts`] : [],
  };
}

export async function planErase(workspace: WorkspaceDoc, kind: SubjectKind, subjectId: Types.ObjectId): Promise<ErasePlan> {
  const workspaceId = workspace._id;
  if (kind === 'contact') {
    const q = { workspaceId, contactId: subjectId };
    if (!(await Contact.exists({ workspaceId, _id: subjectId }))) throw notFound('Contact not found.');
    const [students, patients, upcoming, openOrders, orders, messages, calls, billed] = await Promise.all([
      Student.countDocuments(q),
      Patient.countDocuments(q),
      Appointment.countDocuments({ ...q, startAt: { $gt: new Date() }, status: { $nin: ['cancelled'] } }),
      Order.countDocuments({ ...q, status: { $nin: ['delivered', 'cancelled'] } }),
      Order.countDocuments(q),
      Message.countDocuments(q),
      RmCall.countDocuments(q),
      FeeInvoice.exists(q),
    ]);
    return {
      blockers: [
        ...(students ? [`${count(students, 'student')[0]} on this number. Delete ${students === 1 ? 'that record' : 'those records'} first.`] : []),
        ...(patients ? [`${count(patients, 'patient')[0]} on this number. Delete ${patients === 1 ? 'that record' : 'those records'} first.`] : []),
        ...(upcoming ? [`${count(upcoming, 'upcoming appointment')[0]}. Cancel ${upcoming === 1 ? 'it' : 'them'} first.`] : []),
        ...(openOrders ? [`${count(openOrders, 'open order')[0]}. Finish or cancel ${openOrders === 1 ? 'it' : 'them'} first.`] : []),
      ],
      deletes: ['Name, number and all details', ...count(messages, 'message'), 'Team notes, follow-ups, forms, enquiries and past appointments', ...(calls ? [`Name, number and recording links of ${count(calls, 'call')[0]}`] : [])],
      keeps: [...(orders ? [`${count(orders, 'order')[0]}, with the delivery address, for your accounts`] : []), ...(billed ? ['Bills and payments, for your accounts'] : []), ...(calls ? ['The time and length of calls, without the person'] : []), 'Copies outside this app: the phone itself, connected Google Sheets and the calling company'],
    };
  }
  const money = await moneyOf(workspaceId, subjectId);
  const files = await PrivateFile.countDocuments({ workspaceId, ownerId: subjectId });
  const contactStays = 'The phone number and chats stay on the contact. Ask to delete the contact as well if they should go';
  if (kind === 'student') {
    if (!(await Student.exists({ workspaceId, _id: subjectId }))) throw notFound('Student not found.');
    const [active, books, refund] = await Promise.all([Enrolment.countDocuments({ workspaceId, studentId: subjectId, status: 'active' }), Loan.countDocuments({ workspaceId, studentId: subjectId, returnedOn: null }), Settlement.exists({ workspaceId, studentId: subjectId, status: { $in: ['asked', 'due', 'paying'] } })]);
    return {
      blockers: [...(refund ? ['A refund to this family is still open. Finish it first.'] : []),...(active ? ['The student is still in a course. End the course first.'] : []), ...(books ? [`${count(books, 'library book')[0]} not returned yet. Take ${books === 1 ? 'it' : 'them'} back first.`] : []), ...money.blockers],
      deletes: ['Name, birth date, address and parent’s name', 'Courses, attendance, marks, homework, remarks, notes, testimonials and consent answers', 'Transport, library and hostel records, and the certificates in the register', ...count(files, 'file')],
      keeps: [...money.keeps, contactStays],
    };
  }
  if (!(await Patient.exists({ workspaceId, _id: subjectId }))) throw notFound('Patient not found.');
  const q = { workspaceId, patientId: subjectId };
  const [settings, last, visits, upcoming] = await Promise.all([
    PrivacySettings.findOne({ workspaceId }).lean(),
    Visit.findOne(q).sort({ arrivedAt: -1 }).select('arrivedAt').lean(),
    Visit.countDocuments(q),
    Appointment.countDocuments({ ...q, startAt: { $gt: new Date() }, status: { $ne: 'cancelled' } }),
  ]);
  const until = last ? new Date(last.arrivedAt) : null;
  until?.setUTCFullYear(until.getUTCFullYear() + (settings?.medicalYears ?? 3));
  return {
    blockers: [
      ...(until && until > new Date() ? [`Treatment records are kept until ${new Intl.DateTimeFormat('en-GB', { timeZone: workspace.timezone, dateStyle: 'long' }).format(until)}, as set in Settings > Privacy.`] : []),
      ...(upcoming ? [`${count(upcoming, 'upcoming appointment')[0]}. Cancel ${upcoming === 1 ? 'it' : 'them'} first.`] : []),
      ...money.blockers,
    ],
    deletes: ['Name, birth date, address, allergies and notes', ...count(visits, 'visit'), 'Packages, past appointments, testimonials and consent answers', ...count(files, 'file')],
    keeps: [...money.keeps.map((k) => `${k}. A bill can name a service`), contactStays],
  };
}

/** Deletes one person. The person's own record goes last, so a run that stopped halfway can be repeated. */
export async function erase(workspace: WorkspaceDoc, kind: SubjectKind, subjectId: Types.ObjectId): Promise<ErasePlan> {
  const plan = await planErase(workspace, kind, subjectId);
  if (plan.blockers.length) throw conflict('DELETE_BLOCKED', plan.blockers.join(' '));
  const workspaceId = workspace._id;
  if (kind === 'contact') {
    const q = { workspaceId, contactId: subjectId };
    const phone = (await Contact.findOne({ workspaceId, _id: subjectId }).select('phoneE164').lean())?.phoneE164;
    if (phone) await Visitor.deleteMany({ workspaceId, phone });
    await Promise.all(DELETED_WITH_CONTACT.map((name) => mongoose.models[name]?.deleteMany(q)));
    await Promise.all(Object.entries(EMPTIED_WITH_CONTACT).map(([name, empty]) => mongoose.models[name]?.updateMany(q, { $set: empty })));
    await Appointment.deleteMany({ ...q, patientId: null });
    await deleteContactsData(workspaceId, [subjectId]);
    return plan;
  }
  const work = kind === 'student' ? [...(await Submission.distinct('_id', { workspaceId, studentId: subjectId })), ...(await Attempt.distinct('_id', { workspaceId, studentId: subjectId }))] : [];
  for (const file of await PrivateFile.find({ workspaceId, ownerId: { $in: [subjectId, ...work] } })) await deletePrivateFile(file);
  // The approval of a finished AutoPay is a payment record; the payer's number and email are not needed for it.
  await mongoose.models.FeeMandate?.updateMany({ workspaceId, subjectId }, { $set: { phone: '-', email: '-' } });
  await Testimonial.deleteMany({ workspaceId, subjectType: kind, subjectId });
  if (kind === 'student') {
    await Promise.all([
      Batch.updateMany({ workspaceId, 'seatHolders.studentId': subjectId }, { $pull: { seatHolders: { studentId: subjectId } } }),
      Attendance.updateMany({ workspaceId, 'marks.studentId': subjectId }, { $pull: { marks: { studentId: subjectId }, alerted: subjectId } }),
      Test.updateMany({ workspaceId, $or: [{ 'results.studentId': subjectId }, { absent: subjectId }, { held: subjectId }] }, { $pull: { results: { studentId: subjectId }, sent: subjectId, absent: subjectId, held: subjectId } }),
      Exam.updateMany({ workspaceId, 'held.studentId': subjectId }, { $pull: { held: { studentId: subjectId } } }),
      Submission.deleteMany({ workspaceId, studentId: subjectId }),
      Attempt.deleteMany({ workspaceId, studentId: subjectId }),
      Punch.deleteMany({ workspaceId, studentId: subjectId }),
      LectureView.deleteMany({ workspaceId, studentId: subjectId }),
      MaterialOpen.deleteMany({ workspaceId, studentId: subjectId }),
      Remark.deleteMany({ workspaceId, studentId: subjectId }),
      Rider.deleteMany({ workspaceId, studentId: subjectId }),
      Loan.deleteMany({ workspaceId, studentId: subjectId }),
      HostelStay.deleteMany({ workspaceId, studentId: subjectId }),
      HostelRoll.deleteMany({ workspaceId, studentId: subjectId }),
      Certificate.deleteMany({ workspaceId, studentId: subjectId }),
      // The refund itself stays with the payments.
      Settlement.deleteMany({ workspaceId, studentId: subjectId }),
      Enquiry.updateMany({ workspaceId, referredBy: subjectId }, { $set: { referredBy: null } }),
      Student.updateMany({ workspaceId, referredBy: subjectId }, { $set: { referredBy: null } }),
      Enquiry.deleteMany({ workspaceId, studentId: subjectId }),
      Admission.deleteMany({ workspaceId, studentId: subjectId }),
      Enrolment.deleteMany({ workspaceId, studentId: subjectId }),
      ParentConsent.deleteMany({ workspaceId, studentId: subjectId }),
    ]);
    await Student.deleteOne({ workspaceId, _id: subjectId });
  } else {
    const q = { workspaceId, patientId: subjectId };
    await Promise.all([
      Visit.deleteMany(q),
      PatientPackage.deleteMany(q),
      Appointment.deleteMany(q),
      Patient.updateMany({ workspaceId, referredBy: subjectId }, { $set: { referredBy: null, referredAt: null } }),
      ClinicLead.updateMany({ workspaceId, referredBy: subjectId }, { $set: { referredBy: null, referredAt: null } }),
    ]);
    await Patient.deleteOne({ workspaceId, _id: subjectId });
  }
  return plan;
}
