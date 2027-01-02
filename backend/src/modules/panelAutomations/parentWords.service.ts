import { Schema, model, type Types } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { handOff } from '../ai/ai.service.js';
import { AutoReply } from '../autoreplies/autoReply.model.js';
import { formatMoney } from '../commerce/money.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { attendancePct } from '../education/attendance.service.js';
import { Homework, Material, Submission } from '../academics/academics.model.js';
import { batchesOf, classesBetween } from '../academics/timetable.service.js';
import { Attendance, Course, Student, Test } from '../education/education.model.js';
import { portalUrl } from '../education/notify.service.js';
import { Guardian } from '../education/guardian.routes.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { balanceOf, dayIn, dayLabel, paymentLinkFor } from '../fees/fees.service.js';
import { sendReceiptFile } from '../fees/receipt.service.js';
import { Flow, FlowVersion } from '../flows/flow.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { addDays } from '../reminders/schedule.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PanelAutomation } from './panelAutomation.model.js';

/** One word from a parent, answered from the institute's own records. */
export const PARENT_WORDS = [
  { key: 'fees', label: 'Fees due and payment link', words: ['fees', 'fee', 'fees due', 'due', 'dues', 'pay fees', 'fees kitni hai', 'fees kitni baki hai', 'kitni fees baki hai', 'fees batao', 'फीस', 'फ़ीस', 'शुल्क', 'फीस कितनी है', 'फीस कितनी बाकी है', 'फीस बताओ'] },
  { key: 'receipt', label: 'Last fee receipt as PDF', words: ['receipt', 'fee receipt', 'fees receipt', 'receipt bhejo', 'rasid', 'raseed', 'रसीद', 'फीस रसीद', 'फीस की रसीद'] },
  { key: 'attendance', label: 'Attendance of this month', words: ['attendance', 'hajri', 'haziri', 'attendance batao', 'हाजिरी', 'हाज़िरी', 'हाजरी', 'उपस्थिति'] },
  { key: 'result', label: 'Last test marks', words: ['result', 'results', 'marks', 'test marks', 'test result', 'natija', 'रिजल्ट', 'रिज़ल्ट', 'परिणाम', 'नतीजा', 'अंक'] },
  { key: 'timetable', label: 'Classes today and tomorrow', words: ['timetable', 'time table', 'class time', 'class timing', 'aaj ki class', 'kal ki class', 'समय सारणी', 'टाइम टेबल', 'टाइमटेबल'] },
  { key: 'homework', label: 'Homework to hand in', words: ['homework', 'home work', 'hw', 'homework batao', 'grih karya', 'होमवर्क', 'गृहकार्य', 'गृह कार्य'] },
  { key: 'notes', label: 'Study material', words: ['notes', 'study material', 'material', 'notes bhejo', 'नोट्स', 'अध्ययन सामग्री'] },
  { key: 'admission', label: 'Courses and fees', words: ['admission', 'admissions', 'course', 'courses', 'admission kaise le', 'एडमिशन', 'प्रवेश', 'दाखिला', 'कोर्स'] },
  { key: 'support', label: 'Talk to a person', words: ['support', 'help', 'human', 'talk to human', 'talk to a human', 'madad', 'मदद', 'सहायता', 'स्टाफ से बात'] },
] as const;
export type WordKey = (typeof PARENT_WORDS)[number]['key'];
/** STOP and START always work and can never be given another meaning. */
export const LOCKED_WORDS = ['stop', 'stop all', 'unsubscribe', 'opt out', 'start', 'subscribe', 'opt in'];

export const normalWord = (s: string) => s.normalize('NFC').toLowerCase().replace(/[.!?।]+$/g, '').replace(/\s+/g, ' ').trim();

interface WordSettings {
  enabled?: boolean | null;
  off?: string[] | null;
  extra?: unknown;
  used?: unknown;
}
const extraOf = (s: WordSettings | null | undefined) => (s?.extra ?? {}) as Partial<Record<WordKey, string[]>>;

export function wordFor(s: WordSettings | null | undefined, text: string): WordKey | null {
  if (!s?.enabled) return null;
  const word = normalWord(text);
  if (!word) return null;
  const extra = extraOf(s);
  return PARENT_WORDS.find((w) => !s.off?.includes(w.key) && ((w.words as readonly string[]).some((x) => normalWord(x) === word) || extra[w.key]?.some((x) => normalWord(x) === word)))?.key ?? null;
}

