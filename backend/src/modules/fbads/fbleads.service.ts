import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { enqueue } from '../../jobs/queue.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { AiAgent, AiUsage } from '../ai/ai.model.js';
import { AiProviderError, aiProvider } from '../ai/provider.js';
import { consume, getEntitlements, refund, usageFor } from '../billing/billing.service.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { Tag } from '../contacts/tag.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { notify } from '../inbox/conversation.service.js';
import { ConversationNote } from '../inbox/note.model.js';
import { Message } from '../messages/message.model.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { publicSavedMedia, sendRequirements } from '../templates/templateSend.js';
import type { UserDoc } from '../auth/user.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { FbError, graph, graphAll, type CallContext } from './fbads.graph.js';
import { FbConnection } from './fbads.model.js';
import { asAppError, loadConnection, requireConnection, tokenOf } from './fbads.service.js';
import { LEAD_JSON_SCHEMA, leadSystemPrompt, leadUserTurn, parseLeadOutput, ruleBasedAnalysis, type LeadAnalysis, type LeadField } from './fbleads.ai.js';
import { FbLead, FbLeadForm, FbPage, type FbLeadDoc, type FbLeadFormDoc, type LeadWaStatus } from './fbleads.model.js';
import { sandboxCreateLead } from './fbads.sandbox.js';
import { recordNewLead } from '../leadsync/leadsync.outbox.js';

export const LEAD_TAG = 'fb-lead';
const MAX_ATTEMPTS = 5;

// ---- pages ----

/** Re-reads the login's Pages (with their tokens) and returns them with their subscription state. */
export async function refreshPages(workspaceId: Types.ObjectId) {
  const { ctx } = await requireConnection(workspaceId);
  let pages: { id: string; name: string; access_token?: string }[];
  try {
    pages = await graphAll(ctx, '/me/accounts', { fields: 'id,name,access_token' });
  } catch (err) {
    return asAppError(workspaceId, err, 'Could not list your Facebook Pages');
  }
  for (const p of pages) {
    await FbPage.updateOne(
      { workspaceId, pageId: p.id },
      { $set: { name: p.name, missing: false, ...(p.access_token ? { pageTokenEnc: encryptSecret(p.access_token) } : {}) } },
      { upsert: true },
    );
  }
  await FbPage.updateMany({ workspaceId, pageId: { $nin: pages.map((p) => p.id) } }, { missing: true });
  return FbPage.find({ workspaceId, missing: false }).sort({ name: 1 }).lean();
}

export async function pageContext(workspaceId: Types.ObjectId, pageId: string): Promise<CallContext> {
  const page = await FbPage.findOne({ workspaceId, pageId }).select('+pageTokenEnc');
  if (!page) throw notFound('Page not found. Refresh the page list.');
  if (!page.pageTokenEnc) throw conflict('FB_PAGE_TOKEN', 'Facebook did not give access to this Page. Reconnect Facebook and allow the Page.');
  return { workspaceId, token: decryptSecret(page.pageTokenEnc) };
}

/**
 * A Page has one subscription for the whole app, shared by leads and social and by every
 * workspace that uses the Page: always send all that is still needed, and remove it only when nothing is.
 */
export async function applySubscription(workspaceId: Types.ObjectId, pageId: string, change: { leads?: boolean; social?: boolean }): Promise<void> {
  const ctx = await pageContext(workspaceId, pageId);
  const rows = await FbPage.find({ pageId }).select('workspaceId leadgenSubscribed socialActive').setOptions({ skipTenantScope: true }).lean();
  const wanted = (key: 'leadgenSubscribed' | 'socialActive', mine?: boolean) => rows.some((r) => (r.workspaceId.equals(workspaceId) && mine !== undefined ? mine : r[key]));
  const fields = [...(wanted('leadgenSubscribed', change.leads) ? ['leadgen'] : []), ...(wanted('socialActive', change.social) ? ['feed', 'messages', 'message_echoes'] : [])];
  const on = change.leads ?? change.social;
  try {
    if (fields.length) await graph(ctx, { method: 'POST', path: `/${pageId}/subscribed_apps`, params: { subscribed_fields: fields.join(',') } });
    else await graph(ctx, { method: 'DELETE', path: `/${pageId}/subscribed_apps` });
  } catch (err) {
    await asAppError(workspaceId, err, on ? 'Facebook did not subscribe the Page' : 'Facebook did not unsubscribe the Page');
  }
}

