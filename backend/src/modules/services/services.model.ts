import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

/** Reception, transport, library and hostel of a school. Money is in the currency's smallest unit, days are YYYY-MM-DD. */
const id = Schema.Types.ObjectId;
const text = (maxlength: number) => ({ type: String, trim: true, maxlength, default: '' });
/** Null = the main branch. */
const branchId = { type: id, ref: 'EduBranch', default: null };
/** Set while a place or book is taken, so the same student never has two. */
const liveKey = { type: String };
const oneLive = { unique: true, partialFilterExpression: { liveKey: { $type: 'string' } } } as const;

// ---- Reception ----

const visitorSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: Number, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, default: null },
    /** Whom they came to meet. */
    toMeet: text(120),
    purpose: { type: String, enum: ['admission', 'meeting', 'parent', 'delivery', 'interview', 'other'], default: 'other' },
    people: { type: Number, default: 1, min: 1, max: 100 },
    note: text(500),
    day: { type: String, required: true },
    inAt: { type: Date, required: true },
    outAt: { type: Date, default: null },
    enquiryId: { type: id, ref: 'EduEnquiry', default: null },
    branchId,
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
visitorSchema.plugin(tenantScoped);
visitorSchema.index({ workspaceId: 1, day: -1, inAt: -1 });
visitorSchema.index({ workspaceId: 1, phone: 1 });
export type VisitorDoc = HydratedDocument<InferSchemaType<typeof visitorSchema>>;
export const Visitor = model('SvcVisitor', visitorSchema);

// ---- Transport ----

const vehicleSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    number: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 },
    kind: { type: String, enum: ['bus', 'van', 'auto', 'other'], default: 'bus' },
    seats: { type: Number, required: true, min: 1, max: 200 },
    driverName: text(120),
    driverPhone: { type: String, default: null },
    helperName: text(120),
    helperPhone: { type: String, default: null },
    /** Papers that run out. */
    insuranceTill: { type: String, default: null },
    fitnessTill: { type: String, default: null },
    active: { type: Boolean, default: true },
    branchId,
  },
  { timestamps: true },
);
vehicleSchema.plugin(tenantScoped);
vehicleSchema.index({ workspaceId: 1, number: 1 }, { unique: true });
export type VehicleDoc = HydratedDocument<InferSchemaType<typeof vehicleSchema>>;
export const Vehicle = model('SvcVehicle', vehicleSchema);

const routeSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 80 },
    vehicleId: { type: id, ref: 'SvcVehicle', default: null },
    /** In the order of the morning. fee = for one month. */
    stops: { type: [new Schema({ name: { type: String, required: true, trim: true, maxlength: 80 }, pickup: { type: String, default: null }, drop: { type: String, default: null }, fee: { type: Number, default: 0, min: 0 } })], default: [] },
    /** What families were told about this route, newest last. */
    notices: { type: [new Schema({ at: { type: Date, required: true }, text: { type: String, required: true, maxlength: 500 }, by: { type: String, default: '' }, sent: { type: Number, default: 0 }, failed: { type: Number, default: 0 }, reason: { type: String, default: null } })], default: [] },
    active: { type: Boolean, default: true },
    branchId,
  },
  { timestamps: true },
);
routeSchema.plugin(tenantScoped);
routeSchema.index({ workspaceId: 1, name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
export type RouteDoc = HydratedDocument<InferSchemaType<typeof routeSchema>>;
export const TransportRoute = model('SvcRoute', routeSchema);

const riderSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    studentId: { type: id, ref: 'EduStudent', required: true },
    routeId: { type: id, ref: 'SvcRoute', required: true },
    stopId: { type: id, required: true },
    from: { type: String, required: true },
    to: { type: String, default: null },
    liveKey,
  },
  { timestamps: true },
);
riderSchema.plugin(tenantScoped);
riderSchema.index({ workspaceId: 1, liveKey: 1 }, oneLive);
riderSchema.index({ workspaceId: 1, routeId: 1, to: 1 });
riderSchema.index({ workspaceId: 1, studentId: 1 });
export type RiderDoc = HydratedDocument<InferSchemaType<typeof riderSchema>>;
export const Rider = model('SvcRider', riderSchema);

