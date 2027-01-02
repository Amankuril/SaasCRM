import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Contact } from '../../contacts/contact.model.js';
import { normalizePhone } from '../../contacts/contact.service.js';
import { FeeInvoice } from '../../fees/fees.model.js';
import { User } from '../../auth/user.model.js';
import { Invitation } from '../../invitations/invitation.model.js';
import { addDays, parseDate } from '../../reminders/schedule.js';
import { canAssignRole, rolesFor, type Role } from '../../roles.js';
import { CustomRole } from '../../workspaces/customRole.model.js';
import { WorkspaceMember } from '../../workspaces/member.model.js';
import { Subject } from '../../academics/academics.model.js';
import { batchScope, studentScope, staffWith, today } from '../access.js';
import { Attendance, Batch, Course, ENQUIRY_SOURCES, Enquiry, Enrolment, Student, Test } from '../education.model.js';
import { EduImportRow, type ImportDoc, type ImportRowDoc } from './import.model.js';
import { KINDS, type FieldDef } from './kinds.js';

type Values = Record<string, string | number | null>;
type Problems = Record<string, string>;
export interface Checked {
  row: ImportRowDoc;
  data: Values;
  problems: Problems;
  duplicateOf: string | null;
  empty: boolean;
}

const key = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const STATUS: Record<string, string> = { p: 'present', present: 'present', yes: 'present', '1': 'present', a: 'absent', ab: 'absent', absent: 'absent', no: 'absent', '0': 'absent', l: 'late', late: 'late', h: 'half_day', hd: 'half_day', 'half day': 'half_day', half: 'half_day', lv: 'leave', leave: 'leave' };
const GENDER: Record<string, string> = { m: 'male', male: 'male', boy: 'male', f: 'female', female: 'female', girl: 'female', o: 'other', other: 'other' };
const METHOD: Record<string, string> = { cash: 'cash', upi: 'upi', gpay: 'upi', 'google pay': 'upi', phonepe: 'upi', paytm: 'upi', card: 'card', 'debit card': 'card', 'credit card': 'card', bank: 'bank', neft: 'bank', rtgs: 'bank', imps: 'bank', cheque: 'cheque', check: 'cheque', 'bank transfer': 'bank', online: 'online' };
const SOURCE: Record<string, (typeof ENQUIRY_SOURCES)[number]> = { facebook: 'facebook_ad', 'facebook ads': 'facebook_ad', fb: 'facebook_ad', instagram: 'instagram_ad', 'instagram ads': 'instagram_ad', insta: 'instagram_ad', google: 'google_ad', 'google ads': 'google_ad', website: 'website', 'website form': 'website', whatsapp: 'whatsapp', 'walk in': 'walk_in', 'walk-in': 'walk_in', walkin: 'walk_in', call: 'call', phone: 'call', 'phone call': 'call', referral: 'referral', reference: 'referral', friend: 'referral', justdial: 'justdial', 'just dial': 'justdial' };

