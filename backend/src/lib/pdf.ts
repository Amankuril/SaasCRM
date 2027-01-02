import type { PdfPicture } from './pdfImage.js';

/**
 * A small PDF writer for receipts, report cards and tables: A4 pages, the built-in Helvetica font, text and lines. No library.
 * Helvetica has Latin letters only, so Hindi is written in Latin letters and ₹ as "Rs".
 */
export interface PdfText {
  x: number;
  /** From the top of the page. */
  y: number;
  text: string;
  size?: number;
  bold?: boolean;
  grey?: boolean;
  /** 0 = the first page. */
  page?: number;
}
export interface PdfLine {
  y: number;
  from?: number;
  to?: number;
  page?: number;
}
/** A frame; x and y are its top left corner. */
export interface PdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
  page?: number;
  /** Black instead of a frame. */
  fill?: boolean;
}
/** x and y are its centre. */
export interface PdfCircle {
  x: number;
  y: number;
  r: number;
  page?: number;
  fill?: boolean;
}
export interface PdfImage extends PdfRect {
  picture: PdfPicture;
}
const A4 = { width: 595, height: 842 };

const CONSONANTS: Record<string, string> = { क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', ळ: 'l' };
const VOWELS: Record<string, string> = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o' };
const SIGNS: Record<string, string> = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o' };

/** Devanagari in Latin letters, close enough to read a name: आशा → Aasha. */
function latin(text: string): string {
  return text.normalize('NFD').replace(/[\u0900-\u097F]+/g, (word) => {
    const c = [...word.replace(/\u093C/g, '')];
    let out = '';
    for (let i = 0; i < c.length; i++) {
      const ch = c[i]!;
      const next = c[i + 1] ?? '';
      if (CONSONANTS[ch]) out += CONSONANTS[ch] + (SIGNS[next] || next === '\u094D' || !next ? '' : 'a');
      else if (VOWELS[ch] || SIGNS[ch]) out += VOWELS[ch] ?? SIGNS[ch];
      else if (ch === 'ं' || ch === 'ँ') out += 'n';
      else if (ch >= '०' && ch <= '९') out += String(ch.charCodeAt(0) - 0x966);
    }
    return out.charAt(0).toUpperCase() + out.slice(1);
  }).normalize('NFC');
}

/** Bytes the font can show, as a PDF string. */
function encode(text: string): string {
  const plain = latin(text.replace(/₹\s?/g, 'Rs '))
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ');
  return [...plain].map((ch) => (ch.charCodeAt(0) < 32 || ch.length > 1 || ch.charCodeAt(0) > 255 || (ch.charCodeAt(0) > 126 && ch.charCodeAt(0) < 160) ? '?' : ch)).join('').replace(/[\\()]/g, '\\$&');
}

/** Cuts text into lines of about `width` points. */
export function wrap(text: string, width: number, size = 10): string[] {
  const max = Math.max(5, Math.floor(width / (size * 0.52)));
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else for (let i = 0; i < word.length; i += max) lines.push(word.slice(i, i + max));
  }
  return lines;
}

/** Four curves, as PDF has no circle of its own. */
function circle(x: number, y: number, r: number): string {
  const k = r * 0.5523;
  const p = (...n: number[]) => n.map((v) => v.toFixed(2)).join(' ');
  return `${p(x + r, y)} m ${p(x + r, y + k, x + k, y + r, x, y + r)} c ${p(x - k, y + r, x - r, y + k, x - r, y)} c ${p(x - r, y - k, x - k, y - r, x, y - r)} c ${p(x + k, y - r, x + r, y - k, x + r, y)} c`;
}

