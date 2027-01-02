import { Types } from 'mongoose';
import { tablesPdf, wrap, writePdf, type PdfLine, type PdfText } from '../../lib/pdf.js';
import { Subject } from '../academics/academics.model.js';
import { Contact } from '../contacts/contact.model.js';
import { byId } from '../education/access.js';
import { Batch, Course, Enrolment, Student, Test, type TestDoc } from '../education/education.model.js';
import { studentsIn, tellFamilies, whereToLook, type Told } from '../education/notify.service.js';
import { dayLabel } from '../fees/fees.service.js';
import { sendPdfFile } from '../fees/receipt.service.js';
import { Message } from '../messages/message.model.js';
import { Workspace, instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Exam, type ExamDoc } from './exam.model.js';

export interface PaperResult {
  testId: string;
  subject: string;
  day: string;
  max: number;
  pass: number;
  /** Null: absent, or not entered yet. */
  marks: number | null;
  state: 'marks' | 'absent' | 'missing';
  passed: boolean;
}
export interface ResultRow {
  studentId: string;
  name: string;
  number: number;
  rollNo: string;
  contactId: Types.ObjectId;
  batchId: string;
  batch: string;
  course: string;
  papers: PaperResult[];
  total: number;
  max: number;
  percent: number | null;
  grade: string;
  passed: boolean;
  /** All papers have marks or an absence. */
  complete: boolean;
  /** Place in the batch. People with the same percentage share it. Null while marks are missing, or when absent everywhere. */
  rank: number | null;
  held: string | null;
}
const round1 = (n: number) => Math.round(n * 10) / 10;

export const papersOf = (exam: Pick<ExamDoc, '_id' | 'workspaceId'>): Promise<TestDoc[]> => Test.find({ workspaceId: exam.workspaceId, examId: exam._id }).sort({ day: 1, start: 1, _id: 1 });
export async function subjectNames(workspaceId: unknown, ids: unknown[]) {
  return new Map((await Subject.find({ workspaceId, _id: { $in: ids.filter(Boolean) } }).select('name').lean()).map((s) => [String(s._id), s.name]));
}

/** Everybody's result, worked out from the marks. `batchIds` limits it to these classes; ranks are within a class, so they stay right. */
export async function resultsOf(ws: WorkspaceDoc, exam: ExamDoc, batchIds: Types.ObjectId[] = exam.batchIds): Promise<ResultRow[]> {
  const workspaceId = ws._id;
  const papers = (await papersOf(exam)).filter((p) => batchIds.some((b) => b.equals(p.batchId)));
  const [names, batches, enrolled] = await Promise.all([
    subjectNames(workspaceId, papers.map((p) => p.subjectId)),
    Batch.find({ workspaceId, _id: { $in: batchIds } }).select('name courseId').sort({ name: 1 }).lean(),
    Enrolment.find({ workspaceId, batchId: { $in: batchIds }, status: 'active' }).select('studentId batchId').lean(),
  ]);
  const courses = byId(await Course.find({ workspaceId, _id: { $in: batches.map((b) => b.courseId) } }).select('name').lean());
  const students = byId(await Student.find({ workspaceId, _id: { $in: [...enrolled.map((e) => e.studentId), ...papers.flatMap((p) => p.results.map((r) => r.studentId))] } }).select('name number rollNo contactId').lean());
  const published = exam.status === 'published' && exam.grades.length > 0;
  const grades = published ? exam.grades.map((g) => ({ name: g.name ?? '', from: g.from ?? 0 })) : instituteOf(ws).grades;
  const passPercent = (published ? exam.passPercent : null) ?? instituteOf(ws).passPercent;
  const held = new Map(exam.held.map((h) => [String(h.studentId), h.reason || 'On hold']));
  const out: ResultRow[] = [];
  for (const b of batches) {
    const mine = papers.filter((p) => p.batchId.equals(b._id));
    const ids = new Set([...enrolled.filter((e) => e.batchId?.equals(b._id)).map((e) => String(e.studentId)), ...mine.flatMap((p) => p.results.map((r) => String(r.studentId)))]);
    const rows = [...ids].flatMap((i): ResultRow[] => {
      const s = students.get(i);
      if (!s) return [];
      const list = mine.map((p): PaperResult => {
        const r = p.results.find((x) => String(x.studentId) === i);
        const marks = typeof r?.marks === 'number' ? r.marks : null;
        const state = marks !== null ? 'marks' : r || p.absent.some((a) => String(a) === i) ? 'absent' : 'missing';
        const pass = p.passMarks ?? round1((p.maxMarks * passPercent) / 100);
        return { testId: p.id as string, subject: names.get(String(p.subjectId)) ?? p.name, day: p.day, max: p.maxMarks, pass, marks, state, passed: marks !== null && marks >= pass };
      });
      const done = list.filter((p) => p.state !== 'missing');
      const total = round1(done.reduce((n, p) => n + (p.marks ?? 0), 0));
      const max = done.reduce((n, p) => n + p.max, 0);
      const percent = max ? round1((total / max) * 100) : null;
      return [{ studentId: i, name: s.name, number: s.number, rollNo: s.rollNo ?? '', contactId: s.contactId, batchId: String(b._id), batch: b.name, course: courses.get(String(b.courseId))?.name ?? '', papers: list, total, max, percent, grade: percent === null ? '' : (grades.find((g) => percent >= g.from)?.name ?? ''), passed: list.length > 0 && list.every((p) => p.passed), complete: list.length > 0 && done.length === list.length, rank: null, held: held.get(i) ?? null }];
    });
    const ranked = rows.filter((r) => r.complete && r.papers.some((p) => p.state === 'marks')).sort((x, y) => y.percent! - x.percent!);
    ranked.forEach((r, n) => (r.rank = n && ranked[n - 1]!.percent === r.percent ? ranked[n - 1]!.rank : n + 1));
    out.push(...rows.sort((x, y) => (x.rank ?? 1e9) - (y.rank ?? 1e9) || x.name.localeCompare(y.name)));
  }
  return out;
}