/** One cell in its type, or what is wrong with it. */
function read(field: FieldDef, raw: string, country: string): { value: string | number | null; problem?: string } {
  const s = raw.trim();
  if (!s || s === '-' || /^n\/?a$/i.test(s)) return { value: null, ...(field.required ? { problem: `${field.label} is missing.` } : {}) };
  switch (field.type) {
    case 'phone': {
      const p = normalizePhone(s, country) ?? normalizePhone(s.replace(/\D/g, '').replace(/^0+/, ''), country);
      return p ? { value: p } : { value: s, problem: `"${s.slice(0, 30)}" is not a valid phone number.` };
    }
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) ? { value: s.toLowerCase() } : { value: s, problem: `"${s.slice(0, 40)}" is not a valid email address.` };
    case 'date': {
      const d = parseDate(s, 'dmy');
      return d ? { value: d } : { value: s, problem: `"${s.slice(0, 30)}" is not a date. Write it as day-month-year.` };
    }
    case 'money': {
      const n = Number(s.replace(/[₹,\s]|rs\.?|inr/gi, '').replace(/\/-$/, ''));
      return Number.isFinite(n) && n >= 0 && n <= 1_000_000_000 ? { value: Math.round(n * 100) } : { value: s, problem: `"${s.slice(0, 30)}" is not an amount.` };
    }
    case 'number': {
      const n = Number(s.replace(/^#/, '').replace(/,/g, ''));
      return Number.isFinite(n) && n >= 0 ? { value: n } : { value: s, problem: `"${s.slice(0, 30)}" is not a number.` };
    }
    case 'gender':
      return GENDER[key(s)] ? { value: GENDER[key(s)]! } : { value: s, problem: 'Write Male, Female or Other.' };
    case 'status':
      return STATUS[key(s)] ? { value: STATUS[key(s)]! } : { value: s, problem: 'Write P, A, L (late), H (half day) or LV (leave).' };
    case 'weekday': {
      const d = /^[a-z]{3}/.exec(key(s))?.[0];
      const n = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(d ?? '');
      return n >= 0 ? { value: n } : { value: s, problem: 'Write the day, for example Monday.' };
    }
    case 'time': {
      const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(am|pm)?$/.exec(key(s).replace(/\./g, (x, i: number, all: string) => (/[ap]/.test(all[i - 1] ?? '') || all[i - 1] === 'm' ? '' : x)));
      const h = m ? (m[3] ? (Number(m[1]) % 12) + (m[3] === 'pm' ? 12 : 0) : Number(m[1])) : 99;
      const ok = m && h < 24 && Number(m[2] ?? 0) < 60 && (!m[3] || (Number(m[1]) >= 1 && Number(m[1]) <= 12)) && (m[2] || m[3]);
      return ok ? { value: `${String(h).padStart(2, '0')}:${m[2] ?? '00'}` } : { value: s, problem: `"${s.slice(0, 30)}" is not a time. Write it like 09:00 or 2:30 PM.` };
    }
    case 'method':
      return METHOD[key(s)] ? { value: METHOD[key(s)]! } : { value: s, problem: 'Write Cash, UPI, Card, Bank, Cheque or Online.' };
    case 'source': {
      const k = key(s);
      return { value: SOURCE[k] ?? (ENQUIRY_SOURCES as readonly string[]).find((x) => x === k.replace(/[ -]/g, '_')) ?? 'other' };
    }
    default:
      return { value: s.replace(/\s+/g, ' ').slice(0, field.max ?? 200) };
  }
}

/** Reads and checks every row, and saves the result on it. The same file checked twice gives the same answer. */
export async function checkRows(req: Request, job: ImportDoc): Promise<void> {
  const rows = await EduImportRow.find({ workspaceId: job.workspaceId, importId: job._id }).sort({ n: 1 });
  const { fields } = KINDS[job.kind];
  const mapping = job.mapping as Record<string, string>;
  const country = req.workspace!.country;
  const checked: Checked[] = rows.map((row) => {
    const cells = row.cells as Record<string, string>;
    const fixed = row.fixed as Record<string, string>;
    const data: Values = {};
    const problems: Problems = {};
    let filled = false;
    for (const field of fields) {
      const raw = fixed[field.key] ?? (mapping[field.key] ? (cells[mapping[field.key]!] ?? '') : '');
      if (raw.trim()) filled = true;
      const r = read(field, raw, country);
      data[field.key] = r.value;
      if (r.problem) problems[field.key] = r.problem;
    }
    return { row, data, problems, duplicateOf: null, empty: !filled };
  });
  const full = checked.filter((c) => !c.empty);
  await CHECKS[job.kind](req, job, full);

  const counts = { ok: 0, errors: 0, duplicates: 0 };
  const ops = checked.map((c) => {
    const state = c.empty ? 'empty' : Object.keys(c.problems).length ? 'error' : c.duplicateOf ? 'duplicate' : 'ok';
    if (state === 'ok') counts.ok++;
    else if (state === 'error') counts.errors++;
    else if (state === 'duplicate') counts.duplicates++;
    return { updateOne: { filter: { _id: c.row._id, workspaceId: job.workspaceId }, update: { $set: { data: c.data, problems: c.empty ? {} : c.problems, duplicateOf: c.duplicateOf, state: state as 'ok' } } } };
  });
  if (ops.length) await EduImportRow.bulkWrite(ops);
  job.set({ counts, status: 'ready' });
  await job.save();
}

type Check = (req: Request, job: ImportDoc, rows: Checked[]) => Promise<void>;
const nameMap = <T extends { _id: Types.ObjectId; name: string }>(rows: T[]) => new Map(rows.map((r) => [key(r.name), r]));
const clip = (s: unknown) => String(s).slice(0, 40);

/** Course and batch by their names. A batch alone is enough: it belongs to one course. */
async function places(req: Request, job: ImportDoc, rows: Checked[], need: 'course' | 'batch' | 'none') {
  const workspaceId = job.workspaceId;
  const [courses, batches] = await Promise.all([Course.find({ workspaceId }).select('name').lean(), Batch.find({ ...batchScope(req), workspaceId, status: 'active' }).select('name courseId seats seatHolders').lean()]);
  const courseOf = nameMap(courses);
  const o = job.options!;
  for (const r of rows) {
    let courseId = o.courseId ? String(o.courseId) : null;
    if (r.data.course) {
      const c = courseOf.get(key(r.data.course));
      if (c) courseId = String(c._id);
      else r.problems.course = `There is no course "${clip(r.data.course)}". Add it first, or correct the name.`;
    }
    let batch = o.batchId ? batches.find((b) => b._id.equals(o.batchId)) : undefined;
    if (r.data.batch) {
      const same = batches.filter((b) => key(b.name) === key(r.data.batch));
      batch = same.find((b) => String(b.courseId) === courseId) ?? (same.length === 1 && (!courseId || !r.data.course) ? same[0] : undefined);
      if (!batch && !r.problems.course) r.problems.batch = same.length ? `"${clip(r.data.batch)}" is not a batch of this course.` : `There is no running batch "${clip(r.data.batch)}".`;
    }
    if (batch && !r.data.course) courseId = String(batch.courseId);
    else if (batch && courseId !== String(batch.courseId)) batch = undefined;
    r.data.courseId = courseId;
    r.data.batchId = batch ? String(batch._id) : null;
    if (need === 'course' && !courseId && !r.problems.course && !r.problems.batch) r.problems.course = 'Course is missing.';
    if (need === 'batch' && !batch && !r.problems.batch) r.problems.batch = 'Batch is missing.';
  }
  return batches;
}

const leads: Check = async (req, job, rows) => {
  await places(req, job, rows, 'none');
  const workspaceId = job.workspaceId;
  const contacts = await Contact.find({ workspaceId, phoneE164: { $in: rows.map((r) => r.data.phone) } }).select('phoneE164').lean();
  const byPhone = new Map(contacts.map((c) => [c.phoneE164, c._id]));
  const ids = contacts.map((c) => c._id);
  const [open, students] = await Promise.all([Enquiry.find({ workspaceId, contactId: { $in: ids }, status: 'open' }).select('contactId studentName').lean(), Student.find({ workspaceId, contactId: { $in: ids } }).select('contactId name').lean()]);
  const openOf = new Map(open.map((e) => [String(e.contactId), e]));
  const studentOf = new Map(students.map((s) => [String(s.contactId), s]));
  const seen = new Map<string, number>();
  for (const r of rows) {
    const phone = r.data.phone;
    if (r.problems.phone || !phone) continue;
    const id = String(byPhone.get(String(phone)) ?? '');
    const first = seen.get(String(phone));
    if (first) r.duplicateOf = `Same number as row ${first}`;
    else if (openOf.has(id)) r.duplicateOf = `Already an open enquiry${openOf.get(id)!.studentName ? `: ${openOf.get(id)!.studentName}` : ''}`;
    else if (studentOf.has(id)) r.duplicateOf = `Parent or number of student ${studentOf.get(id)!.name}`;
    else seen.set(String(phone), r.row.n);
  }
};

const students: Check = async (req, job, rows) => {
  const batches = await places(req, job, rows, 'course');
  const workspaceId = job.workspaceId;
  const now = today(req);
  const contacts = await Contact.find({ workspaceId, phoneE164: { $in: rows.map((r) => r.data.phone) } }).select('phoneE164').lean();
  const byPhone = new Map(contacts.map((c) => [String(c._id), c.phoneE164]));
  const known = new Map((await Student.find({ workspaceId, contactId: { $in: contacts.map((c) => c._id) } }).select('name number contactId').lean()).map((s) => [`${byPhone.get(String(s.contactId))}:${key(s.name)}`, s]));
  const seen = new Map<string, number>();
  const free = new Map(batches.map((b) => [String(b._id), b.seats - b.seatHolders.length]));
  for (const r of rows) {
    if (r.data.joinedOn && !r.problems.joinedOn && String(r.data.joinedOn) > addDays(now, 366)) r.problems.joinedOn = 'This date is too far in the future.';
    if (r.data.birthDate && !r.problems.birthDate && String(r.data.birthDate) >= now) r.problems.birthDate = 'The date of birth is in the future.';
    if (!r.data.joinedOn) r.data.joinedOn = now;
    // The same family has one number: the same number and the same name is the same child.
    const k = `${String(r.data.phone)}:${key(r.data.name)}`;
    const first = seen.get(k);
    const old = known.get(k);
    if (first) r.duplicateOf = `Same name and number as row ${first}`;
    else if (old) r.duplicateOf = `Already a student: no. ${old.number}`;
    else if (!r.problems.phone && !r.problems.name) seen.set(k, r.row.n);
    if (r.duplicateOf || Object.keys(r.problems).length || !r.data.batchId) continue;
    const left = free.get(String(r.data.batchId)) ?? 0;
    if (left <= 0) r.problems.batch = 'This batch has no free seats left. Add seats or choose another batch.';
    else free.set(String(r.data.batchId), left - 1);
  }
};

const parents: Check = async (_req, job, rows) => {
  const workspaceId = job.workspaceId;
  const contacts = await Contact.find({ workspaceId, phoneE164: { $in: rows.map((r) => r.data.phone) } }).select('phoneE164').lean();
  const withChild = new Set((await Student.distinct('contactId', { workspaceId, contactId: { $in: contacts.map((c) => c._id) } })).map(String));
  const byPhone = new Map(contacts.map((c) => [c.phoneE164, String(c._id)]));
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (r.problems.phone) continue;
    const phone = String(r.data.phone);
    const id = byPhone.get(phone);
    if (seen.has(phone)) r.duplicateOf = `Same number as row ${seen.get(phone)}`;
    else seen.set(phone, r.row.n);
    if (!id || !withChild.has(id)) r.problems.phone = 'No student has this parent number. Add the student first.';
    r.data.contactId = id ?? null;
  }
};

