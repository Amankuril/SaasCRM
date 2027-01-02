import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { handleBookingTap, handleBookingWord, isBookingReply } from '../appointments/bookingChat.js';
import { autoReply } from '../ai/ai.service.js';
import { findEventAutoReply, findKeywordAutoReply, fireAutoReply, messageSource } from '../autoreplies/autoReply.service.js';
import { hasAccess } from '../billing/billing.service.js';
import { Workspace } from '../workspaces/workspace.model.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { refuses } from '../contacts/consent.js';
import { handleEventAnswer } from '../events/event.service.js';
import { handleParentWord } from '../panelAutomations/parentWords.service.js';
import { Conversation } from '../inbox/conversation.model.js';
import type { Graph } from './graph.js';
import { deliverReply, exitExecutions, startExecution } from './engine.js';
import { Flow, FlowExecution, FlowVersion, type FlowVersionDoc } from './flow.model.js';

/** Consent keywords are handled by the opt-out logic and never start flows. */
const CONSENT_WORDS = /^\s*(stop|unsubscribe|opt[\s-]?out|stop[\s-]*all|start|subscribe|opt[\s-]?in)\s*[.!]?\s*$/i;

export async function activeVersions(workspaceId: Types.ObjectId): Promise<FlowVersionDoc[]> {
  const flows = await Flow.find({ workspaceId, status: 'active', publishedVersionId: { $ne: null } }).select('publishedVersionId').lean();
  return FlowVersion.find({ workspaceId, _id: { $in: flows.map((f) => f.publishedVersionId) } }).sort({ publishedAt: 1 });
}

export function keywordFlow(versions: FlowVersionDoc[], text: string): FlowVersionDoc | undefined {
  const lower = text.toLowerCase();
  if (!lower) return undefined;
  return versions.find((v) => {
    const t = v.trigger;
    if (t?.event !== 'keyword') return false;
    return t.keywords.some((k) => (t.match === 'contains' ? lower.includes(k.toLowerCase()) : lower === k.toLowerCase()));
  });
}

export function eventFlow(versions: FlowVersionDoc[], createdContact: boolean): FlowVersionDoc | undefined {
  return (createdContact ? versions.find((v) => v.trigger?.event === 'new_contact') : undefined) ?? versions.find((v) => v.trigger?.event === 'any_message');
}

function messageText(message: { type: string; content: Record<string, unknown> }): string {
  const c = message.content as { text?: string; title?: string };
  return String(c.text ?? c.title ?? '').trim();
}

/**
 * Routes one inbound customer message through automations:
 *  0. SUPPORT brings in a person, and while a person holds the chat nothing automatic answers;
 *  1. a run waiting for this contact's reply gets it;
 *  2. runs sleeping in a delay exit if their flow says "exit on reply";
 *  3. otherwise the first match answers: keyword auto reply > keyword flow >
 *     event auto reply (first message > any message) > event flow > AI agent.
 * Returns false when nobody answered, so the away message can.
 * Never throws: automation problems must not break message ingestion.
 */