// ---- paper ----

/** Name and address of the institute on top of a page. Returns where to go on. */
/** Name, address and numbers of the institute on top of a page. Returns where the text goes on. */
export function letterhead(ws: WorkspaceDoc, t: PdfText[], lines: PdfLine[], page: number): number {
  const place = instituteOf(ws);
  let y = 60;
  for (const l of wrap(ws.name, 480, 18).slice(0, 2)) {
    t.push({ x: 50, y, text: l, size: 18, bold: true, page });
    y += 22;
  }
  for (const l of [...wrap(place.address, 480, 9).slice(0, 3), [place.phone, place.email].filter(Boolean).join('   ')].filter(Boolean)) {
    t.push({ x: 50, y, text: l, size: 9, grey: true, page });
    y += 13;
  }
  lines.push({ y: y + 8, page });
  return y + 36;
}
interface Person {
  name: string;
  number: number;
  rollNo: string;
  batch: string;
  course: string;
}
function personLines(t: PdfText[], p: Person, y: number, page: number): number {
  for (const [label, value] of [['Student', p.name], ['Admission no.', String(p.number)], ['Roll no.', p.rollNo], ['Class', [p.course, p.batch].filter(Boolean).join(' - ')]] as const) {
    if (!value) continue;
    t.push({ x: 50, y, text: label, grey: true, page }, { x: 150, y, text: wrap(value, 380)[0] ?? '', bold: label === 'Student', page });
    y += 17;
  }
  return y + 8;
}
const fit = (s: string, width: number) => wrap(s, width, 9)[0] ?? '';

export function reportCardPdf(ws: WorkspaceDoc, exam: Pick<ExamDoc, 'name'>, rows: ResultRow[]): Buffer {
  const t: PdfText[] = [];
  const lines: PdfLine[] = [];
  rows.forEach((r, page) => {
    let y = letterhead(ws, t, lines, page);
    t.push({ x: 50, y, text: `REPORT CARD: ${exam.name}`, size: 13, bold: true, page });
    y = personLines(t, r, y + 26, page);
    const cells = (v: string[], bold = false, grey = false) => v.forEach((text, i) => t.push({ x: [50, 270, 340, 410, 480][i]!, y, text, bold, grey, page }));
    cells(['Subject', 'Out of', 'To pass', 'Marks', 'Result'], false, true);
    lines.push({ y: y + 6, page });
    y += 22;
    for (const p of r.papers.slice(0, 25)) {
      cells([fit(p.subject, 210), String(p.max), String(p.pass), p.state === 'marks' ? String(p.marks) : p.state === 'absent' ? 'Absent' : '-', p.state === 'missing' ? 'Not entered' : p.passed ? 'Pass' : 'Fail']);
      y += 17;
    }
    lines.push({ y: y - 6, page });
    y += 12;
    cells(['Total', String(r.max), '', String(r.total), ''], true);
    y += 26;
    for (const [label, value] of [['Percentage', r.percent === null ? '-' : `${r.percent}%`], ['Grade', r.grade || '-'], ['Rank in class', r.rank ? String(r.rank) : '-'], ['Result', r.complete ? (r.passed ? 'Passed' : 'Not passed') : 'Incomplete']] as const) {
      t.push({ x: 50, y, text: label, grey: true, page }, { x: 150, y, text: value, bold: true, page });
      y += 18;
    }
    t.push({ x: 50, y: 760, text: 'Class teacher', grey: true, page }, { x: 430, y: 760, text: 'Principal', grey: true, page });
    t.push({ x: 50, y: 790, text: 'This report card was made by computer.', size: 8, grey: true, page });
  });
  return writePdf(`Report card ${exam.name}`, t, lines);
}