const ROLE_WORDS: Record<string, Role> = { faculty: 'teacher', 'class teacher': 'teacher', principal: 'principal', hod: 'principal', 'admission manager': 'admission_manager', receptionist: 'front_desk', reception: 'front_desk', 'front desk': 'front_desk', accounts: 'accountant', counselor: 'counsellor' };
const staff: Check = async (req, job, rows) => {
  const workspaceId = job.workspaceId;
  const emails = rows.map((r) => String(r.data.email ?? ''));
  const [users, invites, custom] = await Promise.all([User.find({ email: { $in: emails } }).select('email').lean(), Invitation.find({ workspaceId, email: { $in: emails }, acceptedAt: null, revokedAt: null, expiresAt: { $gt: new Date() } }).select('email').lean(), CustomRole.find({ workspaceId }).select('name').lean()]);
  const members = new Set((await WorkspaceMember.find({ workspaceId, userId: { $in: users.map((u) => u._id) } }).select('userId').lean()).map((m) => users.find((u) => u._id.equals(m.userId))?.email));
  const invited = new Set(invites.map((i) => i.email));
  const allowed = rolesFor('education').filter((r) => r !== 'owner' && canAssignRole(req.membership!.role as Role, r));
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (!r.problems.role) {
      const k = key(r.data.role);
      const own = custom.find((c) => key(c.name) === k);
      const role = ROLE_WORDS[k] ?? allowed.find((x) => x === k.replace(/ /g, '_'));
      if (own) r.data.customRoleId = String(own._id);
      else if (role && allowed.includes(role)) r.data.role = role;
      else r.problems.role = `"${clip(r.data.role)}" is not a role. Use for example Teacher, Counsellor, Accountant, Principal or Receptionist.`;
    }
    if (r.problems.email) continue;
    const email = String(r.data.email);
    if (seen.has(email)) r.duplicateOf = `Same email as row ${seen.get(email)}`;
    else if (members.has(email)) r.duplicateOf = 'Already in your team';
    else if (invited.has(email)) r.duplicateOf = 'Already invited';
    else seen.set(email, r.row.n);
  }
};

