import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** A student came past: an ID card was scanned, or an attendance machine saw them. The register itself stays Attendance. */
const punchSchema = new Schema({
  workspaceId: workspaceIdField,
  studentId: { type: id, required: true },
  at: { type: Date, required: true },
  /** The day at the institute, YYYY-MM-DD. */
  day: { type: String, required: true },
  via: { type: String, enum: ['card', 'number', 'machine'], required: true },
  by: { type: String, default: '' },
});
punchSchema.plugin(tenantScoped);
// A machine may send the same record again.
punchSchema.index({ workspaceId: 1, studentId: 1, at: 1 }, { unique: true });
punchSchema.index({ workspaceId: 1, day: 1, at: -1 });
export const Punch = model('EduPunch', punchSchema);

/** A fingerprint, face or card machine that sends its records here (the "push" or ADMS mode of eSSL, ZKTeco and others). */
const machineSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 60 },
    serial: { type: String, required: true, unique: true },
    lastSeenAt: { type: Date, default: null },
    lastPunchAt: { type: Date, default: null },
    /** Numbers on the machine that belong to no student here. */
    unknown: { type: [String], default: [] },
  },
  { timestamps: true },
);
machineSchema.plugin(tenantScoped);
export type MachineDoc = HydratedDocument<InferSchemaType<typeof machineSchema>>;
export const Machine = model('EduMachine', machineSchema);
