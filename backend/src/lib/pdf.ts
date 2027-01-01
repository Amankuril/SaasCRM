/**
 * A small PDF writer for receipts: one A4 page, the built-in Helvetica font, text and lines. No library.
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
}
export interface PdfLine {
  y: number;
  from?: number;
  to?: number;
}
const WIDTH = 595;
const HEIGHT = 842;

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

export function writePdf(title: string, texts: PdfText[], lines: PdfLine[] = []): Buffer {
  const draw = [
    ...lines.map((l) => `0.8 G 0.7 w ${l.from ?? 50} ${HEIGHT - l.y} m ${l.to ?? WIDTH - 50} ${HEIGHT - l.y} l S`),
    ...texts.map((t) => `BT ${t.grey ? '0.4' : '0.1'} g /${t.bold ? 'F2' : 'F1'} ${t.size ?? 10} Tf ${t.x} ${HEIGHT - t.y} Td (${encode(t.text)}) Tj ET`),
  ].join('\n');
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    font('Helvetica'),
    font('Helvetica-Bold'),
    `<< /Length ${Buffer.byteLength(draw, 'latin1')} >>\nstream\n${draw}\nendstream`,
    `<< /Title (${encode(title)}) >>`,
  ];
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objects.forEach((o, i) => {
    at.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
