import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { refuses } from '../contacts/consent.js';
import { phoneFromWaId, recordInboundContact } from '../contacts/contact.service.js';
import { recordInboundOnConversation, messagePreview } from '../inbox/conversation.service.js';
import { CampaignRecipient } from '../campaigns/campaign.model.js';
import { assignCampaignReply } from '../campaigns/campaign.service.js';
import { recordAttribution } from '../audience/attribution.service.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { apiMessage, contactPayload } from '../developer/serializers.js';
import { emitEvent } from '../developer/webhook.service.js';
import { publishDomainEvents, type DomainEvent } from '../events/domainEvents.js';
import { onInboundMessage } from '../flows/triggers.js';
import { handleCommerceMessage } from '../commerce/order.service.js';
import { handleFormReply } from '../forms/form.service.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { confirmOptOut, isOptOutWord, messagingRules, sendAwayMessage } from '../workspaces/messagingRules.js';
import { Message } from '../messages/message.model.js';
import { applyStatusEvent } from '../messages/message.service.js';
import { mediaIdOf } from '../messages/messageMedia.service.js';
import { enqueue } from '../../jobs/queue.js';
import { applyTemplateCategoryEvent, applyTemplateChangedEvent, applyTemplateStatusEvent } from '../templates/templateSync.js';
import { ProviderConnection } from './connection.model.js';
import type { InboundMessageEvent, NormalizedEvent } from './provider/types.js';
import { sandboxEvents } from './provider/sandbox.js';

export interface ProcessResult {
  /** Status receipts whose message is not stored yet (worker still saving the provider id). */
  unmatchedStatuses: number;
  ignored: number;
}

/**
 * Applies normalized provider events. Safe to run more than once for the same
 * events: inbound messages are unique per provider id, statuses only move forward.
 */
export async function processEvents(events: NormalizedEvent[]): Promise<ProcessResult> {
  const result: ProcessResult = { unmatchedStatuses: 0, ignored: 0 };
  const touched = new Map<string, Types.ObjectId>();

  for (const event of events) {
    if (event.kind === 'template_status' || event.kind === 'template_category' || event.kind === 'template_changed') {
      const known =
        event.kind === 'template_status'
          ? await applyTemplateStatusEvent(event)
          : event.kind === 'template_category'
            ? await applyTemplateCategoryEvent(event)
            : await applyTemplateChangedEvent(event);
      if (!known) {
        logger.warn({ wabaId: event.wabaId, kind: event.kind }, 'Template webhook for an account no workspace is connected to');
        result.ignored++;
      }
      continue;
    }

    // Deliberate cross-tenant lookup: the phone number id tells us which workspace this is.
    const conn = await ProviderConnection.findOne({ phoneNumberId: event.phoneNumberId }).setOptions({ skipTenantScope: true }).lean();
    if (!conn) {
      result.ignored++;
      continue;
    }
    touched.set(conn._id.toString(), conn.workspaceId);

    if (event.kind === 'message') {
      await storeInboundMessage(conn.workspaceId, event);
    } else if (!(await applyStatusEvent(conn.workspaceId, event))) {
      result.unmatchedStatuses++;
    }
  }

  for (const [connectionId, workspaceId] of touched) {
    await ProviderConnection.updateOne({ _id: connectionId, workspaceId }, { lastWebhookAt: new Date() });
  }
  return result;
}