/** Subscribes (or unsubscribes) our app to the Page's leadgen events, then reads its forms. */
export async function setPageSubscription(workspaceId: Types.ObjectId, pageId: string, subscribed: boolean): Promise<void> {
  await requireConnection(workspaceId);
  await applySubscription(workspaceId, pageId, { leads: subscribed });
  await FbPage.updateOne({ workspaceId, pageId }, { leadgenSubscribed: subscribed, subscribedAt: subscribed ? new Date() : null });
  if (subscribed) await syncForms(workspaceId, pageId);
}

/** Reads a Page's Instant Forms. New forms start in "Draft only". */
export async function syncForms(workspaceId: Types.ObjectId, pageId: string): Promise<number> {
  const ctx = await pageContext(workspaceId, pageId);
  let forms: { id: string; name: string; status?: string }[];
  try {
    forms = await graphAll(ctx, `/${pageId}/leadgen_forms`, { fields: 'id,name,status' });
  } catch (err) {
    return asAppError(workspaceId, err, 'Could not read the Page’s lead forms');
  }
  for (const f of forms) {
    await FbLeadForm.updateOne({ workspaceId, formId: f.id }, { $set: { name: f.name, status: f.status ?? null, pageId }, $setOnInsert: { mode: 'draft' } }, { upsert: true });
  }
  return forms.length;
}

// ---- AI credits ----

/** AI replies left this billing period (null = unlimited). */
export async function aiCredits(workspaceId: Types.ObjectId): Promise<{ used: number; limit: number | null; remaining: number | null }> {
  const e = await getEntitlements(workspaceId);
  const used = (await usageFor(workspaceId, e.subscription.currentPeriodStart)).ai_replies;
  const limit = e.limits.aiRepliesPerMonth ?? null;
  return { used, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
}

// ---- intake (webhook) ----

interface LeadgenValue {
  leadgen_id?: string | number;
  page_id?: string | number;
  form_id?: string | number;
  ad_id?: string | number;
  created_time?: number;
}

/**
 * Meta's leadgen webhook body: stores one lead per workspace that subscribed the
 * Page and queues its processing. Redeliveries are ignored (unique leadgen id).
 */
export async function ingestLeadgenWebhook(payload: unknown): Promise<number> {
  const body = payload as { object?: string; entry?: { id?: string; changes?: { field?: string; value?: LeadgenValue }[] }[] };
  if (body?.object !== 'page') return 0;
  let queued = 0;
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen' || !change.value?.leadgen_id) continue;
      const v = change.value;
      const pageId = String(v.page_id ?? entry.id ?? '');
      const pages = await FbPage.find({ pageId, leadgenSubscribed: true }).select('workspaceId').setOptions({ skipTenantScope: true }).lean();
      for (const p of pages) {
        if (await storeLead(p.workspaceId, { leadgenId: String(v.leadgen_id), pageId, formId: v.form_id ? String(v.form_id) : null, adId: v.ad_id ? String(v.ad_id) : null, createdTime: v.created_time ?? null })) queued++;
      }
    }
  }
  return queued;
}

async function storeLead(workspaceId: Types.ObjectId, v: { leadgenId: string; pageId: string | null; formId: string | null; adId: string | null; createdTime: number | null; isTest?: boolean }): Promise<boolean> {
  try {
    const lead = await FbLead.create({
      workspaceId,
      leadgenId: v.leadgenId,
      pageId: v.pageId,
      formId: v.formId,
      adId: v.adId,
      leadCreatedAt: v.createdTime ? new Date(v.createdTime * 1000) : new Date(),
      isTest: !!v.isTest,
    });
    await enqueue('fbleads.process', { workspaceId: String(workspaceId), leadId: String(lead._id) }, { jobId: `fblead-${lead._id}` });
    return true;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }
}

/**
 * "Send test lead": on Meta, creates a test lead on the form (Meta then calls our
 * webhook like for a real one). In the sandbox, the lead is made up and stored directly.
 */
