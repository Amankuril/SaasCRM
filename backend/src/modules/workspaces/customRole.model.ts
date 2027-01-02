import { Schema, Types, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { badRequest } from '../../lib/errors.js';
import { Branch } from '../education/branch.model.js';
import { ROLES } from '../roles.js';

/** A role the business made itself: a built-in role with some permissions taken away. */
const customRoleSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 60 },
    /** Decides which part of the app it reaches and whose records it sees. */
    baseRole: { type: String, enum: ROLES, required: true },
    permissions: { type: [String], default: [] },
  },
  { timestamps: true },
);
customRoleSchema.plugin(tenantScoped);
customRoleSchema.index({ workspaceId: 1, name: 1 }, { unique: true });
export type CustomRoleDoc = HydratedDocument<InferSchemaType<typeof customRoleSchema>>;
export const CustomRole = model('CustomRole', customRoleSchema);

const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });

export async function customRoleFor(workspaceId: Types.ObjectId, id: string): Promise<CustomRoleDoc> {
  const role = await CustomRole.findOne({ _id: id, workspaceId });
  if (!role) throw invalid('customRoleId', 'This role no longer exists.');
  return role;
}

export async function checkBranches(workspaceId: Types.ObjectId, ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length && (await Branch.countDocuments({ workspaceId, _id: { $in: unique } })) !== unique.length) throw invalid('branchIds', 'Choose branches from the list.');
}