async function storeInboundMessage(workspaceId: Types.ObjectId, event: InboundMessageEvent) {
  const { contact, created } = await recordInboundContact(workspaceId, phoneFromWaId(event.from), event.profileName, event.timestamp);
  let messageId: string;
  let stored;
  try {
    stored = await Message.create({
      workspaceId,
      contactId: contact._id,
      direction: 'inbound',
      type: event.type,
      content: event.content,
      status: 'received',
      providerMessageId: event.providerMessageId,
      receivedAt: event.timestamp,
    });
    messageId = stored.id as string;
  } catch (err) {
    // Redelivered webhook: the message is already stored (and counted).
    if ((err as { code?: number }).code === 11000) return;
    throw err;
  }
  // Blocked contacts: keep the message for the record, but no unread badge, reopening or automations.
  if (contact.blocked) return;
  if (mediaIdOf(stored)) await enqueue('media.save', { workspaceId: String(workspaceId), messageId }, { jobId: `media-${messageId}` });
  await recordInboundOnConversation(workspaceId, contact._id, messagePreview(event.type, event.content), event.timestamp);
  const ownStopWord = await applyConsentKeyword(workspaceId, contact, event, messageId);

  const domain: DomainEvent[] = [];
  if (created) domain.push({ type: 'contact.created', contactId: String(contact._id), source: 'whatsapp_inbound' });
  domain.push({ type: 'message.inbound', contactId: String(contact._id), text: String(event.content.text ?? event.content.title ?? '').slice(0, 1000), ...(typeof event.content.replyId === 'string' ? { replyId: event.content.replyId } : {}) });
  await publishDomainEvents(workspaceId, domain);

  if (created) await emitEvent(workspaceId, 'contact.created', async () => ({ contact: await contactPayload(workspaceId, contact._id) }));
  await emitEvent(workspaceId, 'message.received', async () => ({ message: apiMessage(stored), contact: await contactPayload(workspaceId, contact._id) }));

  // A reply within a week of a broadcast counts as a campaign reply.
  await CampaignRecipient.updateMany(
    {
      workspaceId,
      contactId: contact._id,
      repliedAt: null,
      status: { $in: ['submitted', 'sent', 'delivered', 'read'] },
      createdAt: { $gte: new Date(event.timestamp.getTime() - 7 * 24 * 60 * 60 * 1000) },
    },
    { repliedAt: event.timestamp },
  );
  await recordAttribution(workspaceId, contact._id, event.content, event.timestamp);
  await assignCampaignReply(workspaceId, contact._id, event.timestamp);

  // WhatsApp Flow replies are form submissions: store and validate them first.
  let form: { formId: string; valid: boolean; data: Record<string, unknown> } | undefined;
  if (event.type === 'interactive' && event.content.interactiveType === 'nfm_reply') {
    const workspace = await Workspace.findById(workspaceId);
    const handled = workspace ? await handleFormReply(workspace, contact, { id: messageId, content: event.content }) : null;
    if (handled) form = { formId: handled.form.id as string, valid: handled.submission.valid, data: (handled.submission.data ?? {}) as Record<string, unknown> };
  }

  // The built-in STOP and START are left out by the automations themselves.
  if (ownStopWord) return;
  if (await handleCommerceMessage(workspaceId, contact, { id: messageId, type: event.type, content: event.content })) return;

  const answered = await onInboundMessage(workspaceId, contact, { id: messageId, type: event.type, content: event.content, form }, created);
  if (!answered) await sendAwayMessage(workspaceId, contact, messageId);
}

const OPT_OUT = /^\s*(stop|unsubscribe|opt[\s-]?out|stop[\s-]*all)\s*[.!]?\s*$/i;
const STOP_ALL = /^\s*stop[\s-]*all\s*[.!]?\s*$/i;
const OPT_IN = /^\s*(start|subscribe|opt[\s-]?in)\s*[.!]?\s*$/i;

/**
 * "STOP" ends offers, "STOP ALL" ends everything, "START" brings all back. A business can add its own
 * words for STOP in Settings; returns true for those.
 */
async function applyConsentKeyword(workspaceId: Types.ObjectId, contact: ContactDoc, event: InboundMessageEvent, messageId: string): Promise<boolean> {
  const contactId = contact._id;
  const text = event.type === 'text' ? String(event.content.text ?? '') : event.type === 'button' ? String(event.content.text ?? '') : '';
  const workspace = text.trim() && text.length <= 60 ? await Workspace.findById(workspaceId) : null;
  const own = !!workspace && !OPT_OUT.test(text) && isOptOutWord(messagingRules(workspace), text);
  const status = own || OPT_OUT.test(text) ? 'opted_out' : OPT_IN.test(text) ? 'opted_in' : null;
  if (!status) return false;
  const all = STOP_ALL.test(text);
  // A plain STOP never loosens an earlier STOP ALL.
  const scope = status === 'opted_in' ? null : all || refuses(contact, 'service') ? 'all' : 'offers';
  // Sent before the opt-out is saved: afterwards nothing may go out.
  if (status === 'opted_out' && workspace && !refuses(contact, all ? 'service' : 'offer') && messagingRules(workspace).optOut.confirm) await confirmOptOut(workspace, contact, messageId, all);
  const before = await Contact.findOneAndUpdate({ _id: contactId, workspaceId }, { consent: { status, scope, source: 'keyword', updatedAt: event.timestamp } });
  if (status === 'opted_out' && before?.consent?.status !== 'opted_out') {
    await publishDomainEvents(workspaceId, [{ type: 'contact.opted_out', contactId: String(contactId) }]);
    await emitEvent(workspaceId, 'contact.opted_out', async () => ({ contact: await contactPayload(workspaceId, contactId), source: 'keyword' }));
  }
  return own;
}

// The sandbox provider emits simulated receipts straight into the same pipeline.
sandboxEvents.on('events', (events) => {
  processEvents(events).catch((err) => logger.error({ err }, 'Failed to process sandbox events'));
});