export async function sendTestLead(workspaceId: Types.ObjectId, formId: string): Promise<{ via: 'meta' | 'sandbox' }> {
  const form = await FbLeadForm.findOne({ workspaceId, formId });
  if (!form?.pageId) throw notFound('Form not found.');
  const page = await FbPage.findOne({ workspaceId, pageId: form.pageId });
  if (!page?.leadgenSubscribed) throw conflict('FB_PAGE_NOT_SUBSCRIBED', 'Subscribe the Page first, so its leads reach Zeta Connect.');
  if (env.ADS_PROVIDER === 'sandbox') {
    const id = sandboxCreateLead(formId, form.pageId);
    await storeLead(workspaceId, { leadgenId: id, pageId: form.pageId, formId, adId: null, createdTime: Math.floor(Date.now() / 1000), isTest: true });
    return { via: 'sandbox' };
  }
  const ctx = await pageContext(workspaceId, form.pageId);
  try {
    // Meta allows one test lead per person at a time: delete the previous one first.
    const existing = await graph<{ data?: { id: string }[] }>(ctx, { method: 'GET', path: `/${formId}/test_leads` });
    for (const l of existing.data ?? []) await graph(ctx, { method: 'DELETE', path: `/${l.id}` }).catch(() => undefined);
    await graph(ctx, { method: 'POST', path: `/${formId}/test_leads`, params: { field_data: [{ name: 'full_name', values: ['Test Lead'] }, { name: 'phone_number', values: ['+919999912345'] }] } });
  } catch (err) {
    await asAppError(workspaceId, err, 'Facebook did not create the test lead');
  }
  return { via: 'meta' };
}

// ---- processing (job) ----

interface MetaLead {
  id: string;
  created_time?: string;
  field_data?: LeadField[];
  ad_id?: string;
  ad_name?: string;
  campaign_name?: string;
  campaign_id?: string;
  adset_id?: string;
  platform?: string;
  form_id?: string;
  is_organic?: boolean;
}

/** Page token when we have one (needed for leads_retrieval), else the login's token. */
async function leadContext(workspaceId: Types.ObjectId, pageId: string | null): Promise<CallContext | null> {
  if (pageId) {
    const page = await FbPage.findOne({ workspaceId, pageId }).select('+pageTokenEnc');
    if (page?.pageTokenEnc) return { workspaceId, token: decryptSecret(page.pageTokenEnc) };
  }
  const conn = await loadConnection(workspaceId);
  if (!conn?.accessTokenEnc || conn.status === 'disconnected') return null;
  return { workspaceId, token: tokenOf(conn) };
}

/**
 * Job: read the lead from Meta, clean it up with AI (or rules when no credits
 * are left), create/update the contact with tags, then send or draft the
 * WhatsApp follow-up as the form says. Transient Meta errors throw to retry.
 */
