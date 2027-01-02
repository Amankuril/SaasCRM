import {
  Banknote,
  BarChart3,
  BookOpen,
  BellRing,
  Blocks,
  BriefcaseBusiness,
  Bot,
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CircleHelp,
  ConciergeBell,
  ClipboardList,
  Clock3,
  Code2,
  Contact,
  CreditCard,
  FileText,
  Fingerprint,
  Filter,
  GraduationCap,
  HeartHandshake,
  Headset,
  LayoutDashboard,
  ListOrdered,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Package,
  PhoneCall,
  PhoneOutgoing,
  ReceiptIndianRupee,
  Rocket,
  ScrollText,
  Settings,
  ShoppingCart,
  RotateCcw,
  Stethoscope,
  Target,
  Trophy,
  Upload,
  UserCheck,
  UsersRound,
  Workflow,
  Zap,
  BedDouble,
  Building2,
  Bus,
  DoorOpen,
  FileBadge,
  Library,
  Lightbulb,
  type LucideIcon,
} from 'lucide-react';
import { isLimitedRole } from '../config/panels';
import type { Institute, Panel, Permission, Role, ServiceKey } from '../lib/api';

/** One tool of the business app. The rail, the full menu, the top tabs and every page banner read this list. */
export interface NavItem {
  /** Path under /w/:workspaceId. */
  to: string;
  label: string;
  icon: LucideIcon;
  /** One line about what the tool is for, shown in its banner. */
  purpose: string;
  permission?: Permission;
  /** Also in the menu of roles that see only one corner of the app (teacher, doctor, accountant). */
  limited?: Role[];
  badge?: 'inbox';
  /** Other sections (path under the workspace) that also belong to this tool. */
  also?: string[];
  /** Colour of the tool's icon in the institute layout. */
  color?: string;
  /** Any one of these is enough, instead of `permission`. */
  anyOf?: Permission[];
  /** A page with its own name and icon that is opened from a button, not from the menu. */
  hidden?: boolean;
  /** Only where the institute switched this service on. */
  service?: ServiceKey;
}

/** Any one of these opens Reports; the server sends only the reports this person may read. */
export const REPORTS: Permission[] = ['batches:manage', 'students:manage', 'finance:view', 'conversations:view_all', 'ads:view'];

export const NAV: { section: string; items: NavItem[] }[] = [
  { section: 'Overview', items: [{ to: '', label: 'Dashboard', icon: LayoutDashboard, purpose: 'Messages, leads, calls and appointments at a glance.' }] },
  {
    section: 'Conversations',
    items: [
      { to: 'inbox', label: 'Team inbox', icon: MessageSquare, badge: 'inbox', purpose: 'Read and answer every WhatsApp chat with your team.' },
      { to: 'audience', label: 'Audience', icon: Contact, also: ['contacts'], purpose: 'Your customers and leads, and where each one stands.' },
      { to: 'audience/appointments', label: 'Appointments', icon: CalendarCheck, purpose: 'Book, move and cancel appointments on one calendar.' },
      { to: 'audience/appointments/desk', label: 'Front desk', icon: ConciergeBell, purpose: "Today's bookings: who came, who did not, and walk-ins." },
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
      { to: 'scheduled', label: 'Scheduled messages', icon: Clock3, permission: 'campaigns:manage', purpose: 'Everything that goes out by itself: what is coming, what was sent and what it cost.' },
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
      { to: 'team', label: 'Team', icon: UsersRound, permission: 'members:read', purpose: 'Who can use this workspace, and what each person may do.' },
      { to: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, purpose: 'Your WhatsApp number, its health and its profile.' },
      { to: 'developer', label: 'Developers', icon: Code2, permission: 'developer:manage', purpose: 'API keys and webhooks for your own systems.' },
      { to: 'billing', label: 'Billing & usage', icon: CreditCard, purpose: 'Your plan, wallet, invoices and limits.' },
      { to: 'settings', label: 'Settings', icon: Settings, purpose: 'Your profile, business details and how the app looks.' },
      { to: 'audit', label: 'Audit log', icon: ScrollText, permission: 'audit:read', purpose: 'Who changed what, and when.' },
      { to: 'help', label: 'Help Center', icon: CircleHelp, purpose: 'Guides, answers and a way to reach support.' },
    ],
  },
];

