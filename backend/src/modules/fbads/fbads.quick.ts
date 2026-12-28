import type { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { graph } from './fbads.graph.js';
import { FbConnection, FbEntity } from './fbads.model.js';
import { asAppError, createAndStore, deleteEntity, requireConnection, updateEntity } from './fbads.service.js';
import { FbLeadForm, FbPage } from './fbleads.model.js';
import { pageContext, refreshPages, setPageSubscription, syncForms } from './fbleads.service.js';

/**
 * The guided way: setup steps, an Instant Form, and one form that makes the campaign, ad set,
 * creative and ad together. The separate pages stay for people who want every option.
 */

const minor = (major: number) => String(Math.round(major * 100));

export interface AdsSetup {
  login: boolean;
  adAccount: string | null;
  page: { id: string; name: string } | null;
  /** Null: Facebook did not say. */
  leadTerms: boolean | null;
  whatsapp: boolean | null;
  leads: boolean;
  ads: number;
}

export async function adsSetup(workspaceId: Types.ObjectId): Promise<AdsSetup> {
  const conn = await FbConnection.findOne({ workspaceId }).lean();
  const live = !!conn && conn.status !== 'disconnected' && conn.status !== 'error';
  const page = live && conn.pageId ? await FbPage.findOne({ workspaceId, pageId: conn.pageId, missing: false }).lean() : null;
  let leadTerms: boolean | null = null;
  let whatsapp: boolean | null = null;
  if (page) {
    const ctx = await pageContext(workspaceId, page.pageId).catch(() => null);
    // Asked one by one: a field this login may not read must not hide the other.
    const read = async (field: string) => (ctx ? await graph<Record<string, unknown>>(ctx, { method: 'GET', path: `/${page.pageId}`, params: { fields: field } }).then((r) => (typeof r[field] === 'boolean' ? (r[field] as boolean) : null)).catch(() => null) : null);
    const [terms, business, any] = await Promise.all([read('leadgen_tos_accepted'), read('has_whatsapp_business_number'), read('has_whatsapp_number')]);
    leadTerms = terms;
    whatsapp = business || any || (business === null && any === null ? null : false);
  }
  return {
    login: live,
    adAccount: live ? (conn.adAccountName ?? conn.adAccountId ?? null) : null,
    page: page ? { id: page.pageId, name: page.name ?? page.pageId } : null,
    leadTerms,
    whatsapp,
    leads: !!page?.leadgenSubscribed,
    ads: live && conn.adAccountId ? await FbEntity.countDocuments({ workspaceId, adAccountId: conn.adAccountId, kind: 'ad', deletedAt: null }) : 0,
  };
}

/** The Page ads run for. Its new leads are switched on at the same time. */
export async function choosePage(workspaceId: Types.ObjectId, pageId: string): Promise<{ warning: string | null }> {
  const pages = await refreshPages(workspaceId);
  if (!pages.some((p) => p.pageId === pageId)) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { pageId: ['This Page is not available to your Facebook login.'] });
  await FbConnection.updateOne({ workspaceId }, { pageId });
  try {
    await setPageSubscription(workspaceId, pageId, true);
    return { warning: null };
  } catch (err) {
    return { warning: `The Page is saved, but its leads will not arrive yet: ${(err as Error).message}` };
  }
}

export const leadFormSchema = z.object({
  pageId: z.string().regex(/^\d+$/, 'Choose a Page.'),
  name: z.string().trim().min(1, 'Name the form.').max(100),
  headline: z.string().trim().max(60).default(''),
  text: z.string().trim().max(500).default(''),
  email: z.boolean().default(false),
  questions: z.array(z.string().trim().min(1, 'Write the question.').max(80)).max(5).default([]),
  privacyUrl: z.string().trim().url('Paste the full link of your privacy policy.').max(1000).startsWith('https://', 'Use an https:// link.'),
  thanks: z.string().trim().min(1, 'Write the thank-you text.').max(150),
  website: z.string().trim().url('Paste the full link.').max(1000),
});

