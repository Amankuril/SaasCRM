import type { UserDoc } from '../auth/user.model.js';
import { badRequest } from '../../lib/errors.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { assertConnected, createTemplate, saveDraft, templateInputSchema } from '../templates/template.service.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PANEL_MESSAGES, panelSettings, type PanelMessageKey } from './panel.messages.js';
import { PanelSettings } from './panel.model.js';

/** Sample values Meta wants to see for each variable. Only for its review: no message is sent with them. */
const EXAMPLES: Record<string, string> = {
  name: 'Mrs Rao', student: 'Asha Rao', person: 'Asha Rao', amount: 'Rs 5,000', limit: 'Rs 10,000', balance: 'Rs 0', title: 'January fees', date: '5 Jan 2027', link: 'https://example.com/pay', receipt: '101', business: 'Our institute',
  course: 'NEET 2027', batch: 'Morning batch', marks: '72/100', test: 'Physics test', status: 'present', percent: '68%', month: 'December 2026', attendance: '92%', tests: '3 written, average 74%', change: 'Class is at 5 pm today', dates: '5 to 6 Jan', decision: 'approved', note: 'Get well soon', what: 'demo class', next: 'Our team will call you tomorrow',
  exam: 'Half-yearly exam', paper: 'Physics', time: '10:00 AM', place: 'our main hall', result: '82%, rank 4', text: 'The office is closed on Friday', route: 'Route 2', refund: 'Rs 12,000', when: '10 Jan, 10:00 AM to 1:00 PM', topic: 'Laws of motion', from: '10 Jan, 10:00 am', to: '10 Jan, 6:00 pm', minutes: '60',
  used: 'Rs 18,000', paid: 'Rs 30,000', method: 'bank transfer', reference: 'UTR 12345',
  enquiries: '12', admissions: '3', collected: 'Rs 25,000', due: 'Rs 4,000', overdue: 'Rs 9,000', failed: '1', leads: '8', visits: '20', no_shows: '2',
};

/**
 * Meta refuses a template with too many variables for its length: it wants more than two words for each.
 * The short texts of the panel get a longer wording here; the values stay the same. parentWords.test.ts checks it.
 */
const LONGER: Partial<Record<PanelMessageKey, string>> = {
  fee_due: 'Hi {{name}}, this is a reminder that {{amount}} for {{title}} is due on {{date}}. You can pay online here: {{link}}',
  fee_receipt: 'Hi {{name}}, thank you. We have received your payment of {{amount}} for {{title}}. Receipt no. {{receipt}}. Balance left to pay: {{balance}}.',
  summary_clinic: 'Here is the daily summary for {{date}}\nNew leads: {{leads}}\nVisits: {{visits}}\nNo-shows: {{no_shows}}\nCollected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}',
  absent: 'Hello, we want to let you know that {{student}} was absent from {{batch}} on {{date}}. Reply here if you have a question. {{business}}',
  attendance_present: 'Hello, we want to let you know that {{student}} is present in {{batch}} on {{date}}. Reply here if you have a question. {{business}}',
  test_marks: 'Hello, here are the test marks of {{student}}. Marks: {{marks}} in the test {{test}}, batch {{batch}}. Reply here if you have a question. {{business}}',
  monthly_report: 'Hello, here is the monthly report of {{student}} for {{month}}.\nAttendance: {{attendance}}\nTests: {{tests}}\nReply here if you have a question.\n{{business}}',
  homework_new: 'Hello from {{business}}. There is new homework for {{batch}}: {{title}}. Last date to hand it in: {{date}}. See the details here: {{link}}',
  exam_reminder: 'Reminder: {{student}} has the exam {{paper}} on {{date}} at {{time}}. Please be there a little early. Reply here if you have a question. {{business}}',
  event_reminder: 'Reminder: {{title}} is on {{date}}, place: {{place}}. We look forward to seeing you. Reply here if you have a question. {{business}}',
  notice: 'Notice from the institute: {{title}}. {{text}} Reply here if you have a question. {{business}}',
  transport_notice: 'Transport notice for the families of {{route}}: {{text}} Reply here if you have a question. {{business}}',
  leave_decision: 'Hi {{name}}, your leave request for {{dates}} was {{decision}}. Note: {{note}}. Please ask the office if you have a question.',
  refund_paid: 'Hello, we have given back {{amount}} of the fees for {{student}} on {{date}}. It was paid by {{method}}, reference: {{reference}}. Please reply here if it has not reached you. {{business}}',
};

