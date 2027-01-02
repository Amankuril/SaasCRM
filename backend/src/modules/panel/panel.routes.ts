import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { panelAutomationRouter } from '../panelAutomations/panelAutomation.routes.js';
import { referralRouter } from '../referrals/referrals.routes.js';
import { testimonialRouter } from '../testimonials/testimonials.routes.js';
import { PanelSettings } from './panel.model.js';
import { createStarterTemplates, examplesOf, keysOf, starterTemplates, submitOwnTemplate, submitStarterTemplate, useReadyTemplates } from './starterTemplates.js';
import { LANGUAGES, TEXTS, valuesIn } from './panel.texts.js';
import { PANEL_MESSAGES, panelSettings, panelTemplateProblem, type PanelMessageKey } from './panel.messages.js';

/** Mounted at /api/workspaces/:workspaceId/panel. */
export const panelRouter = Router({ mergeParams: true });
panelRouter.use('/automations', panelAutomationRouter);
panelRouter.use('/referrals', referralRouter);
panelRouter.use('/testimonials', testimonialRouter);

/** Made from an own text: its values have an order of their own, so it cannot be chosen by hand. */
const fromOwnText = (name: string) => Object.keys(PANEL_MESSAGES).some((key) => name.startsWith(`own_${key}_`));

async function view(workspace: WorkspaceDoc) {
  const [s, templates] = await Promise.all([panelSettings(workspace._id), MessageTemplate.find({ workspaceId: workspace._id, status: 'APPROVED' }).sort({ name: 1 }).select('name language components').lean()]);
  const waiting = new Set((await MessageTemplate.distinct('_id', { workspaceId: workspace._id, _id: { $in: [...s.templates.values()] }, status: { $in: ['PENDING', 'IN_APPEAL'] } })).map(String));
  const fitting = (key: PanelMessageKey) => templates.filter((t) => !fromOwnText(t.name) && !panelTemplateProblem(key, t.components as TemplateComponent[])).map((t) => ({ id: String(t._id), name: t.name, language: t.language }));
  const mine = new Map((await MessageTemplate.find({ workspaceId: workspace._id, _id: { $in: [...s.own.values()].map((o) => o.templateId).filter(Boolean) } }).select('status rejectedReason').lean()).map((t) => [String(t._id), { status: t.status, rejectedReason: t.rejectedReason ?? null }]));
  const messages = keysOf(workspace).map((key) => {
    const own = s.own.get(key);
    return { key, label: PANEL_MESSAGES[key].label, texts: TEXTS[key], values: PANEL_MESSAGES[key].values, examples: examplesOf(PANEL_MESSAGES[key].values), own: own ? { text: own.text, template: mine.get(String(own.templateId)) ?? null } : null, enabled: !s.off.includes(key), templateId: s.templates.get(key)?.toString() ?? null, /** Meta has not decided about the chosen template yet. */ waiting: waiting.has(s.templates.get(key)?.toString() ?? ''), options: fitting(key) };
  });
  return { messages, language: s.language, reviewUrl: s.reviewUrl };
}

panelRouter.get('/settings', requirePermission('fees:view'), async (req, res) => {
  res.json(await view(req.workspace!));
});

const languageSchema = z.enum(LANGUAGES).default('en');
/** Ready texts for the messages above, as drafts to read and submit to WhatsApp. */
panelRouter.post('/starter-templates', requirePermission('templates:manage'), async (req, res) => {
  const { language } = parse(z.object({ language: languageSchema }), req.body ?? {});
  const r = await createStarterTemplates(req.workspace!, req.user!, language);
  await audit(req, { workspaceId: req.workspace!._id, action: 'panel.starter_templates', metadata: { language, created: r.created.length } });
  res.status(201).json(r);
});

