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

const HINDI: Partial<Record<PanelMessageKey, string>> = {
  lead_welcome: 'नमस्ते {{name}}, {{business}} से संपर्क करने के लिए धन्यवाद। अपना सवाल यहाँ लिखें, हमारी टीम मदद करेगी।',
  lead_follow_up: 'नमस्ते {{name}}, हम {{business}} से हैं। क्या आपको और जानकारी चाहिए? यहाँ जवाब दें।',
  call_missed: 'नमस्ते {{name}}, हमने {{business}} से आपको फ़ोन किया, पर बात नहीं हो पाई। यहाँ जवाब दें या फ़ोन का सही समय बताएँ।',
  fee_due: 'नमस्ते {{name}}, {{title}} की फीस {{amount}} की अंतिम तिथि {{date}} है। यहाँ भरें: {{link}}',
  fee_receipt: 'नमस्ते {{name}}, {{title}} के लिए {{amount}} मिल गए। रसीद नं. {{receipt}}। बाकी: {{balance}}।',
  welcome: 'स्वागत है {{student}}! {{business}} में {{course}} में आपका एडमिशन पक्का हो गया है। बैच: {{batch}}।',
  absent: 'नमस्ते, {{student}} {{date}} को {{batch}} में अनुपस्थित थे। {{business}}',
  attendance_corrected: 'सुधार: {{student}} {{date}} को उपस्थित थे ({{status}})। कृपया पिछला संदेश न मानें। {{business}}',
  low_attendance: 'नमस्ते, पिछले 30 दिनों में {{student}} की हाजिरी {{percent}} है। कृपया क्लास न छूटने दें। {{business}}',
  monthly_report: 'रिपोर्ट: {{student}}, {{month}}\nहाजिरी: {{attendance}}\nटेस्ट: {{tests}}\n{{business}}',
  class_change: 'नमस्ते, {{batch}} में बदलाव है। {{change}}। {{business}}',
  test_marks: 'नमस्ते, {{student}} को {{test}} ({{batch}}) में {{marks}} अंक मिले। {{business}}',
  live_class: 'नमस्ते, {{student}} की लाइव क्लास "{{title}}" {{when}} पर है। यहाँ से जुड़ें: {{link}} धन्यवाद, {{business}}',
  class_recording: 'नमस्ते, {{student}} के लिए क्लास "{{title}}" की रिकॉर्डिंग आ गई है। यहाँ देखें: {{link}} धन्यवाद, {{business}}',
  quiz_new: 'नमस्ते, {{student}} का ऑनलाइन टेस्ट "{{title}}" है। इसे {{from}} से {{to}} तक शुरू कर सकते हैं, समय {{minutes}} मिनट। यहाँ से शुरू करें: {{link}} धन्यवाद, {{business}}',
  refund_ready: 'नमस्ते, {{student}} ({{course}}) की फ़ीस का हिसाब तैयार है। इस्तेमाल: {{used}}। जमा: {{paid}}। हम {{refund}} {{date}} तक लौटा देंगे। सवाल हो तो यहाँ लिखें। {{business}}',
  refund_paid: 'नमस्ते, {{student}} के {{amount}} हमने {{date}} को लौटा दिए ({{method}})। रेफ़रेंस: {{reference}}। {{business}}',
  consent_ask: 'नमस्ते, {{business}} से। {{student}} की जानकारी रखने के लिए अभिभावक के रूप में आपकी सहमति चाहिए। यहाँ पढ़कर जवाब दें: {{link}}',
  birthday: 'जन्मदिन की शुभकामनाएँ, {{student}}! {{business}} परिवार की ओर से।',
};

/** Numbered variables in the order the app fills them in. Null when the text leaves one out or uses them out of step. */
export function templateBody(key: PanelMessageKey, language: 'en' | 'hi'): { text: string; examples: string[] } | null {
  const def = PANEL_MESSAGES[key];
  const raw = language === 'hi' ? HINDI[key] : def.text;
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
