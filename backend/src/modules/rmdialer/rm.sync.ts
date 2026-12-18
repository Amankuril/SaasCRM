import { Types } from 'mongoose';
import { decryptSecret } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import { enqueue } from '../../jobs/queue.js';
import { RmApiError, fetchAll, listSimple } from './rm.client.js';
import { upsertBranches, upsertCall, upsertEmployees, upsertFollowup, upsertLead, upsertRecording, upsertRemark } from './rm.ingest.js';
import { RM_RESOURCES, RmIntegration, type RmIntegrationDoc, type RmResource } from './rm.model.js';
import { normalizeCall, normalizeFollowup, normalizeLead, normalizeRecording, normalizeRemark } from './rm.normalize.js';

/**
 * Backfill (first import) and reconcile (nightly + "Sync now") through the
 * Outbound API. Webhooks stay the main channel; this fills any gap they leave.
 */

const OVERLAP_MS = 10 * 60_000;
const LIVE_WINDOW_MS = 3 * 60 * 60_000;

export function tokenOf(i: RmIntegrationDoc): string | null {
  if (!i.apiTokenEnc) return null;
  try {
    return decryptSecret(i.apiTokenEnc);
  } catch {
    return null;
  }
}

async function markError(i: RmIntegrationDoc, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  const fatal = err instanceof RmApiError && (err.httpStatus === 401 || err.httpStatus === 403);
  await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: { lastError: message.slice(0, 500), lastErrorAt: new Date(), ...(fatal ? { status: 'error' } : {}) } });
}

export interface SyncResult {
  mode: 'full' | 'delta';
  counts: Partial<Record<RmResource, number>>;
  /** Calls the webhooks had not delivered (older than 30 min but new to us). */
  missedByWebhook: number;
  error: string | null;
}

export async function runSync(workspaceId: Types.ObjectId, mode: 'full' | 'delta'): Promise<SyncResult> {
  const result: SyncResult = { mode, counts: {}, missedByWebhook: 0, error: null };
  // One sync at a time per workspace (a stuck flag clears itself after 45 minutes).
  const claimed = await RmIntegration.findOneAndUpdate(
    { workspaceId, $or: [{ syncRunning: false }, { updatedAt: { $lt: new Date(Date.now() - 45 * 60_000) } }] },
    { $set: { syncRunning: true } },
    { new: true },
  );
  if (!claimed) return { ...result, error: 'A sync is already running.' };
  const integration = claimed;
  const token = tokenOf(integration);
  if (!token) {
    await RmIntegration.updateOne({ _id: integration._id, workspaceId }, { $set: { syncRunning: false } });
    return { ...result, error: 'Add the RMDialer API token first.' };
  }
  const startedAt = new Date();
  const state = new Map((integration.syncState ?? []).map((s) => [s.resource as RmResource, s]));
  const nextState: { resource: RmResource; lastUpdatedSince: Date | null; lastRunAt: Date; lastResult: string; count: number }[] = [];
  try {
    if (mode === 'full') {
      await listSimple(token, 'branches').then((rows) => upsertBranches(workspaceId, rows)).catch(() => undefined);
      await listSimple(token, 'employees').then((rows) => upsertEmployees(workspaceId, rows)).catch(() => undefined);
    }
    for (const resource of RM_RESOURCES) {
      const since = mode === 'delta' ? state.get(resource)?.lastUpdatedSince : null;
      const params = since ? { updated_since: new Date(since.getTime() - OVERLAP_MS).toISOString() } : {};
      let n = 0;
      await fetchAll(token, resource, params, async (rows) => {
        for (const row of rows) {
          try {
            if (resource === 'leads') await upsertLead(workspaceId, normalizeLead(row), { live: false });
            else if (resource === 'call-logs') {
              const c = normalizeCall(row);
              if (!c) continue;
              const fresh = Date.now() - c.callAt.getTime() < LIVE_WINDOW_MS;
              const res = await upsertCall(integration, c, { live: fresh });
              if (res?.isNew && mode === 'delta' && Date.now() - c.callAt.getTime() > 30 * 60_000) result.missedByWebhook++;
            } else if (resource === 'followups') await upsertFollowup(workspaceId, normalizeFollowup(row));
            else if (resource === 'remarks') {
              const r = normalizeRemark(row);
              if (r) await upsertRemark(workspaceId, r);
            } else {
              const r = normalizeRecording(row);
              if (r) await upsertRecording(workspaceId, r);
            }
            n++;
          } catch (err) {
            logger.warn({ err, resource, workspaceId: String(workspaceId) }, 'RMDialer row skipped');
          }
        }
      });
      result.counts[resource] = n;
      nextState.push({ resource, lastUpdatedSince: startedAt, lastRunAt: new Date(), lastResult: `${n} row(s)`, count: n });
    }
    await RmIntegration.updateOne(
      { _id: integration._id, workspaceId },
      {
        $set: {
          syncRunning: false,
          syncState: nextState,
          status: integration.status === 'paused' ? 'paused' : 'connected',
          lastError: null,
          ...(mode === 'full' ? { lastFullSyncAt: new Date() } : {}),
          lastDeltaSyncAt: new Date(),
          ...(result.missedByWebhook > 0 ? { healthAlertAt: new Date() } : {}),
        },
      },
    );
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    // Keep progress of the resources that finished.
    const merged = RM_RESOURCES.map((r) => nextState.find((s) => s.resource === r) ?? state.get(r)).filter(Boolean);
    await RmIntegration.updateOne({ _id: integration._id, workspaceId }, { $set: { syncRunning: false, syncState: merged } });
    await markError(integration, err);
    if (err instanceof RmApiError && err.httpStatus === 429) throw err;
  }
  return result;
}