/** The student with this admission number, if this person may reach them. */
async function byNumber(req: Request, job: ImportDoc, rows: Checked[]) {
  const found = new Map((await Student.find({ ...studentScope(req), workspaceId: job.workspaceId, number: { $in: rows.map((r) => Number(r.data.student)).filter(Number.isInteger) } }).select('number name').lean()).map((s) => [s.number, s]));
  for (const r of rows) {
    if (r.problems.student) continue;
    const s = found.get(Number(r.data.student));
    if (!s) r.problems.student = `There is no student with admission no. ${clip(r.data.student)}.`;
    r.data.studentId = s ? String(s._id) : null;
    r.data.studentName = s?.name ?? null;
  }
}

const fees: Check = async (req, job, rows) => {
  await byNumber(req, job, rows);
  const now = today(req);
  const old = new Set((await FeeInvoice.find({ workspaceId: job.workspaceId, subjectId: { $in: rows.map((r) => r.data.studentId).filter(Boolean) }, status: { $ne: 'cancelled' } }).select('subjectId title dueDate').lean()).map((i) => `${String(i.subjectId)}:${key(i.title)}:${i.dueDate}`));
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (!r.problems.amount && !Number(r.data.amount)) r.problems.amount = 'The amount must be more than zero.';
    if (!r.problems.paid && Number(r.data.paid ?? 0) > Number(r.data.amount ?? 0)) r.problems.paid = 'More was paid than the amount.';
    if (Number(r.data.paid ?? 0) > 0) {
      if (!r.data.method && !r.problems.method) r.data.method = 'cash';
      if (!r.data.paidOn && !r.problems.paidOn) r.data.paidOn = now;
      if (!r.problems.paidOn && String(r.data.paidOn) > now) r.problems.paidOn = 'The payment date is in the future.';
    }
    if (r.problems.student || r.problems.title || r.problems.dueDate) continue;
    const k = `${String(r.data.studentId)}:${key(r.data.title)}:${String(r.data.dueDate)}`;
    if (seen.has(k)) r.duplicateOf = `Same bill as row ${seen.get(k)}`;
    else if (old.has(k)) r.duplicateOf = 'This student already has this bill';
    else seen.set(k, r.row.n);
  }
};

