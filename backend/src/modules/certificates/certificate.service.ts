import type { Types } from 'mongoose';
import { writePdf, wrap, type PdfImage, type PdfLine, type PdfRect, type PdfText } from '../../lib/pdf.js';
import { readPicture } from '../../lib/pdfImage.js';
import { byId } from '../education/access.js';
import { Batch, Course, Enrolment, Student, type StudentDoc } from '../education/education.model.js';
import { letterhead } from '../exams/exam.service.js';
import { dayIn, dayLabel } from '../fees/fees.service.js';
import { PrivateFile } from '../panel/panel.model.js';
import { privateBucket } from '../panel/privateFile.service.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { CertificateTemplate } from './certificate.model.js';

/** The words in double braces, and where they come from. */
export const FIELDS = {
  name: "Student's name",
  guardian: "Parent's name",
  number: 'Admission number',
  roll: 'Roll number',
  course: 'Course or class',
  batch: 'Batch',
  birth: 'Date of birth',
  joined: 'Joined on',
  left: 'Left on',
  today: "Today's date",
  institute: 'Name of the institute',
  reason: 'Reason',
  conduct: 'Conduct',
} as const;
export type FieldKey = keyof typeof FIELDS;
/** Not in the records: typed in each time. */
export const TYPED: readonly FieldKey[] = ['reason', 'conduct'];

export const BUILT_IN = [
  { key: 'bonafide', name: 'Bonafide certificate', title: 'BONAFIDE CERTIFICATE', body: 'This is to certify that {{name}}, child of {{guardian}}, admission no. {{number}}, is a bonafide student of {{institute}} and studies in {{course}}, {{batch}}, since {{joined}}.\n\nThis certificate is issued on request for {{reason}}.' },
  { key: 'character', name: 'Character certificate', title: 'CHARACTER CERTIFICATE', body: 'This is to certify that {{name}}, child of {{guardian}}, admission no. {{number}}, has been a student of {{institute}} in {{course}} since {{joined}}.\n\nTo the best of our knowledge, the conduct of the student is {{conduct}}.' },
  { key: 'leaving', name: 'Transfer / leaving certificate', title: 'TRANSFER CERTIFICATE', body: 'This is to certify that {{name}}, child of {{guardian}}, date of birth {{birth}}, admission no. {{number}}, was a student of {{institute}} in {{course}} from {{joined}} to {{left}}.\n\nReason for leaving: {{reason}}.\nConduct: {{conduct}}.' },
  { key: 'completion', name: 'Course completion certificate', title: 'CERTIFICATE OF COMPLETION', body: 'This is to certify that {{name}}, admission no. {{number}}, has completed the course {{course}} at {{institute}}. The course was attended from {{joined}} to {{left}}.' },
] as const;

export async function templatesOf(workspaceId: Types.ObjectId) {
  const own = await CertificateTemplate.find({ workspaceId }).sort({ createdAt: 1 }).lean();
  const view = (t: { key: string; name: string; title: string; body: string; active?: boolean }, builtIn: boolean, changed: boolean) => ({ key: t.key, name: t.name, title: t.title, body: t.body, active: t.active ?? true, builtIn, changed });
  return [
    ...BUILT_IN.map((b) => {
      const mine = own.find((o) => o.key === b.key);
      return view(mine ?? b, true, !!mine);
    }),
    ...own.filter((o) => !BUILT_IN.some((b) => b.key === o.key)).map((o) => view(o, false, true)),
  ];
}
export const wordsIn = (body: string): string[] => [...new Set([...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]!))];

interface Facts {
  course: string;
  batch: string;
  joined: string;
  left: string | null;
}
/** Course and batch now, or the last ones of somebody who left. */
async function factsOf(workspaceId: Types.ObjectId, s: StudentDoc): Promise<Facts> {
  const rows = await Enrolment.find({ workspaceId, studentId: s._id }).sort({ startedOn: -1, _id: -1 }).lean();
  const e = rows.find((r) => r.status === 'active') ?? rows[0];
  const [course, batch] = await Promise.all([e ? Course.findOne({ _id: e.courseId, workspaceId }).select('name').lean() : null, e?.batchId ? Batch.findOne({ _id: e.batchId, workspaceId }).select('name').lean() : null]);
  return { course: course?.name ?? '', batch: batch?.name ?? '', joined: e?.startedOn ?? s.joinedOn, left: e?.endedOn ?? null };
}

