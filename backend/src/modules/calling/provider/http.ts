import { AppError } from '../../../lib/errors.js';

export const basicAuth = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

/** JSON call to a provider's API. Network trouble becomes an AppError; HTTP errors are returned. */
export async function providerFetch(name: string, url: string, init: { method?: string; auth: string; form?: Record<string, string | string[] | undefined> }): Promise<{ status: number; json: Record<string, unknown> }> {
  const body = init.form ? new URLSearchParams() : undefined;
  for (const [k, v] of Object.entries(init.form ?? {})) for (const one of Array.isArray(v) ? v : [v]) if (one !== undefined) body!.append(k, one);
  let res: Response;
  try {
    res = await fetch(url, { method: init.method ?? 'GET', headers: { Authorization: init.auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body?.toString(), signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new AppError(502, 'CALLING_UNREACHABLE', `${name} did not answer. Try again in a minute.`);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Some errors come back as HTML or XML; the status is enough.
  }
  return { status: res.status, json };
}

export const seconds = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