export function writePdf(title: string, texts: PdfText[], lines: PdfLine[] = [], landscape = false, { rects = [], images = [], circles = [] }: { rects?: PdfRect[]; images?: PdfImage[]; circles?: PdfCircle[] } = {}): Buffer {
  const [width, height] = landscape ? [A4.height, A4.width] : [A4.width, A4.height];
  const pages = 1 + [...texts, ...lines, ...rects, ...images, ...circles].reduce((n, x) => Math.max(n, x.page ?? 0), 0);
  const draw = (page: number) =>
    [
      ...rects.filter((r) => (r.page ?? 0) === page).map((r) => `${r.fill ? '0 g' : '0.7 G 0.7 w'} ${r.x} ${height - r.y - r.h} ${r.w} ${r.h} re ${r.fill ? 'f' : 'S'}`),
      ...circles.filter((c) => (c.page ?? 0) === page).map((c) => `${c.fill ? '0 g' : '0.55 G 0.6 w'} ${circle(c.x, height - c.y, c.r)} ${c.fill ? 'f' : 's'}`),
      ...images.map((m, i) => ((m.page ?? 0) === page ? `q ${m.w.toFixed(2)} 0 0 ${m.h.toFixed(2)} ${m.x.toFixed(2)} ${(height - m.y - m.h).toFixed(2)} cm /I${i} Do Q` : '')).filter(Boolean),
      ...lines.filter((l) => (l.page ?? 0) === page).map((l) => `0.8 G 0.7 w ${l.from ?? 50} ${height - l.y} m ${l.to ?? width - 50} ${height - l.y} l S`),
      ...texts.filter((t) => (t.page ?? 0) === page).map((t) => `BT ${t.grey ? '0.4' : '0.1'} g /${t.bold ? 'F2' : 'F1'} ${t.size ?? 10} Tf ${t.x} ${height - t.y} Td (${encode(t.text)}) Tj ET`),
    ].join('\n');
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  // 1 catalog, 2 pages, 3 and 4 fonts, 5 info, then each page with its contents, then the pictures.
  const all = Array.from({ length: pages }, (_, i) => i);
  const pictures = (page: number) => images.map((m, i) => ((m.page ?? 0) === page ? `/I${i} ${6 + pages * 2 + i} 0 R` : '')).filter(Boolean).join(' ');
  const objects: (string | Buffer)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${all.map((i) => `${6 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`,
    font('Helvetica'),
    font('Helvetica-Bold'),
    `<< /Title (${encode(title)}) >>`,
    ...all.flatMap((i) => {
      const body = draw(i);
      return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${pictures(i) ? ` /XObject << ${pictures(i)} >>` : ''} >> /Contents ${7 + i * 2} 0 R >>`, `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`];
    }),
    ...images.map(({ picture: p }) => Buffer.concat([Buffer.from(`<< ${p.dict} /Length ${p.data.length} >>\nstream\n`, 'latin1'), p.data, Buffer.from('\nendstream', 'latin1')])),
  ];
  const parts: Buffer[] = [];
  let size = 0;
  const add = (b: string | Buffer) => {
    const part = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(part);
    size += part.length;
  };
  add('%PDF-1.4\n');
  const at: number[] = [];
  objects.forEach((o, i) => {
    at.push(size);
    add(`${i + 1} 0 obj\n`);
    add(o);
    add('\nendobj\n');
  });
  const xref = size;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

export interface PdfTable {
  title: string;
  columns: string[];
  rows: (string | number | null)[][];
}
/** Tables over as many landscape pages as they need, with the column names on top of each. Long cells are cut. */
export function tablesPdf(title: string, subtitle: string, tables: PdfTable[]): Buffer {
  const [left, right, bottom] = [40, A4.height - 40, A4.width - 40];
  const texts: PdfText[] = [];
  const lines: PdfLine[] = [];
  let page = 0;
  let y = 48;
  const put = (x: number, text: string, size = 9, more: Partial<PdfText> = {}) => texts.push({ x, y, text, size, page, ...more });
  put(left, title, 15, { bold: true });
  y += 16;
  put(left, subtitle, 9, { grey: true });
  y += 24;
  for (const t of tables) {
    // Width by the longest value, but no column may push the others out.
    const need = t.columns.map((c, i) => Math.min(40, Math.max(c.length, 4, ...t.rows.slice(0, 2000).map((r) => String(r[i] ?? '').length))) + 2);
    const unit = (right - left) / need.reduce((a, b) => a + b, 0);
    const at = need.map((_, i) => left + unit * need.slice(0, i).reduce((a, b) => a + b, 0));
    const cut = (v: unknown, i: number) => {
      const max = Math.max(3, Math.floor((need[i]! * unit - 4) / (8 * 0.52)));
      const s = String(v ?? '');
      return s.length > max ? `${s.slice(0, max - 2)}..` : s;
    };
    const head = () => {
      t.columns.forEach((c, i) => put(at[i]!, cut(c, i), 8, { bold: true }));
      lines.push({ y: y + 5, from: left, to: right, page });
      y += 17;
    };
    if (y > bottom - 60) {
      page++;
      y = 48;
    }
    put(left, t.title, 11, { bold: true });
    y += 18;
    head();
    if (!t.rows.length) {
      put(left, 'Nothing in this period.', 8, { grey: true });
      y += 14;
    }
    for (const r of t.rows) {
      if (y > bottom) {
        page++;
        y = 48;
        head();
      }
      r.forEach((v, i) => put(at[i]!, cut(v, i), 8));
      y += 13;
    }
    y += 16;
  }
  return writePdf(title, texts, lines, true);
}