export async function createLeadForm(workspaceId: Types.ObjectId, v: z.infer<typeof leadFormSchema>): Promise<string> {
  await requireConnection(workspaceId);
  const ctx = await pageContext(workspaceId, v.pageId);
  try {
    const res = await graph<{ id: string }>(ctx, {
      method: 'POST',
      path: `/${v.pageId}/leadgen_forms`,
      params: {
        name: v.name,
        // A name and a phone number are always asked: without a phone there is nobody to message.
        questions: [{ type: 'FULL_NAME' }, { type: 'PHONE' }, ...(v.email ? [{ type: 'EMAIL' }] : []), ...v.questions.map((label, i) => ({ type: 'CUSTOM', key: `question_${i + 1}`, label }))],
        privacy_policy: { url: v.privacyUrl, link_text: 'Privacy policy' },
        ...(v.headline || v.text ? { context_card: { title: v.headline || v.name, style: 'PARAGRAPH_STYLE', content: [v.text || v.headline], button_text: 'Continue' } } : {}),
        thank_you_page: { title: 'Thank you', body: v.thanks, button_type: 'VIEW_WEBSITE', button_text: 'Visit website', website_url: v.website },
        follow_up_action_url: v.website,
        locale: 'en_US',
      },
    });
    await syncForms(workspaceId, v.pageId);
    return res.id;
  } catch (err) {
    return asAppError(workspaceId, err, 'Facebook did not create the form');
  }
}

const location = z.object({ type: z.enum(['country', 'region', 'city']), key: z.string().min(1).max(40), name: z.string().max(200) });
export const quickAdSchema = z
  .object({
    goal: z.enum(['whatsapp', 'lead_form', 'website']),
    name: z.string().trim().min(1, 'Name the ad.').max(150),
    pageId: z.string().regex(/^\d+$/, 'Choose a Page.'),
    leadFormId: z.string().regex(/^\d+$/).nullable().default(null),
    link: z.string().trim().url('Paste the full link.').max(1000).nullable().default(null),
    dailyBudget: z.number({ invalid_type_error: 'Enter the daily budget.' }).positive('Enter the daily budget.').max(10_000_000),
    endTime: z.string().datetime({ offset: true }).nullable().default(null),
    locations: z.array(location).min(1, 'Choose at least one location.').max(50),
    ageMin: z.number().int().min(18).max(65).default(18),
    ageMax: z.number().int().min(18).max(65).default(65),
    gender: z.enum(['all', 'male', 'female']).default('all'),
    audienceId: z.string().regex(/^\d+$/).nullable().default(null),
    platforms: z.enum(['both', 'facebook', 'instagram']).default('both'),
    imageHash: z.string().min(1, 'Add a picture.').max(200),
    text: z.string().trim().min(1, 'Write the text.').max(2000),
    headline: z.string().trim().max(255).default(''),
    specialAdCategory: z.enum(['NONE', 'HOUSING', 'EMPLOYMENT', 'CREDIT', 'ISSUES_ELECTIONS_POLITICS']).default('NONE'),
    launch: z.boolean().default(false),
  })
  .refine((v) => v.goal !== 'lead_form' || !!v.leadFormId, { message: 'Choose a lead form.', path: ['leadFormId'] })
  .refine((v) => v.goal !== 'website' || !!v.link, { message: 'Enter the website link.', path: ['link'] })
  .refine((v) => v.ageMin <= v.ageMax, { message: 'The minimum age must be below the maximum.', path: ['ageMin'] })
  .refine((v) => !v.endTime || new Date(v.endTime).getTime() > Date.now(), { message: 'The end must be in the future.', path: ['endTime'] });

const GOALS = {
  whatsapp: { objective: 'OUTCOME_ENGAGEMENT', adset: { destination_type: 'WHATSAPP', optimization_goal: 'CONVERSATIONS' } },
  lead_form: { objective: 'OUTCOME_LEADS', adset: { destination_type: 'ON_AD', optimization_goal: 'LEAD_GENERATION' } },
  website: { objective: 'OUTCOME_TRAFFIC', adset: { destination_type: 'WEBSITE', optimization_goal: 'LINK_CLICKS' } },
} as const;