export async function processLead(data: { workspaceId: string; leadId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const lead = await FbLead.findOneAndUpdate(
    { _id: data.leadId, workspaceId, status: { $in: ['received', 'failed', 'processing'] } },
    { status: 'processing', $inc: { attempts: 1 } },
    { new: true },
  );
  if (!lead) return;
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace) return;

  // 1. The lead's answers from Meta.
  if (!lead.fieldData) {
    const ctx = await leadContext(workspaceId, lead.pageId ?? null);
    if (!ctx) return failLead(lead, 'Facebook is not connected, so the lead could not be read.');
    let meta: MetaLead;
    try {
      const fields = 'id,created_time,field_data,ad_id,ad_name,campaign_name,form_id,is_organic';
      const read = (f: string) => graph<MetaLead>(ctx, { method: 'GET', path: `/${lead.leadgenId}`, params: { fields: f } });
      // The lead matters more than where it came from: without the extra fields when Meta refuses them.
      meta = await read(`${fields},campaign_id,adset_id,platform`).catch((err) => {
        if (err instanceof FbError && err.kind === 'permanent') return read(fields);
        throw err;
      });
    } catch (err) {
      if (err instanceof FbError && (err.kind === 'transient' || err.kind === 'rate_limit') && lead.attempts < MAX_ATTEMPTS) {
        await FbLead.updateOne({ _id: lead._id, workspaceId }, { status: 'received', error: err.message });
        throw err; // retried with backoff
      }
      if (err instanceof FbError && err.kind === 'auth') await FbConnection.updateOne({ workspaceId }, { status: 'error', lastError: err.message });
      return failLead(lead, `Facebook did not return the lead: ${(err as Error).message}`);
    }
    lead.set({
      fieldData: meta.field_data ?? [],
      adId: meta.ad_id ?? lead.adId,
      adName: meta.ad_name ?? null,
      campaignName: meta.campaign_name ?? null,
      campaignId: meta.campaign_id ?? null,
      adsetId: meta.adset_id ?? null,
      platform: meta.platform ?? null,
      formId: meta.form_id ?? lead.formId,
      leadCreatedAt: meta.created_time ? new Date(meta.created_time) : lead.leadCreatedAt,
    });
    await lead.save();
  }
  const fields = (lead.fieldData ?? []) as LeadField[];
  const form = lead.formId ? await ensureForm(workspaceId, lead.formId, lead.pageId ?? null) : null;

  // 2. AI clean-up, spam check, score and reply draft.
  if (lead.aiStatus === 'pending') {
    const { analysis, status } = await analyse(workspace, fields, { form: form?.name ?? null, ad: lead.adName ?? null });
    lead.set({
      aiStatus: status,
      name: analysis.name,
      email: analysis.email,
      normalizedPhone: analysis.phone,
      ...(status === 'done'
        ? { language: analysis.language, languageName: analysis.languageName, spam: analysis.spam, spamReason: analysis.spamReason, qualityScore: analysis.qualityScore, qualityReason: analysis.qualityReason, aiDraft: analysis.reply }
        : {}),
    });
    await lead.save();
  }

  // 3. Contact with the fb-lead and form tags (tags can start a Sequence).
  let contact: ContactDoc | null = null;
  if (lead.normalizedPhone) {
    contact = await upsertLeadContact(workspace, lead, form);
    lead.contactId = contact._id;
  }

  // 4. WhatsApp follow-up.
  if (lead.waStatus === 'none') await followUp(workspace, lead, form, contact);

  lead.set({ status: 'done', error: null, processedAt: new Date() });
  await lead.save();
  if (contact) await recordNewLead(workspaceId, contact._id);
}

async function failLead(lead: FbLeadDoc, error: string) {
  await FbLead.updateOne({ _id: lead._id, workspaceId: lead.workspaceId }, { status: 'failed', error: error.slice(0, 500) });
  logger.warn({ leadId: String(lead._id), error }, 'Facebook lead failed');
}

/** The form row for a lead (created on first sight, in "Draft only"). */
async function ensureForm(workspaceId: Types.ObjectId, formId: string, pageId: string | null): Promise<FbLeadFormDoc> {
  const existing = await FbLeadForm.findOne({ workspaceId, formId });
  if (existing?.name) return existing;
  let name = '';
  const ctx = await leadContext(workspaceId, pageId);
  if (ctx) {
    try {
      name = (await graph<{ name?: string }>(ctx, { method: 'GET', path: `/${formId}`, params: { fields: 'name' } })).name ?? '';
    } catch {
      /* the lead is still processed without the form's name */
    }
  }
  return (await FbLeadForm.findOneAndUpdate({ workspaceId, formId }, { $set: { ...(name ? { name } : {}), ...(pageId ? { pageId } : {}) }, $setOnInsert: { mode: 'draft' } }, { upsert: true, new: true }))!;
}