const HINDI: Partial<Record<PanelMessageKey, string>> = {
  lead_welcome: 'नमस्ते {{name}}, {{business}} से संपर्क करने के लिए धन्यवाद। अपना सवाल यहाँ लिखें, हमारी टीम मदद करेगी।',
  lead_follow_up: 'नमस्ते {{name}}, हम {{business}} से हैं। क्या आपको और जानकारी चाहिए? यहाँ जवाब दें।',
  call_missed: 'नमस्ते {{name}}, हमने {{business}} से आपको फ़ोन किया, पर बात नहीं हो पाई। यहाँ जवाब दें या फ़ोन का सही समय बताएँ।',
  fee_due: 'नमस्ते {{name}}, याद दिला दें कि {{title}} की फीस {{amount}} भरने की अंतिम तिथि {{date}} है। यहाँ ऑनलाइन भरें: {{link}}',
  fee_receipt: 'नमस्ते {{name}}, धन्यवाद। {{title}} के लिए आपके {{amount}} हमें मिल गए हैं। रसीद नं. {{receipt}}। अब बाकी रकम: {{balance}}।',
  welcome: 'स्वागत है {{student}}! {{business}} में {{course}} में आपका एडमिशन पक्का हो गया है। बैच: {{batch}}।',
  absent: 'नमस्ते, आपको बताना है कि {{student}} {{date}} को {{batch}} में अनुपस्थित थे। कोई सवाल हो तो यहाँ लिखें। {{business}}',
  attendance_corrected: 'सुधार: {{student}} {{date}} को उपस्थित थे ({{status}})। कृपया पिछला संदेश न मानें। {{business}}',
  low_attendance: 'नमस्ते, पिछले 30 दिनों में {{student}} की हाजिरी {{percent}} है। कृपया क्लास न छूटने दें। {{business}}',
  monthly_report: 'नमस्ते, {{student}} की {{month}} की मासिक रिपोर्ट यह है।\nहाजिरी: {{attendance}}\nटेस्ट: {{tests}}\nकोई सवाल हो तो यहाँ लिखें।\n{{business}}',
  class_change: 'नमस्ते, {{batch}} की क्लास में एक बदलाव है। {{change}}। कोई सवाल हो तो यहाँ लिखें। {{business}}',
  test_marks: 'नमस्ते, {{student}} के टेस्ट का रिज़ल्ट आ गया है। {{test}} ({{batch}}) में {{marks}} अंक मिले हैं। कोई सवाल हो तो यहाँ लिखें। {{business}}',
  live_class: 'नमस्ते, {{student}} की लाइव क्लास "{{title}}" {{when}} पर है। यहाँ से जुड़ें: {{link}} धन्यवाद, {{business}}',
  class_recording: 'नमस्ते, {{student}} के लिए क्लास "{{title}}" की रिकॉर्डिंग आ गई है। यहाँ देखें: {{link}} धन्यवाद, {{business}}',
  quiz_new: 'नमस्ते, {{student}} का ऑनलाइन टेस्ट "{{title}}" है। इसे {{from}} से {{to}} तक शुरू कर सकते हैं, समय {{minutes}} मिनट। यहाँ से शुरू करें: {{link}} धन्यवाद, {{business}}',
  refund_ready: 'नमस्ते, {{student}} ({{course}}) की फ़ीस का हिसाब तैयार है। इस्तेमाल: {{used}}। जमा: {{paid}}। हम {{refund}} {{date}} तक लौटा देंगे। सवाल हो तो यहाँ लिखें। {{business}}',
  refund_paid: 'नमस्ते, {{student}} की फ़ीस के {{amount}} हमने {{date}} को लौटा दिए हैं। तरीका: {{method}}, रेफ़रेंस: {{reference}}। पैसे न मिले हों तो यहाँ लिखें। {{business}}',
  consent_ask: 'नमस्ते, {{business}} से। {{student}} की जानकारी रखने के लिए अभिभावक के रूप में आपकी सहमति चाहिए। यहाँ पढ़कर जवाब दें: {{link}}',
  birthday: 'जन्मदिन की शुभकामनाएँ, {{student}}! {{business}} परिवार की ओर से।',
};

