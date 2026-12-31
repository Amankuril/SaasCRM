import { logger } from '../../lib/logger.js';
import type { Panel } from '../workspaces/workspace.model.js';
import { Plan, type FeatureKey, type LimitKey } from './billing.model.js';

interface PlanSeed {
  code: string;
  panel?: Panel;
  name: string;
  description: string;
  priceMonthly: number;
  priceYearly: number;
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
  trialDays: number;
  graceDays: number;
  isPublic: boolean;
  sortOrder: number;
}

export const TRIAL_PLAN = 'trial';

/** Starter, Growth and Pro of an industry panel. Prices are in rupees; a year costs ten months. */
function panelPlans(panel: Panel, prefix: string, [starter, growth, pro]: [number, number, number], records: string): PlanSeed[] {
  const plan = (tier: string, name: string, description: string, rupees: number, sortOrder: number, limits: PlanSeed['limits'], features: PlanSeed['features']): PlanSeed => ({
    code: `${prefix}_${tier}`, panel, name, description, priceMonthly: rupees * 100, priceYearly: rupees * 1000, limits, features, trialDays: 0, graceDays: 7, isPublic: true, sortOrder,
  });
  const at = panel === 'education' ? 10 : 20;
  return [
    plan('starter', 'Starter', `Leads, follow-ups, WhatsApp inbox and basic ${records}.`, starter, at, { contacts: 2_000, seats: 3, monthlyMessages: 5_000, activeFlows: 3, forms: 2, aiRepliesPerMonth: 0, apiRequestsPerMinute: 0, sequenceContactsPerMonth: 2_000 }, { campaigns: true, flows: true, forms: true, ai: false, api: false, fees: false, aiCalls: false }),
    plan('growth', 'Growth', 'Everything in Starter, with billing, payment links and more automations.', growth, at + 1, { contacts: 10_000, seats: 10, monthlyMessages: 25_000, activeFlows: 15, forms: 10, aiRepliesPerMonth: 2_000, apiRequestsPerMinute: 120, sequenceContactsPerMonth: 10_000 }, { campaigns: true, flows: true, forms: true, ai: true, api: true, fees: true, aiCalls: false }),
    plan('pro', 'Pro', 'Everything in Growth, with AI calls, higher limits and a bigger team.', pro, at + 2, { contacts: 100_000, seats: 25, monthlyMessages: 100_000, activeFlows: null, forms: null, aiRepliesPerMonth: 10_000, apiRequestsPerMinute: 300, sequenceContactsPerMonth: 30_000 }, { campaigns: true, flows: true, forms: true, ai: true, api: true, fees: true, aiCalls: true }),
  ];
}

/**
 * Starting catalog, inserted once. Prices are in paise and are placeholders:
 * platform admins edit plans in the Admin panel afterwards.
 * WhatsApp message fees are billed by Meta to the business, not included here.
 */
export const DEFAULT_PLANS: PlanSeed[] = [
  {
    code: TRIAL_PLAN,
    name: 'Free trial',
    description: 'Everything in Growth for 14 days, with a smaller message allowance.',
    priceMonthly: 0,
    priceYearly: 0,
    limits: { contacts: 1_000, seats: 5, monthlyMessages: 1_000, activeFlows: 10, forms: 5, aiRepliesPerMonth: 200, apiRequestsPerMinute: 60, sequenceContactsPerMonth: 1_000 },
    features: { campaigns: true, flows: true, forms: true, ai: true, api: true, fees: true, aiCalls: false },
    trialDays: 14,
    graceDays: 0,
    isPublic: false,
    sortOrder: 0,
  },
  {
    code: 'starter',
    name: 'Starter',
    description: 'Team inbox, broadcasts and basic automations for small businesses.',
    priceMonthly: 99_900,
    priceYearly: 999_000,
    limits: { contacts: 2_000, seats: 2, monthlyMessages: 5_000, activeFlows: 3, forms: 2, aiRepliesPerMonth: 0, apiRequestsPerMinute: 0, sequenceContactsPerMonth: 2_000 },
    features: { campaigns: true, flows: true, forms: true, ai: false, api: false, fees: true, aiCalls: false },
    trialDays: 0,
    graceDays: 7,
    isPublic: true,
    sortOrder: 1,
  },
  {
    code: 'growth',
    name: 'Growth',
    description: 'AI agent, API & webhooks and more automations for growing teams.',
    priceMonthly: 249_900,
    priceYearly: 2_499_000,
    limits: { contacts: 10_000, seats: 5, monthlyMessages: 25_000, activeFlows: 15, forms: 10, aiRepliesPerMonth: 2_000, apiRequestsPerMinute: 120, sequenceContactsPerMonth: 10_000 },
    features: { campaigns: true, flows: true, forms: true, ai: true, api: true, fees: true, aiCalls: false },
    trialDays: 0,
    graceDays: 7,
    isPublic: true,
    sortOrder: 2,
  },
  {
    code: 'pro',
    name: 'Pro',
    description: 'High volume, unlimited automations and a bigger team.',
    priceMonthly: 599_900,
    priceYearly: 5_999_000,
    limits: { contacts: 100_000, seats: 15, monthlyMessages: 100_000, activeFlows: null, forms: null, aiRepliesPerMonth: 10_000, apiRequestsPerMinute: 300, sequenceContactsPerMonth: 30_000 },
    features: { campaigns: true, flows: true, forms: true, ai: true, api: true, fees: true, aiCalls: false },
    trialDays: 0,
    graceDays: 7,
    isPublic: true,
    sortOrder: 3,
  },
  ...panelPlans('education', 'edu', [1_999, 3_999, 7_999], 'students and admissions'),
  ...panelPlans('clinic', 'clinic', [1_499, 3_499, 6_999], 'patients and appointments'),
];

const CODES = DEFAULT_PLANS.map((p) => p.code);

/** Inserts missing default plans (never overwrites admin edits). Cheap when nothing is missing. */
export async function ensurePlans(): Promise<void> {
  if ((await Plan.countDocuments({ code: { $in: CODES } })) === CODES.length) return;
  for (const p of DEFAULT_PLANS) {
    await Plan.updateOne({ code: p.code }, { $setOnInsert: p }, { upsert: true }).catch((err: { code?: number }) => {
      if (err.code !== 11000) {
        logger.error({ err }, 'Failed to seed plans');
        throw err;
      }
    });
  }
}
