import type { Types } from 'mongoose';
import { RmRule, RmRuleRun } from '../rmdialer/rm.model.js';

/** Whether a Calling automation sent this person a template with this link since then. */
export async function sentByCalling(workspaceId: Types.ObjectId, contactId: Types.ObjectId, link: 'booking_link' | 'review_link', since: Date): Promise<boolean> {
  const rules = await RmRule.distinct('_id', { workspaceId, 'actions.templateId': { $ne: null }, 'actions.params': { $regex: `\\{\\{\\s*${link}\\s*\\}\\}` } });
  return !!rules.length && !!(await RmRuleRun.exists({ workspaceId, contactId, ruleId: { $in: rules }, result: 'sent', createdAt: { $gte: since } }));
}
