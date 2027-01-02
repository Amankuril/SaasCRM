import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import type { Panel } from '../workspaces/workspace.model.js';
import { panelAutomationRouter } from '../panelAutomations/panelAutomation.routes.js';
import { referralRouter } from '../referrals/referrals.routes.js';
import { testimonialRouter } from '../testimonials/testimonials.routes.js';
import { PanelSettings } from './panel.model.js';
import { createStarterTemplates, starterTemplates, submitStarterTemplate } from './starterTemplates.js';
import { PANEL_MESSAGES, panelSettings, panelTemplateProblem, type PanelMessageKey } from './panel.messages.js';

/** Mounted at /api/workspaces/:workspaceId/panel. */
export const panelRouter = Router({ mergeParams: true });
panelRouter.use('/automations', panelAutomationRouter);
panelRouter.use('/referrals', referralRouter);
panelRouter.use('/testimonials', testimonialRouter);

async function view(workspace: { _id: Types.ObjectId; panel?: string | null }) {
  const [s, templates] = await Promise.all([panelSettings(workspace._id), MessageTemplate.find({ workspaceId: workspace._id, status: 'APPROVED' }).sort({ name: 1 }).select('name language components').lean()]);
  const waiting = new Set((await MessageTemplate.distinct('_id', { workspaceId: workspace._id, _id: { $in: [...s.templates.values()] }, status: { $in: ['PENDING', 'IN_APPEAL'] } })).map(String));
  const fitting = (key: PanelMessageKey) => templates.filter((t) => !panelTemplateProblem(key, t.components as TemplateComponent[])).map((t) => ({ id: String(t._id), name: t.name, language: t.language }));
  const messages = (Object.keys(PANEL_MESSAGES) as PanelMessageKey[])
    .filter((k) => (PANEL_MESSAGES[k].panels as readonly Panel[]).includes(workspace.panel as Panel))
    .map((key) => ({ key, label: PANEL_MESSAGES[key].label, text: PANEL_MESSAGES[key].text, values: PANEL_MESSAGES[key].values, enabled: !s.off.includes(key), templateId: s.templates.get(key)?.toString() ?? null, /** Meta has not decided about the chosen template yet. */ waiting: waiting.has(s.templates.get(key)?.toString() ?? ''), options: fitting(key) }));
  return { messages, reviewUrl: s.reviewUrl };
}

panelRouter.get('/settings', requirePermission('fees:view'), async (req, res) => {
  res.json(await view(req.workspace!));
});

/** Ready texts for the messages above, as drafts to read and submit to WhatsApp. */
panelRouter.post('/starter-templates', requirePermission('templates:manage'), async (req, res) => {
  const { language } = parse(z.object({ language: z.enum(['en', 'hi']).default('en') }), req.body ?? {});
  const r = await createStarterTemplates(req.workspace!, req.user!, language);
  await audit(req, { workspaceId: req.workspace!._id, action: 'panel.starter_templates', metadata: { language, created: r.created.length } });
  res.status(201).json(r);
});

const languageSchema = z.enum(['en', 'hi']).default('en');
panelRouter.get('/starter-templates', requirePermission('templates:manage'), async (req, res) => {
  const { language } = parse(z.object({ language: languageSchema }), req.query);
  res.json({ templates: await starterTemplates(req.workspace!, language) });
});
/** One at a time, so the screen can show how far it is and what Meta said to each. */
panelRouter.post('/starter-templates/:key/submit', requirePermission('templates:manage'), async (req, res) => {
  const { language } = parse(z.object({ language: languageSchema }), req.body ?? {});
  const t = await submitStarterTemplate(req.workspace!, req.user!, String(req.params.key), language);
  await audit(req, { workspaceId: req.workspace!._id, action: 'template.submitted', targetType: 'template', targetId: t.id as string, metadata: { name: t.name, language } });
  res.status(201).json({ status: t.status });
});

const schema = z.object({
  reviewUrl: z.string().trim().max(500).url('Paste the full https:// link.').startsWith('https://', 'Use an https:// link.').or(z.literal('')).optional(),
  messages: z.record(z.string(), z.object({ enabled: z.boolean(), templateId: z.string().regex(/^[a-f0-9]{24}$/).nullable() })).optional(),
});

panelRouter.patch('/settings', requirePermission('workspace:update'), async (req, res) => {
  const body = parse(schema, req.body);
  const workspaceId = req.workspace!._id;
  const s = await panelSettings(workspaceId);
  const off = new Set(s.off);
  const templates = new Map(s.templates);
  for (const [key, m] of Object.entries(body.messages ?? {})) {
    if (!(key in PANEL_MESSAGES)) throw notFound('Message not found.');
    // Chosen before and still in review: it stays.
    if (m.templateId && m.templateId !== templates.get(key)?.toString()) {
      const t = await MessageTemplate.findOne({ _id: m.templateId, workspaceId }).lean();
      const problem = !t ? 'Template not found.' : t.status !== 'APPROVED' ? 'Choose an approved template.' : panelTemplateProblem(key as PanelMessageKey, t.components as TemplateComponent[]);
      if (problem) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [key]: [problem] });
      templates.set(key, new Types.ObjectId(m.templateId));
    } else if (!m.templateId) templates.delete(key);
    if (m.enabled) off.delete(key);
    else off.add(key);
  }
  await PanelSettings.updateOne({ workspaceId }, { $set: { off: [...off], templates: Object.fromEntries(templates), ...(body.reviewUrl !== undefined ? { reviewUrl: body.reviewUrl } : {}) } });
  await audit(req, { workspaceId, action: 'panel.settings_updated', metadata: { messages: Object.keys(body.messages ?? {}) } });
  res.json(await view(req.workspace!));
});
