/** What a person can choose to hear about. "account" (number, plan) always shows in the app. */
export const NOTICE_GROUPS = ['chats', 'leads', 'orders', 'appointments', 'marketing', 'account'] as const;
export type NoticeGroup = (typeof NOTICE_GROUPS)[number];
