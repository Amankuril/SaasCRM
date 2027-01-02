import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { refuses } from '../contacts/consent.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PanelSettings } from './panel.model.js';

interface MessageDef {
  panels: Panel[];
  /** An offer or a wish: somebody who sent STOP does not get it. Everything else is about their own fees, class or booking. */
  offer?: true;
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
  lead_follow_up: { offer: true, panels: ['education', 'clinic'], label: 'Follow-up when a new lead does not reply', text: 'Hi {{name}}, this is {{business}}. Do you still need any information? Reply here and we will help you.', values: ['name', 'business'] },
  call_missed: { offer: true, panels: ['education', 'clinic'], label: 'We could not reach you by phone', text: 'Hi {{name}}, we tried to call you from {{business}} but could not reach you. Reply here, or tell us a good time to call.', values: ['name', 'business'] },
  offer_slot: { offer: true, panels: ['education', 'clinic'], label: 'Offer of a demo or appointment', text: 'Hi {{name}}, you can now book a {{what}} at {{business}}. Choose a time that suits you: {{link}}', values: ['name', 'what', 'business', 'link'] },
  no_show: { panels: ['education', 'clinic'], label: 'Missed appointment or demo', text: 'Hi {{name}}, we missed you on {{date}} at {{business}}. To choose a new time: {{link}}', values: ['name', 'date', 'business', 'link'] },
  summary_education: { panels: ['education'], label: 'Daily summary for the owner', text: 'Summary for {{date}}\nNew enquiries: {{enquiries}}\nAdmissions: {{admissions}}\nAttendance: {{attendance}}\nFees collected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}\nMessages not delivered: {{failed}}', values: ['date', 'enquiries', 'admissions', 'attendance', 'collected', 'due', 'overdue', 'failed'] },
  summary_clinic: { panels: ['clinic'], label: 'Daily summary for the owner', text: 'Summary for {{date}}\nNew leads: {{leads}}\nVisits: {{visits}}\nNo-shows: {{no_shows}}\nCollected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}', values: ['date', 'leads', 'visits', 'no_shows', 'collected', 'due', 'overdue'] },
  welcome: { panels: ['education'], label: 'Admission welcome', text: 'Welcome {{student}}! Your admission in {{course}} at {{business}} is confirmed. Batch: {{batch}}.', values: ['student', 'course', 'batch', 'business'] },
  absent: { panels: ['education'], label: 'Absent alert to parent', text: 'Hello, {{student}} was absent from {{batch}} on {{date}}. {{business}}', values: ['student', 'batch', 'date', 'business'] },
  test_marks: { panels: ['education'], label: 'Test marks to parent', text: 'Hello, {{student}} scored {{marks}} in {{test}} ({{batch}}). {{business}}', values: ['student', 'marks', 'test', 'batch', 'business'] },
  follow_up: { panels: ['clinic'], label: 'Follow-up visit reminder', text: 'Hi {{name}}, your follow-up visit at {{business}} is due on {{date}}. Book here: {{link}}', values: ['name', 'date', 'business', 'link'] },
  recall: { panels: ['clinic'], label: 'Recall', text: 'Hi {{name}}, it is time for your next visit at {{business}}. Book here: {{link}}', values: ['name', 'business', 'link'] },
  report_ready: { panels: ['clinic'], label: 'Report ready', text: 'Hi {{name}}, your report is ready. Please collect it from {{business}}.', values: ['name', 'business'] },
  ai_call: { panels: ['education', 'clinic'], label: 'After an AI call', text: 'Hi {{name}}, thank you for speaking with the AI assistant of {{business}}. {{next}}', values: ['name', 'business', 'next'] },
  attendance_corrected: { panels: ['education'], label: 'Correction of an absent alert', text: 'Correction: {{student}} was {{status}} on {{date}}. Please ignore our earlier message. {{business}}', values: ['student', 'date', 'status', 'business'] },
  attendance_present: { panels: ['education'], label: 'Present message to parent', text: 'Hello, {{student}} is present in {{batch}} on {{date}}. {{business}}', values: ['student', 'batch', 'date', 'business'] },
  low_attendance: { panels: ['education'], label: 'Low attendance warning', text: 'Hello, the attendance of {{student}} is {{percent}} in the last 30 days. Please make sure classes are not missed. {{business}}', values: ['student', 'percent', 'business'] },
  monthly_report: { panels: ['education'], label: 'Monthly report to parent', text: 'Report of {{student}} for {{month}}\nAttendance: {{attendance}}\nTests: {{tests}}\n{{business}}', values: ['student', 'month', 'attendance', 'tests', 'business'] },
  class_change: { panels: ['education'], label: 'Timetable or teacher change', text: 'Hello, there is a change in {{batch}}. {{change}}. {{business}}', values: ['batch', 'change', 'business'] },
  homework_new: { panels: ['education'], label: 'New homework', text: 'Hello from {{business}}. New homework for {{batch}}: {{title}}. Last date: {{date}}. Details: {{link}}', values: ['batch', 'title', 'date', 'link', 'business'] },
  homework_due: { panels: ['education'], label: 'Homework not handed in yet', text: 'Reminder from {{business}}: {{student}} has not handed in "{{title}}" yet. Last date: {{date}}. Details: {{link}}', values: ['student', 'title', 'date', 'link', 'business'] },
  material_new: { panels: ['education'], label: 'New study material', text: 'Hello from {{business}}. New study material for {{batch}}: {{title}}. Details: {{link}}', values: ['batch', 'title', 'link', 'business'] },
  live_class: { panels: ['education'], label: 'Live class planned', text: 'Hello from {{business}}. {{student}} has the live class "{{title}}" on {{when}}. Join here: {{link}}', values: ['student', 'title', 'when', 'link', 'business'] },
  class_recording: { panels: ['education'], label: 'Recording of a class', text: 'Hello from {{business}}. The recording of "{{title}}" is ready for {{student}}. Watch it here: {{link}}', values: ['student', 'title', 'link', 'business'] },
  quiz_new: { panels: ['education'], label: 'Online test planned', text: 'Hello from {{business}}. {{student}} has the online test "{{title}}". It can be started from {{from}} to {{to}} and takes {{minutes}} minutes. Start here: {{link}}', values: ['student', 'title', 'from', 'to', 'minutes', 'link', 'business'] },
  exam_timetable: { panels: ['education'], label: 'Exam timetable and admit card', text: 'Hello from {{business}}. {{exam}} of {{student}} starts on {{date}}. Timetable and admit card: {{link}}', values: ['student', 'exam', 'date', 'link', 'business'] },
  exam_reminder: { panels: ['education'], label: 'Exam tomorrow', text: 'Reminder: {{student}} has {{paper}} on {{date}} at {{time}}. {{business}}', values: ['student', 'paper', 'date', 'time', 'business'] },
  result_published: { panels: ['education'], label: 'Result published', text: 'Hello from {{business}}. The result of {{student}} in {{exam}} is out: {{result}}. Report card: {{link}}', values: ['student', 'exam', 'result', 'link', 'business'] },
  event_invite: { panels: ['education'], label: 'Event or PTM invitation', text: 'You are invited: {{title}} on {{date}}, {{place}}. Will you come? Reply YES or NO. {{business}}', values: ['title', 'date', 'place', 'business'] },
  event_invite_lead: { offer: true, panels: ['education'], label: 'Event invitation to enquiries', text: 'You are invited: {{title}} on {{date}}, {{place}}. Will you come? Reply YES or NO. {{business}}', values: ['title', 'date', 'place', 'business'] },
  event_reminder: { panels: ['education'], label: 'Event reminder', text: 'Reminder: {{title}} is on {{date}}, {{place}}. {{business}}', values: ['title', 'date', 'place', 'business'] },
  event_cancelled: { panels: ['education'], label: 'Event cancelled', text: 'Cancelled: {{title}} on {{date}} will not take place. {{business}}', values: ['title', 'date', 'business'] },
  notice: { panels: ['education'], label: 'Notice to families', text: 'Notice: {{title}}. {{text}} {{business}}', values: ['title', 'text', 'business'] },
  transport_notice: { panels: ['education'], label: 'Transport notice to the families of a route', text: 'Transport notice for {{route}}: {{text}} {{business}}', values: ['route', 'text', 'business'] },
  library_due: { panels: ['education'], label: 'Library book to give back', text: 'Hello, please return the library book "{{title}}" of {{student}}. Last date: {{date}}. {{business}}', values: ['student', 'title', 'date', 'business'] },
  birthday: { offer: true, panels: ['education'], label: 'Birthday wish', text: 'Happy birthday, {{student}}! Best wishes from everyone at {{business}}.', values: ['student', 'business'] },
  leave_decision: { panels: ['education'], label: 'Leave decision to staff', text: 'Hi {{name}}, your leave for {{dates}} was {{decision}}. {{note}}', values: ['name', 'dates', 'decision', 'note'] },
  refund_ready: { panels: ['education'], label: 'Fee account when a student leaves', text: 'Hello, the fee account of {{student}} ({{course}}) is ready. Used: {{used}}. Paid: {{paid}}. We will give back {{refund}} by {{date}}. Questions? Reply here. {{business}}', values: ['student', 'course', 'used', 'paid', 'refund', 'date', 'business'] },
  refund_paid: { panels: ['education'], label: 'Refund given to the family', text: 'Hello, we gave back {{amount}} for {{student}} on {{date}} ({{method}}). Reference: {{reference}}. {{business}}', values: ['student', 'amount', 'method', 'date', 'reference', 'business'] },
  consent_ask: { panels: ['education'], label: "Ask for a parent's consent", text: 'Hello from {{business}}. We need your consent as the parent of {{student}} to keep the student\'s details. Please read and answer here: {{link}}', values: ['student', 'link', 'business'] },
  review: { offer: true, panels: ['education', 'clinic'], label: 'Google review request', text: 'Hi {{name}}, thank you for choosing {{business}}. Please share your feedback here: {{link}}', values: ['name', 'business', 'link'] },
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
export async function sendPanelMessage(workspace: WorkspaceDoc, contact: ContactDoc | null, key: PanelMessageKey, values: Record<string, string>, dedupeKey: string | null = null, /** Shown under the text inside the 24-hour window. */ buttons: { id: string; title: string }[] = []): Promise<SendResult> {
  try {
    const def: MessageDef = PANEL_MESSAGES[key];
    if (!contact) return { sent: false, reason: 'There is no WhatsApp number to send to.' };
    if (contact.blocked) return { sent: false, reason: 'This number is blocked.' };
    if (refuses(contact, def.offer ? 'offer' : 'service')) return { sent: false, reason: 'This person asked not to get messages.' };
    const settings = await panelSettings(workspace._id);
    if (settings.off.includes(key)) return { sent: false, reason: `"${def.label}" is switched off in panel settings.` };
    let input: SendInput;
    if (isInServiceWindow(contact)) {
      const text = def.text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => values[k] ?? '').trim();
      input = buttons.length ? { to: contact.phoneE164, type: 'buttons', text: text.slice(0, 1024), buttons } : { to: contact.phoneE164, type: 'text', text: text.slice(0, 4096) };
    } else {
      const templateId = settings.templates.get(key);
      const template = templateId ? await MessageTemplate.findOne({ _id: templateId, workspaceId: workspace._id }) : null;
      if (!template) return { sent: false, reason: `They have not written in the last 24 hours, and no template is chosen for "${def.label}".` };
      const need = sendRequirements(template.components as TemplateComponent[]).body;
      input = { to: contact.phoneE164, type: 'template', templateId: String(template._id), bodyParams: def.values.slice(0, need).map((k) => (values[k] || '-').replace(/\s+/g, ' ')) };
    }
    const { message } = await queueOutboundMessage(workspace, null, input, dedupeKey, { purpose: def.offer ? 'offer' : 'service' });
    return message.status === 'failed' ? { sent: false, reason: 'WhatsApp did not accept the message.' } : { sent: true };
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, key }, 'Panel message failed');
    return { sent: false, reason: err instanceof AppError ? err.message : 'The message could not be sent.' };
  }
}