/** Campaign, ad set, creative and ad in one go. The campaign stays paused until everything worked. */
export async function createQuickAd(workspaceId: Types.ObjectId, v: z.infer<typeof quickAdSchema>): Promise<{ campaignId: string; adId: string; launched: boolean; warning: string | null }> {
  await requireConnection(workspaceId);
  if (v.goal === 'lead_form') {
    if (!(await FbLeadForm.exists({ workspaceId, formId: v.leadFormId, pageId: v.pageId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { leadFormId: ['Choose a form of this Page.'] });
    const page = await FbPage.findOne({ workspaceId, pageId: v.pageId }).lean();
    if (!page?.leadgenSubscribed) throw conflict('FB_PAGE_NOT_SUBSCRIBED', 'Finish the setup first: choose this Page, so its leads reach your contacts.');
  }
  const goal = GOALS[v.goal];
  const campaignId = await createAndStore(
    workspaceId,
    'campaign',
    { name: v.name, objective: goal.objective, buying_type: 'AUCTION', status: 'PAUSED', special_ad_categories: v.specialAdCategory === 'NONE' ? [] : [v.specialAdCategory], is_adset_budget_sharing_enabled: false },
    'Facebook did not create the campaign',
  );
  try {
    const of = (t: string) => v.locations.filter((l) => l.type === t);
    const adsetId = await createAndStore(
      workspaceId,
      'adset',
      {
        name: v.name,
        campaign_id: campaignId,
        status: 'ACTIVE',
        ...goal.adset,
        ...(v.goal === 'website' ? {} : { promoted_object: { page_id: v.pageId } }),
        billing_event: 'IMPRESSIONS',
        bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        daily_budget: minor(v.dailyBudget),
        ...(v.endTime ? { end_time: v.endTime } : {}),
        targeting: {
          geo_locations: {
            ...(of('country').length ? { countries: of('country').map((l) => l.key) } : {}),
            ...(of('region').length ? { regions: of('region').map((l) => ({ key: l.key })) } : {}),
            ...(of('city').length ? { cities: of('city').map((l) => ({ key: l.key })) } : {}),
          },
          age_min: v.ageMin,
          age_max: v.ageMax,
          ...(v.gender === 'all' ? {} : { genders: [v.gender === 'male' ? 1 : 2] }),
          ...(v.audienceId ? { custom_audiences: [{ id: v.audienceId }] } : {}),
          ...(v.platforms === 'both' ? { publisher_platforms: ['facebook', 'instagram'] } : { publisher_platforms: [v.platforms] }),
          targeting_automation: { advantage_audience: 0 },
        },
      },
      'Facebook did not create the ad set',
    );
    const cta =
      v.goal === 'whatsapp'
        ? { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } }
        : v.goal === 'lead_form'
          ? { type: 'SIGN_UP', value: { lead_gen_form_id: v.leadFormId } }
          : { type: 'LEARN_MORE', value: { link: v.link } };
    const link = v.goal === 'whatsapp' ? 'https://api.whatsapp.com/send' : v.goal === 'lead_form' ? 'https://fb.me/' : v.link;
    const creativeId = await createAndStore(
      workspaceId,
      'creative',
      { name: v.name, object_story_spec: { page_id: v.pageId, link_data: { image_hash: v.imageHash, link, message: v.text, ...(v.headline ? { name: v.headline } : {}), call_to_action: cta } } },
      'Facebook did not create the creative',
    );
    const adId = await createAndStore(workspaceId, 'ad', { name: v.name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'ACTIVE' }, 'Facebook did not create the ad');
    if (!v.launch) return { campaignId, adId, launched: false, warning: null };
    try {
      await updateEntity(workspaceId, 'campaign', campaignId, { status: 'ACTIVE' }, 'Facebook did not start the campaign');
      return { campaignId, adId, launched: true, warning: null };
    } catch (err) {
      return { campaignId, adId, launched: false, warning: `The ad is made but paused: ${(err as Error).message}` };
    }
  } catch (err) {
    // Half an ad helps nobody: take the campaign (and what is in it) away again.
    await deleteEntity(workspaceId, 'campaign', campaignId).catch((e) => logger.warn({ err: e, campaignId }, 'Could not remove an unfinished campaign'));
    throw err;
  }
}