type Groups = { section: string; items: NavItem[] }[];
const TODAY = (purpose: string): NavItem => ({ to: '', label: 'Today', icon: LayoutDashboard, purpose, limited: ['teacher', 'doctor', 'accountant'] });
const OVERVIEW: NavItem = { to: 'overview', label: 'WhatsApp dashboard', icon: MessageCircle, purpose: 'Messages, leads, calls and appointments at a glance.' };

const OWN_STAFF: Role[] = ['teacher', 'accountant', 'principal', 'transport_manager', 'librarian'];
/** Each one is off until the institute switches it on in Settings > Institute. */
const SERVICES: Groups[number] = {
  section: 'School services',
  items: [
    { to: 'education/reception', label: 'Reception', icon: DoorOpen, permission: 'visitors:manage', service: 'reception', limited: ['principal'], color: '#0ea5e9', purpose: 'Who came, whom they met and who is still inside.' },
    { to: 'education/transport', label: 'Transport', icon: Bus, permission: 'transport:manage', service: 'transport', limited: ['principal', 'transport_manager'], color: '#f59e0b', purpose: 'Routes, stops, vehicles, and messages to the families of a route.' },
    { to: 'education/library', label: 'Library', icon: Library, permission: 'library:manage', service: 'library', limited: ['principal', 'librarian'], color: '#3b82f6', purpose: 'Books, who has them, and what is late.' },
    { to: 'education/hostel', label: 'Hostel', icon: BedDouble, permission: 'hostel:manage', service: 'hostel', limited: ['principal'], color: '#8b5cf6', purpose: 'Rooms, beds and the daily roll call.' },
  ],
};