/** Without a batch column the student's only batch is used. */
async function inBatches(req: Request, job: ImportDoc, rows: Checked[]) {
  await byNumber(req, job, rows);
  await places(req, job, rows, 'none');
  const enrolled = await Enrolment.find({ workspaceId: job.workspaceId, studentId: { $in: rows.map((r) => r.data.studentId).filter(Boolean) }, batchId: { $in: await Batch.distinct('_id', { ...batchScope(req), workspaceId: job.workspaceId }) } }).select('studentId batchId status').lean();
  const of = new Map<string, typeof enrolled>();
  for (const e of enrolled) of.set(String(e.studentId), [...(of.get(String(e.studentId)) ?? []), e]);
  const now = today(req);
  for (const r of rows) {
    if (!r.problems.day && String(r.data.day) > now) r.problems.day = 'This day is in the future.';
    if (r.problems.student || r.problems.batch) continue;
    const mine = of.get(String(r.data.studentId)) ?? [];
    if (r.data.batchId) {
      if (!mine.some((e) => String(e.batchId) === r.data.batchId)) r.problems.batch = `${clip(r.data.studentName)} is not in this batch.`;
    } else {
      const active = mine.filter((e) => e.status === 'active');
      if (active.length === 1) r.data.batchId = String(active[0]!.batchId);
      else r.problems.batch = active.length ? 'This student is in several batches: add the batch name.' : 'This student is in no batch you can mark.';
    }
  }
}
const attendance: Check = async (req, job, rows) => {
  await inBatches(req, job, rows);
  const saved = await Attendance.find({ workspaceId: job.workspaceId, batchId: { $in: rows.map((r) => r.data.batchId).filter(Boolean) }, day: { $in: rows.map((r) => String(r.data.day)) } }).select('batchId day marks').lean();
  const old = new Map<string, string>(saved.flatMap((a) => a.marks.map((m) => [`${String(a.batchId)}:${a.day}:${String(m.studentId)}`, m.status as string] as const)));
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (Object.keys(r.problems).length) continue;
    const k = `${String(r.data.batchId)}:${String(r.data.day)}:${String(r.data.studentId)}`;
    if (seen.has(k)) r.duplicateOf = `Same student and day as row ${seen.get(k)}`;
    else if (old.has(k)) r.duplicateOf = `Already marked ${old.get(k)}`;
    seen.set(k, seen.get(k) ?? r.row.n);
  }
};
const marks: Check = async (req, job, rows) => {
  await inBatches(req, job, rows);
  const tests = await Test.find({ workspaceId: job.workspaceId, batchId: { $in: rows.map((r) => r.data.batchId).filter(Boolean) } }).select('batchId name day maxMarks results').lean();
  const testKey = (b: unknown, name: unknown, day: unknown) => `${String(b)}:${key(name)}:${String(day)}`;
  const testOf = new Map(tests.map((t) => [testKey(t.batchId, t.name, t.day), t]));
  const highest = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (!r.problems.maxMarks && (Number(r.data.maxMarks) < 1 || Number(r.data.maxMarks) > 10_000)) r.problems.maxMarks = 'Enter the highest marks, from 1 to 10,000.';
    if (!r.problems.marks && !r.problems.maxMarks && Number(r.data.marks ?? 0) > Number(r.data.maxMarks)) r.problems.marks = `Marks cannot be more than ${String(r.data.maxMarks)}.`;
    if (Object.keys(r.problems).length) continue;
    const t = testKey(r.data.batchId, r.data.test, r.data.day);
    const max = testOf.get(t)?.maxMarks ?? highest.get(t) ?? Number(r.data.maxMarks);
    highest.set(t, max);
    if (max !== Number(r.data.maxMarks)) {
      r.problems.maxMarks = `This test is out of ${max}.`;
      continue;
    }
    const k = `${t}:${String(r.data.studentId)}`;
    const old = testOf.get(t)?.results.find((x) => String(x.studentId) === r.data.studentId);
    if (seen.has(k)) r.duplicateOf = `Same student and test as row ${seen.get(k)}`;
    else if (old) r.duplicateOf = `Already has ${old.marks ?? 'no'} marks in this test`;
    seen.set(k, seen.get(k) ?? r.row.n);
  }
};

