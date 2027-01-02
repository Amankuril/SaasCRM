import type { Panel } from './workspaces/workspace.model.js';

export const ROLES = ['owner', 'admin', 'manager', 'agent', 'analyst', 'counsellor', 'teacher', 'receptionist', 'doctor', 'accountant', 'principal', 'admission_manager', 'front_desk', 'transport_manager', 'librarian'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Server-side source of truth for what each workspace role may do.
 * Add a permission here before checking it in a route.
 */
const PERMISSIONS = {
  'workspace:read': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'analyst', 'teacher', 'doctor', 'accountant', 'principal', 'admission_manager', 'front_desk', 'transport_manager', 'librarian'],
  'workspace:update': ['owner', 'admin'],
  'members:read': ['owner', 'admin', 'manager', 'principal', 'admission_manager'],
  'members:manage': ['owner', 'admin'],
  'billing:manage': ['owner'],
  'provider:manage': ['owner'],
  'templates:manage': ['owner', 'admin'],
  'messages:send': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'admission_manager', 'front_desk'],
  'conversations:view_all': ['owner', 'admin', 'manager', 'analyst', 'admission_manager'],
  'conversations:assign': ['owner', 'admin', 'manager', 'admission_manager'],
  'contacts:manage': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'admission_manager', 'front_desk'],
  'contacts:delete': ['owner', 'admin'],
  'contacts:import': ['owner', 'admin'],
  'contacts:export': ['owner', 'admin'],
  'tags:manage': ['owner', 'admin', 'manager', 'admission_manager'],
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
  'calling:view': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'analyst', 'admission_manager', 'front_desk'],
  'calling:manage': ['owner', 'admin'],
  // Listening to a recording is its own permission, so a custom role can see calls without it.
  'recordings:view': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist', 'analyst', 'admission_manager'],
  // Catalog and WhatsApp orders.
  'catalog:manage': ['owner', 'admin', 'manager'],
  'orders:manage': ['owner', 'admin', 'manager', 'agent', 'counsellor', 'receptionist'],
  // Fees and bills (Education and Clinic). link: send a payment link; manage: record money, discounts, refunds.
  'fees:view': ['owner', 'admin', 'manager', 'accountant', 'counsellor', 'receptionist', 'admission_manager'],
  'fees:link': ['owner', 'admin', 'manager', 'accountant', 'counsellor', 'receptionist', 'admission_manager'],
  'fees:manage': ['owner', 'admin', 'manager', 'accountant'],
  // Totals of the whole institute (collection, pending, refunds), not one student's bill.
  'finance:view': ['owner', 'admin', 'manager', 'accountant'],
  // Education. Teachers only reach their own batches.
  'students:view': ['owner', 'admin', 'manager', 'counsellor', 'teacher', 'accountant', 'principal', 'admission_manager', 'front_desk'],
  'students:manage': ['owner', 'admin', 'manager', 'counsellor', 'admission_manager', 'front_desk'],
  'students:archive': ['owner', 'admin'],
  'students:import': ['owner', 'admin', 'manager', 'admission_manager'],
  'students:export': ['owner', 'admin', 'admission_manager'],
  /** Reviews applications: documents, approval, rejection. */
  'admissions:approve': ['owner', 'admin', 'manager', 'admission_manager'],
  'batches:manage': ['owner', 'admin', 'manager', 'principal'],
  'attendance:mark': ['owner', 'admin', 'manager', 'teacher', 'principal'],
  /** Students who may need help, by attendance, marks and homework. Teachers: their own. */
  'insights:view': ['owner', 'admin', 'manager', 'principal', 'teacher', 'counsellor', 'admission_manager'],
  /** Certificates, ID cards and the admission form. */
  'certificates:manage': ['owner', 'admin', 'manager', 'principal', 'admission_manager', 'front_desk'],
  // School services. Each is its own corner: a librarian reaches books, not students' pages.
  'visitors:manage': ['owner', 'admin', 'manager', 'principal', 'admission_manager', 'front_desk'],
  'transport:manage': ['owner', 'admin', 'manager', 'principal', 'transport_manager'],
  'library:manage': ['owner', 'admin', 'manager', 'principal', 'librarian'],
  'hostel:manage': ['owner', 'admin', 'manager', 'principal'],
  // The people of the institute. Everybody reaches their own page (staff/me) without these.
  'staff:view': ['owner', 'admin', 'manager', 'principal', 'accountant'],
  'staff:manage': ['owner', 'admin', 'manager', 'principal'],
  'salary:manage': ['owner', 'admin', 'accountant'],
  /** Decides about discounts and refunds somebody else asked for. */
  'fees:approve': ['owner', 'admin'],
  // Clinic. Doctors only reach their own patients; clinical: notes, allergies, prescriptions.
  'patients:view': ['owner', 'admin', 'manager', 'receptionist', 'doctor', 'accountant'],
  'patients:manage': ['owner', 'admin', 'manager', 'receptionist'],
  'clinical:view': ['owner', 'doctor'],
  'clinical:edit': ['owner', 'doctor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

/**
 * A role, or a member. A member with a custom role holds only what is on their own list, and never
 * more than the built-in role it is based on: a permission added to the app later stays off for them.
 */
export type Who = Role | { role: string; allowed?: readonly string[] | null };

export function can(who: Who, permission: Permission): boolean {
  const role = (typeof who === 'string' ? who : who.role) as Role;
  if (!(PERMISSIONS[permission] as readonly Role[] | undefined)?.includes(role)) return false;
  const allowed = typeof who === 'string' ? null : who.allowed;
  return !allowed || permission === 'workspace:read' || allowed.includes(permission);
}

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];
export function permissionsFor(who: Who): Permission[] {
  return ALL_PERMISSIONS.filter((p) => can(who, p));
}