/** Industry modules, on top of everything in NAV. Each page lives in modules/education, modules/clinic or modules/fees. */
const PANEL_NAV: Record<Exclude<Panel, 'general'>, Groups> = {
  education: [
    { section: 'Overview', items: [TODAY('Enquiries, follow-ups, demos, attendance and fees of the day.'), OVERVIEW] },
    {
      section: 'Institute',
      items: [
        { to: 'education/admissions', label: 'Admissions', icon: Filter, permission: 'students:manage', purpose: 'Every enquiry, from the first message to admission.' },
        { to: 'education/students', label: 'Students', icon: GraduationCap, permission: 'students:view', limited: ['teacher', 'accountant'], purpose: 'Student profiles, parents, documents and fee ledger.' },
        { to: 'education/batches', label: 'Courses & batches', icon: BookOpen, permission: 'students:view', limited: ['teacher'], also: ['education/materials', 'education/homework', 'education/subjects', 'education/classes', 'education/syllabus'], purpose: 'Courses, batches, subjects, study material, homework, live classes and syllabus.' },
        { to: 'education/attendance', label: 'Attendance', icon: UserCheck, permission: 'attendance:mark', limited: ['teacher'], purpose: 'Mark a batch in seconds and tell parents who was absent.' },
        { to: 'education/exams', label: 'Exams & tests', icon: ClipboardList, permission: 'attendance:mark', limited: ['teacher'], also: ['education/tests', 'education/quizzes', 'education/questions'], purpose: 'Exams, class tests, online and OMR tests, question bank, results and report cards.' },
        { to: 'fees', label: 'Fees', icon: Banknote, permission: 'fees:view', limited: ['accountant'], purpose: 'Installments, payments, receipts and pending fees.' },
        { to: 'ai-calls', label: 'AI calls', icon: PhoneOutgoing, permission: 'calling:view', purpose: 'An AI assistant that calls leads, reminds people and reports back.' },
        { to: 'education/events', label: 'Events & Timetable', icon: CalendarDays, permission: 'students:view', limited: ['teacher', 'principal'], purpose: 'Events, holidays, exams, the classes of each day and notices.' },
        { to: 'education/counselling', label: 'Counselling', icon: Headset, permission: 'students:manage', purpose: "Who to call today, and every counsellor's calls and admissions." },
        { to: 'education/reports', label: 'Institute reports', icon: BarChart3, anyOf: REPORTS, limited: ['accountant', 'principal'], purpose: 'Admissions, students, money, teachers and marketing, to read or download.' },
        { to: 'education/staff', label: 'Staff', icon: BriefcaseBusiness, permission: 'staff:view', limited: ['accountant', 'principal'], purpose: 'Teachers and office staff: profiles, attendance, leave, salary and notices.' },
        { to: 'education/insights', label: 'Student insights', icon: Lightbulb, permission: 'insights:view', limited: ['teacher', 'principal'], purpose: 'Students whose attendance, marks or homework need attention.' },
        { to: 'education/certificates', label: 'Certificates & ID cards', icon: FileBadge, permission: 'certificates:manage', limited: ['principal'], purpose: 'Certificates with a register, ID cards of a batch and admission forms.' },
        { to: 'education/branches', label: 'Compare branches', icon: Building2, hidden: true, permission: 'batches:manage', limited: ['principal'], purpose: 'Admissions, attendance and fees of every branch, side by side.' },
        { to: 'education/setup', label: 'Setup guide', icon: Rocket, permission: 'batches:manage', limited: ['principal'], purpose: 'Every step from an empty account to a working institute.' },
        { to: 'education/me', label: 'My attendance & leave', icon: Fingerprint, limited: OWN_STAFF, purpose: 'Check in and out, ask for leave and read notices.' },
      ],
    },
    SERVICES,
  ],
  clinic: [
    { section: 'Overview', items: [TODAY('The OPD queue, new leads and collection of the day.'), OVERVIEW] },
    {
      section: 'Clinic',
      items: [
        { to: 'practice/leads', label: 'Leads', icon: Filter, permission: 'patients:manage', purpose: 'Every enquiry, from the first message to treatment.' },
        { to: 'practice/queue', label: 'OPD queue', icon: Stethoscope, permission: 'patients:view', limited: ['doctor'], purpose: 'Tokens, walk-ins, check-in and who is waiting.' },
        { to: 'practice/patients', label: 'Patients', icon: UsersRound, permission: 'patients:view', limited: ['doctor', 'accountant'], purpose: 'Patients, families, visits and reports.' },
        { to: 'fees', label: 'Billing', icon: Banknote, permission: 'fees:view', limited: ['accountant'], purpose: 'Bills, part payments, receipts, refunds and dues.' },
        { to: 'practice/packages', label: 'Packages', icon: Package, permission: 'patients:manage', purpose: 'Treatment packages and the sessions left in each.' },
        { to: 'practice/recall', label: 'Recall', icon: RotateCcw, permission: 'patients:manage', purpose: 'Follow-up visits that are due, reviews and reports ready.' },
        { to: 'ai-calls', label: 'AI calls', icon: PhoneOutgoing, permission: 'calling:view', purpose: 'An AI assistant that calls leads, reminds people and reports back.' },
        { to: 'practice/reports', label: 'Clinic reports', icon: BarChart3, permission: 'batches:manage', purpose: 'Visits by source, doctors, collection and no-shows.' },
      ],
    },
  ],
};

/** Shared tools under the name people of that industry use. */
const RENAMED: Record<Panel, Record<string, string>> = {
  general: {},
  education: { 'audience/appointments': 'Demo & counselling slots', catalog: 'Course catalog' },
  clinic: {},
};
const rename = (panel: Panel, item: NavItem): NavItem => (RENAMED[panel][item.to] ? { ...item, label: RENAMED[panel][item.to]! } : item);

