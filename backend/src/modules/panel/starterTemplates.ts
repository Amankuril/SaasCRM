import type { UserDoc } from '../auth/user.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { saveDraft } from '../templates/template.service.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PANEL_MESSAGES, type PanelMessageKey } from './panel.messages.js';

/** Sample values Meta wants to see for each variable. Only for its review: no message is sent with them. */
const EXAMPLES: Record<string, string> = {
  name: 'Mrs Rao', student: 'Asha Rao', person: 'Asha Rao', amount: 'Rs 5,000', limit: 'Rs 10,000', balance: 'Rs 0', title: 'January fees', date: '5 Jan 2027', link: 'https://example.com/pay', receipt: '101', business: 'Our institute',
  course: 'NEET 2027', batch: 'Morning batch', marks: '72/100', test: 'Physics test', status: 'present', percent: '68%', month: 'December 2026', attendance: '92%', tests: '3 written, average 74%', change: 'Class is at 5 pm today', dates: '5 to 6 Jan', decision: 'approved', note: 'Get well soon', what: 'demo class', next: 'Our team will call you tomorrow',
  enquiries: '12', admissions: '3', collected: 'Rs 25,000', due: 'Rs 4,000', overdue: 'Rs 9,000', failed: '1', leads: '8', visits: '20', no_shows: '2',
};

const HINDI: Partial<Record<PanelMessageKey, string>> = {
  lead_welcome: 'नमस्ते {{name}}, {{business}} से संपर्क करने के लिए धन्यवाद। अपना सवाल यहाँ लिखें, हमारी टीम मदद करेगी।',
  lead_follow_up: 'नमस्ते {{name}}, हम {{business}} से हैं। क्या आपको और जानकारी चाहिए? यहाँ जवाब दें।',
  call_missed: 'नमस्ते {{name}}, हमने {{business}} से आपको फ़ोन किया, पर बात नहीं हो पाई। यहाँ जवाब दें या फ़ोन का सही समय बताएँ।',
  fee_due: 'नमस्ते {{name}}, {{title}} की फीस {{amount}} की अंतिम तिथि {{date}} है। यहाँ भरें: {{link}}',
  fee_receipt: 'नमस्ते {{name}}, {{title}} के लिए {{amount}} मिल गए। रसीद नं. {{receipt}}। बाकी: {{balance}}।',
  welcome: 'स्वागत है {{student}}! {{business}} में {{course}} में आपका एडमिशन पक्का हो गया है। बैच: {{batch}}।',
  absent: 'नमस्ते, {{student}} आज {{date}} को {{batch}} में अनुपस्थित थे। {{business}}',
  attendance_corrected: 'सुधार: {{student}} {{date}} को उपस्थित थे ({{status}})। कृपया पिछला संदेश न मानें। {{business}}',
  low_attendance: 'नमस्ते, पिछले 30 दिनों में {{student}} की हाजिरी {{percent}} है। कृपया क्लास न छूटने दें। {{business}}',
  monthly_report: 'रिपोर्ट: {{student}}, {{month}}\nहाजिरी: {{attendance}}\nटेस्ट: {{tests}}\n{{business}}',
  class_change: 'नमस्ते, {{batch}} में बदलाव है। {{change}}। {{business}}',
  test_marks: 'नमस्ते, {{student}} को {{test}} ({{batch}}) में {{marks}} अंक मिले। {{business}}',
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

/** Drafts for every automatic message that has none yet. Nothing is sent to Meta: the owner reads and submits each. */
export async function createStarterTemplates(ws: WorkspaceDoc, user: UserDoc, language: 'en' | 'hi'): Promise<{ created: string[]; already: number }> {
  const created: string[] = [];
  let already = 0;
  for (const key of Object.keys(PANEL_MESSAGES) as PanelMessageKey[]) {
    const def = PANEL_MESSAGES[key];
    if (!(def.panels as readonly Panel[]).includes(ws.panel as Panel)) continue;
    const body = templateBody(key, language);
    if (!body) continue;
    const name = `auto_${key}`;
    if (await MessageTemplate.exists({ workspaceId: ws._id, name, language })) {
      already++;
      continue;
    }
    await saveDraft(ws, user, { type: 'CUSTOM', name, language, category: 'offer' in def ? 'MARKETING' : 'UTILITY', body, buttons: [] } as Parameters<typeof saveDraft>[2]);
    created.push(name);
  }
  return { created, already };
}