/** Numbered variables in the order the app fills them in. Null when the text leaves one out or uses them out of step. */
export function templateBody(key: PanelMessageKey, language: 'en' | 'hi'): { text: string; examples: string[] } | null {
  const def = PANEL_MESSAGES[key];
  const raw = language === 'hi' ? HINDI[key] : (LONGER[key] ?? def.text);
  if (!raw) return null;
  const values = def.values as readonly string[];
  let text = raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) => `{{${values.indexOf(k) + 1}}}`);
  // WhatsApp takes no message that ends with a variable.
  if (/\{\{\d+\}\}\s*[.।]?\s*$/.test(text)) text = `${text.trim()}${/[.।]$/.test(text.trim()) ? '' : language === 'hi' ? '।' : '.'} ${language === 'hi' ? 'धन्यवाद।' : 'Thank you.'}`;
  return { text, examples: values.map((v) => EXAMPLES[v] ?? 'Example') };
}

const keysOf = (ws: WorkspaceDoc) => (Object.keys(PANEL_MESSAGES) as PanelMessageKey[]).filter((k) => (PANEL_MESSAGES[k].panels as readonly Panel[]).includes(ws.panel as Panel));
const submission = (key: PanelMessageKey, language: 'en' | 'hi', body: NonNullable<ReturnType<typeof templateBody>>) => ({ type: 'CUSTOM', name: `auto_${key}`, language, category: 'offer' in PANEL_MESSAGES[key] ? 'MARKETING' : 'UTILITY', body, buttons: [] }) as Parameters<typeof saveDraft>[2];

/** Every ready text in this language, and how far its template is. */
export async function starterTemplates(ws: WorkspaceDoc, language: 'en' | 'hi') {
  const have = new Map((await MessageTemplate.find({ workspaceId: ws._id, language, name: /^auto_/ }).select('name status rejectedReason').lean()).map((t) => [t.name, t]));
  return keysOf(ws).flatMap((key) => {
    const body = templateBody(key, language);
    if (!body) return [];
    const t = have.get(`auto_${key}`);
    return [{ key, label: PANEL_MESSAGES[key].label, category: 'offer' in PANEL_MESSAGES[key] ? 'MARKETING' : 'UTILITY', text: body.text.replace(/\{\{(\d+)\}\}/g, (_, n: string) => `[${body.examples[Number(n) - 1]}]`), templateId: t ? String(t._id) : null, status: t?.status ?? null, rejectedReason: t?.rejectedReason ?? null }];
  });
}

/** Sends one ready text to Meta for approval and uses it for its message, unless another template was chosen. */
export async function submitStarterTemplate(ws: WorkspaceDoc, user: UserDoc, key: string, language: 'en' | 'hi') {
  const body = keysOf(ws).includes(key as PanelMessageKey) ? templateBody(key as PanelMessageKey, language) : null;
  if (!body) throw badRequest('NO_READY_TEXT', 'There is no ready text for this message in this language.');
  const conn = await getConnection(ws._id, true);
  assertConnected(conn);
  const draft = await MessageTemplate.findOne({ workspaceId: ws._id, name: `auto_${key}`, language });
  // A draft somebody has changed goes out with their changes.
  const input = templateInputSchema.parse(draft?.status === 'DRAFT' && draft.draft ? draft.draft : submission(key as PanelMessageKey, language, body));
  const template = await createTemplate(ws, conn, user, input, draft?.status === 'DRAFT' ? draft._id : undefined);
  await panelSettings(ws._id);
  await PanelSettings.updateOne({ workspaceId: ws._id, [`templates.${key}`]: { $exists: false } }, { $set: { [`templates.${key}`]: template._id } });
  return template;
}

/** Drafts for every automatic message that has none yet. Nothing is sent to Meta: the owner reads and submits each. */
export async function createStarterTemplates(ws: WorkspaceDoc, user: UserDoc, language: 'en' | 'hi'): Promise<{ created: string[]; already: number }> {
  const created: string[] = [];
  let already = 0;
  for (const key of keysOf(ws)) {
    const body = templateBody(key, language);
    if (!body) continue;
    const name = `auto_${key}`;
    if (await MessageTemplate.exists({ workspaceId: ws._id, name, language })) {
      already++;
      continue;
    }
    await saveDraft(ws, user, submission(key, language, body));
    created.push(name);
  }
  return { created, already };
}
