import express, { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { verifyHmacSha256 } from '../../lib/crypto.js';
import { AppError, badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { Contact } from '../contacts/contact.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { MessageTemplate, templateVariables } from '../templates/template.model.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { FbConnection } from './fbads.model.js';
import { fetchInsights } from './fbads.insights.js';
import { LEAD_FORM_MODES, FbLead, FbLeadForm, FbPage, type FbLeadDoc } from './fbleads.model.js';
import { ingestSocialWebhook } from '../social/social.ingest.js';
import { aiCredits, ingestLeadgenWebhook, leadTemplateProblem, refreshPages, retryLead, sendLeadMessage, sendTestLead, setPageSubscription, syncForms, waStatuses } from './fbleads.service.js';

// ---- public webhook: Meta -> /api/webhooks/meta/leadgen ----

/** Mounted at /api/webhooks BEFORE the JSON parser (the signature covers the raw bytes). */
export const leadgenWebhookRouter = Router();

leadgenWebhookRouter.get('/meta/leadgen', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (env.META_WEBHOOK_VERIFY_TOKEN && mode === 'subscribe' && token === env.META_WEBHOOK_VERIFY_TOKEN && typeof challenge === 'string') {
    res.type('text/plain').send(challenge);
    return;
  }
  res.status(403).json({ error: { code: 'VERIFY_FAILED', message: 'Webhook verification failed.', request_id: req.id } });
});

leadgenWebhookRouter.post('/meta/leadgen', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!env.META_APP_SECRET) throw new AppError(503, 'WEBHOOK_NOT_CONFIGURED', 'META_APP_SECRET is not configured.');
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!verifyHmacSha256(raw, req.get('x-hub-signature-256'), env.META_APP_SECRET)) {
    logger.warn({ requestId: req.id }, 'Rejected leadgen webhook with invalid signature');
    throw unauthorized('Invalid webhook signature.', 'INVALID_SIGNATURE');
  }
  let payload: unknown;
  try {
    // Lead, form and ad ids can exceed 2^53: keep them as text.
    payload = JSON.parse(raw.toString('utf8').replace(/("(?:leadgen_id|form_id|ad_id|adgroup_id|page_id)"\s*:\s*)(\d+)/g, '$1"$2"'));
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Webhook body is not valid JSON.');
  }
  // Store and queue only (fast 200); the AI and WhatsApp work runs in the job.
  await ingestLeadgenWebhook(payload);
  // The same address also gets comments and messages of Pages and Instagram accounts.
  await ingestSocialWebhook(payload);
  res.status(200).json({ received: true });
});

// ---- workspace routes, mounted inside /api/workspaces/:workspaceId/facebook-ads ----

export const fbLeadsRouter = Router({ mergeParams: true });
const view = requirePermission('ads:view');
const manage = requirePermission('ads:manage');
const send = requirePermission('messages:send');

const objectId = z.string().regex(/^[a-f0-9]{24}$/i);

function serializeForm(f: { formId: string; pageId?: string | null; name?: string | null; status?: string | null; mode: string; templateId?: Types.ObjectId | null; bodyParams?: string[] }, extra: Record<string, unknown> = {}) {
  return { id: f.formId, pageId: f.pageId ?? null, name: f.name || `Form ${f.formId}`, status: f.status ?? null, mode: f.mode, templateId: f.templateId ? String(f.templateId) : null, bodyParams: f.bodyParams ?? [], ...extra };
}

