import type { Panel } from './workspaces/workspace.model.js';

export const ROLES = ['owner', 'admin', 'manager', 'agent', 'analyst', 'counsellor', 'teacher', 'receptionist', 'doctor', 'accountant'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Server-side source of truth for what each workspace role may do.
 * Add a permission here before checking it in a route.
 */
const PERMISSIONS = {
  'workspace:read': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'analyst', 'teacher', 'doctor', 'accountant'],
  'workspace:update': ['owner', 'admin'],
  'members:read': ['owner', 'admin', 'manager'],
  'members:manage': ['owner', 'admin'],
  'billing:manage': ['owner'],
  'provider:manage': ['owner'],
  'templates:manage': ['owner', 'admin'],
  'messages:send': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist'],
  'conversations:view_all': ['owner', 'admin', 'manager', 'analyst'],
  'conversations:assign': ['owner', 'admin', 'manager'],
  'contacts:manage': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist'],
  'contacts:delete': ['owner', 'admin'],
  'contacts:import': ['owner', 'admin'],
  'contacts:export': ['owner', 'admin'],
  'tags:manage': ['owner', 'admin', 'manager'],
  'campaigns:manage': ['owner', 'admin', 'manager'],
  'flows:manage': ['owner', 'admin'],
  'sequences:manage': ['owner', 'admin'],
  'ads:view': ['owner', 'admin', 'manager', 'analyst'],
  'ads:manage': ['owner', 'admin'],
  'ai:manage': ['owner', 'admin'],
  'forms:manage': ['owner', 'admin'],
  'developer:manage': ['owner', 'admin'],
  'audit:read': ['owner', 'admin'],
  // Calling (RMDialer): agents see their own leads and calls; managers see all; settings for owner/admin.
  'calling:view': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'analyst'],
  'calling:manage': ['owner', 'admin'],
  // Catalog and WhatsApp orders.
  'catalog:manage': ['owner', 'admin', 'manager'],
  'orders:manage': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist'],
  // Fees and bills (Education and Clinic). link: send a payment link; manage: record money, discounts, refunds.
  'fees:view': ['owner', 'admin', 'manager', 'accountant', 'counsellor', 'receptionist'],
  'fees:link': ['owner', 'admin', 'manager', 'accountant', 'counsellor', 'receptionist'],
  'fees:manage': ['owner', 'admin', 'manager', 'accountant'],
  // Education. Teachers only reach their own batches.
  'students:view': ['owner', 'admin', 'manager', 'counsellor', 'teacher', 'accountant'],
  'students:manage': ['owner', 'admin', 'manager', 'counsellor'],
  'batches:manage': ['owner', 'admin', 'manager'],
  'attendance:mark': ['owner', 'admin', 'manager', 'teacher'],
  // Clinic. Doctors only reach their own patients; clinical: notes, allergies, prescriptions.
  'patients:view': ['owner', 'admin', 'manager', 'receptionist', 'doctor', 'accountant'],
  'patients:manage': ['owner', 'admin', 'manager', 'receptionist'],
  'clinical:view': ['owner', 'doctor'],
  'clinical:edit': ['owner', 'doctor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}

export function permissionsFor(role: Role): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));
}

export const rolesWith = (permission: Permission): Role[] => [...PERMISSIONS[permission]];

const PANEL_ROLES: Partial<Record<Role, Panel>> = { counsellor: 'education', teacher: 'education', receptionist: 'clinic', doctor: 'clinic' };
/** Roles that make sense in a workspace of this panel. */
export function rolesFor(panel: Panel): Role[] {
  return ROLES.filter((r) => (r === 'accountant' ? panel !== 'general' : !PANEL_ROLES[r] || PANEL_ROLES[r] === panel));
}

/** Works through the lists of their own only, like an agent. */
export const seesOwnOnly = (role: Role): boolean => role === 'agent' || role === 'counsellor' || role === 'receptionist';

/**
 * Roles that work in one corner of the app. They reach only these parts of the workspace API
 * (first part of the path); everything else, such as chats and leads, answers 403.
 */
const ROLE_AREAS: Partial<Record<Role, readonly string[]>> = {
  teacher: ['education', 'search'],
  doctor: ['practice', 'private-files', 'search'],
  accountant: ['education', 'practice', 'fees', 'panel', 'search'],
};
export function reaches(role: Role, path: string): boolean {
  const areas = ROLE_AREAS[role];
  // members: leaving the workspace.
  return !areas || path === '/' || areas.includes(path.split('/')[1] ?? '') || path.startsWith('/members/');
}

/** Only owners may grant or revoke the owner role. */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (target === 'owner') return actor === 'owner';
  return can(actor, 'members:manage');
}