interface TicketPaper {
  subject: string;
  day: string;
  start: string;
  end: string;
  room: string;
}
export function admitCardPdf(ws: WorkspaceDoc, exam: Pick<ExamDoc, 'name' | 'instructions'>, people: (Person & { papers: TicketPaper[] })[]): Buffer {
  const t: PdfText[] = [];
  const lines: PdfLine[] = [];
  people.forEach((p, page) => {
    let y = letterhead(ws, t, lines, page);
    t.push({ x: 50, y, text: `ADMIT CARD: ${exam.name}`, size: 13, bold: true, page });
    y = personLines(t, p, y + 26, page);
    const cells = (v: string[], grey = false) => v.forEach((text, i) => t.push({ x: [50, 250, 360, 470][i]!, y, text, grey, page }));
    cells(['Subject', 'Date', 'Time', 'Room'], true);
    lines.push({ y: y + 6, page });
    y += 22;
    for (const x of p.papers.slice(0, 25)) {
      cells([fit(x.subject, 190), dayLabel(x.day), x.start ? `${x.start}${x.end ? ` - ${x.end}` : ''}` : '', fit(x.room, 80)]);
      y += 17;
    }
    lines.push({ y: y - 6, page });
    y += 16;
    for (const l of exam.instructions ? wrap(exam.instructions, 490, 9).slice(0, 12) : []) {
      t.push({ x: 50, y, text: l, size: 9, page });
      y += 13;
    }
    t.push({ x: 50, y: 760, text: "Student's signature", grey: true, page }, { x: 430, y: 760, text: 'Signature of the institute', grey: true, page });
  });
  return writePdf(`Admit card ${exam.name}`, t, lines);
}
/** Admit cards of these students (or of the whole batch), one page each. */
export async function ticketsFor(ws: WorkspaceDoc, exam: ExamDoc, batchIds: Types.ObjectId[], studentId: Types.ObjectId | null = null) {
  const workspaceId = ws._id;
  const papers = (await papersOf(exam)).filter((p) => batchIds.some((b) => b.equals(p.batchId)));
  const names = await subjectNames(workspaceId, papers.map((p) => p.subjectId));
  const enrolled = await Enrolment.find({ workspaceId, batchId: { $in: batchIds }, status: 'active', ...(studentId ? { studentId } : {}) }).select('studentId batchId').lean();
  const [students, batches] = [byId(await Student.find({ workspaceId, _id: { $in: enrolled.map((e) => e.studentId) } }).select('name number rollNo').lean()), byId(await Batch.find({ workspaceId, _id: { $in: batchIds } }).select('name courseId').lean())];
  const courses = byId(await Course.find({ workspaceId, _id: { $in: [...batches.values()].map((b) => b.courseId) } }).select('name').lean());
  return enrolled
    .flatMap((e) => {
      const [s, b] = [students.get(String(e.studentId)), batches.get(String(e.batchId))];
      if (!s || !b) return [];
      return [{ name: s.name, number: s.number, rollNo: s.rollNo ?? '', batch: b.name, course: courses.get(String(b.courseId))?.name ?? '', papers: papers.filter((p) => p.batchId.equals(b._id)).map((p) => ({ subject: names.get(String(p.subjectId)) ?? p.name, day: p.day, start: p.start ?? '', end: p.end ?? '', room: p.room })) }];
    })
    .filter((p) => p.papers.length)
    .sort((a, b) => a.batch.localeCompare(b.batch) || a.name.localeCompare(b.name));
}