/** The text with the student's details in it. What is not on record is listed instead of guessed. */
export async function fill(ws: WorkspaceDoc, s: StudentDoc, body: string, typed: Partial<Record<string, string>>): Promise<{ text: string; missing: string[] }> {
  const f = await factsOf(ws._id, s);
  const date = (d: string | null | undefined) => (d ? dayLabel(d) : '');
  const values: Record<FieldKey, string> = { name: s.name, guardian: s.guardianName, number: String(s.number), roll: s.rollNo, course: f.course, batch: f.batch, birth: date(s.birthDate), joined: date(f.joined), left: date(f.left), today: date(dayIn(ws.timezone)), institute: ws.name, reason: typed.reason?.trim() ?? '', conduct: typed.conduct?.trim() ?? '' };
  const missing = wordsIn(body).filter((w) => !values[w as FieldKey]);
  return { text: body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, w: string) => values[w as FieldKey] || '________'), missing: missing.map((w) => FIELDS[w as FieldKey] ?? w) };
}

export function certificatePdf(ws: WorkspaceDoc, c: { number: number; title: string; text: string; day: string }): Buffer {
  const t: PdfText[] = [];
  const lines: PdfLine[] = [];
  let y = letterhead(ws, t, lines, 0);
  t.push({ x: 50, y, text: `No. ${c.number}`, size: 10 }, { x: 420, y, text: `Date: ${dayLabel(c.day)}`, size: 10 });
  y += 56;
  // Capitals of Helvetica Bold are about 0.7 of their size wide.
  t.push({ x: Math.max(50, 297 - c.title.length * 16 * 0.35), y, text: c.title, size: 16, bold: true });
  y += 46;
  let page = 0;
  for (const part of c.text.split(/\n/)) {
    for (const l of part.trim() ? wrap(part, 495, 12) : ['']) {
      if (y > 690) {
        page++;
        y = 60;
      }
      if (l) t.push({ x: 50, y, text: l, size: 12, page });
      y += 20;
    }
  }
  t.push({ x: 50, y: 770, text: 'Seal', grey: true, page }, { x: 410, y: 770, text: 'Principal / Head', grey: true, page });
  lines.push({ y: 756, from: 400, to: 545, page });
  return writePdf(`${c.title} ${c.number}`, t, lines);
}

/** Filled in from the record, or blank for the desk. */
export async function admissionFormPdf(ws: WorkspaceDoc, s: StudentDoc | null, phone = ''): Promise<Buffer> {
  const f = s ? await factsOf(ws._id, s) : null;
  const t: PdfText[] = [];
  const lines: PdfLine[] = [];
  let y = letterhead(ws, t, lines, 0);
  t.push({ x: 50, y, text: 'ADMISSION FORM', size: 14, bold: true });
  const rects: PdfRect[] = [{ x: 455, y: y - 10, w: 90, h: 110 }];
  t.push({ x: 484, y: y + 48, text: 'Photo', size: 9, grey: true });
  y += 30;
  const gender = { male: 'Male', female: 'Female', other: 'Other' };
  const rows: [string, string][] = [
    ['Admission no.', s ? String(s.number) : ''],
    ["Student's name", s?.name ?? ''],
    ['Date of birth', s?.birthDate ? dayLabel(s.birthDate) : ''],
    ['Gender', s?.gender ? gender[s.gender] : ''],
    ['Course or class', f?.course ?? ''],
    ['Batch', f?.batch ?? ''],
    ['Date of admission', s ? dayLabel(s.joinedOn) : ''],
    ['Parent or guardian', s ? [s.guardianName, s.guardianRelation && `(${s.guardianRelation})`].filter(Boolean).join(' ') : ''],
    ['Mobile (WhatsApp)', phone],
    ['Email', s?.email ?? ''],
    ['Address', s?.address ?? ''],
    ['Emergency contact', s ? [s.emergencyName, s.emergencyPhone].filter(Boolean).join(', ') : ''],
    ['Previous school', ''],
  ];
  for (const [label, value] of rows) {
    const right = y < 250 ? 440 : 545;
    t.push({ x: 50, y, text: label, size: 10, grey: true });
    for (const [i, l] of (value ? wrap(value, right - 175, 11).slice(0, 2) : ['']).entries()) {
      if (i) y += 16;
      if (l) t.push({ x: 175, y, text: l, size: 11 });
    }
    lines.push({ y: y + 5, from: 175, to: right });
    y += 27;
  }
  y += 6;
  for (const l of wrap(`I confirm that the details above are correct. I agree that ${ws.name} keeps them for the admission and studies of the student, and sends messages about classes, fees and attendance to the number above.`, 495, 9.5)) {
    t.push({ x: 50, y, text: l, size: 9.5 });
    y += 14;
  }
  t.push({ x: 50, y: 775, text: 'Date', grey: true }, { x: 200, y: 775, text: "Parent's signature", grey: true }, { x: 410, y: 775, text: 'For the institute', grey: true });
  for (const [from, to] of [[50, 150], [200, 350], [410, 545]] as const) lines.push({ y: 761, from, to });
  return writePdf('Admission form', t, lines, false, { rects });
}

