import { env } from '../../config/env.js';

/** The few Google Ads calls the app needs, over REST. */

export class GoogleAdsError extends Error {
  constructor(
    message: string,
    /** `auth`: the login no longer works. `denied`: this account or developer token may not do it. */
    readonly kind: 'auth' | 'denied' | 'busy' | 'invalid',
  ) {
    super(message);
  }
}

export interface AdsCustomer {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  /** The manager account this one is reached through. */
  managerId: string | null;
}
export interface AdsLogin {
  accessToken: string;
  customerId: string;
  managerId: string | null;
}
export interface GoogleCampaign {
  id: string;
  name: string;
  status: 'ENABLED' | 'PAUSED';
  type: string;
  /** Per day, in the account's currency. */
  budget: number | null;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
}
export interface GoogleLeadRow {
  id: string;
  campaignId: string | null;
  submittedAt: Date;
  gclid?: string | null;
  fields: { name: string; value: string }[];
}
export interface GeoTarget {
  id: string;
  name: string;
  type: string;
}
export interface SearchAdInput {
  name: string;
  dailyBudget: number;
  finalUrl: string;
  headlines: string[];
  descriptions: string[];
  keywords: { text: string; match: 'BROAD' | 'PHRASE' | 'EXACT' }[];
  geoIds: string[];
  enabled: boolean;
}

export interface GoogleAdsClient {
  customers(accessToken: string): Promise<AdsCustomer[]>;
  campaigns(login: AdsLogin, from: string, to: string): Promise<GoogleCampaign[]>;
  daily(login: AdsLogin, from: string, to: string): Promise<{ date: string; spend: number; clicks: number }[]>;
  leads(login: AdsLogin, since: Date): Promise<GoogleLeadRow[]>;
  setStatus(login: AdsLogin, campaignId: string, status: 'ENABLED' | 'PAUSED'): Promise<void>;
  searchLocations(login: AdsLogin, q: string): Promise<GeoTarget[]>;
  createSearchAd(login: AdsLogin, input: SearchAdInput): Promise<string>;
  /** Active "Import from clicks" conversion actions, which offline lead events can be sent to. */
  conversionActions(login: AdsLogin): Promise<{ id: string; name: string }[]>;
}

const API = 'https://googleads.googleapis.com/v26';
const micros = (n: unknown) => Number(n ?? 0) / 1e6;

interface ApiError {
  error?: { message?: string; status?: string; details?: { errors?: { message?: string; errorCode?: Record<string, string> }[] }[] };
}

async function call<T>(accessToken: string, managerId: string | null, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, 'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN ?? '', ...(managerId ? { 'login-customer-id': managerId } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) throw new GoogleAdsError('Google Ads could not be reached. Try again in a minute.', 'busy');
  const data = (await res.json().catch(() => ({}))) as T & ApiError;
  if (res.ok) return data;
  const details = (data.error?.details ?? []).flatMap((d) => d.errors ?? []);
  const message = details.map((e) => e.message).filter(Boolean).slice(0, 3).join(' ') || data.error?.message || `Google Ads answered ${res.status}.`;
  throw new GoogleAdsError(message, res.status === 401 ? 'auth' : res.status === 403 ? 'denied' : res.status === 429 || res.status >= 500 ? 'busy' : 'invalid');
}

