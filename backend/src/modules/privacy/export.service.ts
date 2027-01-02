import type { Types } from 'mongoose';
import { Homework, Material, MaterialOpen, Remark, Submission } from '../academics/academics.model.js';
import { Punch } from '../checkin/checkin.model.js';
import { Lecture, LectureView } from '../learning/learning.model.js';
import { Attempt, Quiz } from '../quiz/quiz.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { AiCall } from '../aicalls/aicalls.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Order } from '../commerce/commerce.model.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { Attendance, Batch, Course, Enquiry, Enrolment, Student, Test, type StudentDoc } from '../education/education.model.js';
import { FbLead } from '../fbads/fbleads.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { FormSubmission } from '../forms/form.model.js';
import { GoogleAdsLead } from '../googleads/googleads.model.js';
import { ConversationNote } from '../inbox/note.model.js';
import { Message } from '../messages/message.model.js';
import { PrivateFile } from '../panel/panel.model.js';
import { Patient, PatientPackage, Visit, type PatientDoc } from '../practice/practice.model.js';
import { RmCall, RmRemark } from '../rmdialer/rm.model.js';
import { Certificate } from '../certificates/certificate.model.js';
import { Book, HostelRoll, HostelRoom, HostelStay, Loan, Rider, TransportRoute, Visitor } from '../services/services.model.js';
import { Testimonial } from '../testimonials/testimonial.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { ParentConsent } from './privacy.model.js';

type Cell = string | number | null;
export interface Section {
  title: string;
  columns: string[];
  rows: Cell[][];
  note?: string;
}
export interface PersonExport {
  business: string;
  person: string;
  exportedAt: string;
  sections: Section[];
}

const MAX_ROWS = 20_000;

/** Every record of one person, as readable tables. Times are in the business's timezone. */
export class Exporter {
  private readonly id: Types.ObjectId;
  constructor(
    private readonly workspace: WorkspaceDoc,
    private readonly clinical: boolean,
  ) {
    this.id = workspace._id;
  }

