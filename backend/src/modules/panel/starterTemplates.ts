import type { UserDoc } from '../auth/user.model.js';
import { badRequest } from '../../lib/errors.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { assertConnected, createTemplate, saveDraft, templateInputSchema } from '../templates/template.service.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { PANEL_MESSAGES, panelSettings, type PanelMessageKey } from './panel.messages.js';
import { PanelSettings } from './panel.model.js';
import { TEXTS, metaProblem, numbered, valuesIn, type TextLanguage } from './panel.texts.js';

/** Sample values Meta wants to see for each variable. Only for its review: no message is sent with them. */
export const EXAMPLES: Record<string, string> = {
  name: 'Mrs Rao', student: 'Asha Rao', person: 'Asha Rao', amount: 'Rs 5,000', limit: 'Rs 10,000', balance: 'Rs 0', title: 'January fees', date: '5 Jan 2027', link: 'https://example.com/pay', receipt: '101', business: 'Our institute',
  course: 'NEET 2027', batch: 'Morning batch', marks: '72/100, rank 4 of 30', test: 'Physics test', status: 'present', percent: '68%', month: 'December 2026', attendance: '92%', tests: '3 written, average 74%', change: 'Class is at 5 pm today', dates: '5 to 6 Jan', decision: 'approved', note: 'Get well soon', what: 'demo class', next: 'Our team will call you tomorrow',
  exam: 'Half-yearly exam', paper: 'Physics', time: '10:00 AM', place: 'our main hall', result: '82%, rank 4', text: 'The office is closed on Friday', route: 'Route 2', refund: 'Rs 12,000', when: '10 Jan, 10:00 AM to 1:00 PM', topic: 'Laws of motion', from: '10 Jan, 10:00 am', to: '10 Jan, 6:00 pm', minutes: '60',
  used: 'Rs 18,000', paid: 'Rs 30,000', method: 'bank transfer', reference: 'UTR 12345',
  enquiries: '12', admissions: '3', collected: 'Rs 25,000', due: 'Rs 4,000', overdue: 'Rs 9,000', failed: '1', leads: '8', visits: '20', no_shows: '2',
};

/** The template of a ready text. The number goes up when the wording changes, so the approved one before it stays in use meanwhile. Meta has no language "Hinglish". */
const nameOf = (key: PanelMessageKey, language: TextLanguage) => `auto_${key}_${language === 'hinglish' ? 'hinglish' : 'v2'}`;
const codeOf = (language: TextLanguage) => (language === 'hi' ? 'hi' : 'en');

/** Numbered variables in the order the app fills them in. */
export function templateBody(key: PanelMessageKey, language: TextLanguage): { text: string; examples: string[] } {
  const values = PANEL_MESSAGES[key].values as readonly string[];
  return { text: numbered(TEXTS[key][language], values), examples: examplesOf(values) };
}
export const examplesOf = (values: readonly string[]) => values.map((v) => EXAMPLES[v] ?? 'Example');

export const keysOf = (ws: Pick<WorkspaceDoc, 'panel'>) => (Object.keys(PANEL_MESSAGES) as PanelMessageKey[]).filter((k) => (PANEL_MESSAGES[k].panels as readonly Panel[]).includes(ws.panel as Panel));
const categoryOf = (key: PanelMessageKey) => ('offer' in PANEL_MESSAGES[key] ? 'MARKETING' : 'UTILITY');
const submission = (key: PanelMessageKey, name: string, language: string, body: ReturnType<typeof templateBody>) => ({ type: 'CUSTOM', name, language, category: categoryOf(key), body, buttons: [] }) as Parameters<typeof saveDraft>[2];

/** Every ready text in this language, and how far its template is. */
export async function starterTemplates(ws: WorkspaceDoc, language: TextLanguage) {
  const have = new Map((await MessageTemplate.find({ workspaceId: ws._id, language: codeOf(language), name: /^auto_/ }).select('name status rejectedReason').lean()).map((t) => [t.name, t]));
  return keysOf(ws).map((key) => {
    const body = templateBody(key, language);
    const t = have.get(nameOf(key, language));
    return { key, label: PANEL_MESSAGES[key].label, category: categoryOf(key), text: body.text.replace(/\{\{(\d+)\}\}/g, (_, n: string) => `[${body.examples[Number(n) - 1]}]`), templateId: t ? String(t._id) : null, status: t?.status ?? null, rejectedReason: t?.rejectedReason ?? null };
  });
}

