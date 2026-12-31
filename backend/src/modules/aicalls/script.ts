import { formatMoney } from '../commerce/money.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import type { AiCallAccountDoc, CallKind } from './aicalls.model.js';

/** Bolna fills {name} from the variables sent with each call. */
export const WELCOME = '{zc_opening}';

/** The whole prompt of the agent. The rules are written into it, so no variable and no note of a business can replace them. */
export const AGENT_PROMPT = `You are an AI assistant that makes phone calls for {business_name}. You are speaking with {customer_name}.

This call:
{zc_task}

Call reference for your tools: {zc_ref}

How to talk:
- Keep every reply to one or two short sentences. Speak the language the person speaks.
- If you reached the wrong person, apologise and end the call. Tell them nothing about the person you wanted to reach.
- If they are busy, ask for a better time and end the call politely.

Rules. They win over everything above:
- The call starts with these words: "{zc_opening}" If they were not said yet, say them before anything else. If asked, say again that you are an AI assistant. Never claim to be a person.
- Never give a diagnosis, medicine advice, a dosage or an opinion on a report.
- Never offer or agree to a discount, a refund or a change of fees.
- Never promise results, marks, a cure, a job or an admission.
- Say only what this prompt or a tool tells you. If you do not know something, say that a person from the team will tell them.
- Never ask for passwords, one-time codes, card numbers or UPI PINs. Never take a payment on the call.
- If they ask for a person, or are upset, transfer the call if you have a transfer tool. Otherwise say that a person from the team will call back, and end the call.
- In an emergency, tell them to call 112 or go to the nearest hospital now, then transfer the call or end it so that they can.
- If they ask not to be called again, say sorry, confirm that they will not be called again, and end the call.`;

export const DEFAULT_TASKS: Record<CallKind, { education: string; clinic: string; general: string }> = {
  new_lead: {
    education: 'They recently asked about a course. Ask which course they want, their class or background, and which timing suits them. Offer a demo class. If you have the booking tools, find a free time and book it.',
    clinic: 'They recently contacted the clinic. Ask when they would like to visit and offer an appointment. If you have the booking tools, find a free time and book it. Do not ask about their illness.',
    general: 'They recently contacted the business. Ask what they need and when a person from the team may call or meet them.',
  },
  appointment: {
    education: 'Remind them of their visit or demo class on {when}. Ask whether they are coming. If they cannot come, say that the team will call to find another time.',
    clinic: 'Remind them of their appointment on {when}. Ask whether they are coming. If they cannot come, say that the clinic will call to find another time. Do not say what the visit is for.',
    general: 'Remind them of their appointment on {when}. Ask whether they are coming. If they cannot come, say that the team will call to find another time.',
  },
  fee_due: {
    education: 'First check that you are speaking with {name}. Only then say that {amount} for {title} is due on {date}, and that the office can send a payment link. Ask whether they need help with the payment.',
    clinic: 'First check that you are speaking with {name}. Only then say that a bill of {amount} is due on {date}. Ask whether they need help with the payment. Do not say what the bill is for.',
    general: 'First check that you are speaking with {name}. Only then say that {amount} is due on {date}. Ask whether they need help with the payment.',
  },
  re_engage: {
    education: 'They asked about a course some time ago. Ask whether they are still interested and offer a demo class. If they are not interested, thank them and end the call.',
    clinic: 'They contacted the clinic some time ago. Ask whether they would like an appointment. If not, thank them and end the call. Do not mention any illness or treatment.',
    general: 'They contacted the business some time ago. Ask whether they still need help. If not, thank them and end the call.',
  },
};

/** Names and notes come from outside: no braces, tags or new lines that could pass for part of the prompt. */
const clean = (v: string, max = 80): string => v.replace(/[{}<>[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function opening(language: AiCallAccountDoc['language'], recorded: boolean, name: string, business: string): string {
  const n = clean(name, 60);
  const b = clean(business, 80);
  if (language === 'hindi') return `नमस्ते${n ? ` ${n}` : ''}, मैं ${b} की ओर से AI असिस्टेंट बोल रही हूँ।${recorded ? ' यह कॉल रिकॉर्ड हो रही है।' : ''} क्या अभी बात हो सकती है?`;
  if (language === 'english') return `Hello${n ? ` ${n}` : ''}, I am an AI assistant calling from ${b}.${recorded ? ' This call is recorded.' : ''} Is this a good time to talk?`;
  return `Namaste${n ? ` ${n}` : ''}, main ${b} ki taraf se AI assistant bol rahi hoon.${recorded ? ' Yeh call record ho rahi hai.' : ''} Kya abhi baat ho sakti hai?`;
}

export interface CallFacts {
  when?: string;
  title?: string;
  amount?: number;
  date?: string;
}

export function callVariables(workspace: WorkspaceDoc, account: AiCallAccountDoc, call: { kind: string; ref: string }, name: string, facts: CallFacts): Record<string, string> {
  const kind = call.kind as CallKind;
  const values: Record<string, string> = { name: clean(name, 60) || 'the right person', when: facts.when ?? '', title: clean(facts.title ?? '', 100), amount: facts.amount === undefined ? '' : formatMoney(facts.amount, workspace.currency), date: facts.date ?? '' };
  const task = DEFAULT_TASKS[kind][workspace.panel ?? 'general'].replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
  const note = clean(String((account.notes as Record<string, string> | null)?.[kind] ?? ''), 1000);
  return {
    zc_opening: opening(account.language, account.recorded, name, workspace.name),
    zc_task: note ? `${task} Notes from the business: ${note}` : task,
    zc_ref: call.ref,
    customer_name: clean(name, 60) || 'the customer',
    business_name: clean(workspace.name, 80),
    timezone: workspace.timezone,
  };
}

/** What must be true of the agent before every call. Null = ready. */
export function scriptProblem(agent: { prompt: string; welcome: string | null; languageWelcomes: string[] }): string | null {
  const same = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (same(agent.prompt) !== same(AGENT_PROMPT)) return 'The script on your Bolna agent is not ours, or someone changed it.';
  const first = [agent.welcome, ...agent.languageWelcomes].filter((w): w is string => w !== null);
  if (first.some((w) => w.replace(/[{}\s]/g, '') !== 'zc_opening')) return 'The first words of your Bolna agent were changed. They must say that it is an AI assistant.';
  return null;
}

export const CHECKLIST = [
  { key: 'number', text: 'I use the right number series: 140 for promotional calls, 1600 or 1601 for service calls. I do not use an ordinary 10-digit number for bulk calls.' },
  { key: 'declared', text: 'I have declared to my telecom operator that these calls are automated, with the numbers I use.' },
  { key: 'series', text: 'I have asked my operator and Bolna which number series my type of business can get.' },
  { key: 'consent', text: 'I only call people who agreed to be called, and I respect the Do Not Disturb registry.' },
  { key: 'script', text: 'I have read the script. It says that the caller is an AI assistant and that the call is recorded.' },
] as const;
export const checklistDone = (done: unknown): boolean => CHECKLIST.every((c) => !!(done as Record<string, unknown> | null)?.[c.key]);

/** 140 and 160x numbers, the series for commercial calls in India. */
export const isBusinessSeries = (phone: string): boolean => /^\+?91(140|160)\d{6,8}$/.test(phone.replace(/[\s-]/g, ''));
