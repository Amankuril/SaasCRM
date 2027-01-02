import { badRequest } from '../../lib/errors.js';
import { docxText, readTable, sheetKind } from '../../lib/sheet.js';

export interface ParsedQuestion {
  kind: 'single' | 'multiple' | 'number';
  text: string;
  options: string[];
  answer: number[];
  number: number | null;
  tolerance: number;
  explanation: string;
  chapter: string;
  level: 'easy' | 'medium' | 'hard';
  subject: string;
}
export interface ReadQuestions {
  questions: (ParsedQuestion & { at: string })[];
  problems: { at: string; text: string }[];
}
export const MAX_QUESTIONS = 1000;
export const MAX_OPTIONS = 6;

const LETTERS = 'ABCDEF';
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
/** "B", "b, d", "2" or the words of an option: its places. Null when it is none of them. */
export function readAnswer(raw: string, options: string[]): number[] | null {
  const s = raw.trim();
  const same = options.findIndex((o) => o && clean(o).toLowerCase() === clean(s).toLowerCase());
  if (same >= 0) return [same];
  const parts = s.replace(/option|[().]/gi, ' ').split(/[\s,;&/]+|and/i).filter(Boolean);
  // "AC" is A and C.
  const marks = parts.length === 1 && /^[a-f]{2,6}$/i.test(parts[0]!) ? [...parts[0]!] : parts;
  const places = marks.map((m) => (/^[a-f]$/i.test(m) ? LETTERS.indexOf(m.toUpperCase()) : /^[1-6]$/.test(m) ? Number(m) - 1 : -1));
  return places.length && places.every((p) => p >= 0 && p < options.length) ? [...new Set(places)].sort() : null;
}

/** Says what is wrong with a question, or null. Used for the form and for files. */
export function questionProblem(q: Pick<ParsedQuestion, 'text' | 'options' | 'answer' | 'number'> & { kind: ParsedQuestion['kind'] | 'written' }): { field: string; message: string } | null {
  if (!q.text) return { field: 'text', message: 'Write the question.' };
  if (q.kind === 'written') return null;
  if (q.kind === 'number') return q.number === null ? { field: 'number', message: 'Enter the right number.' } : null;
  if (q.options.length < 2 || q.options.length > MAX_OPTIONS || q.options.some((o) => !o)) return { field: 'options', message: `Write 2 to ${MAX_OPTIONS} options, none of them empty.` };
  if (!q.answer.length || q.answer.some((a) => a < 0 || a >= q.options.length)) return { field: 'answer', message: 'Choose the right option.' };
  if (q.kind === 'single' && q.answer.length > 1) return { field: 'answer', message: 'Only one option can be right here.' };
  return null;
}

function build(raw: { text: string; options: string[]; answer: string; explanation?: string; chapter?: string; level?: string; subject?: string }): ParsedQuestion | string {
  // Options may end early, but not have a gap.
  const options = raw.options.map(clean);
  while (options.length && !options.at(-1)) options.pop();
  const base = { text: raw.text.trim(), explanation: (raw.explanation ?? '').trim(), chapter: clean(raw.chapter ?? '').slice(0, 120), subject: clean(raw.subject ?? ''), level: (/^(easy|hard)/i.exec(raw.level ?? '')?.[1]?.toLowerCase() ?? 'medium') as ParsedQuestion['level'], tolerance: 0 };
  if (!raw.answer.trim()) return 'The right answer is missing.';
  let q: ParsedQuestion;
  if (!options.length) {
    const n = Number(raw.answer.replace(/,/g, '').trim());
    if (!Number.isFinite(n)) return 'There are no options, and the answer is not a number.';
    q = { ...base, kind: 'number', options: [], answer: [], number: n };
  } else {
    const answer = readAnswer(raw.answer, options);
    if (!answer) return `"${clean(raw.answer).slice(0, 40)}" is not one of the options.`;
    q = { ...base, kind: answer.length > 1 ? 'multiple' : 'single', options, answer, number: null };
  }
  if (q.text.length > 5000 || q.options.some((o) => o.length > 1000) || q.explanation.length > 5000) return 'This question is too long.';
  return questionProblem(q)?.message ?? q;
}

const COLUMN: [string, RegExp][] = [
  ['answer', /^(correct|right)?\s*(ans|answer|key|correct|उत्तर)/i],
  ['explanation', /^(expl|sol|hint|व्याख्या)/i],
  ['chapter', /^(chapter|topic|अध्याय)/i],
  ['level', /^(level|difficult)/i],
  ['subject', /^(subject|विषय)/i],
  ['text', /^(question|ques|q\b|प्रश्न)/i],
];
const optionOf = (c: string) => /^(?:option|opt|विकल्प)?\s*[-_ (]*([a-f]|[1-6])\)?$/i.exec(c.trim())?.[1];

