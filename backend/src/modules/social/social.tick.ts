import { logger } from '../../lib/logger.js';
import { STUCK_MS, processSocialEvent } from './social.engine.js';
import { SocialEvent } from './social.model.js';
import { publishDue } from './social.posts.js';

/** Every 30 seconds: answers that had to wait, runs that died, and posts whose time has come. */
export async function tickSocial(now = new Date()): Promise<void> {
  await SocialEvent.updateMany({ status: 'processing', lockedAt: { $lt: new Date(now.getTime() - STUCK_MS) } }, { status: 'received', lockedAt: null, nextAt: now }).setOptions({ skipTenantScope: true });
  // Also those whose queue job got lost.
  const due = await SocialEvent.find({ status: 'received', nextAt: { $lte: new Date(now.getTime() - 60_000) } }).sort({ nextAt: 1 }).limit(200).select('workspaceId').setOptions({ skipTenantScope: true }).lean();
  for (const e of due) await processSocialEvent({ workspaceId: String(e.workspaceId), eventId: String(e._id) }).catch((err) => logger.error({ err }, 'Social event failed'));
  await publishDue(now);
}