export const rolesWith = (permission: Permission): Role[] => [...PERMISSIONS[permission]];
/** Filter for the members who hold a permission, custom roles included. */
export const membersWith = (permission: Permission) => ({ role: { $in: rolesWith(permission) }, $or: [{ allowed: null }, { allowed: permission as string }] });

const PANEL_ROLES: Partial<Record<Role, Panel>> = { counsellor: 'education', teacher: 'education', principal: 'education', admission_manager: 'education', front_desk: 'education', transport_manager: 'education', librarian: 'education', receptionist: 'clinic', doctor: 'clinic' };
/** Roles that make sense in a workspace of this panel. */
export function rolesFor(panel: Panel): Role[] {
  return ROLES.filter((r) => (r === 'accountant' ? panel !== 'general' : !PANEL_ROLES[r] || PANEL_ROLES[r] === panel));
}

/** Works through the lists of their own only, like an agent. */
export const seesOwnOnly = (role: Role): boolean => role === 'agent' || role === 'counsellor' || role === 'receptionist' || role === 'front_desk';

/**
 * Roles that work in one corner of the app. They reach only these parts of the workspace API
 * (first part of the path); everything else, such as chats and leads, answers 403.
 */
const ROLE_AREAS: Partial<Record<Role, readonly string[]>> = {
  teacher: ['education', 'search', 'staff'],
  doctor: ['practice', 'private-files', 'search'],
  accountant: ['education', 'practice', 'fees', 'panel', 'search', 'staff'],
  principal: ['education', 'search', 'members', 'staff'],
  transport_manager: ['education', 'search', 'staff'],
  librarian: ['education', 'search', 'staff'],
};
export function reaches(role: Role, path: string): boolean {
  const areas = ROLE_AREAS[role];
  // members: leaving the workspace.
  return !areas || path === '/' || areas.includes(path.split('/')[1] ?? '') || path.startsWith('/members/');
}

/** Someone with a reduced role cannot hand out the rights that were taken from them. */
export function mayGrant(actor: { role: string; allowed?: readonly string[] | null }, permissions: readonly string[]): boolean {
  return !actor.allowed || !permissions.some((p) => can(actor.role as Role, p as Permission) && !can(actor, p as Permission));
}

/** Only owners may grant or revoke the owner role. */
export function canAssignRole(actor: Role, target: Role): boolean {
  if (target === 'owner') return actor === 'owner';
  return can(actor, 'members:manage');
}
