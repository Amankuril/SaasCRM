import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { badRequest } from './errors.js';

/**
 * Reads tables from Excel (.xlsx), Word (.docx) and CSV files, and writes .xlsx. Only what an upload
 * needs: the first sheet or table, values as text. Sizes are limited, so a prepared file cannot fill the memory.
 */
const MAX_UNPACKED = 80 * 1024 * 1024;
const unreadable = () => badRequest('INVALID_FILE', 'This file could not be read. Save it again as .xlsx or .csv and try once more.');

function unzip(data: Buffer, wanted: (name: string) => boolean): Map<string, string> {
  let end = data.length - 22;
  while (end >= 0 && end > data.length - 66_000 && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50) throw unreadable();
  const out = new Map<string, string>();
  let at = data.readUInt32LE(end + 16);
  let total = 0;
  try {
    for (let i = data.readUInt16LE(end + 10); i > 0; i--) {
      if (data.readUInt32LE(at) !== 0x02014b50) throw unreadable();
      const [method, size, nameLength, extra, comment, offset] = [data.readUInt16LE(at + 10), data.readUInt32LE(at + 20), data.readUInt16LE(at + 28), data.readUInt16LE(at + 30), data.readUInt16LE(at + 32), data.readUInt32LE(at + 42)];
      const name = data.toString('utf8', at + 46, at + 46 + nameLength);
      at += 46 + nameLength + extra + comment;
      if (!wanted(name)) continue;
      const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
      const packed = data.subarray(start, start + size);
      const raw = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: MAX_UNPACKED - total });
      total += raw.length;
      if (total > MAX_UNPACKED) throw unreadable();
      out.set(name, raw.toString('utf8'));
    }
  } catch {
    throw unreadable();
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const text = (xml: string) =>
  xml
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, e: string) => {
      if (e[0] !== '#') return ENTITIES[e] ?? all;
      const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];
/** 46023 -> 2026-01-01. */
const serialDate = (n: number) => new Date(Math.round((n - 25_569) * 86_400) * 1000).toISOString().slice(0, 10);

function column(ref: string | undefined, fallback: number): number {
  const letters = /^[A-Z]+/.exec(ref ?? '')?.[0];
  return letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : fallback;
}

