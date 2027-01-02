import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;
export const IMPORT_KINDS = ['leads', 'students', 'parents', 'staff', 'fees', 'attendance', 'marks', 'timetable'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Uploaded rows hold personal data: they are removed after this, and with them the undo. */
export const KEEP_DAYS = 30;

/** One uploaded file. Nothing reaches the real lists before someone has seen the preview and started it. */
const importSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    kind: { type: String, enum: IMPORT_KINDS, required: true },
    fileName: { type: String, required: true, maxlength: 200 },
    /** ai: read from a PDF or photo. */
    readBy: { type: String, enum: ['table', 'ai'], required: true },
    status: { type: String, enum: ['mapping', 'ready', 'running', 'done', 'failed', 'undoing', 'undone'], default: 'mapping' },
    columns: { type: [String], default: [] },
    /** Field -> column of the file. */
    mapping: { type: Schema.Types.Mixed, default: {} },
    options: { type: new Schema({ duplicates: { type: String, enum: ['skip', 'merge'], default: 'skip' }, branchId: { type: id, default: null }, courseId: { type: id, default: null }, batchId: { type: id, default: null }, assign: { type: [id], default: [] }, sendInvites: { type: Boolean, default: false } }, { _id: false }), default: () => ({}) },
    total: { type: Number, default: 0 },
    counts: { type: new Schema({ ok: { type: Number, default: 0 }, errors: { type: Number, default: 0 }, duplicates: { type: Number, default: 0 } }, { _id: false, suppressReservedKeysWarning: true }), default: () => ({}) },
    report: { type: new Schema({ created: { type: Number, default: 0 }, updated: { type: Number, default: 0 }, skipped: { type: Number, default: 0 }, failed: { type: Number, default: 0 } }, { _id: false }), default: () => ({}) },
    error: { type: String, default: null },
    userId: { type: id, required: true },
    userName: { type: String, required: true },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    undoneAt: { type: Date, default: null },
    undoneBy: { type: String, default: null },
    undoReport: { type: new Schema({ removed: Number, kept: Number }, { _id: false }), default: null },
  },
  { timestamps: true },
);
importSchema.plugin(tenantScoped);
importSchema.index({ workspaceId: 1, createdAt: -1 });
importSchema.index({ status: 1, updatedAt: 1 });
export type ImportDoc = HydratedDocument<InferSchemaType<typeof importSchema>>;
export const EduImport = model('EduImport', importSchema);

const rowSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    importId: { type: id, required: true },
    /** Row number in the file. */
    n: { type: Number, required: true },
    cells: { type: Schema.Types.Mixed, default: {} },
    /** Values corrected in the preview, by field. */
    fixed: { type: Schema.Types.Mixed, default: {} },
    /** Checked values, ready to save. */
    data: { type: Schema.Types.Mixed, default: null },
    state: { type: String, enum: ['ok', 'error', 'duplicate', 'empty'], default: 'ok' },
    /** Field -> what is wrong. */
    problems: { type: Schema.Types.Mixed, default: {} },
    duplicateOf: { type: String, default: null },
    outcome: { type: String, enum: ['created', 'updated', 'skipped', 'failed', null], default: null },
    message: { type: String, default: null },
    /** What this row made or changed, for the undo. */
    made: { type: Schema.Types.Mixed, default: null },
    undo: { type: String, enum: ['removed', 'kept', null], default: null },
    createdAt: { type: Date, default: () => new Date(), expires: KEEP_DAYS * 86_400 },
  },
  { minimize: false },
);
rowSchema.plugin(tenantScoped);
rowSchema.index({ workspaceId: 1, importId: 1, n: 1 }, { unique: true });
rowSchema.index({ workspaceId: 1, importId: 1, state: 1, n: 1 });
export type ImportRowDoc = HydratedDocument<InferSchemaType<typeof rowSchema>>;
export const EduImportRow = model('EduImportRow', rowSchema);