/** Waiting for a parent with more than one child to say which one. Forgotten after half an hour. */
const askSchema = new Schema({ workspaceId: workspaceIdField, contactId: { type: Schema.Types.ObjectId, required: true }, word: { type: String, required: true }, studentIds: { type: [Schema.Types.ObjectId], required: true }, hindi: { type: Boolean, default: false }, expiresAt: { type: Date, required: true } });
askSchema.plugin(tenantScoped);
askSchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
askSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const ParentAsk = model('ParentWordAsk', askSchema);
const ASK_MS = 30 * 60_000;

const settingsOf = async (workspaceId: Types.ObjectId) => (await PanelAutomation.findOne({ workspaceId, 'words.enabled': true }).select('words').lean())?.words ?? null;

/** Students this number is registered for: as the parent, as the other parent, or as the student. */
export async function studentsOf(ws: WorkspaceDoc, contact: Pick<ContactDoc, '_id' | 'phoneE164'>) {
  const workspaceId = ws._id;
  const other = await Guardian.distinct('contactId', { workspaceId, altPhone: contact.phoneE164 });
  return Student.find({ workspaceId, status: 'active', archivedAt: null, $or: [{ contactId: { $in: [contact._id, ...other] } }, { phone: contact.phoneE164 }] }).select('name number rollNo contactId phone').sort({ name: 1 }).limit(9).lean();
}
type Child = Awaited<ReturnType<typeof studentsOf>>[number];

const isHindi = (s: string) => /[\u0900-\u097F]/.test(s);

interface Message {
  id: string;
  text: string;
}

/** Answers a built-in word. `only` looks at one part: SUPPORT comes before everything else. False when the text is no such word. */
export async function handleParentWord(ws: WorkspaceDoc, contact: ContactDoc, message: Message, only: 'support' | 'rest'): Promise<boolean> {
  if (ws.panel !== 'education' || !message.text || message.text.length > 60) return false;
  const workspaceId = ws._id;
  const settings = await settingsOf(workspaceId);
  if (!settings) return false;
  let word = wordFor(settings, message.text);
  if (only === 'support' ? word !== 'support' : word === 'support') return false;
  let hindi = isHindi(message.text);
  let child: Child | null = null;

  if (!word) {
    // "2" after we asked which child.
    const n = Number(message.text.trim().replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)));
    if (!Number.isInteger(n) || n < 1 || n > 9) return false;
    const ask = await ParentAsk.findOne({ workspaceId, contactId: contact._id, expiresAt: { $gt: new Date() } }).lean();
    const id = ask?.studentIds[n - 1];
    if (!ask || !id) return false;
    // Still theirs: the list was made a while ago.
    child = (await studentsOf(ws, contact)).find((s) => s._id.equals(id)) ?? null;
    if (!child) return false;
    word = ask.word as WordKey;
    hindi = !!ask.hindi;
  }
  await PanelAutomation.updateOne({ workspaceId }, { $inc: { [`words.used.${word}`]: 1 } });

  const send = (text: string) => queueOutboundMessage(ws, null, { to: contact.phoneE164, type: 'text', text: text.slice(0, 4096) }, `word:${message.id}`);
  const help = settings.off?.includes('support') ? '' : hindi ? '\nटीम से बात करने के लिए SUPPORT लिखें।' : '\nTo talk to our team, reply SUPPORT.';

  if (word === 'support') {
    const conv = await Conversation.findOne({ workspaceId, contactId: contact._id }).select('assigneeId').lean();
    if (contact.ownerId && !conv?.assigneeId) await Conversation.updateOne({ workspaceId, contactId: contact._id }, { $set: { assigneeId: contact.ownerId, assignedAt: new Date() } });
    await handOff(ws, contact, 'They asked to talk to a person.', hindi ? 'ठीक है। हमारी टीम यहीं आपको जवाब देगी।' : 'Sure. Our team will reply to you here.');
    return true;
  }
  if (word === 'admission') {
    await send((await coursesText(ws, hindi)) + help);
    return true;
  }

  const children = child ? [child] : await studentsOf(ws, contact);
  if (!children.length) {
    await send((hindi ? 'इस नंबर से कोई विद्यार्थी जुड़ा नहीं है, इसलिए हम यहाँ जानकारी नहीं दे सकते। कोर्स और फीस जानने के लिए COURSE लिखें।' : 'No student is registered with this number, so we cannot share details here. For our courses and fees, reply COURSE.') + help);
    return true;
  }
  if (children.length > 1) {
    await ParentAsk.findOneAndUpdate({ workspaceId, contactId: contact._id }, { $set: { word, hindi, studentIds: children.map((c) => c._id), expiresAt: new Date(Date.now() + ASK_MS) } }, { upsert: true });
    await send(`${hindi ? 'किस विद्यार्थी के लिए? नंबर लिखकर भेजें:' : 'Which student? Reply with the number:'}\n${children.map((c, i) => `${i + 1}. ${c.name}`).join('\n')}`);
    return true;
  }
  const student = children[0]!;
  // The choice stays open, so "1" and then "2" both work.
  if (word === 'receipt') return receipt(ws, contact, student, hindi, `word:${message.id}`, send);
  const answer = { fees: feesText, attendance: attendanceText, result: resultText, timetable: timetableText, homework: homeworkText, notes: notesText }[word];
  await send(await answer(ws, student, hindi));
  return true;
}

