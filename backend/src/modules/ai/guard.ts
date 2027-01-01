import type { Types } from 'mongoose';
import { Appointment } from '../appointments/appointment.model.js';
import { formatMoney } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { dayLabel } from '../fees/fees.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import type { KnowledgeHit } from './knowledge.service.js';

/** Checks around the model that hold whatever the model writes. */

const EMERGENCY =
  /\b(heart attack|cardiac arrest|chest pain|can(?:no|')?t breathe|not breathing|unconscious|heavy bleeding|severe bleeding|bleeding (?:a lot|heavily)|seizure|stroke|overdose|poison(?:ed|ing)?|suicid\w*|kill myself|medical emergency|saans nahi|behosh|zeher|khoon band nahi)\b|दिल का दौरा|सांस नहीं|साँस नहीं|बेहोश|ज़हर|जहर|आत्महत्या/i;
export const isEmergency = (text: string): boolean => EMERGENCY.test(text);

const WANTS_PERSON = /\b(talk|speak|chat|connect)( me)? (to|with) (a |an |the |your |some )?(human|person|real person|someone|somebody|agent|staff|teacher|counsell?or|team|manager)\b|\b(human|real person) please\b|\b(kisi|insaan|staff|teacher|counsell?or|sir|madam) se baat\b|(किसी|इंसान|स्टाफ|शिक्षक|टीचर|काउंसलर) से बात/iu;
/** Asking for a person always works, whatever the model would say. */
export const wantsPerson = (text: string): boolean => WANTS_PERSON.test(text);
export const emergencyMessage = (country: string | null | undefined): string =>
  `If this is an emergency, please call ${country === 'IN' || !country ? '112' : 'your local emergency number'} or go to the nearest hospital now. I am telling our team as well.`;

const plain = (text: string) => text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/(?<=\d),(?=\d)/g, '');

/** Prices, percentages and long numbers in an answer that none of the given texts contain. */
export function unsupportedNumbers(answer: string, sources: string[]): string[] {
  const text = plain(answer);
  const known = plain(sources.join('\n'));
  const have = new Set((known.match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
  const digits = known.replace(/\D/g, '');
  const bad: string[] = [];
  for (const m of text.matchAll(/(₹|\brs\.?|\binr|\$)?\s*(\d+(?:\.\d+)?)\s*(%|\/-|rupees|percent|lakh|k\b)?/gi)) {
    const raw = m[2]!;
    if (!m[1] && !m[3] && raw.length < 3) continue;
    if (/^20\d\d$/.test(raw) && !m[1] && !m[3]) continue;
    if (have.has(Number(raw)) || (raw.length >= 5 && digits.includes(raw))) continue;
    bad.push(raw);
  }
  return bad;
}

const phoneDigits = (text: string) => plain(text).replace(/(?<=\d)[\s-](?=\d)/g, '').match(/\d{10,15}/g) ?? [];

/**
 * What the business has on record for the person writing: dues and appointment times. Only for the
 * number the chat is on, and nothing at all once the message names another number. A clinic's
 * record never says what a bill or visit was for.
 */
export async function customerRecord(workspace: WorkspaceDoc, contactId: Types.ObjectId, question: string): Promise<KnowledgeHit | null> {
  const workspaceId = workspace._id;
  const contact = await Contact.findOne({ _id: contactId, workspaceId }).select('phoneE164').lean();
  if (!contact) return null;
  const own = contact.phoneE164.replace(/\D/g, '');
  if (phoneDigits(question).some((p) => p.slice(-10) !== own.slice(-10))) return null;
  const [invoices, visits] = await Promise.all([
    FeeInvoice.find({ workspaceId, contactId, status: { $in: ['open', 'partial'] } }).sort({ dueDate: 1 }).limit(10).lean(),
    Appointment.find({ workspaceId, contactId, status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } }).sort({ startAt: 1 }).limit(3).lean(),
  ]);
  const when = new Intl.DateTimeFormat('en-IN', { timeZone: workspace.timezone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true });
  const lines = [
    ...invoices.map((i) => `${workspace.panel === 'clinic' ? `Bill ${i.number}` : `${i.title} (${i.subjectName})`}: ${formatMoney(Math.max(0, i.total - i.paid), i.currency)} to pay, due ${dayLabel(i.dueDate)}.`),
    ...(invoices.length ? [] : ['No unpaid bill on record.']),
    ...visits.map((v) => `Appointment: ${when.format(v.startAt)}${v.status === 'requested' ? ' (not confirmed yet)' : ''}.`),
    ...(visits.length ? [] : ['No upcoming appointment on record.']),
  ];
  return { id: 'record', sourceId: 'record', sourceTitle: 'Record of this number', text: `Record of the number this chat is on:\n${lines.join('\n')}` };
}