async function query<T>(accessToken: string, managerId: string | null, customerId: string, gaql: string): Promise<T[]> {
  const rows: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await call<{ results?: T[]; nextPageToken?: string }>(accessToken, managerId, `customers/${customerId}/googleAds:search`, { query: gaql, ...(pageToken ? { pageToken } : {}) });
    rows.push(...(page.results ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken && rows.length < 20_000);
  return rows;
}

const run = <T>(l: AdsLogin, gaql: string) => query<T>(l.accessToken, l.managerId, l.customerId, gaql);

const googleClient: GoogleAdsClient = {
  async customers(accessToken) {
    const list = await call<{ resourceNames?: string[] }>(accessToken, null, 'customers:listAccessibleCustomers');
    const found = new Map<string, AdsCustomer>();
    let failure: unknown;
    for (const id of (list.resourceNames ?? []).map((r) => r.split('/')[1]!).slice(0, 50)) {
      try {
        const [me] = await query<{ customer: { id: string; descriptiveName?: string; currencyCode: string; timeZone: string; manager?: boolean } }>(accessToken, id, id, 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager FROM customer LIMIT 1');
        if (!me) continue;
        if (!me.customer.manager) {
          found.set(id, { id, name: me.customer.descriptiveName || id, currency: me.customer.currencyCode, timezone: me.customer.timeZone, managerId: null });
          continue;
        }
        const clients = await query<{ customerClient: { id: string; descriptiveName?: string; currencyCode: string; timeZone: string } }>(
          accessToken,
          id,
          id,
          "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone FROM customer_client WHERE customer_client.manager = FALSE AND customer_client.status = 'ENABLED'",
        );
        for (const { customerClient: c } of clients) if (!found.has(String(c.id))) found.set(String(c.id), { id: String(c.id), name: c.descriptiveName || String(c.id), currency: c.currencyCode, timezone: c.timeZone, managerId: id });
      } catch (err) {
        // A closed account must not hide the others.
        failure = err;
      }
    }
    if (!found.size && failure) throw failure;
    return [...found.values()];
  },

  async campaigns(l, from, to) {
    type Row = { campaign: { id: string; name: string; status: 'ENABLED' | 'PAUSED'; advertisingChannelType?: string }; campaignBudget?: { amountMicros?: string }; metrics?: { impressions?: string; clicks?: string; costMicros?: string; conversions?: number } };
    // Two reads: campaigns that did not run in the period still belong in the list.
    const [all, ran] = await Promise.all([
      run<Row>(l, "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED' ORDER BY campaign.id DESC"),
      run<Row>(l, `SELECT campaign.id, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}'`),
    ]);
    const m = new Map(ran.map((r) => [String(r.campaign.id), r.metrics]));
    return all.map(({ campaign: c, campaignBudget: b }) => {
      const x = m.get(String(c.id));
      return { id: String(c.id), name: c.name, status: c.status, type: c.advertisingChannelType ?? 'UNKNOWN', budget: b?.amountMicros ? micros(b.amountMicros) : null, impressions: Number(x?.impressions ?? 0), clicks: Number(x?.clicks ?? 0), spend: micros(x?.costMicros), conversions: Number(x?.conversions ?? 0) };
    });
  },

  async daily(l, from, to) {
    const rows = await run<{ segments: { date: string }; metrics?: { clicks?: string; costMicros?: string } }>(l, `SELECT segments.date, metrics.clicks, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '${from}' AND '${to}' ORDER BY segments.date`);
    return rows.map((r) => ({ date: r.segments.date, clicks: Number(r.metrics?.clicks ?? 0), spend: micros(r.metrics?.costMicros) }));
  },

  async leads(l, since) {
    type Field = { fieldType?: string; fieldValue?: string };
    type Row = { leadFormSubmissionData: { id: string; campaign?: string; submissionDateTime: string; gclid?: string; leadFormSubmissionFields?: Field[]; customLeadFormSubmissionFields?: { questionText?: string; fieldValue?: string }[] } };
    const day = since.toISOString().slice(0, 10);
    const rows = await run<Row>(
      l,
      `SELECT lead_form_submission_data.id, lead_form_submission_data.gclid, lead_form_submission_data.campaign, lead_form_submission_data.submission_date_time, lead_form_submission_data.lead_form_submission_fields, lead_form_submission_data.custom_lead_form_submission_fields FROM lead_form_submission_data WHERE lead_form_submission_data.submission_date_time >= '${day}'`,
    );
    return rows.map(({ leadFormSubmissionData: d }) => {
      // "2026-12-28 10:15:00+05:30"
      const at = new Date(d.submissionDateTime.replace(' ', 'T'));
      return {
        id: String(d.id),
        campaignId: d.campaign?.split('/').pop() ?? null,
        gclid: d.gclid || null,
        submittedAt: Number.isNaN(at.getTime()) ? new Date() : at,
        fields: [...(d.leadFormSubmissionFields ?? []).map((f) => ({ name: f.fieldType ?? '', value: f.fieldValue ?? '' })), ...(d.customLeadFormSubmissionFields ?? []).map((f) => ({ name: f.questionText ?? '', value: f.fieldValue ?? '' }))],
      };
    });
  },

  async setStatus(l, campaignId, status) {
    await call(l.accessToken, l.managerId, `customers/${l.customerId}/campaigns:mutate`, { operations: [{ updateMask: 'status', update: { resourceName: `customers/${l.customerId}/campaigns/${campaignId}`, status } }] });
  },

  async searchLocations(l, q) {
    const r = await call<{ geoTargetConstantSuggestions?: { geoTargetConstant: { id: string; canonicalName?: string; name: string; targetType?: string } }[] }>(l.accessToken, l.managerId, 'geoTargetConstants:suggest', { locale: 'en', locationNames: { names: [q] } });
    return (r.geoTargetConstantSuggestions ?? []).map(({ geoTargetConstant: g }) => ({ id: String(g.id), name: g.canonicalName?.replace(/,/g, ', ') ?? g.name, type: g.targetType ?? '' }));
  },

  async createSearchAd(l, v) {
    const c = `customers/${l.customerId}`;
    // Negative ids point at objects made in the same request: it all works, or nothing is created.
    const [budget, campaign, adGroup] = [`${c}/campaignBudgets/-1`, `${c}/campaigns/-2`, `${c}/adGroups/-3`];
    const res = await call<{ mutateOperationResponses?: { campaignResult?: { resourceName: string } }[] }>(l.accessToken, l.managerId, `${c}/googleAds:mutate`, {
      mutateOperations: [
        { campaignBudgetOperation: { create: { resourceName: budget, name: `${v.name} (${Date.now()})`, amountMicros: String(Math.round(v.dailyBudget * 100) * 10_000), deliveryMethod: 'STANDARD', explicitlyShared: false } } },
        {
          campaignOperation: {
            create: {
              resourceName: campaign,
              name: v.name,
              status: v.enabled ? 'ENABLED' : 'PAUSED',
              advertisingChannelType: 'SEARCH',
              campaignBudget: budget,
              targetSpend: {},
              networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false },
              containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
            },
          },
        },
        ...v.geoIds.map((id) => ({ campaignCriterionOperation: { create: { campaign, location: { geoTargetConstant: `geoTargetConstants/${id}` } } } })),
        { adGroupOperation: { create: { resourceName: adGroup, campaign, name: v.name, status: 'ENABLED', type: 'SEARCH_STANDARD' } } },
        ...v.keywords.map((k) => ({ adGroupCriterionOperation: { create: { adGroup, status: 'ENABLED', keyword: { text: k.text, matchType: k.match } } } })),
        { adGroupAdOperation: { create: { adGroup, status: 'ENABLED', ad: { finalUrls: [v.finalUrl], responsiveSearchAd: { headlines: v.headlines.map((text) => ({ text })), descriptions: v.descriptions.map((text) => ({ text })) } } } } },
      ],
    });
    return res.mutateOperationResponses?.find((r) => r.campaignResult)?.campaignResult?.resourceName.split('/').pop() ?? '';
  },

  async conversionActions(l) {
    const rows = await run<{ conversionAction: { id: string; name?: string } }>(l, "SELECT conversion_action.id, conversion_action.name FROM conversion_action WHERE conversion_action.status = 'ENABLED' AND conversion_action.type = 'UPLOAD_CLICKS'");
    return rows.map(({ conversionAction: a }) => ({ id: String(a.id), name: a.name ?? String(a.id) }));
  },
};

// ---- sandbox (GOOGLE_ADS_PROVIDER=sandbox): one account with made-up numbers ----

const sample = () => [
  { id: '9001', name: 'Dental clinic near me', status: 'ENABLED' as const, type: 'SEARCH', budget: 500 },
  { id: '9002', name: 'Braces and aligners', status: 'PAUSED' as const, type: 'SEARCH', budget: 300 },
];
let made: (ReturnType<typeof sample>[number] | { id: string; name: string; status: 'ENABLED' | 'PAUSED'; type: string; budget: number })[] = sample();
export const resetGoogleAdsSandbox = () => {
  made = sample();
};
const days = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
const clicksOn = (d: string) => 12 + (Number(d.slice(8)) * 7) % 11;

const sandboxClient: GoogleAdsClient = {
  customers: async () => [
    { id: '1112223333', name: 'Sandbox Clinic', currency: 'INR', timezone: 'Asia/Kolkata', managerId: null },
    { id: '4445556666', name: 'Second account', currency: 'INR', timezone: 'Asia/Kolkata', managerId: '7778889999' },
  ],
  campaigns: async (_l, from, to) => {
    const clicks = days(from, to).reduce((n, d) => n + clicksOn(d), 0);
    return made.map((c) => (c.id === '9001' ? { ...c, impressions: clicks * 21, clicks, spend: clicks * 14.5, conversions: 3 } : { ...c, impressions: 0, clicks: 0, spend: 0, conversions: 0 }));
  },
  daily: async (_l, from, to) => days(from, to).map((date) => ({ date, clicks: clicksOn(date), spend: clicksOn(date) * 14.5 })),
  leads: async () => [
    { id: 'gl-1', campaignId: '9001', gclid: 'sandbox-gclid-1', submittedAt: new Date(Date.now() - 3 * 3_600_000), fields: [{ name: 'FULL_NAME', value: 'Meera Joshi' }, { name: 'PHONE_NUMBER', value: '98260 55501' }, { name: 'EMAIL', value: 'meera@example.com' }, { name: 'Which treatment?', value: 'Cleaning' }] },
    { id: 'gl-2', campaignId: '9001', submittedAt: new Date(Date.now() - 26 * 3_600_000), fields: [{ name: 'FULL_NAME', value: 'No Phone' }, { name: 'EMAIL', value: 'nophone@example.com' }] },
  ],
  setStatus: async (_l, id, status) => {
    const c = made.find((x) => x.id === id);
    if (!c) throw new GoogleAdsError('Resource was not found.', 'invalid');
    c.status = status;
  },
  searchLocations: async (_l, q) => [{ id: '2356', name: 'India', type: 'Country' }, { id: '1007787', name: 'Indore, Madhya Pradesh, India', type: 'City' }].filter((g) => g.name.toLowerCase().includes(q.toLowerCase())),
  conversionActions: async () => [{ id: '7001', name: 'Qualified lead' }, { id: '7002', name: 'Booked' }, { id: '7003', name: 'Converted lead' }],
  createSearchAd: async (_l, v) => {
    if (made.some((c) => c.name === v.name)) throw new GoogleAdsError('A campaign with this name already exists.', 'invalid');
    const id = String(9100 + made.length);
    made.unshift({ id, name: v.name, status: v.enabled ? 'ENABLED' : 'PAUSED', type: 'SEARCH', budget: v.dailyBudget });
    return id;
  },
};

let override: GoogleAdsClient | null = null;
export const setGoogleAdsClient = (c: GoogleAdsClient | null) => {
  override = c;
};
export const googleAdsClient = (): GoogleAdsClient => override ?? (env.GOOGLE_ADS_PROVIDER === 'sandbox' ? sandboxClient : googleClient);
export { googleClient as realGoogleAdsClient, sandboxClient as sandboxGoogleAdsClient };
