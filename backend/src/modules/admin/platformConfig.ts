import { Schema, model } from 'mongoose';
import { env, envSchema, fileEnv, type Env } from '../../config/env.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { badRequest } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { resetMailTransport } from '../../lib/mailer.js';

/**
 * Platform configuration the owner manages from the Super Admin panel (Configurations).
 * A value saved here overrides the same variable from .env; clearing it falls back to .env.
 * Secrets are stored encrypted with ENCRYPTION_KEY and never sent back to the browser.
 *
 * Only settings that are read on every use are managed here. Settings captured once at
 * start-up (database, Redis, JWT and encryption keys, APP_URL for CORS, provider modes)
 * stay in .env and are shown read-only.
 */

export type ConfigGroup = 'urls' | 'meta' | 'razorpay' | 'email' | 'ai' | 'google' | 'calling';
type Kind = 'text' | 'url' | 'number' | 'boolean' | 'list' | 'select';

interface FieldDef {
  key: keyof Env;
  group: ConfigGroup;
  label: string;
  kind: Kind;
  secret?: boolean;
  hint?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
}

export const CONFIG_FIELDS: FieldDef[] = [
  { key: 'PUBLIC_API_URL', group: 'urls', label: 'Public API URL', kind: 'url', hint: 'The address Meta, Razorpay and Google call back on. Every webhook and redirect URL below is built from it.', placeholder: 'https://api.yourdomain.com' },

  { key: 'META_APP_ID', group: 'meta', label: 'Meta App ID', kind: 'text', hint: 'developers.facebook.com → your app → App settings → Basic.' },
  { key: 'META_APP_SECRET', group: 'meta', label: 'Meta App secret', kind: 'text', secret: true, hint: 'Same page as the App ID. Also checks the signature of every Meta webhook.' },
  { key: 'META_ES_CONFIG_ID', group: 'meta', label: 'Embedded Signup configuration ID', kind: 'text', hint: 'Facebook Login for Business → Configurations. Without it businesses can only connect manually.' },
  { key: 'META_WEBHOOK_VERIFY_TOKEN', group: 'meta', label: 'Webhook verify token', kind: 'text', secret: true, hint: 'Any random string. Paste the same value in the Meta app when you add the callback URL.' },
  { key: 'META_ADS_CONFIG_ID', group: 'meta', label: 'Facebook Ads login configuration ID', kind: 'text', hint: 'Optional. Without it, the ads login asks for plain OAuth scopes.' },
  { key: 'META_GRAPH_VERSION', group: 'meta', label: 'Graph API version', kind: 'text', placeholder: 'v23.0' },
  { key: 'META_FLOW_JSON_VERSION', group: 'meta', label: 'WhatsApp Flows JSON version', kind: 'text', placeholder: '6.3' },

  { key: 'RAZORPAY_KEY_ID', group: 'razorpay', label: 'Key ID', kind: 'text', hint: 'Razorpay Dashboard → Account & Settings → API keys.', placeholder: 'rzp_live_…' },
  { key: 'RAZORPAY_KEY_SECRET', group: 'razorpay', label: 'Key secret', kind: 'text', secret: true },
  { key: 'RAZORPAY_WEBHOOK_SECRET', group: 'razorpay', label: 'Webhook secret', kind: 'text', secret: true, hint: 'Set when you add the webhook URL below in Razorpay (events: subscription.*, order.paid).' },

  { key: 'SMTP_HOST', group: 'email', label: 'SMTP host', kind: 'text', placeholder: 'smtp.gmail.com', hint: 'Login codes are emailed from here. Production refuses business logins until it is set.' },
  { key: 'SMTP_PORT', group: 'email', label: 'SMTP port', kind: 'number', placeholder: '587' },
  { key: 'SMTP_SECURE', group: 'email', label: 'Implicit TLS (port 465)', kind: 'boolean', hint: 'Off uses STARTTLS when the server offers it (port 587).' },
  { key: 'SMTP_USER', group: 'email', label: 'SMTP username', kind: 'text' },
  { key: 'SMTP_PASS', group: 'email', label: 'SMTP password', kind: 'text', secret: true, hint: 'For Gmail, an App Password, not your account password.' },
  { key: 'MAIL_FROM', group: 'email', label: 'From address', kind: 'text', placeholder: 'Your Brand <no-reply@yourdomain.com>', hint: 'Optional. Empty: the app name and the SMTP username are used.' },
  { key: 'SUPPORT_EMAIL', group: 'email', label: 'Support email', kind: 'text', hint: 'Requests from the Help Center are sent here.' },
  { key: 'SUPPORT_PHONES', group: 'email', label: 'Support phone numbers', kind: 'text', hint: 'Shown in the Help Center. Comma-separated, with country code.' },
  { key: 'OTP_BYPASS_EMAILS', group: 'email', label: 'Skip login code for', kind: 'list', hint: 'Comma-separated emails that log in with the password only.' },

  { key: 'ANTHROPIC_API_KEY', group: 'ai', label: 'Anthropic API key', kind: 'text', secret: true, hint: 'Platform key for the AI agent. A business can still add its own key in AI settings.' },

  { key: 'CALLING_PROVIDER', group: 'calling', label: 'Calls go through', kind: 'select', options: [{ value: 'exotel', label: 'Exotel' }, { value: 'twilio', label: 'Twilio' }], hint: 'For every business. Each one enters its own keys in Calling → Settings; keys of the other company stay saved.' },

  { key: 'GOOGLE_CLIENT_ID', group: 'google', label: 'OAuth client ID', kind: 'text', hint: 'Optional. Without it only "Anyone with the link" sheets can be connected.' },
  { key: 'GOOGLE_CLIENT_SECRET', group: 'google', label: 'OAuth client secret', kind: 'text', secret: true },
  { key: 'GOOGLE_ADS_DEVELOPER_TOKEN', group: 'google', label: 'Google Ads developer token', kind: 'text', secret: true, hint: 'Google Ads manager account → Admin → API Center. Without it Google Ads cannot be connected.' },
];