/** Lead Ads setup screen: Pages, their forms with per-form settings, AI credits and the webhook URL. */
fbLeadsRouter.get('/lead-setup', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [pages, forms, counts, credits, conn] = await Promise.all([
    FbPage.find({ workspaceId, missing: false }).sort({ name: 1 }).lean(),
    FbLeadForm.find({ workspaceId }).sort({ name: 1 }).lean(),
    FbLead.aggregate<{ _id: string; n: number; last: Date }>([{ $match: { workspaceId } }, { $group: { _id: '$formId', n: { $sum: 1 }, last: { $max: '$createdAt' } } }]),
    aiCredits(workspaceId),
    FbConnection.findOne({ workspaceId }).lean(),
  ]);
  const countOf = new Map(counts.map((c) => [c._id, c]));
  res.json({
    connected: !!conn && conn.status === 'connected' && !!conn.adAccountId,
    connectionStatus: conn?.status ?? null,
    pages: pages.map((p) => ({ id: p.pageId, name: p.name, subscribed: p.leadgenSubscribed, subscribedAt: p.subscribedAt ?? null })),
    forms: forms.map((f) => serializeForm(f, { leads: countOf.get(f.formId)?.n ?? 0, lastLeadAt: countOf.get(f.formId)?.last ?? null })),
    credits,
    webhookUrl: `${env.PUBLIC_API_URL}/api/webhooks/meta/leadgen`,
    provider: env.ADS_PROVIDER,
  });
});

fbLeadsRouter.post('/lead-pages/refresh', manage, async (req, res) => {
  const pages = await refreshPages(req.workspace!._id);
  res.json({ pages: pages.map((p) => ({ id: p.pageId, name: p.name, subscribed: p.leadgenSubscribed })) });
});

fbLeadsRouter.post('/lead-pages/:pageId/subscription', manage, async (req, res) => {
  const pageId = parse(z.string().regex(/^\d+$/), req.params.pageId);
  const { subscribed } = parse(z.object({ subscribed: z.boolean() }), req.body);
  await setPageSubscription(req.workspace!._id, pageId, subscribed);
  await audit(req, { workspaceId: req.workspace!._id, action: subscribed ? 'fbads.page_subscribed' : 'fbads.page_unsubscribed', targetType: 'fb_page', targetId: pageId });
  res.json({ ok: true });
});

fbLeadsRouter.post('/lead-pages/:pageId/forms/sync', manage, async (req, res) => {
  const pageId = parse(z.string().regex(/^\d+$/), req.params.pageId);
  res.json({ forms: await syncForms(req.workspace!._id, pageId) });
});

/** Approved templates a lead follow-up can use (only body text variables). */
fbLeadsRouter.get('/lead-templates', view, async (req, res) => {
  const templates = await MessageTemplate.find({ workspaceId: req.workspace!._id, status: 'APPROVED' }).sort({ name: 1 }).lean();
  res.json({
    templates: templates.map((t) => {
      const body = (t.components as TemplateComponent[]).find((c) => c.type === 'BODY')?.text ?? '';
      return { id: String(t._id), name: t.name, language: t.language, category: t.category, body, variables: templateVariables(t.components as TemplateComponent[]).body, problem: leadTemplateProblem(t) };
    }),
  });
});

const formSettings = z
  .object({
    mode: z.enum(LEAD_FORM_MODES),
    templateId: objectId.nullable().default(null),
    bodyParams: z.array(z.string().trim().max(500)).max(20).default([]),
  })
  .refine((v) => v.mode !== 'auto' || !!v.templateId, { message: 'Auto-send needs an approved template.', path: ['templateId'] });

fbLeadsRouter.patch('/lead-forms/:formId', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const formId = parse(z.string().regex(/^\d+$/), req.params.formId);
  const v = parse(formSettings, req.body);
  if (v.templateId) {
    const t = await MessageTemplate.findOne({ _id: v.templateId, workspaceId }).lean();
    const problem = t ? leadTemplateProblem(t) : 'Template not found.';
    if (problem) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { templateId: [problem] });
    const needed = templateVariables(t!.components as TemplateComponent[]).body;
    if (v.bodyParams.length < needed || v.bodyParams.slice(0, needed).some((p) => !p)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { bodyParams: [`Fill all ${needed} template variable${needed === 1 ? '' : 's'}.`] });
    v.bodyParams = v.bodyParams.slice(0, needed);
  }
  const form = await FbLeadForm.findOneAndUpdate({ workspaceId, formId }, { mode: v.mode, templateId: v.templateId, bodyParams: v.templateId ? v.bodyParams : [], updatedBy: req.user!._id }, { new: true });
  if (!form) throw notFound('Form not found.');
  await audit(req, { workspaceId, action: 'fbads.lead_form_updated', targetType: 'fb_lead_form', targetId: formId, metadata: { mode: v.mode, templateId: v.templateId } });
  res.json({ form: serializeForm(form) });
});