const read = (gridId: Types.ObjectId) =>
  new Promise<Buffer | null>((resolve) => {
    const parts: Buffer[] = [];
    privateBucket().openDownloadStream(gridId).on('data', (d: Buffer) => parts.push(d)).once('end', () => resolve(Buffer.concat(parts))).once('error', () => resolve(null));
  });
/** Pictures go into the PDF as they are, so very large ones are left out. */
const MAX_PHOTO = 4 * 1024 * 1024;
const MAX_ALL = 60 * 1024 * 1024;

/** Eight cards on a page, with the photo where there is one. */
export async function idCardsPdf(ws: WorkspaceDoc, batch: { _id: Types.ObjectId; name: string; courseId: Types.ObjectId }, students: StudentDoc[]): Promise<{ data: Buffer; withoutPhoto: string[] }> {
  const workspaceId = ws._id;
  const course = await Course.findOne({ _id: batch.courseId, workspaceId }).select('name').lean();
  const files = byId(await PrivateFile.find({ workspaceId, _id: { $in: students.flatMap((s) => (s.photoId ? [s.photoId] : [])) } }).lean());
  const place = instituteOf(ws);
  const t: PdfText[] = [];
  const lines: PdfLine[] = [];
  const rects: PdfRect[] = [];
  const images: PdfImage[] = [];
  const withoutPhoto: string[] = [];
  const [w, h] = [243, 153];
  let used = 0;
  for (const [i, s] of students.entries()) {
    const page = Math.floor(i / 8);
    const x = 45 + (i % 2) * (w + 18);
    const y = 50 + Math.floor((i % 8) / 2) * (h + 30);
    const put = (dx: number, dy: number, text: string, size: number, more: Partial<PdfText> = {}) => t.push({ x: x + dx, y: y + dy, text, size, page, ...more });
    rects.push({ x, y, w, h, page });
    put(10, 18, wrap(ws.name, w - 20, 11)[0] ?? '', 11, { bold: true });
    put(10, 29, wrap([place.address, place.phone].filter(Boolean).join(', '), w - 20, 6.5)[0] ?? '', 6.5, { grey: true });
    lines.push({ y: y + 36, from: x, to: x + w, page });
    const file = s.photoId ? files.get(String(s.photoId)) : undefined;
    const data = file && file.size <= MAX_PHOTO && used + file.size <= MAX_ALL ? await read(file.gridId) : null;
    const picture = data ? readPicture(data) : null;
    rects.push({ x: x + 10, y: y + 46, w: 62, h: 76, page });
    if (picture) {
      used += data!.length;
      // The whole picture, in its own shape, in the middle of the frame.
      const k = Math.min(62 / picture.width, 76 / picture.height);
      const [pw, ph] = [picture.width * k, picture.height * k];
      images.push({ x: x + 10 + (62 - pw) / 2, y: y + 46 + (76 - ph) / 2, w: pw, h: ph, page, picture });
    } else {
      withoutPhoto.push(s.name);
      put(30, 87, 'Photo', 7, { grey: true });
    }
    put(82, 56, wrap(s.name, w - 92, 11)[0] ?? '', 11, { bold: true });
    const rows = [['Adm. no.', String(s.number)], ['Roll no.', s.rollNo], ['Class', [course?.name, batch.name].filter(Boolean).join(', ')], ['Born', s.birthDate ? dayLabel(s.birthDate) : ''], ['Parent', s.guardianName], ['Emergency', s.emergencyPhone ?? '']].filter((r) => r[1]);
    rows.slice(0, 6).forEach(([label, value], n) => {
      put(82, 70 + n * 11, label!, 7.5, { grey: true });
      put(124, 70 + n * 11, wrap(value!, w - 134, 7.5)[0] ?? '', 7.5);
    });
    put(10, 143, 'If found, please return to the institute.', 6.5, { grey: true });
  }
  return { data: writePdf(`ID cards ${batch.name}`, t, lines, false, { rects, images }), withoutPhoto };
}
export const activeIn = async (workspaceId: Types.ObjectId, batchId: Types.ObjectId) => Student.find({ workspaceId, _id: { $in: await Enrolment.distinct('studentId', { workspaceId, batchId, status: 'active' }) }, status: 'active', archivedAt: null }).sort({ name: 1 }).limit(300);