const FIELD = new Map(CONFIG_FIELDS.map((f) => [f.key, f]));
type ManagedKey = (typeof CONFIG_FIELDS)[number]['key'];

const platformConfigSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'platform' },
    // ENV_KEY → raw string (secrets encrypted). A missing key means "use .env".
    values: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);
export const PlatformConfig = model('PlatformConfig', platformConfigSchema);

type Stored = Record<string, string>;
let stored: Stored = {};
const listeners: (() => void)[] = [];
/** Called after any managed value changes (e.g. the mailer drops its cached SMTP connection). */
export const onConfigChange = (fn: () => void) => void listeners.push(fn);
onConfigChange(resetMailTransport);

const asText = (key: ManagedKey, v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (v instanceof Set) return [...v].join(', ');
  return String(v);
};

/** Validates a raw string with the same rules as the .env variable. */
function parseValue(key: ManagedKey, raw: string): unknown {
  const field = FIELD.get(key)!;
  if (field.options && !field.options.some((o) => o.value === raw.trim())) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [key]: ['Choose one of the options.'] });
  const shape = envSchema.shape[key];
  const result = shape.safeParse(field.kind === 'boolean' ? (raw === 'true' ? 'true' : 'false') : raw.trim());
  if (!result.success) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [key]: [result.error.issues[0]?.message ?? 'Invalid value.'] });
  return result.data;
}

function rawOf(key: ManagedKey, s: Stored): string | undefined {
  const v = s[key];
  if (v === undefined) return undefined;
  return FIELD.get(key)!.secret ? decryptSecret(v) : v;
}

function apply(keys: Iterable<ManagedKey>) {
  const target = env as Record<string, unknown>;
  for (const key of keys) {
    try {
      const raw = rawOf(key, stored);
      target[key] = raw === undefined ? fileEnv[key] : parseValue(key, raw);
    } catch (err) {
      logger.error({ err, key }, 'Ignoring an unusable admin configuration value; using .env');
      target[key] = fileEnv[key];
    }
  }
  for (const fn of listeners) fn();
}

/** Loads the saved configuration into `env`. Run at start-up, after the database connects. */
export async function loadPlatformConfig(): Promise<void> {
  const doc = await PlatformConfig.findOne({ key: 'platform' }).lean();
  const next = (doc?.values ?? {}) as Stored;
  const changed = CONFIG_FIELDS.map((f) => f.key).filter((k) => next[k] !== stored[k]);
  stored = { ...next };
  if (changed.length) apply(changed);
}

/** API and worker processes re-read the configuration so a change made in one reaches the others. */
export function startPlatformConfigRefresh(ms = 30_000) {
  const timer = setInterval(() => void loadPlatformConfig().catch((err: unknown) => logger.error({ err }, 'Platform configuration refresh failed')), ms);
  timer.unref();
}