const MENUS: Record<Panel, Groups> = {
  general: NAV,
  education: [...PANEL_NAV.education, ...NAV.slice(1).map((g) => ({ ...g, items: g.items.map((i) => rename('education', i)) }))],
  clinic: [...PANEL_NAV.clinic, ...NAV.slice(1)],
};

/** One colour per module, the same in the menu, on page titles and on the dashboard. */
export const MODULE = {
  dashboard: '#6366f1',
  crm: '#f97316',
  students: '#0ea5e9',
  parents: '#ec4899',
  staff: '#8b5cf6',
  attendance: '#10b981',
  academics: '#3b82f6',
  fees: '#eab308',
  whatsapp: '#25d366',
  calling: '#06b6d4',
  marketing: '#ef4444',
  exams: '#a855f7',
  events: '#f59e0b',
  reports: '#14b8a6',
  settings: '#64748b',
  ai: '#d946ef',
} as const;

const shared = new Map(NAV.flatMap((g) => g.items).map((i) => [i.to, i]));
const own = new Map(PANEL_NAV.education.flatMap((g) => g.items).map((i) => [i.to, i]));
const take = (to: string, color: string, change: Partial<NavItem> = {}): NavItem => ({ ...(own.get(to) ?? shared.get(to))!, color, ...change });

/** The institute layout: the same pages, grouped the way an institute works. */
const INSTITUTE: Groups = [
  { section: '', items: [take('', MODULE.dashboard, { label: 'Dashboard', purpose: 'How the institute is doing, and what needs you now.', limited: ['teacher', 'accountant', 'principal'] })] },
  {
    section: 'Conversations',
    items: [
      take('inbox', MODULE.whatsapp),
      take('audience', MODULE.whatsapp),
      take('audience/appointments', MODULE.events, { label: 'Demo & counselling slots' }),
      take('audience/appointments/desk', MODULE.events),
      take('reminder-flow', MODULE.whatsapp),
      take('calling', MODULE.calling),
      take('education/counselling', MODULE.calling),
      take('ai-calls', MODULE.calling),
    ],
  },
  {
    section: 'Education',
    items: [
      take('education/admissions', MODULE.crm, { label: 'CRM & Admissions' }),
      take('education/students', MODULE.students, { limited: ['teacher', 'accountant', 'principal'] }),
      { to: 'education/parents', label: 'Parents', icon: HeartHandshake, permission: 'students:manage', color: MODULE.parents, purpose: 'Families, their numbers, their children and what they owe.' },
      take('education/staff', MODULE.staff, { label: 'Teachers & Staff' }),
      take('education/attendance', MODULE.attendance, { limited: ['teacher', 'principal'] }),
      take('education/batches', MODULE.academics, { label: 'Academics', limited: ['teacher', 'principal'] }),
      take('fees', MODULE.fees, { label: 'Fees & Payments' }),
      take('education/exams', MODULE.exams, { label: 'Exams & Results', icon: Trophy, limited: ['teacher', 'principal'] }),
      take('education/events', MODULE.events),
      take('education/certificates', MODULE.academics),
      { to: 'education/imports', label: 'Bulk upload', icon: Upload, hidden: true, anyOf: ['students:import', 'fees:manage', 'attendance:mark', 'members:manage'], limited: ['teacher', 'accountant', 'principal'], color: MODULE.dashboard, purpose: 'Bring in leads, students, parents, staff, fees, attendance or marks from a file.' },
    ],
  },
  SERVICES,
  { section: 'Marketing', items: [take('broadcast', MODULE.marketing), take('templates', MODULE.marketing), { to: 'broadcast/campaigns', label: 'Campaigns', icon: Target, color: MODULE.marketing, also: ['campaigns'], purpose: 'Every broadcast you sent, with its results.' }] },
  { section: 'Commerce', items: [take('catalog', MODULE.settings, { label: 'Course catalog' }), take('orders', MODULE.settings)] },
  { section: 'Automation', items: ['auto-replies', 'flows', 'sequences', 'ads-manager', 'reminders', 'scheduled', 'forms', 'ai', 'integrations'].map((to) => take(to, to === 'ai' ? MODULE.ai : to === 'ads-manager' ? MODULE.marketing : MODULE.staff)) },
  {
    section: 'Insights',
    items: [
      take('analytics', MODULE.reports),
      take('education/reports', MODULE.reports, { label: 'Reports' }),
      take('education/insights', MODULE.ai),
      take('education/branches', MODULE.reports),
      { ...OVERVIEW, color: MODULE.whatsapp },
      take('reports/message-pricing', MODULE.reports),
    ],
  },
  {
    section: 'Workspace',
    items: [
      take('education/setup', MODULE.settings),
      take('education/me', MODULE.staff),
      take('team', MODULE.staff, { limited: ['principal'] }),
      take('whatsapp', MODULE.whatsapp),
      take('developer', MODULE.settings),
      take('billing', MODULE.settings),
      take('settings', MODULE.settings, { limited: OWN_STAFF }),
      take('audit', MODULE.settings),
      take('help', MODULE.settings),
    ],
  },
];
/** Catalog and Orders are for shops: an institute sees them only when it asks for them in Settings. */
const INSTITUTE_PLAIN = INSTITUTE.filter((g) => g.section !== 'Commerce');

