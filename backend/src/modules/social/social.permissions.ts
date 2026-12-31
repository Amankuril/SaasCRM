import type { Types } from 'mongoose';
import { graph } from '../fbads/fbads.graph.js';
import { asAppError, loadConnection, tokenOf } from '../fbads/fbads.service.js';

/** What each feature needs from Meta. In a live app every one of these also needs App Review (Advanced Access). */
export const FEATURE_PERMISSIONS = {
  lead_sync: { label: 'Lead quality sync', needs: ['ads_management', 'ads_read', 'business_management', 'pages_read_engagement', 'pages_show_list'] },
  facebook_comments: { label: 'Answer Facebook comments', needs: ['pages_manage_metadata', 'pages_manage_engagement', 'pages_read_user_content', 'pages_read_engagement', 'pages_show_list'] },
  facebook_messages: { label: 'Facebook private messages', needs: ['pages_messaging', 'pages_manage_metadata', 'pages_show_list'] },
  instagram_comments: { label: 'Answer Instagram comments', needs: ['instagram_basic', 'instagram_manage_comments', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list'] },
  instagram_messages: { label: 'Instagram private messages', needs: ['instagram_basic', 'instagram_manage_messages', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list'] },
  facebook_posts: { label: 'Publish on Facebook', needs: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'] },
  instagram_posts: { label: 'Publish on Instagram', needs: ['instagram_basic', 'instagram_content_publish', 'pages_read_engagement', 'pages_show_list'] },
} as const;
export type SocialFeature = keyof typeof FEATURE_PERMISSIONS;

/** What the connected Facebook login allowed, asked live. */
export async function grantedPermissions(workspaceId: Types.ObjectId): Promise<Set<string>> {
  const conn = await loadConnection(workspaceId);
  if (!conn?.accessTokenEnc || conn.status === 'disconnected') return new Set();
  try {
    const r = await graph<{ data?: { permission: string; status: string }[] }>({ workspaceId, token: tokenOf(conn) }, { method: 'GET', path: '/me/permissions' });
    return new Set((r.data ?? []).filter((p) => p.status === 'granted').map((p) => p.permission));
  } catch (err) {
    return asAppError(workspaceId, err, 'Could not read what Facebook allowed');
  }
}
export const missingFor = (feature: SocialFeature, granted: Set<string>): string[] => FEATURE_PERMISSIONS[feature].needs.filter((p) => !granted.has(p));
export const featureList = (granted: Set<string>) => (Object.keys(FEATURE_PERMISSIONS) as SocialFeature[]).map((key) => ({ key, label: FEATURE_PERMISSIONS[key].label, needs: [...FEATURE_PERMISSIONS[key].needs], missing: missingFor(key, granted) }));