async function feesText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  const open = (await FeeInvoice.find({ workspaceId: ws._id, subjectType: 'student', subjectId: student._id, status: { $in: ['open', 'partial'] } }).sort({ dueDate: 1 }).limit(50)).filter((i) => balanceOf(i) > 0);
  if (!open.length) return hindi ? `${student.name} की कोई फीस बाकी नहीं है। धन्यवाद!` : `No fees are due for ${student.name}. Thank you!`;
  const today = dayIn(ws.timezone);
  const lines = open.slice(0, 8).map((i) => {
    const late = i.dueDate < today;
    return `• ${i.title}: ${formatMoney(balanceOf(i), i.currency)}, ${hindi ? `${late ? 'अंतिम तिथि थी' : 'अंतिम तिथि'} ${dayLabel(i.dueDate)}` : `${late ? 'was due' : 'due'} ${dayLabel(i.dueDate)}`}`;
  });
  const total = formatMoney(open.reduce((n, i) => n + balanceOf(i), 0), open[0]!.currency);
  let link = '';
  try {
    link = await paymentLinkFor(ws, open[0]!);
  } catch (err) {
    if (!(err instanceof AppError)) logger.warn({ err }, 'No payment link for a FEES answer');
  }
  return [
    hindi ? `${student.name} की बाकी फीस: ${total}` : `Fees due for ${student.name}: ${total}`,
    ...lines,
    ...(open.length > lines.length ? [hindi ? `और ${open.length - lines.length} बिल` : `and ${open.length - lines.length} more`] : []),
    ...(link ? [hindi ? `\n${open[0]!.title} यहाँ भरें: ${link}` : `\nPay ${open[0]!.title} here: ${link}`] : []),
  ].join('\n');
}

async function receipt(ws: WorkspaceDoc, contact: ContactDoc, student: Child, hindi: boolean, key: string, send: (t: string) => Promise<unknown>): Promise<boolean> {
  const workspaceId = ws._id;
  const bills = await FeeInvoice.find({ workspaceId, subjectType: 'student', subjectId: student._id, paid: { $gt: 0 } }).sort({ updatedAt: -1 }).limit(100);
  const last = bills.length ? await FeePayment.findOne({ workspaceId, invoiceId: { $in: bills.map((b) => b._id) }, type: 'payment' }).sort({ day: -1, _id: -1 }) : null;
  const bill = bills.find((b) => last?.invoiceId.equals(b._id));
  if (!last || !bill) await send(hindi ? `${student.name} के लिए अभी कोई रसीद नहीं है।` : `There is no receipt for ${student.name} yet.`);
  else if (!(await sendReceiptFile(ws, contact, bill, last, key))) await send(hindi ? `${student.name}: रसीद नं. ${last.receipt}, ${formatMoney(last.amount, bill.currency)}, ${dayLabel(last.day)}, ${bill.title}` : `${student.name}: receipt no. ${last.receipt}, ${formatMoney(last.amount, bill.currency)} on ${dayLabel(last.day)} for ${bill.title}`);
  return true;
}

