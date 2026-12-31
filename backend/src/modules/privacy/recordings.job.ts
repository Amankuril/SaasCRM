import { AiCall } from '../aicalls/aicalls.model.js';
import { RmCall, RmRecording } from '../rmdialer/rm.model.js';
import { PrivacySettings } from './privacy.model.js';

/**
 * Removes links to old call recordings where a business set a limit. The app only ever stores
 * links: the sound itself is with the calling company, which has its own delete setting.
 */
export async function removeOldRecordings(now = new Date()): Promise<void> {
  const all = await PrivacySettings.find({ recordingDays: { $gt: 0 } }).setOptions({ skipTenantScope: true }).select('workspaceId recordingDays').lean();
  for (const { workspaceId, recordingDays } of all) {
    const before = new Date(now.getTime() - recordingDays! * 86_400_000);
    await RmRecording.deleteMany({ workspaceId, $or: [{ recordedAt: { $lt: before } }, { recordedAt: null, createdAt: { $lt: before } }] });
    await RmCall.updateMany({ workspaceId, callAt: { $lt: before }, recordingUrl: { $ne: null } }, { $set: { recordingUrl: null } });
    await AiCall.updateMany({ workspaceId, createdAt: { $lt: before }, hasRecording: true }, { $set: { hasRecording: false } });
  }
}
