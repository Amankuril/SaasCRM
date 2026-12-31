import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { Appointment } from '../appointments/appointment.model.js';
import { toMinor } from '../commerce/money.js';
import { ContactEvent } from '../contacts/contactEvent.model.js';
import { Contact } from '../contacts/contact.model.js';
import { Course, Enquiry } from '../education/education.model.js';
import { fetchInsights } from '../fbads/fbads.insights.js';
import { FbConnection, FbEntity } from '../fbads/fbads.model.js';
import { FbLead } from '../fbads/fbleads.model.js';
import { googleAdsClient } from '../googleads/googleads.client.js';
import { GoogleAdsConnection, GoogleAdsLead } from '../googleads/googleads.model.js';
import { withAds } from '../googleads/googleads.service.js';
import { Message } from '../messages/message.model.js';
import { ClinicLead, Visit } from '../practice/practice.model.js';
import { RmCall } from '../rmdialer/rm.model.js';
import { User } from '../auth/user.model.js';
import type { Panel, WorkspaceDoc } from '../workspaces/workspace.model.js';
import { LeadQuality, LeadSyncSettings } from './leadsync.model.js';
import { DAY, mappingOf } from './leadsync.outbox.js';
import { moneyFrom } from './leadsync.send.js';

export const LEAD_SOURCES = ['facebook', 'instagram', 'whatsapp_ad', 'google_search', 'google_youtube', 'google_form', 'website'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const FUNNEL = ['lead', 'connected', 'qualified', 'booked', 'won', 'paid'] as const;
export type FunnelStep = (typeof FUNNEL)[number];

export interface OnlineLead {
  id: string;
  contactId: string | null;
  name: string | null;
  phone: string | null;
  source: LeadSource;
  /** "meta:<id>" or "google:<id>" when the campaign is known. */
  campaignKey: string | null;
  campaign: string | null;
  ad: string | null;
  /** Meta's id of the ad, when it is known. */
  adId: string | null;
  at: Date;
  duplicate: boolean;
  junk: boolean;
  junkReason: string | null;
  /** Spam check of the AI, not confirmed by a person. */
  suspected: boolean;
  /** Furthest step reached; a later step includes the earlier ones. */
  step: number;
  stage: string | null;
  /** Smallest unit of the workspace's currency. Only on a person's first lead. */
  revenue: number;
  lostReason: string | null;
  ownerId: string | null;
  responseMinutes: number | null;
  area: string | null;
  topic: string | null;
}

const MAX = 20_000;
const channel = (type: string | null | undefined): LeadSource => (type === 'VIDEO' || type === 'DEMAND_GEN' ? 'google_youtube' : type === 'SEARCH' ? 'google_search' : 'google_form');
const group = <T>(rows: T[], key: (r: T) => unknown) => {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = String(key(r));
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return m;
};

type Raw = Pick<OnlineLead, 'id' | 'contactId' | 'name' | 'phone' | 'source' | 'campaignKey' | 'campaign' | 'ad' | 'adId' | 'at' | 'suspected' | 'area'>;

/** Every lead that came from the internet in this period, whatever it came through. */
async function collect(workspaceId: Types.ObjectId, from: Date, to: Date): Promise<Raw[]> {
  const between = { $gte: from, $lt: to };
  const [fb, google, clicks, ctwa, booked, enquiries] = await Promise.all([
    FbLead.find({ workspaceId, isTest: false, leadCreatedAt: between }).limit(MAX).lean(),
    GoogleAdsLead.find({ workspaceId, submittedAt: between }).limit(MAX).lean(),
    LeadQuality.find({ workspaceId, 'click.at': between }).limit(MAX).lean(),
    Contact.find({ workspaceId, 'attribution.source': 'ad', source: { $nin: ['fb_lead', 'google_lead'] }, 'attribution.at': between }).select('attribution').limit(MAX).lean(),
    Contact.find({ workspaceId, source: 'booking_page', createdAt: between }).select('createdAt').limit(MAX).lean(),
    Enquiry.find({ workspaceId, source: 'website', createdAt: between }).select('contactId createdAt').limit(MAX).lean(),
  ]);

  const [ads, referrals] = await Promise.all([
    FbEntity.find({ workspaceId, kind: { $in: ['ad', 'campaign'] } }).select('kind metaId name campaignMetaId').lean(),
    ctwa.length ? Message.find({ workspaceId, contactId: { $in: ctwa.map((c) => c._id) }, direction: 'inbound', 'content.referral': { $exists: true } }).sort({ createdAt: 1 }).select('contactId content.referral').lean() : [],
  ]);
  const ad = new Map(ads.filter((a) => a.kind === 'ad').map((a) => [a.metaId, a]));
  const campaign = new Map(ads.filter((a) => a.kind === 'campaign').map((a) => [a.metaId, a.name]));
  const byName = new Map(ads.filter((a) => a.kind === 'campaign').map((a) => [a.name, a.metaId]));
  const referral = new Map(referrals.map((m) => [String(m.contactId), (m.content as { referral?: { source_id?: string } }).referral]));

  const out: Raw[] = [];
  for (const l of fb) {
    const id = l.campaignId ?? (l.adId ? ad.get(l.adId)?.campaignMetaId : null) ?? (l.campaignName ? byName.get(l.campaignName) : null) ?? null;
    const answers = (l.fieldData ?? []) as { name: string; values?: string[] }[];
    out.push({ id: `fb:${String(l._id)}`, contactId: l.contactId ? String(l.contactId) : null, name: l.name ?? null, phone: l.normalizedPhone ?? null, source: l.platform === 'ig' ? 'instagram' : 'facebook', campaignKey: id ? `meta:${id}` : null, campaign: l.campaignName ?? (id ? campaign.get(id) : null) ?? null, ad: l.adName ?? null, adId: l.adId ?? null, at: l.leadCreatedAt!, suspected: !!l.spam, area: answers.find((a) => /^(city|area|location)$/i.test(a.name))?.values?.[0] ?? null });
  }
  for (const l of google) {
    const city = l.fields.find((f) => /^(CITY|POSTAL_CODE)$/.test(f.name ?? ''))?.value ?? null;
    out.push({ id: `google:${String(l._id)}`, contactId: l.contactId ? String(l.contactId) : null, name: l.name ?? null, phone: l.phoneE164 ?? null, source: channel(l.campaignType), campaignKey: l.campaignId ? `google:${l.campaignId}` : null, campaign: l.campaignName ?? null, ad: null, adId: null, at: l.submittedAt, suspected: false, area: city });
  }
  for (const c of ctwa) {
    const a = ad.get(String(referral.get(String(c._id))?.source_id ?? ''));
    out.push({ id: `wa:${String(c._id)}`, contactId: String(c._id), name: null, phone: null, source: 'whatsapp_ad', campaignKey: a?.campaignMetaId ? `meta:${a.campaignMetaId}` : null, campaign: (a?.campaignMetaId && campaign.get(a.campaignMetaId)) || null, ad: a?.name ?? c.attribution?.adTitle ?? null, adId: a?.metaId ?? null, at: c.attribution!.at!, suspected: false, area: null });
  }
  const web = new Map<string, Raw>();
  const site = (contactId: string, at: Date, more: Partial<Raw> = {}) => web.set(contactId, { id: `web:${contactId}`, contactId, name: null, phone: null, source: 'website', campaignKey: null, campaign: null, ad: null, adId: null, at, suspected: false, area: null, ...more });
  for (const e of enquiries) site(String(e.contactId), e.createdAt);
  for (const c of booked) site(String(c._id), c.createdAt);
  for (const c of clicks) site(String(c.contactId), c.click!.at!, { campaign: c.click!.utmCampaign ?? null });
  // A person who also filled in an ad form in the same hour is that lead, not a second one.
  const formAt = group(out.filter((l) => l.contactId), (l) => l.contactId);
  for (const [id, l] of web) if (!formAt.get(id)?.some((f) => Math.abs(f.at.getTime() - l.at.getTime()) < 3_600_000)) out.push(l);
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Contacts that already were an online lead before this day. */
async function earlier(workspaceId: Types.ObjectId, ids: Types.ObjectId[], before: Date): Promise<Set<string>> {
  const [a, b, c, d] = await Promise.all([
    FbLead.distinct('contactId', { workspaceId, contactId: { $in: ids }, isTest: false, leadCreatedAt: { $lt: before } }),
    GoogleAdsLead.distinct('contactId', { workspaceId, contactId: { $in: ids }, submittedAt: { $lt: before } }),
    Contact.distinct('_id', { workspaceId, _id: { $in: ids }, $or: [{ 'attribution.source': 'ad', 'attribution.at': { $lt: before } }, { source: 'booking_page', createdAt: { $lt: before } }] }),
    Enquiry.distinct('contactId', { workspaceId, contactId: { $in: ids }, source: 'website', createdAt: { $lt: before } }),
  ]);
  return new Set([...a, ...b, ...c, ...d].map(String));
}

/** The leads of a period with everything that happened to them since. */
export async function onlineLeads(workspace: WorkspaceDoc, from: Date, to: Date): Promise<OnlineLead[]> {
  const workspaceId = workspace._id;
  const panel = (workspace.panel ?? 'general') as Panel;
  const raw = await collect(workspaceId, from, to);
  const contacts = await Contact.find({ workspaceId, _id: { $in: [...new Set(raw.map((l) => l.contactId).filter(Boolean))] } })
    .select('name profileName phoneE164 lifecycleStage ownerId lastInboundAt createdAt customFields rm.city rm.talkSeconds')
    .lean();
  const ids = contacts.map((c) => c._id);
  const has = { workspaceId, contactId: { $in: ids } };
  const [settings, known, quality, moves, bookings, visits, enquiries, clinicLeads, money, calls, replies, courses] = await Promise.all([
    LeadSyncSettings.findOne({ workspaceId }).lean(),
    earlier(workspaceId, ids, from),
    LeadQuality.find(has).lean(),
    ContactEvent.find({ ...has, type: 'stage_changed', createdAt: { $gte: from } }).select('contactId to createdAt').lean(),
    Appointment.find({ ...has, createdAt: { $gte: from } }).select('contactId createdAt service').lean(),
    panel === 'clinic' ? Visit.find({ ...has, arrivedAt: { $gte: from } }).select('contactId arrivedAt').lean() : [],
    panel === 'education' ? Enquiry.find(has).select('contactId status courseId lostReason closedAt createdAt').sort({ createdAt: 1 }).lean() : [],
    panel === 'clinic' ? ClinicLead.find(has).lean() : [],
    moneyFrom(workspaceId, ids, workspace.currency),
    RmCall.find({ ...has, callAt: { $gte: from } }).select('contactId callAt connected').lean(),
    Message.aggregate<{ _id: Types.ObjectId; at: Date[] }>([{ $match: { workspaceId, contactId: { $in: ids }, direction: 'outbound', sentBy: { $ne: null }, createdAt: { $gte: from } } }, { $sort: { createdAt: 1 } }, { $group: { _id: '$contactId', at: { $push: '$createdAt' } } }, { $project: { at: { $slice: ['$at', 200] } } }]),
    panel === 'education' ? Course.find({ workspaceId }).select('name').lean() : [],
  ]);
  const mapping = mappingOf(settings, panel);
  const contactOf = new Map(contacts.map((c) => [String(c._id), c]));
  const qualityOf = new Map(quality.map((q) => [String(q.contactId), q]));
  const lostOf = new Map(clinicLeads.map((l) => [String(l.contactId), l.lostReason]));
  const replyOf = new Map(replies.map((r) => [String(r._id), r.at]));
  const courseOf = new Map(courses.map((c) => [String(c._id), c.name]));
  const [moveOf, bookingOf, visitOf, enquiryOf, moneyOf, callOf] = [group(moves, (m) => m.contactId), group(bookings, (b) => b.contactId), group(visits, (v) => v.contactId), group(enquiries, (e) => e.contactId), group(money, (m) => m.contactId), group(calls, (c) => c.contactId)];

  const seen = new Set<string>();
  return raw.map((l): OnlineLead => {
    const c = l.contactId ? contactOf.get(l.contactId) : undefined;
    const base = { ...l, name: l.name ?? c?.name ?? c?.profileName ?? null, phone: l.phone ?? c?.phoneE164 ?? null };
    if (!c || !l.contactId) return { ...base, duplicate: false, junk: l.suspected, junkReason: null, step: 0, stage: null, revenue: 0, lostReason: null, ownerId: null, responseMinutes: null, topic: null };
    const key = l.contactId;
    const duplicate = known.has(key) || seen.has(key);
    seen.add(key);
    const q = qualityOf.get(key);
    const after = (at: Date | null | undefined) => !!at && at >= l.at;
    // Where they are now says something about this lead only if they were not here long before it.
    const now = after(new Date(c.createdAt.getTime() + DAY)) ? c.lifecycleStage : null;
    const stages = [...(moveOf.get(key) ?? []).filter((m) => after(m.createdAt)).map((m) => m.to), now].filter((s): s is string => !!s);
    const steps = new Set(stages.map((s) => mapping[s]));
    const mine = enquiryOf.get(key) ?? [];
    const calls = callOf.get(key) ?? [];
    const paid = (moneyOf.get(key) ?? []).filter((m) => after(m.at)).reduce((n, m) => n + m.amount, 0);
    const reached: Record<FunnelStep, boolean> = {
      lead: true,
      connected: after(c.lastInboundAt) || calls.some((x) => x.connected && after(x.callAt)) || stages.some((s) => s !== 'new' && s !== 'lost'),
      qualified: steps.has('qualified') || after(q?.reached?.qualified),
      booked: steps.has('booked') || after(q?.reached?.booked) || (bookingOf.get(key) ?? []).some((b) => after(b.createdAt)),
      won: steps.has('converted') || after(q?.reached?.converted) || mine.some((e) => e.status === 'admitted' && after(e.closedAt)) || (visitOf.get(key) ?? []).some((v) => after(v.arrivedAt)) || stages.includes('visited'),
      paid: paid > 0,
    };
    const first = [replyOf.get(key)?.find((d) => after(d)), calls.map((x) => x.callAt).filter((d) => after(d)).sort((a, b) => a.getTime() - b.getTime())[0]].filter((d): d is Date => !!d).map((d) => d.getTime());
    const lost = [...mine].reverse().find((e) => e.status === 'lost');
    const course = [...mine].reverse().find((e) => e.courseId)?.courseId;
    const fields = (c.customFields ?? {}) as Record<string, unknown>;
    const junk = q?.junk || (l.suspected && !q?.junkAt);
    return {
      ...base,
      duplicate,
      junk: !!junk,
      junkReason: q?.junk ? (q.junkReason ?? null) : null,
      // A repeat lead must not count the same admission twice.
      step: duplicate ? 0 : FUNNEL.reduce((n, s, i) => (reached[s] ? i : n), 0),
      stage: c.lifecycleStage,
      revenue: duplicate ? 0 : Math.max(0, paid),
      lostReason: c.lifecycleStage === 'lost' ? lost?.lostReason || lostOf.get(key) || 'No reason given' : null,
      ownerId: c.ownerId ? String(c.ownerId) : null,
      responseMinutes: first.length ? Math.round((Math.min(...first) - l.at.getTime()) / 60_000) : null,
      area: l.area ?? c.rm?.city ?? (typeof fields.city === 'string' ? fields.city : null),
      topic: panel === 'education' ? (course ? (courseOf.get(String(course)) ?? null) : null) : panel === 'clinic' ? ((bookingOf.get(key) ?? []).find((b) => after(b.createdAt))?.service ?? null) : null,
    };
  });
}

// ---- spend ----

export interface CampaignSpend {
  key: string;
  platform: 'meta' | 'google';
  name: string;
  status: string | null;
  objective: string | null;
  /** Smallest unit of `currency`. */
  spend: number;
  /** As the ad platform counts them. */
  platformLeads: number;
  currency: string;
}

/** Live from Meta and Google. A platform that does not answer is a warning, never a zero. */
export async function campaignSpend(workspaceId: Types.ObjectId, from: string, to: string): Promise<{ rows: CampaignSpend[]; warnings: string[] }> {
  const [fb, google] = await Promise.all([FbConnection.findOne({ workspaceId, adAccountId: { $ne: null }, status: { $ne: 'disconnected' } }).lean(), GoogleAdsConnection.findOne({ workspaceId, customerId: { $ne: null } }).lean()]);
  const rows: CampaignSpend[] = [];
  const warnings: string[] = [];
  const attempt = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      warnings.push(`${name} spend is missing: ${err.message}`);
    }
  };
  await Promise.all([
    fb &&
      attempt('Meta', async () => {
        const [r, entities] = await Promise.all([fetchInsights(workspaceId, from, to, 'campaign'), FbEntity.find({ workspaceId, adAccountId: fb.adAccountId!, kind: 'campaign' }).select('metaId objective effectiveStatus').lean()]);
        const known = new Map(entities.map((e) => [e.metaId, e]));
        for (const c of r.rows) rows.push({ key: `meta:${c.id}`, platform: 'meta', name: c.name, status: known.get(c.id)?.effectiveStatus ?? null, objective: known.get(c.id)?.objective ?? null, spend: toMinor(c.spend, r.currency), platformLeads: c.leads, currency: r.currency });
      }),
    google &&
      attempt('Google', () =>
        withAds(workspaceId, async (login, conn) => {
          for (const c of await googleAdsClient().campaigns(login, from, to)) rows.push({ key: `google:${c.id}`, platform: 'google', name: c.name, status: c.status === 'ENABLED' ? 'ACTIVE' : c.status, objective: c.type, spend: toMinor(c.spend, conn.currency), platformLeads: 0, currency: conn.currency });
        }),
      ),
  ]);
  return { rows, warnings };
}

export async function ownerNames(leads: OnlineLead[]): Promise<Map<string, string>> {
  const users = await User.find({ _id: { $in: [...new Set(leads.map((l) => l.ownerId).filter(Boolean))] } }).select('name').lean();
  return new Map(users.map((u) => [String(u._id), u.name]));
}