function fromTable(data: Buffer, kind: 'xlsx' | 'docx' | 'csv'): ReadQuestions {
  const { columns, rows } = readTable(data, kind, MAX_QUESTIONS);
  const optionColumns = columns.flatMap((c) => {
    const o = optionOf(c);
    return o ? [{ c, place: /\d/.test(o) ? Number(o) - 1 : LETTERS.indexOf(o.toUpperCase()) }] : [];
  });
  const at = Object.fromEntries(COLUMN.map(([key, re]) => [key, columns.find((c) => !optionOf(c) && re.test(c.trim()))]));
  if (!at.text || !at.answer) throw badRequest('NO_COLUMNS', 'The file needs the columns Question, A, B, C, D and Answer. Download the sample to see how.');
  const out: ReadQuestions = { questions: [], problems: [] };
  for (const r of rows) {
    if (Object.values(r.cells).every((v) => !v)) continue;
    const cell = (k: string) => (at[k] ? (r.cells[at[k]!] ?? '') : '');
    const options = Array.from({ length: MAX_OPTIONS }, (_, i) => r.cells[optionColumns.find((o) => o.place === i)?.c ?? ''] ?? '');
    const q = build({ text: cell('text'), options, answer: cell('answer'), explanation: cell('explanation'), chapter: cell('chapter'), level: cell('level'), subject: cell('subject') });
    if (typeof q === 'string') out.problems.push({ at: `Row ${r.n}`, text: q });
    else out.questions.push({ ...q, at: `Row ${r.n}` });
  }
  return out;
}

const START = /^\s*(?:Q(?:uestion|ues)?\.?\s*)?(\d{1,4})\s*[.):]\s*(.+)$/i;
const OPTION = /(?:^|\s)\(?([A-Fa-f])[).]\s*/g;
const ANSWER = /^\s*(?:correct\s+)?(?:ans(?:wer)?|key|उत्तर)\s*[:.=-]*\s*(.+)$/i;
const WHY = /^\s*(?:sol(?:ution)?|expl(?:anation)?|व्याख्या)\s*[:.=-]+\s*(.*)$/i;

interface Typed {
  n: string;
  text: string[];
  options: string[];
  answer: string;
  why: string[];
  part: 'text' | 'options' | 'why';
}
/** Questions as teachers type them: "1. Question", "(a) ... (b) ...", "Ans: b". */
export function fromText(text: string): ReadQuestions {
  const typed: Typed[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let now = typed.at(-1);
    const answer = ANSWER.exec(line);
    const why = WHY.exec(line);
    if (now && answer) {
      now.answer = answer[1]!;
      continue;
    }
    if (now && why) {
      now.part = 'why';
      if (why[1]) now.why.push(why[1]);
      continue;
    }
    // A numbered line starts a question, unless the one before has neither options nor an answer yet.
    const start = START.exec(line);
    const fresh = !!start && (!now || now.options.length > 0 || !!now.answer);
    if (fresh) typed.push({ n: start[1]!, text: [], options: [], answer: '', why: [], part: 'text' });
    now = typed.at(-1);
    if (!now) continue;
    const rest = fresh ? start[2]! : line.trim();
    if (now.part === 'why') {
      now.why.push(rest);
      continue;
    }
    // Options must come in order, so "Vitamin B. is" in the middle of a sentence is not one.
    const cuts: { from: number; to: number }[] = [];
    for (const m of rest.matchAll(OPTION)) if (LETTERS[now.options.length + cuts.length] === m[1]!.toUpperCase()) cuts.push({ from: m.index, to: m.index + m[0].length });
    if (cuts.length && (now.options.length || cuts[0]!.from === 0 || cuts.length > 1)) {
      const before = rest.slice(0, cuts[0]!.from).trim();
      if (before && now.options.length) now.options[now.options.length - 1] += ` ${before}`;
      else if (before) now.text.push(before);
      for (const [i, c] of cuts.entries()) now.options.push(rest.slice(c.to, cuts[i + 1]?.from).trim());
      now.part = 'options';
    } else if (now.part === 'options') now.options[now.options.length - 1] += ` ${rest}`;
    else now.text.push(rest);
  }
  if (typed.length > MAX_QUESTIONS) throw badRequest('TOO_MANY_ROWS', `Upload at most ${MAX_QUESTIONS} questions at a time.`);
  const out: ReadQuestions = { questions: [], problems: [] };
  for (const t of typed) {
    const q = build({ text: t.text.join('\n'), options: t.options, answer: t.answer, explanation: t.why.join('\n') });
    if (typeof q === 'string') out.problems.push({ at: `Question ${t.n}`, text: q });
    else out.questions.push({ ...q, at: `Question ${t.n}` });
  }
  return out;
}

export function readQuestions(data: Buffer, name: string): ReadQuestions {
  const kind = sheetKind(data, name);
  if (kind === 'docx') {
    const typed = fromText(docxText(data));
    return typed.questions.length ? typed : fromTable(data, 'docx');
  }
  if (kind === 'xlsx') return fromTable(data, 'xlsx');
  if (kind === 'csv') return /\.txt$/i.test(name) ? fromText(data.toString('utf8')) : fromTable(data, 'csv');
  throw badRequest('INVALID_FILE', 'Upload an Excel (.xlsx), CSV, Word (.docx) or text (.txt) file.');
}
