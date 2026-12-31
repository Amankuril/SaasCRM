import type { Types } from 'mongoose';
import { AutomationLog, type AutomationLogDoc, type LogKind } from './panelAutomation.model.js';

/** Null when this was already done (or is being done by another worker). */
export async function claim(workspaceId: Types.ObjectId, kind: LogKind, key: string, contactId: Types.ObjectId | null = null, waitUntil: Date | null = null): Promise<AutomationLogDoc | null> {
  try {
    return await AutomationLog.create({ workspaceId, kind, key, contactId, ...(waitUntil ? { status: 'waiting', runAt: waitUntil } : {}) });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return null;
    throw err;
  }
}
export const end = (l: AutomationLogDoc, status: 'done' | 'skipped' | 'failed', detail = '', message = false) => AutomationLog.updateOne({ _id: l._id, workspaceId: l.workspaceId }, { $set: { status, detail: detail.slice(0, 300), message } });
/** The WhatsApp message of a log line, to show whether it was delivered. */
export const messageKey = (l: { _id: unknown }) => `panel-auto:${String(l._id)}`;

/** Lets go of a line whose message never went out, so it may be claimed again. */
export const release = (workspaceId: Types.ObjectId, key: string, before = new Date()) => AutomationLog.deleteOne({ workspaceId, key, status: 'skipped', message: false, updatedAt: { $lte: before } });
