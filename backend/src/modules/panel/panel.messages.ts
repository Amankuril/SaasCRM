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
import { TEXTS, fillText } from './panel.texts.js';

interface MessageDef {
  panels: Panel[];
  /** An offer or a wish: somebody who sent STOP does not get it. Everything else is about their own fees, class or booking. */
  offer?: true;
  label: string;
  /** The {{words}} of its text (see panel.texts.ts), and a template's {{1}}, {{2}}… in this order. */
  values: readonly string[];
}

/** Every WhatsApp message an industry panel sends on its own or at the press of a button. */
export const PANEL_MESSAGES = {
  fee_due: { panels: ['education', 'clinic'], label: 'Fee or bill reminder', values: ['name', 'amount', 'title', 'date', 'link', 'business'] },
  fee_receipt: { panels: ['education', 'clinic'], label: 'Payment receipt', values: ['name', 'amount', 'title', 'receipt', 'balance', 'business'] },
  autopay_link: { panels: ['education', 'clinic'], label: 'UPI AutoPay approval link', values: ['name', 'business', 'person', 'limit', 'link'] },
  lead_welcome: { panels: ['education', 'clinic'], label: 'Welcome for a new lead', values: ['name', 'business'] },
  lead_follow_up: { offer: true, panels: ['education', 'clinic'], label: 'Follow-up when a new lead does not reply', values: ['name', 'business'] },
  call_missed: { offer: true, panels: ['education', 'clinic'], label: 'We could not reach you by phone', values: ['name', 'business'] },
  offer_slot: { offer: true, panels: ['education', 'clinic'], label: 'Offer of a demo or appointment', values: ['name', 'what', 'business', 'link'] },
  no_show: { panels: ['education', 'clinic'], label: 'Missed appointment or demo', values: ['name', 'date', 'business', 'link'] },
  summary_education: { panels: ['education'], label: 'Daily summary for the owner', values: ['date', 'enquiries', 'admissions', 'attendance', 'collected', 'due', 'overdue', 'failed'] },
  summary_clinic: { panels: ['clinic'], label: 'Daily summary for the owner', values: ['date', 'leads', 'visits', 'no_shows', 'collected', 'due', 'overdue'] },
  welcome: { panels: ['education'], label: 'Admission welcome', values: ['student', 'course', 'batch', 'business'] },
  absent: { panels: ['education'], label: 'Absent alert to parent', values: ['student', 'batch', 'date', 'business'] },
  test_marks: { panels: ['education'], label: 'Test marks to parent', values: ['student', 'marks', 'test', 'batch', 'business'] },
  follow_up: { panels: ['clinic'], label: 'Follow-up visit reminder', values: ['name', 'date', 'business', 'link'] },
  recall: { panels: ['clinic'], label: 'Recall', values: ['name', 'business', 'link'] },
  report_ready: { panels: ['clinic'], label: 'Report ready', values: ['name', 'business'] },
  ai_call: { panels: ['education', 'clinic'], label: 'After an AI call', values: ['name', 'business', 'next'] },
  attendance_corrected: { panels: ['education'], label: 'Correction of an absent alert', values: ['student', 'date', 'status', 'business'] },
  attendance_present: { panels: ['education'], label: 'Present message to parent', values: ['student', 'batch', 'date', 'business'] },
  low_attendance: { panels: ['education'], label: 'Low attendance warning', values: ['student', 'percent', 'business'] },
  monthly_report: { panels: ['education'], label: 'Monthly report to parent', values: ['student', 'month', 'attendance', 'tests', 'business'] },
  class_change: { panels: ['education'], label: 'Timetable or teacher change', values: ['batch', 'change', 'business'] },
  homework_new: { panels: ['education'], label: 'New homework', values: ['batch', 'title', 'date', 'link', 'business'] },
  homework_due: { panels: ['education'], label: 'Homework not handed in yet', values: ['student', 'title', 'date', 'link', 'business'] },
  material_new: { panels: ['education'], label: 'New study material', values: ['batch', 'title', 'link', 'business'] },
  live_class: { panels: ['education'], label: 'Live class planned', values: ['student', 'title', 'when', 'link', 'business'] },
  class_recording: { panels: ['education'], label: 'Recording of a class', values: ['student', 'title', 'link', 'business'] },
  quiz_new: { panels: ['education'], label: 'Online test planned', values: ['student', 'title', 'from', 'to', 'minutes', 'link', 'business'] },
  exam_timetable: { panels: ['education'], label: 'Exam timetable and admit card', values: ['student', 'exam', 'date', 'link', 'business'] },
  exam_reminder: { panels: ['education'], label: 'Exam tomorrow', values: ['student', 'paper', 'date', 'time', 'business'] },
  result_published: { panels: ['education'], label: 'Result published', values: ['student', 'exam', 'result', 'link', 'business'] },
  event_invite: { panels: ['education'], label: 'Event or PTM invitation', values: ['title', 'date', 'place', 'business'] },
  event_invite_lead: { offer: true, panels: ['education'], label: 'Event invitation to enquiries', values: ['title', 'date', 'place', 'business'] },
  event_reminder: { panels: ['education'], label: 'Event reminder', values: ['title', 'date', 'place', 'business'] },
  event_cancelled: { panels: ['education'], label: 'Event cancelled', values: ['title', 'date', 'business'] },
  notice: { panels: ['education'], label: 'Notice to families', values: ['title', 'text', 'business'] },
  transport_notice: { panels: ['education'], label: 'Transport notice to the families of a route', values: ['route', 'text', 'business'] },
  library_due: { panels: ['education'], label: 'Library book to give back', values: ['student', 'title', 'date', 'business'] },
  birthday: { offer: true, panels: ['education'], label: 'Birthday wish', values: ['student', 'business'] },
  leave_decision: { panels: ['education'], label: 'Leave decision to staff', values: ['name', 'dates', 'decision', 'note'] },
  refund_ready: { panels: ['education'], label: 'Fee account when a student leaves', values: ['student', 'course', 'used', 'paid', 'refund', 'date', 'business'] },
  refund_paid: { panels: ['education'], label: 'Refund given to the family', values: ['student', 'amount', 'method', 'date', 'reference', 'business'] },
  consent_ask: { panels: ['education'], label: "Ask for a parent's consent", values: ['student', 'link', 'business'] },
  review: { offer: true, panels: ['education', 'clinic'], label: 'Google review request', values: ['name', 'business', 'link'] },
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

type Settings = Awaited<ReturnType<typeof panelSettings>>;
/**
 * The approved template for a closed chat, and the values it takes. The own text of the business comes first. A newer
 * ready text takes over once Meta has approved it; until then the one before is sent, so no message is missed.
 */
async function templateFor(s: Settings, key: PanelMessageKey) {
  const { workspaceId } = s;
  const own = s.own.get(key);
  const approved = (id: Types.ObjectId | null | undefined) => (id ? MessageTemplate.findOne({ _id: id, workspaceId, status: 'APPROVED' }) : null);
  const mine = await approved(own?.templateId);
  if (mine) return { template: mine, values: own!.values as readonly string[] };
  const next = await approved(s.next.get(key));
  if (next) await PanelSettings.updateOne({ workspaceId }, { $set: { [`templates.${key}`]: next._id }, $unset: { [`next.${key}`]: 1 } });
  const id = s.templates.get(key);
  const template = next ?? (id ? await MessageTemplate.findOne({ _id: id, workspaceId }) : null);
  return template && { template, values: PANEL_MESSAGES[key].values as readonly string[] };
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
    const own = settings.own.get(key)?.text;
    // Callers write "there" for somebody without a name, which only fits an English "Hi there".
    values = { business: workspace.name, ...values, ...(values.name === 'there' ? { name: 'Sir/Madam' } : {}) };
    let input: SendInput;
    if (isInServiceWindow(contact)) {
      const text = fillText(own || TEXTS[key][settings.language], values);
      input = buttons.length ? { to: contact.phoneE164, type: 'buttons', text: text.slice(0, 1024), buttons } : { to: contact.phoneE164, type: 'text', text: text.slice(0, 4096) };
    } else {
      const found = await templateFor(settings, key);
      if (!found) return { sent: false, reason: `They have not written in the last 24 hours, and no template is chosen for "${def.label}".` };
      const { template } = found;
      const need = sendRequirements(template.components as TemplateComponent[]).body;
      input = { to: contact.phoneE164, type: 'template', templateId: String(template._id), bodyParams: found.values.slice(0, need).map((k) => (values[k] || '-').replace(/\s+/g, ' ')) };
    }
    const { message } = await queueOutboundMessage(workspace, null, input, dedupeKey, { purpose: def.offer ? 'offer' : 'service' });
    return message.status === 'failed' ? { sent: false, reason: 'WhatsApp did not accept the message.' } : { sent: true };
  } catch (err) {
    if (!(err instanceof AppError)) logger.error({ err, key }, 'Panel message failed');
    return { sent: false, reason: err instanceof AppError ? err.message : 'The message could not be sent.' };
  }
}
