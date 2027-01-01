import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { Workspace, type WorkspaceDoc } from './workspace.model.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:30.');

export const messagingRulesSchema = z
  .object({
    hours: z.object({ enabled: z.boolean(), days: z.array(z.object({ open: z.boolean(), from: time, to: time })).length(7) }),
    away: z.object({ enabled: z.boolean(), text: z.string().trim().max(1000) }),
    optOut: z.object({ words: z.array(z.string().trim().min(2, 'Use at least 2 letters.').max(40)).max(20), confirm: z.boolean(), text: z.string().trim().max(1000) }),
  })
  .superRefine((v, ctx) => {
    if (v.hours.enabled && !v.hours.days.some((d) => d.open)) ctx.addIssue({ code: 'custom', path: ['hours'], message: 'Open at least one day.' });
    if (v.hours.enabled && v.hours.days.some((d) => d.open && d.from === d.to)) ctx.addIssue({ code: 'custom', path: ['hours'], message: 'The closing time must differ from the opening time.' });
    if (v.away.enabled && !v.away.text) ctx.addIssue({ code: 'custom', path: ['away'], message: 'Write the away message.' });
    if (v.away.enabled && !v.hours.enabled) ctx.addIssue({ code: 'custom', path: ['away'], message: 'Set your business hours first.' });
    if (v.optOut.confirm && !v.optOut.text) ctx.addIssue({ code: 'custom', path: ['optOut'], message: 'Write the confirmation message.' });
  });
export type MessagingRules = z.infer<typeof messagingRulesSchema>;

export const DEFAULT_RULES: MessagingRules = {
  // Sunday first, like Date.getDay().
  hours: { enabled: false, days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d !== 0, from: '10:00', to: '19:00' })) },
  away: { enabled: false, text: 'Thanks for your message. We are closed right now and will reply when we open.' },
  optOut: { words: [], confirm: false, text: 'You will not get any more offers from us. Reply START to get them again.' },
};

export const messagingRules = (ws: WorkspaceDoc): MessagingRules => ({ ...DEFAULT_RULES, ...((ws.messaging ?? {}) as Partial<MessagingRules>) });

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** Open right now? A closing time before the opening time means "until the next morning". */
export function isOpen(hours: MessagingRules['hours'], timeZone: string, now = new Date()): boolean {
  if (!hours.enabled) return true;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday!);
  const at = Number(parts.hour) * 60 + Number(parts.minute);
  const today = hours.days[day]!;
  const yesterday = hours.days[(day + 6) % 7]!;
  const overnight = (d: typeof today) => minutes(d.to) <= minutes(d.from);
  if (today.open && at >= minutes(today.from) && (overnight(today) || at < minutes(today.to))) return true;
  return yesterday.open && overnight(yesterday) && at < minutes(yesterday.to);
}

/** One away message per customer in this time, however much they write. */
const AWAY_PAUSE = 12 * 60 * 60_000;

/** Closed, and nothing else answered: tells the customer so. */
export async function sendAwayMessage(workspaceId: Types.ObjectId, contact: ContactDoc, messageId: string, now = new Date()): Promise<boolean> {
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace || workspace.status === 'suspended') return false;
  const { hours, away } = messagingRules(workspace);
  if (!away.enabled || !hours.enabled || isOpen(hours, workspace.timezone, now)) return false;
  // Claimed first, so two quick messages do not get two replies.
  const claimed = await Conversation.updateOne({ workspaceId, contactId: contact._id, $or: [{ awaySentAt: null }, { awaySentAt: { $lt: new Date(now.getTime() - AWAY_PAUSE) } }] }, { awaySentAt: now });
  if (!claimed.modifiedCount) return false;
  return reply(workspace, contact, away.text, `away:${messageId}`);
}

/** The customer's text is one of the business's own "stop" words. */
export const isOptOutWord = (rules: MessagingRules, text: string) => rules.optOut.words.some((w) => w.toLowerCase() === text.trim().replace(/[.!]+$/, '').trim().toLowerCase());

export const confirmOptOut = (workspace: WorkspaceDoc, contact: ContactDoc, messageId: string, all = false) => reply(workspace, contact, all ? 'You will not get any more messages from us. Reply START to get them again.' : messagingRules(workspace).optOut.text, `optout:${messageId}`);

/** When the business opens next, or null without working hours. Looked for in steps of 15 minutes. */
export function nextOpening(hours: MessagingRules['hours'], timeZone: string, now = new Date()): Date | null {
  if (!hours.enabled) return null;
  const step = 15 * 60_000;
  for (let t = Math.ceil(now.getTime() / step) * step, i = 0; i < 8 * 96; i++, t += step) if (isOpen(hours, timeZone, new Date(t))) return new Date(t);
  return null;
}

async function reply(workspace: WorkspaceDoc, contact: ContactDoc, text: string, key: string): Promise<boolean> {
  try {
    await queueOutboundMessage(workspace, null, { type: 'text', to: contact.phoneE164, text }, key);
    return true;
  } catch (err) {
    // A paused plan or a disconnected number must never break receiving messages.
    if (!(err instanceof AppError)) logger.error({ err, contactId: contact.id }, 'Automatic reply failed');
    return false;
  }
}