/** What decides which menu a workspace has. */
type Place = { panel: Panel; institute?: Pick<Institute, 'newUi' | 'showCatalog' | 'services'> | null };
export function menuOf(w: Place): Groups {
  const all = w.institute?.newUi ? (w.institute.showCatalog ? INSTITUTE : INSTITUTE_PLAIN) : MENUS[w.panel];
  return all.flatMap((g) => {
    const items = g.items.filter((i) => !i.service || w.institute?.services?.[i.service]);
    return items.length ? [{ ...g, items }] : [];
  });
}

/** Whether this person's menu has the tool. */
export const inMenu = (item: NavItem, role: Role, permissions: Permission[]): boolean =>
  (!item.permission || permissions.includes(item.permission)) && (!item.anyOf || item.anyOf.some((p) => permissions.includes(p))) && (!isLimitedRole(role) || !!item.limited?.includes(role));

const tabs = (panel: Panel, list: [to: string, label: string][]) => list.map(([to, label]) => ({ item: MENUS[panel].flatMap((g) => g.items).find((i) => i.to === to)!, label }));
/** The tools people open all day, as pills on top (and in the bottom bar on phones). */
export const TOP_TABS: Record<Panel, { item: NavItem; label: string }[]> = {
  general: tabs('general', [['', 'Dashboard'], ['inbox', 'Inbox'], ['audience', 'Leads'], ['audience/appointments', 'Calendar'], ['calling', 'Calling'], ['analytics', 'Reports']]),
  education: tabs('education', [['', 'Today'], ['education/admissions', 'Admissions'], ['inbox', 'Inbox'], ['education/students', 'Students'], ['education/attendance', 'Attendance'], ['fees', 'Fees'], ['calling', 'Calling']]),
  clinic: tabs('clinic', [['', 'Today'], ['practice/leads', 'Leads'], ['inbox', 'Inbox'], ['practice/queue', 'Queue'], ['practice/patients', 'Patients'], ['fees', 'Billing'], ['calling', 'Calling']]),
};

/** The tool a path belongs to: the longest match wins, so Appointments is not read as Audience. */
export function currentTool(pathname: string, place: Place = { panel: 'general' }): NavItem | null {
  const items = menuOf(place).flatMap((g) => g.items);
  const rest = /^\/w\/[^/]+\/?(.*)$/.exec(pathname)?.[1];
  if (rest === undefined) return null;
  if (!rest) return items[0]!;
  const inside = (to: string) => !!to && (rest === to || rest.startsWith(`${to}/`));
  let best: NavItem | null = null;
  let length = 0;
  for (const item of items) {
    for (const to of [item.to, ...(item.also ?? [])]) {
      if (inside(to) && to.length > length) [best, length] = [item, to.length];
    }
  }
  return best;
}