async function attendanceText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  const workspaceId = ws._id;
  const today = dayIn(ws.timezone);
  const from = `${today.slice(0, 7)}-01`;
  const days = await Attendance.find({ workspaceId, 'marks.studentId': student._id, day: { $gte: from, $lte: today } }).sort({ day: 1 }).select('day marks').lean();
  const month = new Intl.DateTimeFormat(hindi ? 'hi-IN' : 'en-IN', { month: 'long', timeZone: 'UTC' }).format(new Date(`${from}T00:00:00Z`));
  if (!days.length) return hindi ? `${month} में ${student.name} की हाजिरी अभी नहीं लगी है।` : `No attendance of ${student.name} is marked in ${month} yet.`;
  const pct = (await attendancePct(workspaceId, [student._id], { from, to: today })).get(String(student._id));
  const on = (status: string) => [...new Set(days.filter((d) => d.marks.some((m) => m.studentId.equals(student._id) && m.status === status)).map((d) => Number(d.day.slice(8))))];
  const [absent, leave] = [on('absent'), on('leave')];
  return [
    hindi ? `${month} में ${student.name} की हाजिरी: ${pct === undefined ? 'केवल छुट्टी' : `${pct}%`}` : `Attendance of ${student.name} in ${month}: ${pct === undefined ? 'only leave so far' : `${pct}%`}`,
    absent.length ? `${hindi ? 'अनुपस्थित' : 'Absent on'}: ${absent.join(', ')}` : hindi ? 'कोई अनुपस्थिति नहीं' : 'No absence',
    ...(leave.length ? [`${hindi ? 'छुट्टी' : 'On leave'}: ${leave.join(', ')}`] : []),
  ].join('\n');
}

async function resultText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  // Only marks the institute has already sent out: a word must not show a result before it is announced.
  const tests = await Test.find({ workspaceId: ws._id, held: { $ne: student._id }, 'results.studentId': student._id, $or: [{ examId: null, sent: student._id }, { locked: true }] }).sort({ day: -1 }).limit(8).lean();
  if (!tests.length) return hindi ? `${student.name} का कोई रिजल्ट अभी जारी नहीं हुआ है।` : `No result of ${student.name} has been announced yet.`;
  return [hindi ? `${student.name} के पिछले रिजल्ट:` : `Last results of ${student.name}:`, ...tests.map((t) => {
    const marks = t.results.find((r) => r.studentId.equals(student._id))?.marks;
    return `• ${t.name} (${dayLabel(t.day)}): ${typeof marks === 'number' ? `${marks}/${t.maxMarks}` : hindi ? 'परीक्षा नहीं दी' : 'did not take it'}`;
  })].join('\n');
}

async function timetableText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  const today = dayIn(ws.timezone);
  const all = await classesBetween(ws._id, await batchesOf(ws._id, student._id), today, addDays(today, 1));
  const part = (day: string, label: string) => {
    const mine = all.filter((c) => c.day === day);
    const off = mine.find((c) => c.state === 'holiday');
    const lines = off
      ? [`• ${hindi ? 'छुट्टी' : 'Holiday'}: ${off.note}`]
      : mine.map((c) => `• ${c.start}–${c.end} ${c.batch}${c.subject ? ` ${c.subject}` : ''}${c.state === 'cancelled' ? ` (${hindi ? 'रद्द' : 'cancelled'})` : c.room ? `, ${hindi ? 'कमरा' : 'room'} ${c.room}` : ''}`);
    return `${label}:\n${lines.length ? lines.join('\n') : hindi ? '• कोई क्लास नहीं' : '• No class'}`;
  };
  return `${student.name}\n${part(today, hindi ? 'आज' : 'Today')}\n${part(addDays(today, 1), hindi ? 'कल' : 'Tomorrow')}`;
}

/** Published homework that is not handed in yet and not long over. */
async function homeworkText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  const workspaceId = ws._id;
  const batches = await batchesOf(workspaceId, student._id);
  const today = dayIn(ws.timezone);
  const done = await Submission.distinct('homeworkId', { workspaceId, studentId: student._id, status: { $ne: 'redo' } });
  const open = await Homework.find({ workspaceId, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null }, dueOn: { $gte: addDays(today, -7) }, _id: { $nin: done } }).sort({ dueOn: 1 }).limit(8).lean();
  if (!open.length) return hindi ? `${student.name} का कोई होमवर्क बाकी नहीं है।` : `${student.name} has no homework to hand in.`;
  const link = portalUrl(ws);
  return [hindi ? `${student.name} का बाकी होमवर्क:` : `Homework of ${student.name}:`, ...open.map((h) => `• ${h.title}: ${hindi ? 'अंतिम तिथि' : 'last date'} ${dayLabel(h.dueOn)}`), ...(link ? [link] : [])].join('\n');
}