/** The result of the whole class as a table. */
export function resultTable(rows: ResultRow[]) {
  const subjects = [...new Set(rows.flatMap((r) => r.papers.map((p) => p.subject)))];
  return {
    columns: ['Rank', 'No.', 'Student', 'Batch', ...subjects, 'Total', 'Out of', '%', 'Grade', 'Result'],
    rows: rows.map((r) => [r.rank ?? '', r.number, r.name, r.batch, ...subjects.map((s) => r.papers.filter((p) => p.subject === s).map((p) => (p.state === 'marks' ? p.marks : p.state === 'absent' ? 'AB' : '')).join(' / ')), r.total, r.max, r.percent ?? '', r.grade, r.complete ? (r.passed ? 'Pass' : 'Fail') : 'Incomplete'] as (string | number | null)[]),
  };
}
export const resultTablePdf = (ws: WorkspaceDoc, exam: Pick<ExamDoc, 'name'>, rows: ResultRow[]) => tablesPdf(exam.name, ws.name, [{ title: 'Result', ...resultTable(rows) }]);

// ---- messages ----

/** Timetable and admit card. Again only when a paper was moved. */
export async function tellTimetable(ws: WorkspaceDoc, exam: ExamDoc): Promise<Told> {
  const papers = await papersOf(exam);
  const total: Told = { sent: 0, failed: 0, reason: null };
  for (const b of exam.batchIds) {
    const mine = papers.filter((p) => p.batchId.equals(b));
    if (!mine.length) continue;
    const version = mine.map((p) => `${p.day.slice(2)}${p.start ?? ''}`).join('').replace(/\D/g, '').slice(0, 80);
    const told = await tellFamilies(ws, await studentsIn(ws._id, [b]), 'exam_timetable', (s) => ({ student: s.name, exam: exam.name, date: dayLabel(mine[0]!.day), link: whereToLook(ws) }), (s) => `edu-exam:${exam.id as string}:${s}:${version}`);
    total.sent += told.sent;
    total.failed += told.failed;
    total.reason ??= told.reason;
  }
  return total;
}

const resultKey = (exam: ExamDoc, r: ResultRow) => `${exam.id as string}:${r.studentId}:${r.batchId}:${r.total}-${r.max}`;
/** Who may hear the result now: published, not on hold, and with something to report. */
const announced = (exam: ExamDoc, rows: ResultRow[]) => (exam.status === 'published' ? rows.filter((r) => !r.held && r.percent !== null) : []);

/** The published result to each family, once. A corrected result goes out again. */
export async function tellResults(ws: WorkspaceDoc, exam: ExamDoc, only: string | null = null): Promise<Told> {
  const rows = announced(exam, await resultsOf(ws, exam)).filter((r) => !only || r.studentId === only);
  const of = new Map(rows.map((r) => [r.studentId, r]));
  const text = (r: ResultRow) => `${r.total} of ${r.max} (${r.percent}%)${r.grade ? `, grade ${r.grade}` : ''}${r.rank ? `, rank ${r.rank}` : ''}`;
  const { sent, failed, reason } = await tellFamilies(ws, rows.map((r) => new Types.ObjectId(r.studentId)), 'result_published', (s) => ({ student: s.name, exam: exam.name, result: text(of.get(String(s._id))!), link: whereToLook(ws) }), (s) => `edu-result:${resultKey(exam, of.get(s)!)}`);
  return { sent, failed, reason };
}

/** Background: the report card as a file, to those who wrote in the last 24 hours. Held and unpublished results never. */
export async function sendReportCards(data: { workspaceId: string; examId: string }): Promise<void> {
  const [ws, exam] = await Promise.all([Workspace.findById(data.workspaceId), Exam.findOne({ _id: data.examId, workspaceId: data.workspaceId, status: 'published' })]);
  if (!ws || !exam) return;
  for (const r of announced(exam, await resultsOf(ws, exam))) {
    const key = `edu-result-pdf:${resultKey(exam, r)}`;
    if (await Message.exists({ workspaceId: ws._id, idempotencyKey: key })) continue;
    const contact = await Contact.findOne({ _id: r.contactId, workspaceId: ws._id });
    // Only to those the message itself could be sent to: a refusal of messages counts for the file as well.
    if (!contact || contact.blocked || !(await Message.exists({ workspaceId: ws._id, idempotencyKey: `edu-result:${resultKey(exam, r)}`, status: { $ne: 'failed' } }))) continue;
    await sendPdfFile(ws, contact, { data: () => reportCardPdf(ws, exam, [r]), fileName: `report-card-${r.number}.pdf`, caption: `${exam.name}: report card of ${r.name}` }, key);
  }
}