  private when = (d: Date | null | undefined): string => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: this.workspace.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(d) : '');
  private money = (minor: number): string => (minor / 100).toFixed(2);
  private wrap = (person: string, sections: Section[]): PersonExport => ({ business: this.workspace.name, person, exportedAt: this.when(new Date()), sections: sections.filter((s) => s.rows.length || s.note) });

  async contact(c: ContactDoc): Promise<PersonExport> {
    const q = { workspaceId: this.id, contactId: c._id };
    const [messages, notes, calls, remarks, followUps, appointments, orders, forms, fbLeads, googleLeads, students, patients, enquiries, aiCalls] = await Promise.all([
      Message.find(q).sort({ createdAt: -1 }).limit(MAX_ROWS + 1).select('direction type content status createdAt').lean(),
      ConversationNote.find(q).sort({ createdAt: 1 }).select('body createdAt').lean(),
      RmCall.find(q).sort({ callAt: 1 }).select('callAt callType durationSeconds employee outcome outcomeNote recordingUrl').lean(),
      RmRemark.find(q).sort({ at: 1 }).select('text at').lean(),
      FollowUp.find(q).sort({ dueAt: 1 }).lean(),
      Appointment.find({ ...q, patientId: null }).sort({ startAt: 1 }).lean(),
      Order.find(q).sort({ createdAt: 1 }).lean(),
      FormSubmission.find(q).sort({ submittedAt: 1 }).lean(),
      FbLead.find(q).lean(),
      GoogleAdsLead.find(q).lean(),
      Student.find(q).select('name number').lean(),
      Patient.find(q).select('name number').lean(),
      Enquiry.find(q).sort({ createdAt: 1 }).lean(),
      AiCall.find(q).sort({ createdAt: 1 }).select('+transcript +summary createdAt kind status outcome seconds').lean(),
    ]);
    const visits = await Visitor.find({ workspaceId: this.id, phone: c.phoneE164 }).sort({ inAt: 1 }).lean();
    const custom = Object.entries((c.customFields ?? {}) as Record<string, unknown>);
    return this.wrap(c.name || c.profileName || c.phoneE164, [
      table('Details', ['Field', 'Value'], [
        ['Name', c.name ?? ''], ['WhatsApp name', c.profileName ?? ''], ['Phone', c.phoneE164], ['Email', c.email ?? ''], ['Stage', c.lifecycleStage], ['Source', c.source ?? ''],
        ['Marketing messages', { opted_in: 'Agreed', opted_out: 'Refused', unknown: 'Not asked' }[c.consent?.status ?? 'unknown']], ['Calls', c.rm?.callConsent ?? ''], ['Added', this.when(c.createdAt)],
        ...custom.map(([k, v]): Cell[] => [k, text(v)]),
        ...(c.rm ? ([['Company', c.rm.company ?? ''], ['City', c.rm.city ?? ''], ['Interest', c.rm.interest ?? ''], ['Budget', c.rm.budget ?? ''], ['Note', c.rm.note ?? '']] as Cell[][]) : []),
      ].filter((r) => r[1] !== '')),
      { ...table('WhatsApp messages', ['Time', 'From', 'Type', 'Text'], messages.slice(0, MAX_ROWS).reverse().map((m) => [this.when(m.createdAt), m.direction === 'inbound' ? 'Customer' : 'Business', m.type, messageText(m.content)])), ...(messages.length > MAX_ROWS ? { note: `Only the latest ${MAX_ROWS} messages are in this file.` } : {}) },
      table('Team notes', ['Time', 'Note'], notes.map((n) => [this.when(n.createdAt), n.body])),
      table('Calls', ['Time', 'Type', 'Seconds', 'Team member', 'Result', 'Recorded'], calls.map((x) => [this.when(x.callAt), x.callType, x.durationSeconds, x.employee?.name ?? '', [x.outcome, x.outcomeNote].filter(Boolean).join(': '), x.recordingUrl ? 'Yes' : 'No'])),
      table('AI calls', ['Time', 'About', 'Result', 'Seconds', 'Summary', 'What was said'], aiCalls.map((x) => [this.when(x.createdAt), x.kind, x.outcome ?? x.status, x.seconds, x.summary, x.transcript])),
      table('Call remarks', ['Time', 'Remark'], remarks.map((r) => [this.when(r.at), r.text])),
      table('Follow-ups', ['Due', 'Note', 'Status'], followUps.map((f) => [this.when(f.dueAt), f.note, f.status])),
      table('Appointments', ['Time', 'Service', 'Status', 'Notes'], appointments.map((a) => [this.when(a.startAt), a.service, a.status, a.notes])),
      table('Orders', ['Number', 'Date', 'Items', 'Total', 'Status', 'Address'], orders.map((o) => [o.number, this.when(o.createdAt), o.items.map((i) => `${i.quantity} x ${i.name}`).join(', '), `${this.money(o.total)} ${o.currency}`, o.status, o.address])),
      table('Forms', ['Time', 'Answers'], forms.map((f) => [this.when(f.submittedAt), text(f.data)])),
      table('Ad forms', ['Time', 'Answers'], [...fbLeads.map((l): Cell[] => [this.when(l.leadCreatedAt ?? l.createdAt), text(l.fieldData)]), ...googleLeads.map((l): Cell[] => [this.when(l.submittedAt), l.fields.map((f) => `${f.name}: ${f.value}`).join(', ')])]),
      table('Visits to the reception', ['In', 'Out', 'Name', 'To meet', 'Note'], visits.map((v) => [this.when(v.inAt), this.when(v.outAt), v.name, v.toMeet, v.note])),
      table('Course enquiries', ['Date', 'Student', 'Status', 'Note'], enquiries.map((e) => [this.when(e.createdAt), e.studentName, e.status, e.note])),
      { ...table('Linked records', ['Kind', 'Number', 'Name'], [...students.map((s): Cell[] => ['Student', s.number, s.name]), ...patients.map((p): Cell[] => ['Patient', p.number, p.name])]), ...(students.length + patients.length ? { note: 'Export each of them from their own page.' } : {}) },
    ]);
  }

  async student(s: StudentDoc): Promise<PersonExport> {
    const workspaceId = this.id;
    const [enrolments, attendance, tests, enquiries, consents] = await Promise.all([
      Enrolment.find({ workspaceId, studentId: s._id }).sort({ startedOn: 1 }).lean(),
      Attendance.find({ workspaceId, 'marks.studentId': s._id }).sort({ day: 1 }).lean(),
      Test.find({ workspaceId, 'results.studentId': s._id }).sort({ day: 1 }).lean(),
      Enquiry.find({ workspaceId, studentId: s._id }).lean(),
      ParentConsent.find({ workspaceId, studentId: s._id }).sort({ _id: 1 }).lean(),
    ]);
    const [homework, remarks, opens] = await Promise.all([Submission.find({ workspaceId, studentId: s._id }).sort({ submittedAt: 1 }).lean(), Remark.find({ workspaceId, studentId: s._id }).sort({ createdAt: 1 }).lean(), MaterialOpen.find({ workspaceId, studentId: s._id }).sort({ firstAt: 1 }).lean()]);
    const [tasks, materials] = await Promise.all([Homework.find({ workspaceId, _id: { $in: homework.map((h) => h.homeworkId) } }).select('title').lean(), Material.find({ workspaceId, _id: { $in: opens.map((o) => o.materialId) } }).select('title').lean()]);
    const titleOf = (list: { _id: Types.ObjectId; title: string }[], id: Types.ObjectId) => list.find((x) => x._id.equals(id))?.title ?? '';
    const [courses, batches] = await Promise.all([Course.find({ workspaceId, _id: { $in: enrolments.map((e) => e.courseId) } }).select('name').lean(), Batch.find({ workspaceId, _id: { $in: [...enrolments.map((e) => e.batchId), ...attendance.map((a) => a.batchId)] } }).select('name').lean()]);
    const nameOf = (list: { _id: Types.ObjectId; name: string }[], id: Types.ObjectId | null | undefined) => list.find((x) => id && x._id.equals(id))?.name ?? '';
    const q = { workspaceId, studentId: s._id };
    const [rides, loans, stays, roll, certificates] = await Promise.all([Rider.find(q).sort({ from: 1 }).lean(), Loan.find(q).sort({ issuedOn: 1 }).lean(), HostelStay.find(q).sort({ from: 1 }).lean(), HostelRoll.find(q).sort({ day: 1 }).lean(), Certificate.find(q).sort({ number: 1 }).lean()]);
    const [attempts, punches, seen] = await Promise.all([Attempt.find(q).sort({ startedAt: 1 }).lean(), Punch.find(q).sort({ at: 1 }).lean(), LectureView.find(q).sort({ _id: 1 }).lean()]);
    const lectures = await Lecture.find({ workspaceId, _id: { $in: seen.map((v) => v.lectureId) } }).select('title').lean();
    const quizzes = await Quiz.find({ workspaceId, _id: { $in: attempts.map((a) => a.quizId) } }).select('name items').lean();
    const written = attempts.flatMap((a) =>
      (quizzes.find((x) => x._id.equals(a.quizId))?.items ?? []).flatMap((i) => {
        const r = (a.answers as Record<string, { t?: string; f?: { name: string }[] }>)[String(i._id)];
        const g = ((a.given ?? {}) as Record<string, { m: number; note?: string }>)[String(i._id)];
        return i.kind === 'written' && (r?.t || r?.f?.length) ? [[nameOf(quizzes, a.quizId), i.text, r.t ?? '', (r.f ?? []).map((f) => f.name).join(', '), g?.m ?? '', g?.note ?? '']] : [];
      }),
    );
    const [routes, books, rooms] = await Promise.all([TransportRoute.find({ workspaceId, _id: { $in: rides.map((r) => r.routeId) } }).select('name stops').lean(), Book.find({ workspaceId, _id: { $in: loans.map((l) => l.bookId) } }).select('title').lean(), HostelRoom.find({ workspaceId, _id: { $in: stays.map((x) => x.roomId) } }).select('name').lean()]);
    return this.wrap(`${s.name} (Student #${s.number})`, [
      table('Details', ['Field', 'Value'], ([['Name', s.name], ['Number', s.number], ['Parent or guardian', s.guardianName], ['Relation', s.guardianRelation], ['Phone', s.phone ?? ''], ['Date of birth', s.birthDate ?? ''], ['Address', s.address], ['Joined', s.joinedOn], ['Status', s.status]] as Cell[][]).filter((r) => r[1] !== '')),
      table("Parent's consent", ['Time', 'Answer', 'Given by', 'How', 'Note'], consents.map((c) => [this.when(c.at), c.given ? 'Yes' : 'No', [c.guardianName, c.relation].filter(Boolean).join(', '), c.method, c.note])),
      table('Courses', ['Course', 'Batch', 'From', 'To', 'Status'], enrolments.map((e) => [nameOf(courses, e.courseId), nameOf(batches, e.batchId), e.startedOn, e.endedOn ?? '', e.status])),
      table('Attendance', ['Day', 'Batch', 'Mark'], attendance.map((a) => [a.day, nameOf(batches, a.batchId), a.marks.find((m) => m.studentId.equals(s._id))?.status ?? ''])),
      table('Scans', ['Time', 'How', 'By'], punches.map((p) => [this.when(p.at), p.via, p.by])),
      table('Online classes', ['Class', 'Joined', 'Recording watched'], seen.map((v) => [titleOf(lectures, v.lectureId), v.joinedAt ? this.when(v.joinedAt) : '', v.watchedAt ? this.when(v.watchedAt) : ''])),
      table('Tests', ['Day', 'Test', 'Marks', 'Out of'], tests.map((t) => [t.day, t.name, t.results.find((r) => r.studentId.equals(s._id))?.marks ?? 'Absent', t.maxMarks])),
      table('Online and OMR tests', ['Started', 'Handed in', 'Test', 'Marks', 'Right', 'Wrong', 'Blank'], attempts.map((a) => [this.when(a.startedAt), a.submittedAt ? this.when(a.submittedAt) : '', nameOf(quizzes, a.quizId), a.score ?? '', a.correct, a.wrong, a.blank])),
      table('Written test answers', ['Test', 'Question', 'Answer', 'Files', 'Marks', 'Note'], written),
      table('Homework', ['Handed in', 'Homework', 'Status', 'Marks', 'Text', 'Feedback'], homework.map((h) => [this.when(h.submittedAt), titleOf(tasks, h.homeworkId), h.status, h.marks ?? '', h.text, h.feedback])),
      table('Study material opened', ['First', 'Last', 'Material', 'Times'], opens.map((o) => [this.when(o.firstAt), this.when(o.lastAt), titleOf(materials, o.materialId), o.times])),
      table('Remarks', ['Time', 'Remark', 'By'], remarks.map((r) => [this.when(r.createdAt), r.text, r.by])),
      table('Transport', ['Route', 'Stop', 'From', 'To'], rides.map((r) => [nameOf(routes, r.routeId), routes.find((x) => x._id.equals(r.routeId))?.stops.find((x) => x._id.equals(r.stopId))?.name ?? '', r.from, r.to ?? ''])),
      table('Library', ['Book', 'Taken', 'Last day', 'Returned', 'Fine', 'Note'], loans.map((l) => [titleOf(books, l.bookId), l.issuedOn, l.dueOn, l.lost ? 'Lost' : (l.returnedOn ?? ''), this.money(l.fine), l.fineNote])),
      table('Hostel', ['Room', 'From', 'To'], stays.map((x) => [nameOf(rooms, x.roomId), x.from, x.to ?? ''])),
      table('Hostel roll call', ['Day', 'Mark'], roll.map((r) => [r.day, r.status])),
      table('Certificates', ['Number', 'Day', 'Certificate', 'Text', 'Cancelled'], certificates.map((c) => [c.number, c.day, c.name, c.text, c.cancelledAt ? c.cancelReason || 'Yes' : ''])),
      table('Enquiries', ['Date', 'Status', 'Note'], enquiries.map((e) => [this.when(e.createdAt), e.status, e.note])),
      table('History and notes', ['Time', 'Kind', 'Text'], s.events.map((e) => [this.when(e.at), e.kind, e.text])),
      ...(await this.bills(s._id)),
      await this.testimonials('student', s._id),
      await this.files(s._id),
    ]);
  }

  async patient(p: PatientDoc): Promise<PersonExport> {
    const q = { workspaceId: this.id, patientId: p._id };
    const [visits, appointments, packages] = await Promise.all([Visit.find(q).sort({ arrivedAt: 1 }).lean(), Appointment.find(q).sort({ startAt: 1 }).lean(), PatientPackage.find(q).sort({ createdAt: 1 }).lean()]);
    const c = this.clinical;
    return this.wrap(`${p.name} (Patient #${p.number})`, [
      ...(c ? [] : [{ title: 'Treatment records', columns: [], rows: [], note: 'Notes, diagnosis, allergies, services and medical files are not in this file: the person who exported it may not see them. The owner can export the full record.' }]),
      table('Details', ['Field', 'Value'], ([['Name', p.name], ['Number', p.number], ['Relation', p.relation], ['Phone', p.phoneE164], ['Gender', p.gender], ['Date of birth', p.birthDate ?? ''], ['Address', p.address], ...(c ? [['Allergies', p.allergies], ['Notes', p.clinicalNotes]] : [])] as Cell[][]).filter((r) => r[1] !== '')),
      table('Consent', ['Time', 'Answer', 'Note'], p.consents.map((x) => [this.when(x.at), x.given ? 'Yes' : 'No', x.note])),
      table('Visits', ['Time', 'Status', 'Next visit', ...(c ? ['Service', 'Diagnosis', 'Notes', 'Plan'] : [])], visits.map((v) => [this.when(v.arrivedAt), v.status, v.nextVisit ?? '', ...(c ? [v.service, v.diagnosis, v.notes, v.plan] : [])])),
      table('Appointments', ['Time', 'Status', ...(c ? ['Service', 'Notes'] : [])], appointments.map((a) => [this.when(a.startAt), a.status, ...(c ? [a.service, a.notes] : [])])),
      table('Packages', [...(c ? ['Package'] : []), 'Sessions', 'Used', 'Status'], packages.map((k) => [...(c ? [k.name] : []), k.total, k.used, k.status])),
      ...(await this.bills(p._id)),
      await this.testimonials('patient', p._id),
      await this.files(p._id),
    ]);
  }

  private async bills(subjectId: Types.ObjectId): Promise<Section[]> {
    const q = { workspaceId: this.id, subjectId };
    const [bills, payments] = await Promise.all([FeeInvoice.find(q).sort({ number: 1 }).lean(), FeePayment.find(q).sort({ _id: 1 }).lean()]);
    // What a patient's bill was for can name a treatment.
    const showsTitle = (b: { subjectType: string }) => this.clinical || b.subjectType === 'student';
    return [
      table('Bills', ['Number', 'For', 'Due', 'Total', 'Paid', 'Status'], bills.map((b) => [b.number, showsTitle(b) ? b.title : '', b.dueDate, `${this.money(b.total)} ${b.currency}`, this.money(b.paid), b.status])),
      table('Payments', ['Receipt', 'Day', 'Kind', 'Amount', 'Method', 'Reference'], payments.map((p) => [p.receipt, p.day, p.type, this.money(p.amount), p.method, p.reference])),
    ];
  }

  private async testimonials(subjectType: 'student' | 'patient', subjectId: Types.ObjectId): Promise<Section> {
    const rows = await Testimonial.find({ workspaceId: this.id, subjectType, subjectId }).sort({ createdAt: 1 }).lean();
    const allowed = (p: { given: boolean; name: boolean; photo: boolean } | undefined) => (p?.given ? ['Words', ...(p.name ? ['name'] : []), ...(p.photo ? ['photo'] : [])].join(', ') : 'Nothing');
    return table('Testimonials', ['Day', 'What they said', 'May be shown', 'Answered'], rows.map((t) => [t.saidOn, t.text, allowed(t.permissions.at(-1)), this.when(t.permissions.at(-1)?.at)]));
  }

  private async files(ownerId: Types.ObjectId): Promise<Section> {
    const files = await PrivateFile.find({ workspaceId: this.id, ownerId, ...(this.clinical ? {} : { scope: { $ne: 'clinical' } }) }).sort({ createdAt: 1 }).lean();
    return { ...table('Files', ['Added', 'Label', 'Name'], files.map((f) => [this.when(f.createdAt), f.label, f.name])), ...(files.length ? { note: 'Download the files themselves from the person’s page.' } : {}) };
  }
}