export async function onInboundMessage(
  workspaceId: Types.ObjectId,
  contact: ContactDoc,
  message: { id: string; type: string; content: Record<string, unknown>; form?: { formId: string; valid: boolean; data: Record<string, unknown> } },
  createdContact: boolean,
): Promise<boolean> {
  try {
    // Read-only plans: messages are stored, but no automation or AI runs.
    if (!(await hasAccess(workspaceId))) return true;
    // A booking option carries its whole choice, so it works without a waiting flow. A flow that is
    // waiting on its own booking step still gets the tap first.
    const tapped = message.content.replyId;
    if (isBookingReply(tapped) && !refuses(contact, 'service') && !(await waitsOnBooking(workspaceId, contact._id, tapped))) {
      const ws = await Workspace.findById(workspaceId);
      if (ws && ws.status !== 'suspended' && (await handleBookingTap(ws, contact, tapped, `booking:${message.id}`))) return true;
    }

    // A reminder's button is answered by the reminder (clinic.service), not by a flow or the AI as well.
    if (typeof tapped === 'string' && tapped.startsWith('rem:')) return true;

    const text = messageText(message);
    const found = await Workspace.findById(workspaceId);
    // Suspended workspaces keep their flows running, but auto replies and the AI stay quiet.
    const workspace = found && found.status !== 'suspended' ? found : null;
    const inbound = { id: message.id, text };

    const conv = await Conversation.findOne({ workspaceId, contactId: contact._id }).select('botPaused').lean();
    // The answer to an invitation. In words only while one is open, and not in a chat a person has taken over.
    if (workspace && !refuses(contact, 'service') && !CONSENT_WORDS.test(text) && (await handleEventAnswer(workspace, contact, tapped, conv?.botPaused ? '' : text, `event:${message.id}`))) return true;
    if (!message.form && !CONSENT_WORDS.test(text) && !refuses(contact, 'service')) {
      if (conv?.botPaused) return false; // a human has taken over
      if (workspace && (await handleParentWord(workspace, contact, inbound, 'support'))) return true;
    }

    const waiting = await FlowExecution.findOne({ workspaceId, contactId: contact._id, status: 'waiting', 'waiting.kind': 'reply' }).sort({ updatedAt: -1 });
    if (waiting && (await deliverReply(waiting, message))) return true;

    const sleeping = await FlowExecution.find({ workspaceId, contactId: contact._id, status: 'waiting', 'waiting.kind': 'delay' }).select('flowId').lean();
    if (sleeping.length) {
      const exitFlows = await Flow.find({ workspaceId, _id: { $in: sleeping.map((s) => s.flowId) }, 'settings.exitOnReply': true }).select('_id').lean();
      if (exitFlows.length) await exitExecutions({ workspaceId, contactId: contact._id, flowId: { $in: exitFlows.map((f) => f._id) } }, 'contact_replied');
    }

    // A form submission only starts "form submitted" flows (never keywords or the AI).
    if (message.form) {
      if (!message.form.valid || contact.consent?.status === 'opted_out') return true;
      const versions = await activeVersions(workspaceId);
      const match = versions.find((v) => v.trigger?.event === 'form_submitted' && String(v.trigger.formId) === message.form!.formId);
      if (match) await startExecution(match, contact._id, { type: 'form_submitted', messageId: message.id, text: message.form.formId });
      return true;
    }

    if (CONSENT_WORDS.test(text) || refuses(contact, 'service')) return true;
    // STOP ends offers. What they ask for themselves is still answered, but flows may hold offers.
    const noFlows = contact.consent?.status === 'opted_out';

    // Keyword auto replies first, then flow keywords, then event auto replies, then flow events.
    const source = await messageSource(workspaceId, contact._id, message.content);
    const keywordReply = workspace ? await findKeywordAutoReply(workspaceId, text, source) : null;
    if (workspace && keywordReply && (await fireAutoReply(workspace, contact, keywordReply.rule, inbound))) return true;

    const versions = noFlows ? [] : await activeVersions(workspaceId);
    const keyword = keywordFlow(versions, text);
    if (keyword) {
      await startExecution(keyword, contact._id, { type: 'keyword', messageId: message.id, text: text.slice(0, 200) });
      return true;
    }

    if (workspace && (await handleParentWord(workspace, contact, inbound, 'rest'))) return true;
    if (workspace && (await handleBookingWord(workspace, contact, text, `booking:${message.id}`))) return true;

    const eventReply = workspace && !noFlows ? await findEventAutoReply(workspaceId, createdContact, source) : null;
    if (workspace && eventReply && (await fireAutoReply(workspace, contact, eventReply, inbound))) return true;

    const chosen = eventFlow(versions, createdContact);
    if (chosen) {
      await startExecution(chosen, contact._id, { type: chosen.trigger!.event, messageId: message.id, text: text.slice(0, 200) });
      return true;
    }

    // No automation wants this message: let the AI agent answer it (if enabled).
    return workspace ? await autoReply(workspace, contact, inbound) : true;
  } catch (err) {
    logger.error({ err, contactId: contact.id }, 'Flow trigger handling failed');
    return true;
  }
}

async function waitsOnBooking(workspaceId: Types.ObjectId, contactId: Types.ObjectId, replyId: string): Promise<boolean> {
  const exec = await FlowExecution.findOne({ workspaceId, contactId, status: 'waiting', 'waiting.kind': 'reply' }).sort({ updatedAt: -1 }).lean();
  if (!exec?.waiting) return false;
  const version = await FlowVersion.findOne({ _id: exec.flowVersionId, workspaceId }).lean();
  const node = (version?.graph as Graph | undefined)?.nodes.find((n) => n.id === exec.waiting!.nodeId);
  return node?.type === 'book_appointment' && node.data.mode === 'setup' && (node.data.operation ?? 'book') === replyId.split(':')[1];
}

/** "Tag added" triggers (from a teammate editing a contact, or another flow). */
export async function onTagsAdded(workspaceId: Types.ObjectId, contactId: Types.ObjectId, tagIds: Types.ObjectId[], depth = 0): Promise<void> {
  if (!tagIds.length) return;
  try {
    const versions = await activeVersions(workspaceId);
    for (const v of versions) {
      const tagId = v.trigger?.event === 'tag_added' ? v.trigger.tagId : null;
      if (tagId && tagIds.some((t) => t.equals(tagId))) {
        await startExecution(v, contactId, { type: 'tag_added', text: tagId.toString() }, depth);
      }
    }
  } catch (err) {
    logger.error({ err, contactId: contactId.toString() }, 'Tag trigger handling failed');
  }
}