async function notesText(ws: WorkspaceDoc, student: Child, hindi: boolean): Promise<string> {
  const batches = await batchesOf(ws._id, student._id);
  const list = await Material.find({ workspaceId: ws._id, batchIds: { $in: batches.map((b) => b._id) }, publishedAt: { $ne: null } }).sort({ publishedAt: -1 }).limit(8).lean();
  if (!list.length) return hindi ? `${student.name} के लिए अभी कोई अध्ययन सामग्री नहीं है।` : `There is no study material for ${student.name} yet.`;
  const link = portalUrl(ws);
  return [hindi ? `${student.name} की अध्ययन सामग्री:` : `Study material for ${student.name}:`, ...list.map((m) => `• ${m.title}${m.chapter ? ` (${m.chapter})` : ''}${m.url ? `: ${m.url}` : ''}`), ...(link ? [link] : [])].join('\n');
}

async function coursesText(ws: WorkspaceDoc, hindi: boolean): Promise<string> {
  const courses = await Course.find({ workspaceId: ws._id, active: true }).sort({ name: 1 }).limit(15).lean();
  if (!courses.length) return hindi ? 'हमारी टीम आपको कोर्स की जानकारी देगी।' : 'Our team will tell you about our courses.';
  return `${hindi ? `${ws.name} के कोर्स:` : `Courses at ${ws.name}:`}\n${courses.map((c) => `• ${c.name}${c.duration ? ` (${c.duration})` : ''}: ${formatMoney(c.fee, ws.currency)}`).join('\n')}`;
}

// ---- for the settings screen ----

export interface Clash {
  word: string;
  by: string;
}

/** Words of live auto replies and flows, which answer before the built-in ones. */
async function liveWords(workspaceId: Types.ObjectId): Promise<(Clash & { contains: boolean })[]> {
  const [replies, flows] = await Promise.all([AutoReply.find({ workspaceId, active: true, match: { $in: ['equals', 'contains'] } }).select('name match keywords').lean(), Flow.find({ workspaceId, status: 'active', publishedVersionId: { $ne: null } }).select('name publishedVersionId').lean()]);
  const versions = await FlowVersion.find({ workspaceId, _id: { $in: flows.map((f) => f.publishedVersionId) } }).select('flowId trigger').lean();
  return [
    ...replies.flatMap((r) => r.keywords.map((k) => ({ word: normalWord(k), by: `auto reply "${r.name}"`, contains: r.match === 'contains' }))),
    ...versions.flatMap((v) => (v.trigger?.event === 'keyword' ? v.trigger.keywords.map((k) => ({ word: normalWord(k), by: `flow "${flows.find((f) => f._id.equals(v.flowId))?.name ?? ''}"`, contains: v.trigger?.match === 'contains' })) : [])),
  ].filter((w) => w.word);
}

export async function wordsView(workspaceId: Types.ObjectId, s: WordSettings | null | undefined) {
  const live = await liveWords(workspaceId);
  const used = (s?.used ?? {}) as Record<string, number>;
  return {
    enabled: !!s?.enabled,
    locked: LOCKED_WORDS,
    list: PARENT_WORDS.map((w) => {
      const extra = extraOf(s)[w.key] ?? [];
      const all = [...w.words, ...extra].map(normalWord);
      // SUPPORT is looked at first, so nothing can take it over.
      const clashes = w.key === 'support' ? [] : live.filter((l) => all.some((x) => (l.contains ? x.includes(l.word) : x === l.word))).map(({ word, by }) => ({ word, by }));
      return { key: w.key, label: w.label, words: w.words, extra, on: !s?.off?.includes(w.key), used: used[w.key] ?? 0, clashes };
    }),
  };
}

/** What someone should know who gives these keywords to an auto reply. Nothing is blocked: their own reply wins. */
export async function keywordWarnings(workspaceId: Types.ObjectId, keywords: string[], own?: string): Promise<string[]> {
  const words = keywords.map(normalWord);
  const s = await settingsOf(workspaceId);
  const out: string[] = [];
  for (const w of words) {
    if (LOCKED_WORDS.includes(w)) out.push(`"${w}" is fixed: it always stops or starts messages, so this reply never answers it.`);
    const built = wordFor(s, w);
    if (built === 'support') out.push(`"${w}" always brings in a person, so this reply does not answer it.`);
    else if (built) out.push(`"${w}" is also a parent keyword (${PARENT_WORDS.find((x) => x.key === built)!.label}). This reply answers instead of it.`);
    for (const l of await liveWords(workspaceId)) if (l.word === w && l.by !== `auto reply "${own ?? ''}"`) out.push(`"${w}" is also used by the ${l.by}.`);
  }
  return [...new Set(out)];
}