function readXlsx(data: Buffer, maxRows: number): string[][] {
  const files = unzip(data, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(n));
  // The first sheet as shown in Excel, which need not be sheet1.xml.
  const id = attr(/<sheet\s[^>]*>/.exec(files.get('xl/workbook.xml') ?? '')?.[0] ?? '', 'r:id');
  const rel = [...(files.get('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\s[^>]*>/g)].find((m) => attr(m[0], 'Id') === id)?.[0];
  const target = attr(rel ?? '', 'Target')?.replace(/^\/?(xl\/)?/, '');
  const sheet = (target && files.get(`xl/${target}`)) || files.get('xl/worksheets/sheet1.xml');
  if (!sheet) throw unreadable();
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => text(m[1]!.replace(/<rPh[\s\S]*?<\/rPh>/g, '')));
  const styles = files.get('xl/styles.xml') ?? '';
  const custom = new Set([...styles.matchAll(/<numFmt\s[^>]*>/g)].filter((m) => /[dmy]/i.test((attr(m[0], 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))).map((m) => Number(attr(m[0], 'numFmtId'))));
  const isDate = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\s[^>]*>/g)].map((m) => {
    const f = Number(attr(m[0], 'numFmtId'));
    return (f >= 14 && f <= 17) || f === 22 || custom.has(f);
  });
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const row: string[] = [];
    for (const c of (r[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = c[1]!;
      const at = column(attr(tag, 'r'), row.length);
      if (at > 199) continue;
      const type = attr(tag, 't');
      const v = /<v[^>]*>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = text(c[2] ?? '');
      else if (type === 'b') value = v === '1' ? 'yes' : 'no';
      else if (v !== undefined && type !== 'e') {
        value = text(v);
        const n = Number(value);
        if (!type || type === 'n') value = isDate[Number(attr(tag, 's') ?? 0)] && n > 1 ? serialDate(n) : Number.isFinite(n) ? String(Number(n.toPrecision(15))) : value;
      }
      while (row.length < at) row.push('');
      row[at] = value.trim();
    }
    rows.push(row);
    if (rows.length > maxRows) break;
  }
  return rows;
}

/** The first table of a Word document. */
function readDocx(data: Buffer, maxRows: number): string[][] {
  const xml = unzip(data, (n) => n === 'word/document.xml').get('word/document.xml');
  const table = /<w:tbl>([\s\S]*?)<\/w:tbl>/.exec(xml ?? '')?.[1];
  if (!table) throw badRequest('NO_TABLE', 'No table was found in this Word file. Put the list in a table, one person per row.');
  return [...table.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].slice(0, maxRows + 1).map((r) => [...r[0].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((c) => text(c[1]!.replace(/<\/w:p>/g, ' ')).replace(/\s+/g, ' ').trim()));
}

/** All the words of a Word document: a line for each paragraph, a line for each row of a table. */
export function docxText(data: Buffer): string {
  const xml = unzip(data, (n) => n === 'word/document.xml').get('word/document.xml');
  if (!xml) throw unreadable();
  const rows = xml.replace(/<w:tr\b[\s\S]*?<\/w:tr>/g, (r) => `${[...r.matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].map((c) => c[1]!.replace(/<\/w:p>/g, ' ')).join(' | ')}</w:p>`);
  return text(rows.replace(/<w:tab\/>/g, ' ').replace(/<w:br\b[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n\n')).replace(/[ \t]+/g, ' ').replace(/\n[ \n]*\n/g, '\n\n').trim();
}

export function readCsv(input: string, maxRows = Infinity): string[][] {
  const s = input.replace(/^\uFEFF/, '');
  const head = s.slice(0, s.indexOf('\n') < 0 ? undefined : s.indexOf('\n'));
  const separator = [',', ';', '\t'].map((c) => ({ c, n: head.split(c).length })).sort((a, b) => b.n - a.n)[0]!.c;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < s.length && rows.length <= maxRows; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') cell += s[++i];
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === separator) {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) endRow();
  return rows;
}

export type SheetKind = 'xlsx' | 'docx' | 'csv' | 'pdf' | 'jpeg' | 'png';
/** What the file really is, by its first bytes and not by its name. */
export function sheetKind(data: Buffer, name: string): SheetKind | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (data[0] === 0xff && data[1] === 0xd8) return 'jpeg';
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (data.subarray(0, 2).toString('latin1') === 'PK') return data.includes('word/document.xml') ? 'docx' : data.includes('xl/workbook.xml') ? 'xlsx' : null;
  return /\.(csv|txt|tsv)$/i.test(name) && !data.subarray(0, 4000).includes(0) ? 'csv' : null;
}

/** Column names and rows. Empty rows are kept (as empty), so row numbers match the file. */
export function readTable(data: Buffer, kind: 'xlsx' | 'docx' | 'csv', maxRows: number): { columns: string[]; rows: { n: number; cells: Record<string, string> }[] } {
  const all = kind === 'xlsx' ? readXlsx(data, maxRows + 20) : kind === 'docx' ? readDocx(data, maxRows + 20) : readCsv(data.toString('utf8'), maxRows + 20);
  // A title above the table is skipped: the header is the first row with at least two filled cells (or the only filled one).
  let head = all.findIndex((r) => r.filter(Boolean).length > 1);
  if (head < 0) head = all.findIndex((r) => r.some(Boolean));
  if (head < 0) throw badRequest('EMPTY_FILE', 'This file has no rows.');
  const used = new Map<string, number>();
  const columns = all[head]!.map((c, i) => {
    const name = (c || `Column ${i + 1}`).slice(0, 80).replace(/[.$]/g, ' ').trim() || `Column ${i + 1}`;
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return n > 1 ? `${name} (${n})` : name;
  });
  const rows = all.slice(head + 1).map((r, i) => ({ n: head + 2 + i, cells: Object.fromEntries(columns.map((c, k) => [c, (r[k] ?? '').slice(0, 2000)])) }));
  while (rows.length && Object.values(rows.at(-1)!.cells).every((v) => !v)) rows.pop();
  if (!rows.length) throw badRequest('EMPTY_FILE', 'This file has column names but no rows.');
  if (rows.length > maxRows) throw badRequest('TOO_MANY_ROWS', `Upload at most ${maxRows.toLocaleString('en-IN')} rows at a time. Split the file and upload the parts one after the other.`);
  return { columns, rows };
}

// ---- writing ----

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(files: [string, string][]): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const raw = Buffer.from(content, 'utf8');
    const packed = deflateRawSync(raw);
    const file = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(file.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, file, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, file]));
    parts.push(local);
    offset += local.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

const escape = (v: string) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const letter = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : letter(Math.floor(i / 26) - 1) + letter(i % 26));
export type Cell = string | number | null | undefined;

/** Text stays text (a phone number keeps its +, and "=1+1" is never a formula); numbers can be summed. */
export function writeXlsx(sheets: { name: string; rows: Cell[][]; widths?: number[] }[]): Buffer {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const sheet = (s: (typeof sheets)[number]) => {
    const widths = s.rows[0]?.map((_, i) => s.widths?.[i] ?? Math.min(40, Math.max(12, ...s.rows.slice(0, 50).map((r) => String(r[i] ?? '').length + 2)))) ?? [];
    const rows = s.rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v === null || v === undefined || v === '' ? '' : typeof v === 'number' ? `<c r="${letter(x)}${y + 1}"${y ? '' : ' s="1"'}><v>${v}</v></c>` : `<c r="${letter(x)}${y + 1}" t="inlineStr"${y ? '' : ' s="1"'}><is><t xml:space="preserve">${escape(v.slice(0, 32_000))}</t></is></c>`)).join('')}</row>`);
    return `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : ''}<sheetData>${rows.join('')}</sheetData></worksheet>`;
  };
  return zip([
    ['[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${sheets.map((s, i) => `<sheet name="${escape(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheet(s)]),
  ]);
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
