import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { safeRequest } from '../../lib/safeFetch.js';

/**
 * RMDialer HTTP client. Outbound API (read-only GETs) and Click-to-Call.
 * RMDialer allows 60 requests a minute per token: we stay under 50.
 */

const PER_MINUTE = 50;
const calls = new Map<string, number[]>();

async function throttle(key: string): Promise<void> {
  for (;;) {
    const now = Date.now();
    const recent = (calls.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length < PER_MINUTE) {
      recent.push(now);
      calls.set(key, recent);
      return;
    }
    await new Promise((r) => setTimeout(r, 60_000 - (now - recent[0]!) + 50));
  }
}

export class RmApiError extends AppError {
  constructor(
    public httpStatus: number,
    code: string,
    message: string,
  ) {
    super(httpStatus === 429 ? 429 : 502, code, message);
  }
}

function explain(status: number, body: string): RmApiError {
  let msg = '';
  try {
    msg = (JSON.parse(body) as { message?: string }).message ?? '';
  } catch {
    /* not JSON */
  }
  if (status === 401) return new RmApiError(401, 'RM_TOKEN_INVALID', 'RMDialer rejected the token. Generate a new one in RMDialer → Settings → Outbound API and paste it again.');
  if (status === 403) {
    const expired = /expire|plan|subscription/i.test(msg);
    return new RmApiError(403, expired ? 'RM_PLAN_EXPIRED' : 'RM_FORBIDDEN', expired ? 'Your RMDialer plan has expired. Renew it in RMDialer, then press Sync now.' : `RMDialer refused the request${msg ? `: ${msg}` : '.'}`);
  }
  if (status === 429) return new RmApiError(429, 'RM_RATE_LIMITED', 'RMDialer is rate limiting us (60 requests a minute). The sync will continue shortly.');
  return new RmApiError(status, 'RM_API_ERROR', `RMDialer answered HTTP ${status}${msg ? `: ${msg}` : ''}.`);
}

export interface RmPage<T> {
  data: T[];
  meta: { page?: number; last_page?: number; has_more?: boolean; next_page_url?: string | null; total?: number; timezone?: string };
}

export function outboundBase(): string {
  return `${env.RMDIALER_BASE_URL.replace(/\/$/, '')}/api/datalake/outbound`;
}

async function getJson<T>(url: string, token: string): Promise<T> {
  await throttle(token);
  const res = await safeRequest(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    timeoutMs: 30_000,
    maxBytes: 20_000_000,
    allowPrivate: env.ALLOW_PRIVATE_OUTBOUND_URLS,
  });
  if (res.status < 200 || res.status >= 300) throw explain(res.status, res.body);
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new RmApiError(502, 'RM_BAD_RESPONSE', 'RMDialer sent a response we could not read.');
  }
}

/** Every page of one resource (follows meta.next_page_url). `onPage` runs per page so big imports stream. */
export async function fetchAll(
  token: string,
  resource: string,
  params: Record<string, string | number | undefined>,
  onPage: (rows: Record<string, unknown>[]) => Promise<void>,
): Promise<number> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries({ per_page: 500, ...params })) if (v !== undefined && String(v) !== '') qs.set(k, String(v));
  let url: string | null = `${outboundBase()}/${resource}?${qs.toString()}`;
  let total = 0;
  let guard = 0;
  while (url && guard++ < 2000) {
    const page: RmPage<Record<string, unknown>> = await getJson<RmPage<Record<string, unknown>>>(url, token);
    const rows = Array.isArray(page.data) ? page.data : [];
    total += rows.length;
    if (rows.length) await onPage(rows);
    const next: string | null | undefined = page.meta?.next_page_url;
    // Only follow next links on the same host (never let a response redirect our token elsewhere).
    url = next && new URL(next, outboundBase()).host === new URL(outboundBase()).host ? new URL(next, outboundBase()).toString() : null;
  }
  return total;
}

/** Cheap token check: one lead. */
export async function testToken(token: string): Promise<{ total: number | null; timezone: string | null }> {
  const page = await getJson<RmPage<unknown>>(`${outboundBase()}/leads?per_page=1`, token);
  return { total: page.meta?.total ?? null, timezone: page.meta?.timezone ?? null };
}

export async function listSimple(token: string, resource: 'branches' | 'employees'): Promise<Record<string, unknown>[]> {
  const page = await getJson<RmPage<Record<string, unknown>> | Record<string, unknown>[]>(`${outboundBase()}/${resource}?per_page=500`, token);
  return Array.isArray(page) ? page : Array.isArray(page.data) ? page.data : [];
}

/** Rings the staff phone(s) signed in to the RMDialer account. */
export async function clickToCall(key: string, input: { number: string; requestId: string; appName?: string }): Promise<{ devices: number | null; message: string }> {
  await throttle(`c2c:${key}`);
  const res = await safeRequest(`${env.RMDIALER_BASE_URL.replace(/\/$/, '')}/api/click-to-call`, {
    method: 'POST',
    headers: { 'X-Api-Key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ number: input.number, app_name: input.appName || 'rmdialerapp', request_id: input.requestId, source: 'zeta', country: 'IN' }),
    timeoutMs: 15_000,
    allowPrivate: env.ALLOW_PRIVATE_OUTBOUND_URLS,
  });
  if (res.status < 200 || res.status >= 300) {
    const err = explain(res.status, res.body);
    if (res.status === 401) throw new RmApiError(401, 'RM_C2C_KEY_INVALID', 'RMDialer rejected the Click-to-Call key. Generate it again in RMDialer → Click to Call from Your CRM.');
    throw err;
  }
  let parsed: { message?: string; data?: { devices?: number } } = {};
  try {
    parsed = JSON.parse(res.body);
  } catch {
    /* plain text */
  }
  return { devices: typeof parsed.data?.devices === 'number' ? parsed.data.devices : null, message: parsed.message ?? 'Ringing your phone.' };
}
