import type { Request } from 'express';
import { AppError } from './errors.js';

const hits = new Map<string, number[]>();
/** Public pages: at most `max` requests of a kind in ten minutes from one address. Each kind has its own count, so looking around never stops the booking. */
export function limit(req: Request, kind: string, max: number): void {
  const key = `${kind}:${req.ip}:${String(req.params.workspaceId)}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= max) throw new AppError(429, 'RATE_LIMITED', 'Too many tries. Please wait a few minutes or call us.');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}