fbLeadsRouter.post('/lead-forms/:formId/test-lead', manage, async (req, res) => {
  const formId = parse(z.string().regex(/^\d+$/), req.params.formId);
  res.status(202).json(await sendTestLead(req.workspace!._id, formId));
});

// ---- leads ----

const WA_LABEL_STATUSES = ['all', 'sent', 'draft', 'failed', 'skipped'] as const;

function serializeLead(l: FbLeadDoc | (Record<string, unknown> & { _id: Types.ObjectId }), forms: Map<string, string>, msgStatus: Map<string, string>) {
  const x = l as unknown as Record<string, unknown> & { _id: Types.ObjectId; messageId?: Types.ObjectId | null; formId?: string | null };
  return {
    id: String(x._id),
    leadgenId: x.leadgenId,
    name: x.name ?? null,
    phone: x.normalizedPhone ?? null,
    email: x.email ?? null,
    form: x.formId ? { id: x.formId, name: forms.get(x.formId) ?? `Form ${x.formId}` } : null,
    ad: x.adName ?? null,
    campaign: x.campaignName ?? null,
    qualityScore: x.qualityScore ?? null,
    spam: x.spam ?? null,
    language: x.languageName ?? null,
    status: x.status,
    aiStatus: x.aiStatus,
    waStatus: x.waStatus,
    // Once a message went out, its delivery status (sent, delivered, read, failed).
    messageStatus: x.messageId ? (msgStatus.get(String(x.messageId)) ?? null) : null,
    waError: x.waError ?? null,
    error: x.error ?? null,
    isTest: !!x.isTest,
    contactId: x.contactId ? String(x.contactId) : null,
    createdAt: x.leadCreatedAt ?? x.createdAt,
  };
}

fbLeadsRouter.get('/leads', view, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const { q, form, wa, quality, page } = parse(
    z.object({
      q: z.string().trim().max(100).optional(),
      form: z.string().regex(/^\d+$/).optional(),
      wa: z.enum(WA_LABEL_STATUSES).default('all'),
      quality: z.enum(['all', 'high', 'medium', 'low', 'spam']).default('all'),
      page: z.coerce.number().int().min(1).default(1),
    }),
    req.query,
  );
  const filter: Record<string, unknown> = { workspaceId };
  if (form) filter.formId = form;
  if (q) {
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: re }, { normalizedPhone: re }, { email: re }, { adName: re }];
  }
  if (wa === 'sent') filter.waStatus = 'queued';
  if (wa === 'draft') filter.waStatus = { $in: ['draft', 'no_template'] };
  if (wa === 'failed') filter.$and = [{ $or: [{ waStatus: 'failed' }, { status: 'failed' }] }];
  if (wa === 'skipped') filter.waStatus = { $in: ['spam', 'no_phone', 'opted_out', 'off'] };
  if (quality === 'spam') filter.spam = true;
  else if (quality !== 'all') {
    filter.spam = { $ne: true };
    filter.qualityScore = quality === 'high' ? { $gte: 70 } : quality === 'medium' ? { $gte: 40, $lt: 70 } : { $lt: 40 };
  }
  const limit = 50;
  const [rows, total, forms] = await Promise.all([
    FbLead.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    FbLead.countDocuments(filter),
    FbLeadForm.find({ workspaceId }).select('formId name').lean(),
  ]);
  const formNames = new Map(forms.map((f) => [f.formId, f.name]));
  const msg = await waStatuses(rows, workspaceId);
  res.json({
    rows: rows.map((r) => serializeLead(r, formNames, msg)),
    forms: forms.map((f) => ({ id: f.formId, name: f.name || `Form ${f.formId}` })),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / limit)),
  });
});

