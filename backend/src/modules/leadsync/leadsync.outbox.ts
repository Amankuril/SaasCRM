import { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { onDomainEvents } from '../events/domainEvents.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { FbLead } from '../fbads/fbleads.model.js';
import { GoogleAdsConnection, GoogleAdsLead } from '../googleads/googleads.model.js';
import { Workspace, type Panel } from '../workspaces/workspace.model.js';
import { Message } from '../messages/message.model.js';
import { LeadEvent, LeadQuality, LeadSyncSettings, type LeadStep, type LeadSyncSettingsDoc, type SyncPlatform } from './leadsync.model.js';

/**
 * Writes down what the ad platforms should hear: one row per lead, step and platform.
 * Nothing is sent from here; leadsync.send.ts checks consent and age and delivers.
 */

export const DAY = 86_400_000;
/** The first payment is usually noted a few minutes after the admission: wait for its amount. */
export const VALUE_WAIT_MS = 15 * 60_000;
export const JUNK_SKIP = 'Marked as junk, so no positive step is sent.';

export const DEFAULT_MAPPING: Record<Panel, Record<string, LeadStep>> = {
  education: { counselling: 'qualified', demo: 'booked', negotiation: 'qualified', admitted: 'converted' },
  clinic: { booked: 'booked', visited: 'qualified', converted: 'converted' },
  general: { hot: 'qualified', qualified: 'qualified', payment_made: 'converted', converted: 'converted' },
};
export const mappingOf = (s: Pick<LeadSyncSettingsDoc, 'mapping'> | null, panel: Panel): Record<string, LeadStep> => (s?.mapping as Record<string, LeadStep> | null) ?? DEFAULT_MAPPING[panel];

export type Settings = Pick<LeadSyncSettingsDoc, 'meta' | 'google' | 'whatsapp' | 'formConsent' | 'mapping'>;

const duplicate = (err: unknown) => (err as { code?: number }).code === 11000;

async function put(workspaceId: Types.ObjectId, platform: SyncPlatform, step: LeadStep, contactId: Types.ObjectId, source: { id: Types.ObjectId; leadId: Types.ObjectId | null; at: Date }, at: Date) {
  try {
    await LeadEvent.create({
      workspaceId,
      platform,
      step,
      // The same lead and step always gets the same id, also across retries and restarts.
      eventId: `zc_${String(source.id)}_${step}`,
      contactId,
      leadId: source.leadId,
      leadAt: source.at,
      // Meta refuses a step that is not later than the lead itself.
      occurredAt: new Date(Math.max(at.getTime(), source.at.getTime() + 1000)),
      nextAt: new Date(Date.now() + (step === 'converted' ? VALUE_WAIT_MS : 0)),
    });
  } catch (err) {
    if (!duplicate(err)) throw err;
  }
}

/** The person's newest Google click: a lead form, or a website lead that kept its click id. */
export async function googleSource(workspaceId: Types.ObjectId, contactId: Types.ObjectId) {
  const [form, quality] = await Promise.all([GoogleAdsLead.findOne({ workspaceId, contactId }).sort({ submittedAt: -1 }).lean(), LeadQuality.findOne({ workspaceId, contactId }).lean()]);
  const click = quality?.click?.at && (quality.click.gclid || quality.click.gbraid || quality.click.wbraid) ? quality.click : null;
  if (click && (!form || click.at! > form.submittedAt)) return { id: quality!._id, leadId: null, at: click.at! };
  return form ? { id: form._id, leadId: form._id, at: form.submittedAt } : null;
}

/** The person's newest message that came from a Click-to-WhatsApp ad, with Meta's click id. */
const adMessage = (workspaceId: Types.ObjectId, contactId: Types.ObjectId) =>
  Message.findOne({ workspaceId, contactId, direction: 'inbound', 'content.referral.ctwa_clid': { $type: 'string' } }).sort({ createdAt: -1 }).select('createdAt').lean();

/**
 * Meta documents "lead" and "qualified" for chats, not a booking or an admission.
 * A clinic's "qualified" means the person came to the clinic, so only the chat itself is told.
 */
export const WHATSAPP_STEPS = (panel: Panel): LeadStep[] => (panel === 'clinic' ? ['lead'] : ['lead', 'qualified']);

async function queueWhatsApp(workspaceId: Types.ObjectId, panel: Panel, contactId: Types.ObjectId, step: LeadStep, at?: Date) {
  if (!WHATSAPP_STEPS(panel).includes(step)) return;
  const m = await adMessage(workspaceId, contactId);
  // Once per person and step, however often they press the ad.
  if (m && m.createdAt.getTime() > Date.now() - 7 * DAY) await put(workspaceId, 'whatsapp', step, contactId, { id: contactId, leadId: m._id, at: m.createdAt }, at ?? m.createdAt);
}

async function queueStep(workspaceId: Types.ObjectId, s: Settings, contactId: Types.ObjectId, step: LeadStep, at: Date) {
  if (s.meta?.enabled) {
    const lead = await FbLead.findOne({ workspaceId, contactId, isTest: false }).sort({ leadCreatedAt: -1 }).lean();
    if (lead) await put(workspaceId, 'meta', step, contactId, { id: lead._id, leadId: lead._id, at: lead.leadCreatedAt ?? lead.createdAt }, at);
  }
  // Google already counts the form itself; it only needs what came after.
  if (s.google?.enabled && step !== 'lead' && s.google.actions?.[step]) {
    const source = await googleSource(workspaceId, contactId);
    if (source) await put(workspaceId, 'google', step, contactId, source, at);
  }
}

/** A lead was read from an ad platform. Never throws: the lead itself is already safe. */
export async function recordNewLead(workspaceId: Types.ObjectId, contactId: Types.ObjectId): Promise<void> {
  try {
    const s = await LeadSyncSettings.findOne({ workspaceId }).lean();
    if (s?.meta?.enabled) await queueStep(workspaceId, s, contactId, 'lead', new Date());
  } catch (err) {
    logger.error({ err, workspaceId: String(workspaceId) }, 'Lead could not be noted for the ad platforms');
  }
}

export async function recordStage(workspaceId: Types.ObjectId, contactId: Types.ObjectId, stage: string, at = new Date()): Promise<void> {
  const [workspace, s] = await Promise.all([Workspace.findById(workspaceId).select('panel').lean(), LeadSyncSettings.findOne({ workspaceId }).lean()]);
  if (!workspace) return;
  const step = mappingOf(s, (workspace.panel ?? 'general') as Panel)[stage];
  if (!step || step === 'lead') return;
  // The first time counts, also when the lead is lost later.
  try {
    await LeadQuality.updateOne({ workspaceId, contactId, [`reached.${step}`]: null }, { $set: { [`reached.${step}`]: at } }, { upsert: true });
  } catch (err) {
    if (!duplicate(err)) throw err;
  }
  if (s && (s.meta?.enabled || s.google?.enabled)) await queueStep(workspaceId, s, contactId, step, at);
  if (s?.whatsapp?.enabled) await queueWhatsApp(workspaceId, (workspace.panel ?? 'general') as Panel, contactId, step, at);
}

/** Junk: the reason stays in the CRM, and steps not sent yet are held back. */
export async function setJunk(workspaceId: Types.ObjectId, contactId: Types.ObjectId, userId: Types.ObjectId, v: { junk: boolean; reason: string | null; note: string }): Promise<void> {
  await LeadQuality.updateOne(
    { workspaceId, contactId },
    { $set: v.junk ? { junk: true, junkReason: v.reason, junkNote: v.note, junkAt: new Date(), junkBy: userId } : { junk: false, junkReason: null, junkNote: '', junkAt: new Date(), junkBy: userId } },
    { upsert: true },
  );
  if (v.junk) await LeadEvent.updateMany({ workspaceId, contactId, step: { $ne: 'lead' }, status: 'waiting' }, { status: 'skipped', reason: JUNK_SKIP });
  // Marked by mistake: the age limits are checked again before sending.
  else await LeadEvent.updateMany({ workspaceId, contactId, status: 'skipped', reason: JUNK_SKIP }, { status: 'waiting', reason: null, nextAt: new Date() });
}

export interface AdClick {
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
}
/** The ad click behind a website lead, sent along by the website. */
export async function saveClick(workspaceId: Types.ObjectId, contactId: Types.ObjectId, click: AdClick): Promise<void> {
  if (!Object.values(click).some(Boolean)) return;
  await LeadQuality.updateOne({ workspaceId, contactId }, { $set: { click: { ...click, at: new Date() } } }, { upsert: true });
}

onDomainEvents(
  async (workspaceId, events) => {
    for (const e of events) if (e.type === 'lifecycle.changed') await recordStage(workspaceId, new Types.ObjectId(e.contactId), e.to);
    const wrote = new Set(events.filter((e) => e.type === 'message.inbound').map((e) => e.contactId));
    if (!wrote.size || !(await LeadSyncSettings.exists({ workspaceId, 'whatsapp.enabled': true }))) return;
    const panel = ((await Workspace.findById(workspaceId).select('panel').lean())?.panel ?? 'general') as Panel;
    for (const id of wrote) await queueWhatsApp(workspaceId, panel, new Types.ObjectId(id), 'lead');
  },
  // Workspaces without ads have nothing to record.
  async (workspaceId) => !!(await FbConnection.exists({ workspaceId })) || !!(await GoogleAdsConnection.exists({ workspaceId })) || !!(await LeadSyncSettings.exists({ workspaceId, 'whatsapp.enabled': true })) || !!(await LeadQuality.exists({ workspaceId, 'click.at': { $ne: null } })),
);
