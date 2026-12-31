import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PanelSettings } from './panel.model.js';

interface MessageDef {
  panels: Panel[];
  label: string;
  /** Sent as is inside the 24-hour window; {{words}} are the values below. */
  text: string;
  /** A template's {{1}}, {{2}}… in this order. */
  values: readonly string[];
}

/** Every WhatsApp message an industry panel sends on its own or at the press of a button. */
export const PANEL_MESSAGES = {
  fee_due: { panels: ['education', 'clinic'], label: 'Fee or bill reminder', text: 'Hi {{name}}, {{amount}} for {{title}} is due on {{date}}. Pay here: {{link}}', values: ['name', 'amount', 'title', 'date', 'link'] },
  fee_receipt: { panels: ['education', 'clinic'], label: 'Payment receipt', text: 'Hi {{name}}, we received {{amount}} for {{title}}. Receipt no. {{receipt}}. Balance: {{balance}}.', values: ['name', 'amount', 'title', 'receipt', 'balance'] },
  autopay_link: { panels: ['education', 'clinic'], label: 'UPI AutoPay approval link', text: 'Hi {{name}}, you can let {{business}} collect the bills of {{person}} by UPI AutoPay, up to {{limit}} each. Approve it here: {{link}}. You pay Rs 1 to approve, your UPI app tells you before every debit, and you can cancel at any time.', values: ['name', 'business', 'person', 'limit', 'link'] },
  lead_welcome: { panels: ['education', 'clinic'], label: 'Welcome for a new lead', text: 'Hi {{name}}, thank you for contacting {{business}}. Reply here with your question and our team will help you.', values: ['name', 'business'] },
  lead_follow_up: { panels: ['education', 'clinic'], label: 'Follow-up when a new lead does not reply', text: 'Hi {{name}}, this is {{business}}. Do you still need any information? Reply here and we will help you.', values: ['name', 'business'] },
  offer_slot: { panels: ['education', 'clinic'], label: 'Offer of a demo or appointment', text: 'Hi {{name}}, you can now book a {{what}} at {{business}}. Choose a time that suits you: {{link}}', values: ['name', 'what', 'business', 'link'] },
  no_show: { panels: ['education', 'clinic'], label: 'Missed appointment or demo', text: 'Hi {{name}}, we missed you on {{date}} at {{business}}. To choose a new time: {{link}}', values: ['name', 'date', 'business', 'link'] },
  summary_education: { panels: ['education'], label: 'Daily summary for the owner', text: 'Summary for {{date}}\nNew enquiries: {{enquiries}}\nAdmissions: {{admissions}}\nAttendance: {{attendance}}\nFees collected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}', values: ['date', 'enquiries', 'admissions', 'attendance', 'collected', 'due', 'overdue'] },
  summary_clinic: { panels: ['clinic'], label: 'Daily summary for the owner', text: 'Summary for {{date}}\nNew leads: {{leads}}\nVisits: {{visits}}\nNo-shows: {{no_shows}}\nCollected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}', values: ['date', 'leads', 'visits', 'no_shows', 'collected', 'due', 'overdue'] },
  welcome: { panels: ['education'], label: 'Admission welcome', text: 'Welcome {{student}}! Your admission in {{course}} at {{business}} is confirmed. Batch: {{batch}}.', values: ['student', 'course', 'batch', 'business'] },
  absent: { panels: ['education'], label: 'Absent alert to parent', text: 'Hello, {{student}} was absent from {{batch}} on {{date}}. {{business}}', values: ['student', 'batch', 'date', 'business'] },
  test_marks: { panels: ['education'], label: 'Test marks to parent', text: 'Hello, {{student}} scored {{marks}} in {{test}} ({{batch}}). {{business}}', values: ['student', 'marks', 'test', 'batch', 'business'] },
  follow_up: { panels: ['clinic'], label: 'Follow-up visit reminder', text: 'Hi {{name}}, your follow-up visit at {{business}} is due on {{date}}. Book here: {{link}}', values: ['name', 'date', 'business', 'link'] },
  recall: { panels: ['clinic'], label: 'Recall', text: 'Hi {{name}}, it is time for your next visit at {{business}}. Book here: {{link}}', values: ['name', 'business', 'link'] },
  report_ready: { panels: ['clinic'], label: 'Report ready', text: 'Hi {{name}}, your report is ready. Please collect it from {{business}}.', values: ['name', 'business'] },
  ai_call: { panels: ['education', 'clinic'], label: 'After an AI call', text: 'Hi {{name}}, thank you for speaking with the AI assistant of {{business}}. {{next}}', values: ['name', 'business', 'next'] },
  review: { panels: ['education', 'clinic'], label: 'Google review request', text: 'Hi {{name}}, thank you for choosing {{business}}. Please share your feedback here: {{link}}', values: ['name', 'business', 'link'] },
} as const satisfies Record<string, MessageDef>;
export type PanelMessageKey = keyof typeof PANEL_MESSAGES;