/** Every row is one class of the week. Two classes of a batch, teacher or room at the same time are an error, in the file or with what is there. */
const timetable: Check = async (req, job, rows) => {
  await places(req, job, rows, 'batch');
  const workspaceId = job.workspaceId;
  const [subjects, teachers, batches] = await Promise.all([Subject.find({ workspaceId, active: true }).select('name').lean(), staffWith(workspaceId, 'attendance:mark'), Batch.find({ workspaceId, status: 'active' }).select('name teacherId room slots').lean()]);
  const subjectOf = nameMap(subjects);
  interface Taken {
    batchId: string;
    name: string;
    day: number;
    start: string;
    end: string;
    teacherId: string | null;
    room: string;
    n: number;
  }
  const taken: Taken[] = batches.flatMap((b) => b.slots.map((s) => ({ batchId: String(b._id), name: b.name, day: s.day, start: s.start, end: s.end, teacherId: String(s.teacherId ?? b.teacherId ?? '') || null, room: key(s.room || b.room), n: 0 })));
  for (const r of rows) {
    if (r.data.subject) {
      const s = subjectOf.get(key(r.data.subject));
      r.data.subjectId = s ? String(s._id) : null;
      if (!s) r.problems.subject = `There is no subject "${clip(r.data.subject)}". Add it under Academics first.`;
    }
    if (r.data.teacher) {
      const same = teachers.filter((t) => key(t.name) === key(r.data.teacher));
      r.data.teacherId = same.length === 1 ? same[0]!.id : null;
      if (same.length !== 1) r.problems.teacher = same.length ? `Two people are called "${clip(r.data.teacher)}". Choose the teacher in the batch instead.` : `There is no teacher "${clip(r.data.teacher)}" in your team.`;
    }
    if (!r.problems.start && !r.problems.end && String(r.data.end) <= String(r.data.start)) r.problems.end = 'A class must end after it starts.';
    if (Object.keys(r.problems).length) continue;
    const b = batches.find((x) => String(x._id) === r.data.batchId)!;
    const me: Taken = { batchId: String(b._id), name: b.name, day: Number(r.data.day), start: String(r.data.start), end: String(r.data.end), teacherId: (r.data.teacherId as string | null) ?? (String(b.teacherId ?? '') || null), room: key(r.data.room || b.room), n: r.row.n };
    const where = (x: Taken) => (x.n ? `row ${x.n}` : x.name);
    const clash = taken.filter((x) => x.day === me.day && x.start < me.end && me.start < x.end);
    const own = clash.find((x) => x.batchId === me.batchId);
    if (own && own.start === me.start && own.end === me.end) r.duplicateOf = own.n ? `Same class as row ${own.n}` : 'This class is already in the timetable';
    else if (own) r.problems.start = `${b.name} already has a class ${own.start}-${own.end}${own.n ? ` (row ${own.n})` : ''}.`;
    else {
      const t = clash.find((x) => me.teacherId && x.teacherId === me.teacherId);
      const room = clash.find((x) => me.room && x.room === me.room);
      if (t) r.problems.teacher = `The teacher is teaching at this time already: ${where(t)}, ${t.start}-${t.end}.`;
      if (room) r.problems.room = `This room is used at this time already: ${where(room)}, ${room.start}-${room.end}.`;
    }
    if (!r.duplicateOf && !Object.keys(r.problems).length) taken.push(me);
  }
};

const CHECKS: Record<ImportDoc['kind'], Check> = { leads, students, parents, staff, fees, attendance, marks, timetable };
