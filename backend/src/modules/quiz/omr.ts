import { createHash } from 'node:crypto';
import { wrap, writePdf, type PdfCircle, type PdfLine, type PdfRect, type PdfText } from '../../lib/pdf.js';

/**
 * The OMR sheet: one A4 page with a black square in each corner, the admission number and up to 200 questions.
 * The page that prints it and the camera that reads it use these same places, so they cannot differ.
 * All numbers are points from the top left corner of an A4 page (595 x 842); places are centres.
 */
type Place = [number, number];
export interface OmrLayout {
  page: Place;
  /** Corner squares: top left, top right, bottom right, bottom left. */
  corners: Place[];
  cornerSize: number;
  /** A small square next to the top left corner: says which way up the photo is. */
  top: Place;
  /** Which test this is: filled or empty boxes. */
  code: { at: Place; on: boolean }[];
  /** Six columns for the admission number, 0 to 9 from top to bottom. */
  number: Place[][];
  items: { id: string; n: number; multiple: boolean; bubbles: Place[] }[];
  radius: number;
}
export const OMR_MAX = 200;
export const NUMBER_DIGITS = 6;
const LEFT = 36;
const FIRST = 262;
const LAST = 782;

export function omrLayout(quizId: string, items: { id: string; multiple: boolean; options: number }[]): OmrLayout {
  const wide = items.length <= 100;
  const [columns, rows] = wide ? [4, 25] : [5, 40];
  const width = (595 - 2 * LEFT) / columns;
  const step = (LAST - FIRST) / rows;
  const bits = createHash('sha256').update(quizId).digest().readUInt16BE(0);
  return {
    page: [595, 842],
    corners: [[36, 36], [559, 36], [559, 806], [36, 806]],
    cornerSize: 16,
    top: [62, 36],
    code: Array.from({ length: 12 }, (_, i) => ({ at: [188 + i * 20, 806] as Place, on: !!((bits >> i) & 1) })),
    number: Array.from({ length: NUMBER_DIGITS }, (_, c) => Array.from({ length: 10 }, (_, d) => [466 + c * 17, 92 + d * 15] as Place)),
    items: items.map((q, i) => {
      const x = LEFT + Math.floor(i / rows) * width + 28;
      const y = FIRST + (i % rows) * step;
      const gap = Math.min(22, (width - 34) / Math.max(1, q.options - 1));
      return { id: q.id, n: i + 1, multiple: q.multiple, bubbles: Array.from({ length: q.options }, (_, o) => [x + 6 + o * gap, y] as Place) };
    }),
    radius: wide ? 6.5 : 5,
  };
}

export interface OmrPerson {
  name: string;
  number: number;
  batch: string;
}
/** One page for each person with the name and the number filled in, or empty ones (null). */
export function omrPdf(institute: string, quiz: { name: string }, layout: OmrLayout, people: (OmrPerson | null)[]): Buffer {
  const texts: PdfText[] = [];
  const lines: PdfLine[] = [];
  const rects: PdfRect[] = [];
  const circles: PdfCircle[] = [];
  const mid = (text: string, [x, y]: Place, size: number, page: number, more: Partial<PdfText> = {}) => texts.push({ x: x - text.length * size * 0.3, y: y + size * 0.35, text, size, page, ...more });
  const square = ([x, y]: Place, size: number, page: number, fill: boolean) => rects.push({ x: x - size / 2, y: y - size / 2, w: size, h: size, page, fill });
  const r = layout.radius;
  people.forEach((p, page) => {
    for (const c of layout.corners) square(c, layout.cornerSize, page, true);
    square(layout.top, 9, page, true);
    for (const c of layout.code) square(c.at, 9, page, c.on);
    texts.push({ x: 82, y: 42, text: wrap(institute, 340, 14)[0] ?? '', size: 14, bold: true, page });
    texts.push({ x: LEFT, y: 72, text: wrap(quiz.name, 380, 12)[0] ?? '', size: 12, bold: true, page });
    const who: [string, string | undefined][] = [['Name', p?.name], ['Batch', p?.batch], ['Admission no.', p ? String(p.number) : '']];
    who.forEach(([label, value], i) => {
      const y = 100 + i * 24;
      texts.push({ x: LEFT, y, text: label, size: 9, grey: true, page });
      if (value) texts.push({ x: 112, y, text: wrap(value, 300, 11)[0] ?? '', size: 11, bold: true, page });
      lines.push({ y: y + 5, from: 110, to: 420, page });
    });
    const how = ['Fill the circle completely with a dark pen, like the black squares.', 'Keep the four black squares clean. Do not fold the sheet.', ...(p ? ['Your number is filled in already. Do not change it.'] : ['Write your admission number in the boxes, then fill one circle below each digit.', 'Start with zeros: 27 is 000027.'])];
    how.forEach((text, i) => texts.push({ x: LEFT, y: 182 + i * 13, text, size: 8.5, page }));
    texts.push({ x: 456, y: 64, text: 'Admission no.', size: 8, grey: true, page });
    const digits = p ? String(p.number).padStart(NUMBER_DIGITS, '0') : '';
    layout.number.forEach((column, c) => {
      const box: Place = [column[0]![0], 76];
      rects.push({ x: box[0] - 7, y: box[1] - 7, w: 14, h: 13, page });
      if (digits) mid(digits[c]!, box, 9, page, { bold: true });
      column.forEach((at, d) => {
        const fill = digits[c] === String(d);
        circles.push({ x: at[0], y: at[1], r: 6, page, fill });
        if (!fill) mid(String(d), at, 7, page, { grey: true });
      });
    });
    lines.push({ y: FIRST - 14, from: LEFT, to: 595 - LEFT, page });
    for (const q of layout.items) {
      const [x, y] = q.bubbles[0] ?? [0, 0];
      texts.push({ x: x - r - 20, y: y + 3, text: String(q.n), size: r > 6 ? 9 : 8, bold: true, page });
      q.bubbles.forEach((at, o) => {
        circles.push({ x: at[0], y: at[1], r, page });
        mid('ABCDEF'[o]!, at, r > 6 ? 7 : 6, page, { grey: true });
      });
    }
  });
  return writePdf(`OMR ${quiz.name}`, texts, lines, false, { rects, circles });
}