export function panelTemplateProblem(key: PanelMessageKey, components: TemplateComponent[]): string | null {
  const r = sendRequirements(components);
  if (r.header || r.headerMedia || r.headerLocation || r.buttons.length || r.offer || r.products || r.otp || r.cards.length) return 'Choose a template that only has values in its body text.';
  const max = PANEL_MESSAGES[key].values.length;
  return r.body > max ? `Choose a template with at most ${max} values: ${PANEL_MESSAGES[key].values.join(', ')}.` : null;
}

export async function panelSettings(workspaceId: Types.ObjectId) {
  return (await PanelSettings.findOneAndUpdate({ workspaceId }, { $setOnInsert: { workspaceId } }, { upsert: true, new: true }))!;
}

export type SendResult = { sent: true } | { sent: false; reason: string };

/**
 * Sends one panel message. Never throws: the reason it was not sent is returned so the
 * screen can show it. `dedupeKey` makes automatic messages go out once.
 */
export async function sendPanelMessage(workspace: WorkspaceDoc, contact: ContactDoc | null, key: PanelMessageKey, values: Record<string, string>, dedupeKey: string | null = null): Promise<SendResult> {
  try {
    const def: MessageDef = PANEL_MESSAGES[key];
    if (!contact) return { sent: false, reason: 'There is no WhatsApp number to send to.' };
    if (contact.blocked) return { sent: false, reason: 'This number is blocked.' };
    if (contact.consent?.status === 'opted_out') return { sent: false, reason: 'This person asked not to get messages.' };
    const settings = await panelSettings(workspace._id);
    if (settings.off.includes(key)) return { sent: false, reason: `"${def.label}" is switched off in panel settings.` };
    let input: SendInput;
    if (isInServiceWindow(contact)) {
      input = { to: contact.phoneE164, type: 'text', text: def.text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k] ?? '').trim().slice(0, 4096) };
    } else {
      const templateId = settings.templates.get(key);
      const template = templateId ? await MessageTemplate.findOne({ _id: templateId, workspaceId: workspace._id }) : null;
      if (!template) return { sent: false, reason: `They have not written in the last 24 hours, and no template is chosen for "${def.label}".` };
      const need = sendRequirements(template.components as TemplateComponent[]).body;
      input = { to: contact.phoneE164, type: 'template', templateId: String(template._id), bodyParams: def.values.slice(0, need).map((k) => (values[k] || '-').replace(/\s+/g, ' ')) };
    }
    const { message } = await queueOutboundMessage(workspace, null, input, dedupeKey);
    return message.status === 'failed' ? { sent: false, reason: 'WhatsApp did not accept the message.' } : { sent: true };
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, key }, 'Panel message failed');
    return { sent: false, reason: err instanceof AppError ? err.message : 'The message could not be sent.' };
  }
}
