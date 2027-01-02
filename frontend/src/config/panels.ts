import type { Panel, Role } from '../lib/api';

/** Name and wording of each industry panel. The menus are in layouts/nav.ts, the modules in modules/. */
export const PANEL_INFO: Record<Panel, { label: string; short: string; description: string }> = {
  general: { label: 'Business panel', short: 'Business', description: 'WhatsApp inbox, broadcasts, automations, calling and ads for any business.' },
  education: { label: 'Education panel', short: 'Education', description: 'Everything in the business app, plus admissions, students, batches, attendance and fees.' },
  clinic: { label: 'Clinic panel', short: 'Clinic', description: 'Everything in the business app, plus patients, visits, bills, packages and recall.' },
};

/** Kept in step with rolesFor() on the server. */
const BASE: Role[] = ['owner', 'admin', 'manager', 'agent', 'analyst'];
export const PANEL_ROLES: Record<Panel, Role[]> = {
  general: BASE,
  education: [...BASE, 'principal', 'admission_manager', 'counsellor', 'front_desk', 'teacher', 'accountant', 'transport_manager', 'librarian'],
  clinic: [...BASE, 'receptionist', 'doctor', 'accountant'],
};

/** Work in one corner of the app: the server answers 403 to everything outside it (reaches() in roles.ts). */
export const isLimitedRole = (role: Role): boolean => role === 'teacher' || role === 'doctor' || role === 'accountant' || role === 'principal' || role === 'transport_manager' || role === 'librarian';

/** Roles that can answer chats, so they can be given one. */
export const canChat = (role: Role): boolean => !isLimitedRole(role) && role !== 'analyst';
