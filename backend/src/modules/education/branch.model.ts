import { Schema, model, type HydratedDocument, type InferSchemaType, type Types } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/**
 * A place the institute teaches at. Records from before branches existed have no branch: they belong
 * to the main one, so nothing had to be rewritten.
 */
const branchSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    address: { type: String, trim: true, maxlength: 500, default: '' },
    phone: { type: String, trim: true, maxlength: 30, default: '' },
    isMain: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
branchSchema.plugin(tenantScoped);
branchSchema.index({ workspaceId: 1, name: 1 }, { unique: true });
branchSchema.index({ workspaceId: 1, isMain: 1 }, { unique: true, partialFilterExpression: { isMain: true } });
export type BranchDoc = HydratedDocument<InferSchemaType<typeof branchSchema>>;
export const Branch = model('EduBranch', branchSchema);

/** All branches; the main one is made the first time. */
export async function listBranches(workspaceId: Types.ObjectId): Promise<BranchDoc[]> {
  const find = () => Branch.find({ workspaceId }).sort({ isMain: -1, name: 1 });
  const rows = await find();
  if (rows.some((b) => b.isMain)) return rows;
  await Branch.create({ workspaceId, name: 'Main Branch', isMain: true }).catch((err: { code?: number }) => {
    if (err.code !== 11000) throw err;
  });
  return find();
}

/** Filter for one branch. Records without a branch count for the main one. */
export async function inBranch(workspaceId: Types.ObjectId, id: string | undefined): Promise<Record<string, unknown>> {
  if (!id) return {};
  const branch = await Branch.findOne({ _id: id, workspaceId }).select('isMain').lean();
  return { branchId: branch?.isMain ? { $in: [null, branch._id] } : (branch?._id ?? 'none') };
}