async function analyse(workspace: WorkspaceDoc, fields: LeadField[], meta: { form: string | null; ad: string | null }): Promise<{ analysis: LeadAnalysis; status: 'done' | 'no_credits' | 'failed' }> {
  const country = workspace.country || 'IN';
  const rules = ruleBasedAnalysis(fields, { country, business: workspace.name });
  try {
    await consume(workspace._id, 'ai_replies');
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    // No credits (or no active plan): just the contact, no AI fields.
    return { analysis: rules, status: 'no_credits' };
  }
  const agent = await AiAgent.findOne({ workspaceId: workspace._id }).select('+apiKeyEncrypted');
  const model = agent?.model ?? 'claude-opus-5-5';
  const provider = aiProvider();
  const started = Date.now();
  const request = {
    apiKey: agent?.apiKeyEncrypted ? decryptSecret(agent.apiKeyEncrypted) : null,
    model,
    system: leadSystemPrompt(workspace.name, agent?.businessContext ?? '', country),
    user: leadUserTurn(fields, meta),
    schema: LEAD_JSON_SCHEMA as unknown as Record<string, unknown>,
    parse: (raw: unknown) => parseLeadOutput(raw, fields, country),
    sandbox: () => rules,
  };
  try {
    const res = provider.structured ? await provider.structured(request) : { data: rules, model: `sandbox:${model}`, inputTokens: 0, outputTokens: 0 };
    await AiUsage.create({ workspaceId: workspace._id, purpose: 'fb_lead', provider: provider.name, model: res.model, outcome: 'answered', inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - started }).catch(() => undefined);
    return { analysis: res.data, status: 'done' };
  } catch (err) {
    await refund(workspace._id, 'ai_replies');
    const message = err instanceof AiProviderError ? err.message : 'Unexpected AI error.';
    if (!(err instanceof AiProviderError)) logger.error({ err }, 'Lead AI step failed');
    await AiUsage.create({ workspaceId: workspace._id, purpose: 'fb_lead', provider: provider.name, model, outcome: 'error', error: message, latencyMs: Date.now() - started }).catch(() => undefined);
    return { analysis: rules, status: 'failed' };
  }
}

export async function tagId(workspaceId: Types.ObjectId, name: string): Promise<Types.ObjectId> {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 40) || LEAD_TAG;
  const found = await Tag.findOne({ workspaceId, name: clean }).collation({ locale: 'en', strength: 2 });
  if (found) return found._id;
  try {
    return (await Tag.create({ workspaceId, name: clean, color: 'blue' }))._id;
  } catch (err) {
    if ((err as { code?: number }).code !== 11000) throw err;
    return (await Tag.findOne({ workspaceId, name: clean }).collation({ locale: 'en', strength: 2 }))!._id;
  }
}

/** Creates or updates the lead's contact; saving through the document fires tag/created events. */
async function upsertLeadContact(workspace: WorkspaceDoc, lead: FbLeadDoc, form: FbLeadFormDoc | null): Promise<ContactDoc> {
  const workspaceId = workspace._id;
  const tags = [await tagId(workspaceId, LEAD_TAG), ...(form?.name ? [await tagId(workspaceId, form.name)] : [])];
  let contact = await Contact.findOne({ workspaceId, phoneE164: lead.normalizedPhone });
  if (!contact) {
    contact = new Contact({ workspaceId, phoneE164: lead.normalizedPhone, source: 'fb_lead' });
  }
  contact.callingOnly = false;
  if (!contact.name && lead.name) contact.name = lead.name;
  if (!contact.email && lead.email) contact.email = lead.email;
  const have = new Set(contact.tags.map(String));
  for (const t of tags) if (!have.has(String(t))) contact.tags.push(t);
  if (!contact.attribution?.source) contact.attribution = { source: 'ad', campaignId: null, campaignName: lead.campaignName ?? null, adTitle: lead.adName ?? form?.name ?? null, at: new Date() };
  try {
    await contact.save();
  } catch (err) {
    // Created at the same moment by another path: update that one.
    if ((err as { code?: number }).code !== 11000) throw err;
    contact = (await Contact.findOne({ workspaceId, phoneE164: lead.normalizedPhone }))!;
    const had = new Set(contact.tags.map(String));
    for (const t of tags) if (!had.has(String(t))) contact.tags.push(t);
    await contact.save();
  }
  return contact;
}

/** Template values for a lead: {first_name}, {name}, {form}, {business}. */
export function fillParams(params: string[], lead: { name?: string | null }, form: { name?: string | null } | null, business: string): string[] {
  const name = lead.name?.trim() || 'there';
  return params.map((p) =>
    (p || '{first_name}')
      .replace(/\{first_name\}/g, name.split(' ')[0]!)
      .replace(/\{name\}/g, name)
      .replace(/\{form\}/g, form?.name || 'our form')
      .replace(/\{business\}/g, business)
      .slice(0, 1000),
  );
}