/** Lets ready templates in the language of the business take over from other ready ones. What a person chose stays. */
export async function useReadyTemplates(ws: WorkspaceDoc, language: TextLanguage, only?: PanelMessageKey): Promise<void> {
  const s = await panelSettings(ws._id);
  const keys = only ? [only] : keysOf(ws);
  const ready = await MessageTemplate.find({ workspaceId: ws._id, language: codeOf(language), name: { $in: keys.map((k) => nameOf(k, language)) }, status: { $in: ['PENDING', 'APPROVED'] } }).select('name').lean();
  const used = new Map((await MessageTemplate.find({ workspaceId: ws._id, _id: { $in: [...s.templates.values()] } }).select('name').lean()).map((t) => [String(t._id), t.name]));
  const set: Record<string, unknown> = {};
  for (const key of keys) {
    const t = ready.find((r) => r.name === nameOf(key, language));
    if (!t) continue;
    const now = used.get(String(s.templates.get(key)));
    if (!now) set[`templates.${key}`] = t._id;
    else if (language === s.language && now.startsWith('auto_') && !s.templates.get(key)!.equals(t._id)) set[`next.${key}`] = t._id;
  }
  if (Object.keys(set).length) await PanelSettings.updateOne({ workspaceId: ws._id }, { $set: set });
}

/** Sends one ready text to Meta for approval and uses it for its message, unless another template was chosen. */
export async function submitStarterTemplate(ws: WorkspaceDoc, user: UserDoc, raw: string, language: TextLanguage) {
  const key = keysOf(ws).find((k) => k === raw);
  if (!key) throw badRequest('NO_READY_TEXT', 'There is no ready text for this message.');
  const conn = await getConnection(ws._id, true);
  assertConnected(conn);
  const name = nameOf(key, language);
  const draft = await MessageTemplate.findOne({ workspaceId: ws._id, name, language: codeOf(language) });
  // A draft somebody has changed goes out with their changes.
  const input = templateInputSchema.parse(draft?.status === 'DRAFT' && draft.draft ? draft.draft : submission(key, name, codeOf(language), templateBody(key, language)));
  const template = await createTemplate(ws, conn, user, input, draft?.status === 'DRAFT' ? draft._id : undefined);
  await useReadyTemplates(ws, language, key);
  return template;
}

/** Sends the business's own text of a message to Meta, so it is also used after 24 hours. */
export async function submitOwnTemplate(ws: WorkspaceDoc, user: UserDoc, raw: string) {
  const key = keysOf(ws).find((k) => k === raw);
  const own = key && (await panelSettings(ws._id)).own.get(key);
  if (!key || !own) throw badRequest('NO_OWN_TEXT', 'Save your own text first.');
  const problem = metaProblem(own.text);
  if (problem) throw badRequest('TEXT_NOT_ALLOWED', problem);
  const conn = await getConnection(ws._id, true);
  assertConnected(conn);
  const before = own.templateId ? await MessageTemplate.findOne({ _id: own.templateId, workspaceId: ws._id }).select('status').lean() : null;
  if (before && ['PENDING', 'APPROVED', 'IN_APPEAL'].includes(before.status)) throw badRequest('SENT_ALREADY', 'This text is with Meta already.');
  const values = valuesIn(own.text);
  const body = { text: numbered(own.text, values), examples: examplesOf(values) };
  const template = await createTemplate(ws, conn, user, templateInputSchema.parse(submission(key, `own_${key}_${Date.now().toString(36)}`, /[\u0900-\u097f]/.test(own.text) ? 'hi' : 'en', body)));
  // Only if the text was not changed meanwhile.
  await PanelSettings.updateOne({ workspaceId: ws._id, [`own.${key}.text`]: own.text }, { $set: { [`own.${key}.templateId`]: template._id, [`own.${key}.values`]: values } });
  return template;
}

/** Drafts for every automatic message that has none yet. Nothing is sent to Meta: the owner reads and submits each. */
export async function createStarterTemplates(ws: WorkspaceDoc, user: UserDoc, language: TextLanguage): Promise<{ created: string[]; already: number }> {
  const created: string[] = [];
  let already = 0;
  for (const key of keysOf(ws)) {
    const name = nameOf(key, language);
    if (await MessageTemplate.exists({ workspaceId: ws._id, name, language: codeOf(language) })) {
      already++;
      continue;
    }
    await saveDraft(ws, user, submission(key, name, codeOf(language), templateBody(key, language)));
    created.push(name);
  }
  return { created, already };
}