/**
 * Saves changes. `null` removes the override (back to .env); a string is validated and saved.
 * Returns the keys that changed.
 */
export async function updatePlatformConfig(changes: Partial<Record<string, string | null>>): Promise<string[]> {
  const doc = (await PlatformConfig.findOne({ key: 'platform' })) ?? new PlatformConfig({ key: 'platform', values: {} });
  const values = { ...((doc.values ?? {}) as Stored) };
  const changed: ManagedKey[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const field = FIELD.get(key as keyof Env);
    if (!field) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [key]: ['This setting cannot be changed here.'] });
    const k = field.key;
    if (value === undefined) continue;
    if (value === null) {
      if (values[k] === undefined) continue;
      delete values[k];
    } else {
      parseValue(k, value);
      const raw = field.kind === 'boolean' ? (value === 'true' ? 'true' : 'false') : value.trim();
      if (rawOf(k, values) === raw) continue;
      values[k] = field.secret ? encryptSecret(raw) : raw;
    }
    changed.push(k);
  }
  if (!changed.length) return [];
  doc.set('values', values);
  doc.markModified('values');
  await doc.save();
  stored = values;
  apply(changed);
  return changed;
}

export interface ConfigFieldView {
  key: string;
  group: ConfigGroup;
  label: string;
  kind: Kind;
  secret: boolean;
  hint: string | null;
  placeholder: string | null;
  options: { value: string; label: string }[] | null;
  // admin: saved in this panel. env: from .env. unset: neither.
  source: 'admin' | 'env' | 'unset';
  // Non-secret fields only.
  value: string | null;
  // Secret fields only: last 4 characters of the value in use.
  last4: string | null;
}

const isSet = (v: unknown) => v !== undefined && v !== null && v !== '' && !(v instanceof Set && v.size === 0);

export function platformConfigView(): ConfigFieldView[] {
  return CONFIG_FIELDS.map((f) => {
    const current = env[f.key];
    const source = stored[f.key] !== undefined ? 'admin' : isSet(fileEnv[f.key]) ? 'env' : 'unset';
    const text = asText(f.key, current);
    return {
      key: f.key,
      group: f.group,
      label: f.label,
      kind: f.kind,
      secret: !!f.secret,
      hint: f.hint ?? null,
      placeholder: f.placeholder ?? null,
      options: f.options ?? null,
      source,
      value: f.secret ? null : text,
      last4: f.secret && text ? text.slice(-4) : null,
    };
  });
}

/** Where every external service has to call back, built from the current PUBLIC_API_URL. */
export function callbackUrls() {
  const base = env.PUBLIC_API_URL.replace(/\/+$/, '');
  return {
    whatsappWebhook: `${base}/api/webhooks/whatsapp`,
    leadgenWebhook: `${base}/api/webhooks/meta/leadgen`,
    adsOAuthRedirect: `${base}/api/facebook-ads/oauth/callback`,
    razorpayWebhook: `${base}/api/webhooks/razorpay`,
    googleAdsRedirect: `${base}/api/google-ads/oauth/callback`,
    googleOAuthRedirect: `${base}/api/integrations/google/callback`,
  };
}

/** Read-only view of the settings that stay in .env (secrets only say whether they are set). */
export function serverOnlyView() {
  return [
    { key: 'NODE_ENV', value: env.NODE_ENV },
    { key: 'APP_URL', value: env.APP_URL },
    { key: 'WHATSAPP_PROVIDER', value: env.WHATSAPP_PROVIDER },
    { key: 'BILLING_PROVIDER', value: env.BILLING_PROVIDER },
    { key: 'AI_PROVIDER', value: env.AI_PROVIDER },
    { key: 'ADS_PROVIDER', value: env.ADS_PROVIDER },
    { key: 'QUEUE_DRIVER', value: env.QUEUE_DRIVER },
    { key: 'RUN_WORKERS', value: String(env.RUN_WORKERS) },
    { key: 'SHEETS_POLL_SECONDS', value: String(env.SHEETS_POLL_SECONDS) },
    { key: 'MONGODB_URI', value: env.MONGODB_URI ? 'set' : 'not set' },
    { key: 'REDIS_URL', value: env.REDIS_URL ? 'set' : 'not set' },
    { key: 'JWT_ACCESS_SECRET', value: 'set' },
    { key: 'ENCRYPTION_KEY', value: 'set' },
  ];
}
