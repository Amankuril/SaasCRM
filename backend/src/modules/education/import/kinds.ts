import type { Permission } from '../../roles.js';
import type { ImportKind } from './import.model.js';

export interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  /** How the value is read. */
  type: 'text' | 'phone' | 'email' | 'date' | 'money' | 'number' | 'gender' | 'source' | 'status' | 'method' | 'role' | 'weekday' | 'time';
  max?: number;
  /** Other names of the column, lower case. */
  aka: string[];
  sample: [string, string];
}
export interface KindDef {
  label: string;
  permission: Permission;
  fields: FieldDef[];
  /** How a table is described to the AI when it reads a PDF or photo. */
  about: string;
}
const f = (key: string, label: string, type: FieldDef['type'], sample: [string, string], aka: string[] = [], required = false, max = 200): FieldDef => ({ key, label, type, sample, aka, required, max });

export const KINDS: Record<ImportKind, KindDef> = {
  leads: {
    label: 'Leads',
    permission: 'students:import',
    about: 'people who asked about a course or school admission',
    fields: [
      f('name', 'Name', 'text', ['Rohit Sharma', 'Priya Verma'], ['full name', 'student', 'student name', 'lead name', 'नाम', 'contact name'], true, 120),
      f('phone', 'Mobile number', 'phone', ['98111 22334', '+91 98222 33445'], ['phone', 'mobile', 'contact', 'contact number', 'whatsapp', 'whatsapp number', 'phone number', 'mobile no', 'मोबाइल'], true),
      f('email', 'Email', 'email', ['rohit@example.com', ''], ['email id', 'e-mail', 'mail']),
      f('course', 'Course', 'text', ['', ''], ['class', 'program', 'interested in', 'course interested'], false, 120),
      f('source', 'Source', 'source', ['Walk-in', 'Justdial'], ['lead source', 'came from']),
      f('parentName', 'Parent name', 'text', ['Mr Sharma', ''], ['father name', "father's name", 'guardian', 'guardian name'], false, 120),
      f('parentPhone', 'Parent phone', 'phone', ['', ''], ['father mobile', 'parent mobile', 'parent number']),
      f('school', 'School or college', 'text', ['DPS Rohini', ''], ['school', 'college', 'current school'], false, 160),
      f('qualification', 'Last qualification', 'text', ['Class 11', ''], ['qualification', 'education', 'previous class'], false, 120),
      f('location', 'Area or city', 'text', ['Rohini, Delhi', ''], ['city', 'location', 'area', 'address'], false, 160),
      f('note', 'Note', 'text', ['Asked about weekend batch', ''], ['remark', 'remarks', 'comments', 'notes', 'message'], false, 1000),
    ],
  },
  students: {
    label: 'Students',
    permission: 'students:import',
    about: 'students of a coaching institute or school',
    fields: [
      f('name', 'Student name', 'text', ['Aarav Singh', 'Anaya Singh'], ['name', 'full name', 'student', 'नाम'], true, 120),
      f('phone', 'Parent mobile', 'phone', ['98111 22334', '98111 22334'], ['mobile', 'phone', 'contact', 'parent phone', 'father mobile', 'phone number', 'mobile number', 'contact number', 'whatsapp', 'मोबाइल'], true),
      f('guardianName', 'Parent name', 'text', ['Mr Vikram Singh', 'Mr Vikram Singh'], ['father name', "father's name", 'guardian', 'guardian name', 'parent'], false, 120),
      f('guardianRelation', 'Relation', 'text', ['Father', 'Father'], ['relationship'], false, 40),
      f('course', 'Course', 'text', ['', ''], ['class', 'program', 'standard'], false, 120),
      f('batch', 'Batch', 'text', ['', ''], ['section', 'group'], false, 120),
      f('joinedOn', 'Admission date', 'date', ['01-04-2026', '01-04-2026'], ['joining date', 'date of admission', 'joined on', 'doa', 'date of joining']),
      f('birthDate', 'Date of birth', 'date', ['15-08-2010', '20-11-2012'], ['dob', 'birth date', 'birthday']),
      f('gender', 'Gender', 'gender', ['Male', 'Female'], ['sex']),
      f('rollNo', 'Roll number', 'text', ['12', '7'], ['roll no', 'roll'], false, 30),
      f('email', 'Email', 'email', ['', ''], ['email id', 'e-mail']),
      f('address', 'Address', 'text', ['Sector 7, Rohini', 'Sector 7, Rohini'], ['residence', 'पता'], false, 500),
      f('studentPhone', 'Student mobile', 'phone', ['', ''], ['student phone', 'student number']),
    ],
  },
  parents: {
    label: 'Parents',
    permission: 'students:import',
    about: 'parents or guardians of students',
    fields: [
      f('phone', 'Parent mobile', 'phone', ['98111 22334', '98222 33445'], ['mobile', 'phone', 'contact', 'phone number', 'mobile number', 'whatsapp'], true),
      f('name', 'Parent name', 'text', ['Mr Vikram Singh', 'Mrs Rekha Verma'], ['guardian', 'guardian name'], false, 120),
      f('relation', 'Relation', 'text', ['Father', 'Mother'], ['relationship'], false, 40),
      f('fatherName', "Father's name", 'text', ['Vikram Singh', ''], ['father', 'father name'], false, 120),
      f('motherName', "Mother's name", 'text', ['Sunita Singh', 'Rekha Verma'], ['mother', 'mother name'], false, 120),
      f('email', 'Email', 'email', ['vikram@example.com', ''], ['email id', 'e-mail']),
      f('altPhone', 'Second number', 'phone', ['', ''], ['alternate number', 'alternate phone', 'other number']),
      f('occupation', 'Occupation', 'text', ['Business', 'Teacher'], ['profession', 'job'], false, 120),
      f('address', 'Address', 'text', ['Sector 7, Rohini', ''], ['residence'], false, 500),
      f('emergencyName', 'Emergency contact', 'text', ['', ''], ['emergency name'], false, 120),
      f('emergencyPhone', 'Emergency number', 'phone', ['', ''], ['emergency phone', 'emergency contact number']),
    ],
  },
  staff: {
    label: 'Staff',
    permission: 'members:manage',
    about: 'teachers and other staff',
    fields: [
      f('name', 'Name', 'text', ['Neha Gupta', 'Vikas Rao'], ['full name', 'teacher', 'staff name', 'employee name'], false, 120),
      f('email', 'Email', 'email', ['neha@example.com', 'vikas@example.com'], ['email id', 'e-mail', 'mail'], true),
      f('role', 'Role', 'role', ['Teacher', 'Counsellor'], ['designation', 'position', 'post'], true),
    ],
  },
  fees: {
    label: 'Fees',
    permission: 'fees:manage',
    about: 'fee bills of students, with what was already paid',
    fields: [
      f('student', 'Admission no.', 'number', ['1', '2'], ['admission number', 'student number', 'student id', 'enrolment no', 'adm no', 'id'], true),
      f('title', 'Fee for', 'text', ['April 2026 tuition fee', 'Exam fee'], ['title', 'fee', 'fee type', 'particulars', 'description', 'fee head'], true),
      f('amount', 'Amount', 'money', ['5000', '800'], ['fee amount', 'total', 'total fee'], true),
      f('dueDate', 'Due date', 'date', ['10-04-2026', '15-04-2026'], ['due on', 'last date', 'due'], true),
      f('paid', 'Paid', 'money', ['5000', ''], ['paid amount', 'amount paid', 'received', 'deposit']),
      f('paidOn', 'Paid on', 'date', ['05-04-2026', ''], ['payment date', 'receipt date', 'date of payment']),
      f('method', 'Paid by', 'method', ['UPI', ''], ['mode', 'payment mode', 'method']),
      f('reference', 'Reference', 'text', ['', ''], ['receipt no', 'transaction id', 'utr', 'ref no'], false, 100),
    ],
  },
  attendance: {
    label: 'Attendance',
    permission: 'attendance:mark',
    about: 'attendance of students on certain days',
    fields: [
      f('student', 'Admission no.', 'number', ['1', '2'], ['admission number', 'student number', 'student id', 'adm no', 'id'], true),
      f('batch', 'Batch', 'text', ['', ''], ['class', 'section', 'group'], false, 120),
      f('day', 'Date', 'date', ['01-04-2026', '01-04-2026'], ['day', 'attendance date'], true),
      f('status', 'Status', 'status', ['P', 'A'], ['attendance', 'present/absent', 'p/a'], true),
    ],
  },
  marks: {
    label: 'Marks',
    permission: 'attendance:mark',
    about: 'marks of students in tests',
    fields: [
      f('student', 'Admission no.', 'number', ['1', '2'], ['admission number', 'student number', 'student id', 'adm no', 'id'], true),
      f('batch', 'Batch', 'text', ['', ''], ['class', 'section', 'group'], false, 120),
      f('test', 'Test name', 'text', ['Unit test 1', 'Unit test 1'], ['test', 'exam', 'exam name', 'subject'], true, 120),
      f('day', 'Test date', 'date', ['12-04-2026', '12-04-2026'], ['date', 'exam date'], true),
      f('maxMarks', 'Out of', 'number', ['100', '100'], ['max marks', 'maximum marks', 'total marks', 'max'], true),
      f('marks', 'Marks', 'number', ['78', ''], ['marks obtained', 'score', 'obtained'], false),
    ],
  },
  timetable: {
    label: 'Timetable',
    permission: 'batches:manage',
    about: 'weekly classes of batches',
    fields: [
      f('batch', 'Batch', 'text', ['', ''], ['class', 'section', 'group'], true, 120),
      f('day', 'Day', 'weekday', ['Monday', 'Tuesday'], ['weekday', 'day of week'], true),
      f('start', 'From', 'time', ['09:00', '10:30'], ['start', 'start time', 'from time'], true),
      f('end', 'To', 'time', ['10:00', '11:30'], ['end', 'end time', 'to time'], true),
      f('subject', 'Subject', 'text', ['', ''], ['paper'], false, 80),
      f('teacher', 'Teacher', 'text', ['', ''], ['faculty', 'teacher name'], false, 120),
      f('room', 'Room', 'text', ['101', '101'], ['room no', 'classroom', 'hall'], false, 60),
    ],
  },
};

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
/** Best guess which column holds which field: the label first, then the other names, each column once. */
export function suggestMapping(kind: ImportKind, columns: string[]): Record<string, string> {
  const free = new Map(columns.map((c) => [c, plain(c)]));
  const out: Record<string, string> = {};
  const take = (field: FieldDef, test: (c: string) => boolean) => {
    if (out[field.key]) return;
    const hit = [...free].find(([, p]) => p && test(p));
    if (!hit) return;
    out[field.key] = hit[0];
    free.delete(hit[0]);
  };
  const { fields } = KINDS[kind];
  for (const field of fields) take(field, (p) => p === plain(field.label) || p === field.key.toLowerCase());
  for (const field of fields) take(field, (p) => field.aka.some((a) => plain(a) === p));
  for (const field of fields) if (field.required) take(field, (p) => field.aka.some((a) => a.length > 3 && p.includes(plain(a))));
  return out;
}