/** Queue processor. */
export async function processRmSync(data: { workspaceId: string; mode: 'full' | 'delta' }): Promise<void> {
  const res = await runSync(new Types.ObjectId(data.workspaceId), data.mode);
  logger.info({ workspaceId: data.workspaceId, ...res }, 'RMDialer sync finished');
}

/** India time parts, for the nightly 02:30 reconcile. */
function istParts(d = new Date()): { hour: number; minute: number; day: number; date: string } {
  const ist = new Date(d.getTime() + 330 * 60_000);
  return { hour: ist.getUTCHours(), minute: ist.getUTCMinutes(), day: ist.getUTCDay(), date: ist.toISOString().slice(0, 10) };
}

/** Every minute: nightly reconcile at 02:30 IST and the "webhook may be paused" health check. */
export async function scheduleSyncs(now = new Date()): Promise<void> {
  const list = await RmIntegration.find({ status: 'connected', apiTokenEnc: { $ne: null } }).setOptions({ skipTenantScope: true });
  const { hour, minute, day } = istParts(now);
  for (const i of list) {
    const ranRecently = i.lastDeltaSyncAt && now.getTime() - i.lastDeltaSyncAt.getTime() < 20 * 60 * 60_000;
    if (((hour === 2 && minute >= 30) || hour === 3) && !ranRecently && !i.syncRunning) {
      await enqueue('rm.sync', { workspaceId: String(i.workspaceId), mode: 'delta' }, { jobId: `rm-nightly-${i.workspaceId}-${istParts(now).date}` });
    }
    // During clinic hours no webhook for 4 hours (after it worked before): RMDialer may have paused it.
    const wh = i.workingHours ?? { start: '09:00', end: '20:00', days: [1, 2, 3, 4, 5, 6] };
    const [sh = 9] = (wh.start ?? '09:00').split(':').map(Number);
    const [eh = 20] = (wh.end ?? '20:00').split(':').map(Number);
    const open = (wh.days ?? []).includes(day) && hour >= sh + 4 && hour < eh;
    if (open && i.lastEventAt && now.getTime() - i.lastEventAt.getTime() > 4 * 60 * 60_000 && (!i.healthAlertAt || i.healthAlertAt < i.lastEventAt)) {
      await RmIntegration.updateOne({ _id: i._id, workspaceId: i.workspaceId }, { $set: { healthAlertAt: now } });
      // Pull what was missed right away.
      if (!i.syncRunning) await enqueue('rm.sync', { workspaceId: String(i.workspaceId), mode: 'delta' }, { jobId: `rm-health-${i.workspaceId}-${now.toISOString().slice(0, 13)}` });
    }
  }
}