// ---- Library ----

const bookSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 200 },
    author: text(160),
    isbn: text(20),
    category: text(60),
    shelf: text(40),
    copies: { type: Number, required: true, min: 1, max: 10_000 },
    /** Copies lent out. Checked and written in one step, so a book is never lent more often than it exists. */
    out: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    branchId,
  },
  { timestamps: true },
);
bookSchema.plugin(tenantScoped);
bookSchema.index({ workspaceId: 1, active: 1, title: 1 });
export type BookDoc = HydratedDocument<InferSchemaType<typeof bookSchema>>;
export const Book = model('SvcBook', bookSchema);

const loanSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    bookId: { type: id, ref: 'SvcBook', required: true },
    studentId: { type: id, ref: 'EduStudent', required: true },
    issuedOn: { type: String, required: true },
    dueOn: { type: String, required: true },
    renewals: { type: Number, default: 0 },
    returnedOn: { type: String, default: null },
    /** Came back, or was lost and is gone for good. */
    lost: { type: Boolean, default: false },
    fine: { type: Number, default: 0, min: 0 },
    /** none: nothing to pay; billed: on a bill of the student; waived: let off, with the reason. */
    fineState: { type: String, enum: ['none', 'billed', 'waived'], default: 'none' },
    fineNote: text(300),
    invoiceId: { type: id, default: null },
    remindedOn: { type: String, default: null },
    /** book + student while it is out. */
    liveKey,
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
loanSchema.plugin(tenantScoped);
loanSchema.index({ workspaceId: 1, liveKey: 1 }, oneLive);
loanSchema.index({ workspaceId: 1, returnedOn: 1, dueOn: 1 });
loanSchema.index({ workspaceId: 1, studentId: 1, returnedOn: 1 });
export type LoanDoc = HydratedDocument<InferSchemaType<typeof loanSchema>>;
export const Loan = model('SvcLoan', loanSchema);

// ---- Hostel ----

const roomSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 40 },
    block: text(60),
    kind: { type: String, enum: ['any', 'boys', 'girls'], default: 'any' },
    beds: { type: Number, required: true, min: 1, max: 200 },
    /** For one month and one student. */
    fee: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    branchId,
  },
  { timestamps: true },
);
roomSchema.plugin(tenantScoped);
roomSchema.index({ workspaceId: 1, block: 1, name: 1 }, { unique: true });
export type RoomDoc = HydratedDocument<InferSchemaType<typeof roomSchema>>;
export const HostelRoom = model('SvcHostelRoom', roomSchema);

const staySchema = new Schema(
  {
    workspaceId: workspaceIdField,
    studentId: { type: id, ref: 'EduStudent', required: true },
    roomId: { type: id, ref: 'SvcHostelRoom', required: true },
    from: { type: String, required: true },
    to: { type: String, default: null },
    liveKey,
  },
  { timestamps: true },
);
staySchema.plugin(tenantScoped);
staySchema.index({ workspaceId: 1, liveKey: 1 }, oneLive);
staySchema.index({ workspaceId: 1, roomId: 1, to: 1 });
staySchema.index({ workspaceId: 1, studentId: 1 });
export const HostelStay = model('SvcHostelStay', staySchema);

export const ROLL = ['present', 'absent', 'leave'] as const;
/** The evening roll call: one line for each student and day. */
const rollSchema = new Schema({ workspaceId: workspaceIdField, studentId: { type: id, ref: 'EduStudent', required: true }, day: { type: String, required: true }, status: { type: String, enum: ROLL, required: true }, by: { type: String, default: '' } }, { timestamps: true });
rollSchema.plugin(tenantScoped);
rollSchema.index({ workspaceId: 1, day: 1, studentId: 1 }, { unique: true });
rollSchema.index({ workspaceId: 1, studentId: 1 });
export const HostelRoll = model('SvcHostelRoll', rollSchema);
