import type { Request } from 'express';
import { z } from 'zod';
import { conflict } from '../../lib/errors.js';
import { isUnder } from '../privacy/consent.service.js';
import { ParentConsent } from '../privacy/privacy.model.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { invalid } from './access.js';
import { Student, type StudentDoc } from './education.model.js';

/** Age and the parent's consent, asked when a student is admitted. */
export const checkFields = {
  /** Why a student below the age of the institute is admitted all the same. */
  ageNote: z.string().trim().max(300).default(''),
  consent: z.object({ method: z.enum(['signed_form', 'in_person', 'phone', 'whatsapp', 'email']), note: z.string().trim().max(300).default('') }).nullable().default(null),
};
export interface CheckInput {
  birthDate: string | null;
  guardianName: string;
  guardianRelation: string;
  ageNote: string;
  consent: { method: 'signed_form' | 'in_person' | 'phone' | 'whatsapp' | 'email'; note: string } | null;
}

export function checkAdmission(req: Request, input: CheckInput): void {
  const ws = req.workspace!;
  const rules = instituteOf(ws).admission;
  if (input.birthDate && input.birthDate > new Date().toISOString().slice(0, 10)) throw invalid('birthDate', 'The date of birth cannot be in the future.');
  if (rules.minAge && isUnder(input.birthDate, rules.minAge, ws.timezone) && !input.ageNote) throw conflict('UNDER_AGE', `This student is under ${rules.minAge}. Say why they are admitted, or wait until they are old enough.`);
  if (input.consent && !input.guardianName) throw invalid('guardianName', "Enter the parent's name.");
  if (!rules.needConsent || input.consent) return;
  if (!input.birthDate) throw invalid('birthDate', "Enter the date of birth: your institute records a parent's consent for everybody under 18.");
  if (isUnder(input.birthDate, 18, ws.timezone)) throw conflict('CONSENT_NEEDED', "This student is under 18. Your institute admits them only with a parent's consent: ask the parent and record it here.");
}

/** Keeps the answers with the student. The same admission sent twice is recorded once. */
export async function recordChecks(req: Request, student: StudentDoc, input: CheckInput, created: boolean): Promise<void> {
  const workspaceId = student.workspaceId;
  if (created && input.ageNote) await Student.updateOne({ _id: student._id, workspaceId }, { $push: { events: { at: new Date(), kind: 'event', text: `Admitted under the usual age: ${input.ageNote}`, by: req.user!.name } } });
  if (input.consent && !(await ParentConsent.exists({ workspaceId, studentId: student._id }))) {
    await ParentConsent.create({ workspaceId, studentId: student._id, given: true, at: new Date(), guardianName: input.guardianName, relation: input.guardianRelation, method: input.consent.method, note: input.consent.note, byUserId: req.user!._id, byName: req.user!.name });
  }
}
