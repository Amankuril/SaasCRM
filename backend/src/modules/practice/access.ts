import type { Request, RequestHandler } from 'express';
import { Types } from 'mongoose';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId } from '../../lib/validate.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Doctor } from '../appointments/clinic.model.js';
import { AuditLog } from '../audit/auditLog.model.js';
import { audit } from '../audit/audit.service.js';
import type { PrivateFileDoc } from '../panel/panel.model.js';
import { can, type Permission, type Role } from '../roles.js';
import type { MemberDoc } from '../workspaces/member.model.js';
import { Patient, Visit, type PatientDoc } from './practice.model.js';

export const roleOf = (req: Request) => req.membership!.role as Role;
export const allowed = (req: Request, permission: Permission) => can(roleOf(req), permission);
export const isDoctor = (role: Role) => role === 'doctor';

/** The people who run the visit: front desk, managers, owner and doctors. Accountants only see names and bills. */
export const careTeam: RequestHandler = (req, _res, next) => {
  if (!allowed(req, 'patients:manage') && !allowed(req, 'clinical:view')) throw forbidden();
  next();
};

export const doctorIdsOf = (workspaceId: Types.ObjectId, userId: Types.ObjectId): Promise<Types.ObjectId[]> => Doctor.distinct('_id', { workspaceId, userId }) as Promise<Types.ObjectId[]>;

/** null = every doctor; a doctor gets the entries linked to their own login. */
export async function doctorScope(req: Request): Promise<Types.ObjectId[] | null> {
  return isDoctor(roleOf(req)) ? doctorIdsOf(req.workspace!._id, req.user!._id) : null;
}

// A cancelled or not yet accepted booking gives no access to the file.
const mine = (workspaceId: Types.ObjectId, doctorIds: Types.ObjectId[]) => ({ workspaceId, doctorId: { $in: doctorIds }, status: { $nin: ['cancelled', 'requested'] } });

export async function ownPatientIds(workspaceId: Types.ObjectId, doctorIds: Types.ObjectId[]): Promise<Types.ObjectId[]> {
  if (!doctorIds.length) return [];
  const [seen, booked] = await Promise.all([Visit.distinct('patientId', { workspaceId, doctorId: { $in: doctorIds } }), Appointment.distinct('patientId', { ...mine(workspaceId, doctorIds), patientId: { $ne: null } })]);
  return [...seen, ...booked] as Types.ObjectId[];
}

async function isOwnPatient(workspaceId: Types.ObjectId, userId: Types.ObjectId, patientId: Types.ObjectId): Promise<boolean> {
  const doctorIds = await doctorIdsOf(workspaceId, userId);
  if (!doctorIds.length) return false;
  return !!(await Visit.exists({ workspaceId, patientId, doctorId: { $in: doctorIds } })) || !!(await Appointment.exists({ ...mine(workspaceId, doctorIds), patientId }));
}

/** The patient, if this person may open them. For a doctor, someone else's patient does not exist. */
export async function loadPatient(req: Request, id: unknown): Promise<PatientDoc> {
  const patient = await Patient.findOne({ _id: objectId(id, 'Patient'), workspaceId: req.workspace!._id });
  if (!patient || (isDoctor(roleOf(req)) && !(await isOwnPatient(req.workspace!._id, req.user!._id, patient._id)))) throw notFound('Patient not found.');
  return patient;
}

/** Clinic files. Doctors only open files of their own patients. */
export async function mayOpenClinicalFile(member: MemberDoc, file: PrivateFileDoc): Promise<boolean> {
  const role = member.role as Role;
  if (isDoctor(role)) return isOwnPatient(member.workspaceId, member.userId, file.ownerId);
  return file.scope === 'clinical' ? can(role, 'clinical:view') : can(role, 'patients:manage');
}

/** Notes who opened a patient's clinical record: once per ten minutes, as an open page reloads itself. */
export async function auditOpened(req: Request, targetType: 'patient' | 'clinical_file', targetId: string): Promise<void> {
  const workspaceId = req.workspace!._id;
  const entry = { workspaceId, action: targetType === 'patient' ? 'clinical.record_opened' : 'clinical.file_opened', targetType, targetId };
  if (await AuditLog.exists({ ...entry, actorUserId: req.user!._id, createdAt: { $gt: new Date(Date.now() - 10 * 60_000) } })) return;
  await audit(req, entry);
}