/** Templates a lead follow-up can use: approved, with only text variables in the body. */
export function leadTemplateProblem(t: { status: string; components: unknown; savedMedia?: unknown }): string | null {
  if (t.status !== 'APPROVED') return 'This template is not approved yet.';
  const r = sendRequirements(t.components as TemplateComponent[]);
  if (r.header || (r.headerMedia && !publicSavedMedia(t).header) || r.headerLocation || r.buttons.length || r.offer || r.products || r.otp || r.cards.length) return 'Choose a template with only text variables in the body (no header file missing, buttons with values, or carousel).';
  return null;
}

async function setWa(lead: FbLeadDoc, waStatus: LeadWaStatus, extra: { waError?: string | null; messageId?: Types.ObjectId | null } = {}) {
  lead.set({ waStatus, waError: extra.waError ?? null, ...(extra.messageId !== undefined ? { messageId: extra.messageId } : {}) });
  await lead.save();
}

async function followUp(workspace: WorkspaceDoc, lead: FbLeadDoc, form: FbLeadFormDoc | null, contact: ContactDoc | null): Promise<void> {
  const mode = form?.mode ?? 'draft';
  if (!contact) return setWa(lead, 'no_phone');
  if (lead.spam) return setWa(lead, 'spam');
  if (contact.consent?.status === 'opted_out' || contact.blocked) return setWa(lead, 'opted_out');
  if (mode === 'off') {
    await leadNote(workspace, lead, form, contact, false);
    return setWa(lead, 'off');
  }
  if (mode === 'auto') {
    const template = form?.templateId ? await MessageTemplate.findOne({ _id: form.templateId, workspaceId: workspace._id }) : null;
    const problem = template ? leadTemplateProblem(template) : 'No template is chosen for this form.';
    if (!problem && template) {
      try {
        const { message } = await queueOutboundMessage(
          workspace,
          null,
          { type: 'template', to: contact.phoneE164, templateId: String(template._id), bodyParams: fillParams(form!.bodyParams ?? [], lead, form, workspace.name) },
          `fblead:${lead._id}`,
          { source: 'fb_lead' },
        );
        await leadNote(workspace, lead, form, contact, false);
        return setWa(lead, 'queued', { messageId: message._id });
      } catch (err) {
        await leadNote(workspace, lead, form, contact, true, (err as Error).message);
        return setWa(lead, 'failed', { waError: (err as Error).message.slice(0, 300) });
      }
    }
    // Auto-send without a usable template: a person picks it up from the inbox.
    await leadNote(workspace, lead, form, contact, true, problem ?? undefined);
    return setWa(lead, 'no_template', { waError: problem });
  }
  await leadNote(workspace, lead, form, contact, true);
  return setWa(lead, 'draft');
}

/**
 * Puts the lead in the Team Inbox: a note with the AI summary and draft, and
 * (for drafts) the chat marked "Waiting" for a person to approve the reply.
 */
async function leadNote(workspace: WorkspaceDoc, lead: FbLeadDoc, form: FbLeadFormDoc | null, contact: ContactDoc, needsPerson: boolean, problem?: string) {
  const conv = await Conversation.findOneAndUpdate(
    { workspaceId: workspace._id, contactId: contact._id },
    {
      ...(needsPerson ? { $set: { status: 'open', resolvedAt: null, snoozedUntil: null, handoffSource: 'fb_lead', handoffAt: new Date(), awaitingHuman: true } } : {}),
      $setOnInsert: { workspaceId: workspace._id, contactId: contact._id, openedAt: new Date(), lastMessageAt: new Date(), lastMessagePreview: 'Facebook lead' },
    },
    { upsert: true, new: true },
  );
  const lines = [
    `[Facebook lead] ${form?.name ? `Form “${form.name}”` : 'Instant Form'}${lead.adName ? ` · Ad “${lead.adName}”` : ''}${lead.isTest ? ' · test lead' : ''}`,
    lead.qualityScore !== null && lead.qualityScore !== undefined ? `Quality ${lead.qualityScore}/100${lead.qualityReason ? ` (${lead.qualityReason})` : ''}${lead.languageName ? ` · ${lead.languageName}` : ''}` : lead.aiStatus === 'no_credits' ? 'No AI credits left: contact created without AI.' : null,
    lead.aiDraft ? `AI draft${needsPerson ? ' (approve it on the lead to send)' : ''}: ${lead.aiDraft}` : null,
    problem ? `Not sent automatically: ${problem}` : null,
  ].filter(Boolean);
  await ConversationNote.create({ workspaceId: workspace._id, conversationId: conv!._id, contactId: contact._id, authorLabel: 'Facebook Lead Ads', body: lines.join('\n').slice(0, 4000) });
  notify(workspace._id, conv!._id, true);
}