const table = (title: string, columns: string[], rows: Cell[][]): Section => ({ title, columns, rows });

function text(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return v.map(text).join(', ');
  if (typeof v === 'object') return Object.entries(v as object).map(([k, x]) => `${k}: ${text(x)}`).join(', ');
  return String(v);
}
/** The readable part of a stored message; media is only named. */
function messageText(content: unknown): string {
  const c = (content ?? {}) as Record<string, unknown>;
  const template = c.template as { name?: unknown; body?: unknown } | undefined;
  for (const v of [c.text, c.body, c.caption, c.title, template?.body, template?.name, c.fileName, c.filename]) {
    if (typeof v === 'string' && v) return v;
    if (v && typeof v === 'object' && typeof (v as { body?: unknown }).body === 'string') return (v as { body: string }).body;
  }
  return '';
}

const esc = (v: Cell): string => String(v ?? '').replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** One page that opens in any browser and prints well. */
export function toHtml(e: PersonExport): string {
  const sections = e.sections.map((s) => `<h2>${esc(s.title)}</h2>${s.note ? `<p>${esc(s.note)}</p>` : ''}${s.rows.length ? `<table><thead><tr>${s.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${s.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : ''}`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(e.person)}</title><style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:960px;padding:0 1rem;color:#111}h1{font-size:22px}h2{font-size:16px;margin-top:2rem}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}th{background:#f3f4f6}</style></head><body><h1>${esc(e.person)}</h1><p>${esc(e.business)}. Exported ${esc(e.exportedAt)}.</p>${sections.join('')}</body></html>`;
}