async function leadDetail(workspaceId: Types.ObjectId, lead: FbLeadDoc | null) {
  if (!lead) throw notFound('Lead not found.');
  const form = lead.formId ? await FbLeadForm.findOne({ workspaceId, formId: lead.formId }).lean() : null;
  const msg = await waStatuses([lead], workspaceId);
  const contact = lead.contactId ? await Contact.findOne({ _id: lead.contactId, workspaceId }).select('lastInboundAt').lean() : null;
  const conv = lead.contactId ? await Conversation.findOne({ workspaceId, contactId: lead.contactId }).select('_id').lean() : null;
  return {
    ...serializeLead(lead, new Map(form ? [[form.formId, form.name]] : []), msg),
    fields: ((lead.fieldData ?? []) as { name: string; values: string[] }[]).map((f) => ({ name: f.name, value: (f.values ?? []).join(', ') })),
    spamReason: lead.spamReason ?? null,
    qualityReason: lead.qualityReason ?? null,
    aiDraft: lead.aiDraft ?? null,
    // Free text is only allowed inside WhatsApp's 24-hour window; otherwise a template.
    canSendText: !!contact && isInServiceWindow(contact),
    formSettings: form ? serializeForm(form) : null,
    conversationId: conv ? String(conv._id) : null,
  };
}

fbLeadsRouter.get('/leads/:leadId', view, async (req, res) => {
  const id = parse(objectId, req.params.leadId);
  res.json({ lead: await leadDetail(req.workspace!._id, await FbLead.findOne({ _id: id, workspaceId: req.workspace!._id })) });
});

/** For the Team Inbox: the newest lead behind this contact (agents approve drafts there). */
fbLeadsRouter.get('/leads/by-contact/:contactId', send, async (req, res) => {
  const contactId = parse(objectId, req.params.contactId);
  const lead = await FbLead.findOne({ workspaceId: req.workspace!._id, contactId }).sort({ createdAt: -1 });
  res.json({ lead: lead ? await leadDetail(req.workspace!._id, lead) : null });
});

const sendSchema = z
  .object({ text: z.string().trim().max(4096).nullable().default(null), templateId: objectId.nullable().default(null), bodyParams: z.array(z.string().max(1000)).max(20).optional() })
  .refine((v) => !!v.text || !!v.templateId, { message: 'Write a message or choose a template.', path: ['templateId'] });

fbLeadsRouter.post('/leads/:leadId/send', send, async (req, res) => {
  const id = parse(objectId, req.params.leadId);
  const v = parse(sendSchema, req.body);
  const lead = await sendLeadMessage(req.workspace!, req.user!, id, v);
  await audit(req, { workspaceId: req.workspace!._id, action: 'fbads.lead_whatsapp_sent', targetType: 'fb_lead', targetId: id, metadata: { template: !v.text } });
  res.json({ lead: await leadDetail(req.workspace!._id, lead) });
});

fbLeadsRouter.post('/leads/:leadId/retry', manage, async (req, res) => {
  const id = parse(objectId, req.params.leadId);
  await retryLead(req.workspace!._id, id);
  res.status(202).json({ ok: true });
});

// ---- insights ----

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
fbLeadsRouter.get('/insights', view, async (req, res) => {
  const { from, to, level } = parse(
    z
      .object({ from: day, to: day, level: z.enum(['campaign', 'adset', 'ad']).default('campaign') })
      .refine((v) => v.from <= v.to, { message: 'The start date must be before the end date.', path: ['from'] })
      .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 365, { message: 'Choose a range of at most a year.', path: ['from'] }),
    req.query,
  );
  res.json(await fetchInsights(req.workspace!._id, from, to, level));
});