// ---- send from the Leads page / inbox ----

/**
 * "Send WhatsApp": the AI draft (or edited text) when the 24-hour window is
 * open, otherwise an approved template (WhatsApp's rule for first contact).
 */
export async function sendLeadMessage(
  workspace: WorkspaceDoc,
  user: UserDoc,
  leadId: string,
  input: { text?: string | null; templateId?: string | null; bodyParams?: string[] },
): Promise<FbLeadDoc> {
  const lead = await FbLead.findOne({ _id: leadId, workspaceId: workspace._id });
  if (!lead) throw notFound('Lead not found.');
  if (!lead.contactId) throw conflict('LEAD_NO_PHONE', 'This lead has no valid phone number.');
  const contact = await Contact.findOne({ _id: lead.contactId, workspaceId: workspace._id });
  if (!contact) throw notFound('The lead’s contact was deleted.');
  const form = lead.formId ? await FbLeadForm.findOne({ workspaceId: workspace._id, formId: lead.formId }) : null;
  let sent;
  if (input.text?.trim()) {
    if (!isInServiceWindow(contact)) throw new AppError(422, 'OUTSIDE_SERVICE_WINDOW', 'This lead has not messaged you yet, so WhatsApp only allows an approved template. Choose one.');
    sent = await queueOutboundMessage(workspace, user, { type: 'text', to: contact.phoneE164, text: input.text.trim().slice(0, 4096) }, `fblead-manual:${lead._id}:${Date.now()}`, { source: 'fb_lead' });
  } else {
    const templateId = input.templateId ?? (form?.templateId ? String(form.templateId) : null);
    if (!templateId || !Types.ObjectId.isValid(templateId)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { templateId: ['Choose a template.'] });
    const template = await MessageTemplate.findOne({ _id: templateId, workspaceId: workspace._id });
    if (!template) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { templateId: ['Template not found.'] });
    const problem = leadTemplateProblem(template);
    if (problem) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { templateId: [problem] });
    const params = input.bodyParams ?? form?.bodyParams ?? [];
    sent = await queueOutboundMessage(workspace, user, { type: 'template', to: contact.phoneE164, templateId, bodyParams: fillParams(params, lead, form, workspace.name) }, `fblead-manual:${lead._id}:${Date.now()}`, { source: 'fb_lead' });
  }
  lead.set({ waStatus: 'queued', waError: null, messageId: sent.message._id });
  await lead.save();
  return lead;
}

/** WhatsApp status for the Leads table: the message's own status once one was sent. */
export async function waStatuses(leads: { messageId?: Types.ObjectId | null; waStatus: string }[], workspaceId: Types.ObjectId): Promise<Map<string, string>> {
  const ids = leads.map((l) => l.messageId).filter((v): v is Types.ObjectId => !!v);
  const msgs = ids.length ? await Message.find({ workspaceId, _id: { $in: ids } }).select('status').lean() : [];
  return new Map(msgs.map((m) => [String(m._id), m.status as string]));
}

export async function retryLead(workspaceId: Types.ObjectId, leadId: string): Promise<void> {
  const res = await FbLead.updateOne({ _id: leadId, workspaceId, status: 'failed' }, { status: 'received', error: null, attempts: 0 });
  if (!res.modifiedCount) throw conflict('LEAD_NOT_FAILED', 'Only leads that failed can be retried.');
  await enqueue('fbleads.process', { workspaceId: String(workspaceId), leadId }, { jobId: `fblead-${leadId}-${Date.now()}` });
}
