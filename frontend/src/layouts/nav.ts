import {
  BarChart3,
  BellRing,
  Blocks,
  Bot,
  CalendarCheck,
  CalendarClock,
  CircleHelp,
  ClipboardList,
  Code2,
  Contact,
  CreditCard,
  FileText,
  LayoutDashboard,
  ListOrdered,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Package,
  PhoneCall,
  ReceiptIndianRupee,
  ScrollText,
  Settings,
  ShoppingCart,
  Target,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type { Permission } from '../lib/api';

/** One tool of the business app. The rail, the full menu, the top tabs and every page banner read this list. */
export interface NavItem {
  /** Path under /w/:workspaceId. */
  to: string;
  label: string;
  icon: LucideIcon;
  /** One line about what the tool is for, shown in its banner. */
  purpose: string;
  permission?: Permission;
  badge?: 'inbox';
  /** Other sections (path under the workspace) that also belong to this tool. */
  also?: string[];
}

export const NAV: { section: string; items: NavItem[] }[] = [
  { section: 'Overview', items: [{ to: '', label: 'Dashboard', icon: LayoutDashboard, purpose: 'Messages, leads, calls and appointments at a glance.' }] },
  {
    section: 'Conversations',
    items: [
      { to: 'inbox', label: 'Team inbox', icon: MessageSquare, badge: 'inbox', purpose: 'Read and answer every WhatsApp chat with your team.' },
      { to: 'audience', label: 'Audience', icon: Contact, also: ['contacts'], purpose: 'Your customers and leads, and where each one stands.' },
      { to: 'audience/appointments', label: 'Appointments', icon: CalendarCheck, purpose: 'Book, move and cancel appointments on one calendar.' },
      { to: 'reminder-flow', label: 'Reminder flow', icon: BellRing, purpose: 'WhatsApp messages customers get before and after a booking.' },
      { to: 'calling', label: 'Calling', icon: PhoneCall, permission: 'calling:view', purpose: 'Calls, call leads, recordings and the front desk.' },
    ],
  },
  {
    section: 'Marketing',
    items: [
      { to: 'broadcast', label: 'Broadcasts', icon: Megaphone, also: ['campaigns'], purpose: 'Send an approved template to many customers at once.' },
      { to: 'templates', label: 'Templates', icon: FileText, purpose: 'Messages approved by Meta that you can send at any time.' },
    ],
  },
  {
    section: 'Commerce',
    items: [
      { to: 'catalog', label: 'Catalog', icon: Package, purpose: 'Products customers can see and order on WhatsApp.' },
      { to: 'orders', label: 'Orders', icon: ShoppingCart, purpose: 'Orders placed on WhatsApp, with payment and delivery.' },
    ],
  },
  {
    section: 'Automation',
    items: [
      { to: 'auto-replies', label: 'Keyword triggers', icon: Zap, purpose: 'Answer automatically when a message has a certain word.' },
      { to: 'flows', label: 'Flow builder', icon: Workflow, purpose: 'Draw chatbots that ask, answer, book and hand over.' },
      { to: 'sequences', label: 'Sequences', icon: ListOrdered, purpose: 'A series of messages sent over days or weeks.' },
      { to: 'ads-manager', label: 'Ads Manager', icon: Target, permission: 'ads:view', purpose: 'Meta and Google ads, with the leads they bring.' },
      { to: 'reminders', label: 'Date reminders', icon: CalendarClock, purpose: 'Messages for due dates, birthdays and renewals.' },
      { to: 'forms', label: 'Forms', icon: ClipboardList, purpose: 'Forms customers fill in without leaving WhatsApp.' },
      { to: 'ai', label: 'AI agent', icon: Bot, purpose: 'Answers customers from the information you give it.' },
      { to: 'integrations', label: 'Integrations', icon: Blocks, purpose: 'Connect Google Sheets, Calendar and your other tools.' },
    ],
  },
  {
    section: 'Insights',
    items: [
      { to: 'analytics', label: 'Analytics', icon: BarChart3, permission: 'conversations:view_all', purpose: 'How messages, chats and your team are doing.' },
      { to: 'reports/message-pricing', label: 'Message pricing', icon: ReceiptIndianRupee, permission: 'conversations:view_all', purpose: 'What Meta charges for your messages.' },
    ],
  },
  {
    section: 'Workspace',
    items: [
      { to: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, purpose: 'Your WhatsApp number, its health and its profile.' },
      { to: 'developer', label: 'Developers', icon: Code2, permission: 'developer:manage', purpose: 'API keys and webhooks for your own systems.' },
      { to: 'billing', label: 'Billing & usage', icon: CreditCard, purpose: 'Your plan, wallet, invoices and limits.' },
      { to: 'settings', label: 'Settings', icon: Settings, purpose: 'Your profile, business details and how the app looks.' },
      { to: 'audit', label: 'Audit log', icon: ScrollText, permission: 'audit:read', purpose: 'Who changed what, and when.' },
      { to: 'help', label: 'Help Center', icon: CircleHelp, purpose: 'Guides, answers and a way to reach support.' },
    ],
  },
];

const ITEMS = NAV.flatMap((g) => g.items);
const find = (to: string) => ITEMS.find((i) => i.to === to)!;

/** The tools people open all day, as pills on top (and in the bottom bar on phones). */
export const TOP_TABS: { item: NavItem; label: string }[] = [
  { item: find(''), label: 'Dashboard' },
  { item: find('inbox'), label: 'Inbox' },
  { item: find('audience'), label: 'Leads' },
  { item: find('audience/appointments'), label: 'Calendar' },
  { item: find('calling'), label: 'Calling' },
  { item: find('analytics'), label: 'Reports' },
];

/** The tool a path belongs to: the longest match wins, so Appointments is not read as Audience. */
export function currentTool(pathname: string): NavItem | null {
  const rest = /^\/w\/[^/]+\/?(.*)$/.exec(pathname)?.[1];
  if (rest === undefined) return null;
  if (!rest) return find('');
  const inside = (to: string) => !!to && (rest === to || rest.startsWith(`${to}/`));
  let best: NavItem | null = null;
  let length = 0;
  for (const item of ITEMS) {
    for (const to of [item.to, ...(item.also ?? [])]) {
      if (inside(to) && to.length > length) [best, length] = [item, to.length];
    }
  }
  return best;
}