panelRouter.get('/starter-templates', requirePermission('templates:manage'), async (req, res) => {
  const language = parse(z.object({ language: z.enum(LANGUAGES).optional() }), req.query).language ?? (await panelSettings(req.workspace!._id)).language;
  res.json({ language, templates: await starterTemplates(req.workspace!, language) });
});
/** One at a time, so the screen can show how far it is and what Meta said to each. */
panelRouter.post('/starter-templates/:key/submit', requirePermission('templates:manage'), async (req, res) => {
  const { language } = parse(z.object({ language: languageSchema }), req.body ?? {});
  const t = await submitStarterTemplate(req.workspace!, req.user!, String(req.params.key), language);
  await audit(req, { workspaceId: req.workspace!._id, action: 'template.submitted', targetType: 'template', targetId: t.id as string, metadata: { name: t.name, language } });
  res.status(201).json({ status: t.status });
});

/** The business's own text of one message, as a template for closed chats. */
panelRouter.post('/messages/:key/own-template', requirePermission('templates:manage'), async (req, res) => {
  const t = await submitOwnTemplate(req.workspace!, req.user!, String(req.params.key));
  await audit(req, { workspaceId: req.workspace!._id, action: 'template.submitted', targetType: 'template', targetId: t.id as string, metadata: { name: t.name } });
  res.status(201).json(await view(req.workspace!));
});

const schema = z.object({
  language: z.enum(LANGUAGES).optional(),
  reviewUrl: z.string().trim().max(500).url('Paste the full https:// link.').startsWith('https://', 'Use an https:// link.').or(z.literal('')).optional(),
  messages: z.record(z.string(), z.object({ enabled: z.boolean(), templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable(), /** The own text; null goes back to the ready one. */ own: z.string().trim().min(1, 'Write your message, or choose the ready text.').max(1000, 'At most 1000 letters.').nullable().optional() })).optional(),
});

panelRouter.patch('/settings', requirePermission('workspace:update'), async (req, res) => {
  const body = parse(schema, req.body);
  const workspaceId = req.workspace!._id;
  const s = await panelSettings(workspaceId);
  const off = new Set(s.off);
  const templates = new Map(s.templates);
  const next = new Map(s.next);
  const own = new Map(s.own);
  for (const [key, m] of Object.entries(body.messages ?? {})) {
    if (!(key in PANEL_MESSAGES)) throw notFound('Message not found.');
    // Chosen before and still in review: it stays.
    if (m.templateId && m.templateId !== templates.get(key)?.toString()) {
      const t = await MessageTemplate.findOne({ _id: m.templateId, workspaceId }).lean();
      const problem = !t ? 'Template not found.' : t.status !== 'APPROVED' || fromOwnText(t.name) ? 'Choose an approved template.' : panelTemplateProblem(key as PanelMessageKey, t.components as TemplateComponent[]);
      if (problem) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [key]: [problem] });
      templates.set(key, new Types.ObjectId(m.templateId));
      next.delete(key);
    } else if (!m.templateId) {
      templates.delete(key);
      next.delete(key);
    }
    if (m.own) {
      const known = PANEL_MESSAGES[key as PanelMessageKey].values as readonly string[];
      const strange = valuesIn(m.own).find((v) => !known.includes(v));
      if (strange) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [`own.${key}`]: [`This message does not know "${strange}". You can use: ${known.join(', ')}.`] });
      // A changed text needs a new approval.
      if (own.get(key)?.text !== m.own) own.set(key, { text: m.own, templateId: null, values: [] });
    } else if (m.own === null) own.delete(key);
    if (m.enabled) off.delete(key);
    else off.add(key);
  }
  await PanelSettings.updateOne({ workspaceId }, { $set: { off: [...off], templates: Object.fromEntries(templates), next: Object.fromEntries(next), own: Object.fromEntries(own), ...(body.language ? { language: body.language } : {}), ...(body.reviewUrl !== undefined ? { reviewUrl: body.reviewUrl } : {}) } });
  if (body.language && body.language !== s.language) await useReadyTemplates(req.workspace!, body.language);
  await audit(req, { workspaceId, action: 'panel.settings_updated', metadata: { messages: Object.keys(body.messages ?? {}) } });
  res.json(await view(req.workspace!));
});
