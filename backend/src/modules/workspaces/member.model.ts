import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { ROLES } from '../roles.js';

const memberSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, enum: ROLES, required: true },
    /** A custom role (customRole.model): `role` is what it is based on, `allowed` its permissions. Null = the whole built-in role. */
    customRoleId: { type: Schema.Types.ObjectId, ref: 'CustomRole', default: null },
    allowed: { type: [String], default: null },
    /** Education: the branches this person works in. Empty = all. */
    branchIds: { type: [Schema.Types.ObjectId], default: [] },
    /** Education dashboard: the person's own order and hidden cards. */
    dashboard: { type: new Schema({ order: { type: [String], default: [] }, hidden: { type: [String], default: [] } }, { _id: false }), default: null },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // When this person last opened the workspace: decides which panel opens after login.
    lastUsedAt: { type: Date, default: null },
    joinedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

memberSchema.plugin(tenantScoped);
memberSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

export type MemberDoc = HydratedDocument<InferSchemaType<typeof memberSchema>>;
export const WorkspaceMember = model('WorkspaceMember', memberSchema);
