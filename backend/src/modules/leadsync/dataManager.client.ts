import { createHash } from 'node:crypto';
import { env } from '../../config/env.js';

/**
 * Google Data Manager API: the route Google asks new integrations to use for offline and
 * enhanced lead conversions since 15 June 2026. It has its own OAuth scope and no developer token.
 */
export const DATA_MANAGER_SCOPE = 'https://www.googleapis.com/auth/datamanager';
const API = 'https://datamanager.googleapis.com/v1';

export class DataManagerError extends Error {
  constructor(
    message: string,
    /** `auth`: log in again. `denied`: the permission or the API is missing. `busy`: try later. */
    readonly kind: 'auth' | 'denied' | 'busy' | 'invalid',
  ) {
    super(message);
  }
}

export interface ConversionInput {
  customerId: string;
  managerId: string | null;
  /** Numeric id of an "Import from clicks" conversion action. */
  actionId: string;
  transactionId: string;
  at: Date;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  emailHash: string | null;
  phoneHash: string | null;
  /** Major units. */
  value: number | null;
  currency: string | null;
  validateOnly: boolean;
}
export type RequestState = { state: 'processing' | 'done' } | { state: 'failed'; reason: string };
export interface DataManagerClient {
  ingest(accessToken: string, input: ConversionInput): Promise<string>;
  status(accessToken: string, requestId: string): Promise<RequestState>;
}

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
/** Google's rules: lower case, no spaces, and for Gmail no dots or +suffix. */
export function googleEmailHash(email: string): string {
  const clean = email.toLowerCase().replace(/\s+/g, '');
  const [local = '', domain = ''] = clean.split('@');
  return sha(['gmail.com', 'googlemail.com'].includes(domain) ? `${local.split('+')[0]!.replace(/\./g, '')}@${domain}` : clean);
}
/** E.164 with the plus sign (Meta wants it without). */
export const googlePhoneHash = (e164: string): string => sha(`+${e164.replace(/\D/g, '')}`);

export function ingestBody(v: ConversionInput) {
  const userIdentifiers = [...(v.emailHash ? [{ emailAddress: v.emailHash }] : []), ...(v.phoneHash ? [{ phoneNumber: v.phoneHash }] : [])];
  const ids = { ...(v.gclid ? { gclid: v.gclid } : v.gbraid ? { gbraid: v.gbraid } : v.wbraid ? { wbraid: v.wbraid } : {}) };
  return {
    destinations: [
      {
        operatingAccount: { accountType: 'GOOGLE_ADS', accountId: v.customerId },
        loginAccount: { accountType: 'GOOGLE_ADS', accountId: v.managerId ?? v.customerId },
        productDestinationId: v.actionId,
      },
    ],
    encoding: 'HEX',
    consent: { adUserData: 'CONSENT_GRANTED' },
    events: [
      {
        transactionId: v.transactionId,
        eventTimestamp: v.at.toISOString(),
        eventSource: 'OTHER',
        ...(Object.keys(ids).length ? { adIdentifiers: ids } : {}),
        ...(userIdentifiers.length ? { userData: { userIdentifiers } } : {}),
        ...(v.value !== null && v.currency ? { conversionValue: v.value, currency: v.currency } : {}),
      },
    ],
    ...(v.validateOnly ? { validateOnly: true } : {}),
  };
}

async function call<T>(accessToken: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) throw new DataManagerError('Google could not be reached.', 'busy');
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (res.ok) return data;
  throw new DataManagerError(data.error?.message ?? `Google answered ${res.status}.`, res.status === 401 ? 'auth' : res.status === 403 ? 'denied' : res.status === 429 || res.status >= 500 ? 'busy' : 'invalid');
}

/** PROCESSING_ERROR_REASON_EXPIRED_CLICK -> "expired click" */
const words = (reason: string) => reason.replace(/^PROCESSING_(ERROR|WARNING)_(REASON_)?/, '').replace(/_/g, ' ').toLowerCase();

const googleClient: DataManagerClient = {
  async ingest(accessToken, input) {
    return (await call<{ requestId?: string }>(accessToken, 'events:ingest', ingestBody(input))).requestId ?? '';
  },
  async status(accessToken, requestId) {
    const r = await call<{ requestStatusPerDestination?: { requestStatus?: string; errorInfo?: { errorCounts?: { reason?: string }[] } }[] }>(accessToken, `requestStatus:retrieve?requestId=${encodeURIComponent(requestId)}`);
    const d = r.requestStatusPerDestination?.[0];
    if (d?.requestStatus === 'SUCCESS') return { state: 'done' };
    if (d?.requestStatus === 'FAILED' || d?.requestStatus === 'PARTIAL_SUCCESS') return { state: 'failed', reason: (d.errorInfo?.errorCounts ?? []).map((e) => words(e.reason ?? '')).filter(Boolean).join(', ') || 'no reason given' };
    return { state: 'processing' };
  },
};

/** GOOGLE_ADS_PROVIDER=sandbox: accepts everything. */
const sandboxClient: DataManagerClient = {
  ingest: async (_t, input) => `sandbox-${input.transactionId}`,
  status: async () => ({ state: 'done' }),
};

let override: DataManagerClient | null = null;
export const setDataManagerClient = (c: DataManagerClient | null) => {
  override = c;
};
export const dataManager = (): DataManagerClient => override ?? (env.GOOGLE_ADS_PROVIDER === 'sandbox' ? sandboxClient : googleClient);
