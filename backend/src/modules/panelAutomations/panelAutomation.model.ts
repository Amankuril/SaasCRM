import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** Everything is off until the owner switches it on. `since`: only what happens after that moment counts. */
const settingsSchema = new Schema(
  {
    workspaceId: { ...workspaceIdField, unique: true },
    leads: {
      assign: { enabled: { type: Boolean, default: false }, memberIds: { type: [id], default: [] } },
      welcome: { enabled: { type: Boolean, default: false } },
      callTask: { enabled: { type: Boolean, default: false }, minutes: { type: Number, default: 5, min: 1, max: 240 } },
      followUp: { enabled: { type: Boolean, default: false }, hours: { type: Number, default: 24, min: 24, max: 168 }, max: { type: Number, default: 3, min: 1, max: 3 }, /** Days after the enquiry, like 1, 3 and 7. Empty: every `hours`. */ days: { type: [Number], default: [] }, /** No answer to the last one: a call for the team. */ thenCall: { type: Boolean, default: false }, since: { type: Date, default: null } },
    },
    /** After a call was marked: call back later, no answer and wrong number set off the next step (calls.service). */
    calls: { enabled: { type: Boolean, default: false } },
    /** One message with the booking link when a lead reaches this pipeline stage. Empty stage = the panel's own (offers.service). */
    offer: { enabled: { type: Boolean, default: false }, stage: { type: String, default: '', maxlength: 40 } },
    /** Everyone is asked for a Google review, this many days after the admission or visit. `since`: the first day whose turn counts. */
    review: { enabled: { type: Boolean, default: false }, days: { type: Number, default: null, min: 0, max: 90 }, since: { type: String, default: null } },
    /** Education. Absence, attendance and birthdays (students.service). */
    students: {
      present: { enabled: { type: Boolean, default: false } },
      absence: { enabled: { type: Boolean, default: false }, days: { type: Number, default: 3, min: 2, max: 10 } },
      low: { enabled: { type: Boolean, default: false }, below: { type: Number, default: 75, min: 30, max: 95 } },
      report: { enabled: { type: Boolean, default: false } },
      birthday: { enabled: { type: Boolean, default: false } },
      /** The day before: homework not handed in, a paper of an exam, an event (schoolDay.service). */
      homework: { enabled: { type: Boolean, default: false } },
      exam: { enabled: { type: Boolean, default: false } },
      event: { enabled: { type: Boolean, default: false } },
      /** Library books: the day before, and once a week while late. */
      library: { enabled: { type: Boolean, default: false } },
      /** The last day the daily round was finished. */
      doneOn: { type: String, default: null },
    },
    /** Education. FEES, ATTENDANCE, RESULT… answered from the records (parentWords.service). off: keys switched off; extra: the institute's own words. */
    words: { enabled: { type: Boolean, default: false }, off: { type: [String], default: [] }, extra: { type: Schema.Types.Mixed, default: () => ({}) }, used: { type: Schema.Types.Mixed, default: () => ({}) } },
    noShow: { enabled: { type: Boolean, default: false }, since: { type: Date, default: null } },
    summary: { enabled: { type: Boolean, default: false }, hour: { type: Number, default: 21, min: 0, max: 23 }, phone: { type: String, default: '' } },
    /** No follow-ups and no-show messages between these times, in the workspace's timezone. */
    quiet: { start: { type: String, default: '20:00' }, end: { type: String, default: '09:00' } },
  },
  { timestamps: true, minimize: false },
);
settingsSchema.plugin(tenantScoped);
export type PanelAutomationDoc = HydratedDocument<InferSchemaType<typeof settingsSchema>>;
export const PanelAutomation = model('PanelAutomation', settingsSchema);

/** Where a new lead is in the automation. One for each contact, ever. */
const leadRunSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: id, ref: 'Contact', required: true },
    source: { type: String, default: '' },
    /** new: the first actions are still to do; waiting: follow-ups; done. */
    status: { type: String, enum: ['new', 'waiting', 'done'], default: 'new' },
    runAt: { type: Date, required: true },
    lockUntil: { type: Date, default: null },
    welcomeAt: { type: Date, default: null },
    followUps: { type: Number, default: 0 },
    stopReason: { type: String, default: '' },
  },
  { timestamps: true },
);
leadRunSchema.plugin(tenantScoped);
leadRunSchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
leadRunSchema.index({ status: 1, runAt: 1 });
export type LeadRunDoc = HydratedDocument<InferSchemaType<typeof leadRunSchema>>;
export const LeadRun = model('PanelLeadRun', leadRunSchema);

export const LOG_KINDS = ['assign', 'welcome', 'call_task', 'follow_up', 'no_show', 'summary', 'offer', 'review', 'absence', 'low_attendance', 'monthly_report', 'birthday', 'call_result', 'homework', 'exam', 'event', 'library'] as const;
export type LogKind = (typeof LOG_KINDS)[number];

/** One line for each action. Written before the action, so nothing happens twice; `key` is what it is about. */
const logSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    key: { type: String, required: true },
    kind: { type: String, enum: LOG_KINDS, required: true },
    contactId: { type: id, ref: 'Contact', default: null },
    status: { type: String, enum: ['waiting', 'running', 'done', 'skipped', 'failed'], default: 'running' },
    /** Only while waiting. */
    runAt: { type: Date, default: null },
    detail: { type: String, default: '', maxlength: 300 },
    /** Whether it should have been a WhatsApp message with this log's key. */
    message: { type: Boolean, default: false },
  },
  { timestamps: true },
);
logSchema.plugin(tenantScoped);
logSchema.index({ workspaceId: 1, key: 1 }, { unique: true });
logSchema.index({ workspaceId: 1, createdAt: -1 });
logSchema.index({ workspaceId: 1, status: 1, runAt: 1 });
logSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86_400 });
export type AutomationLogDoc = HydratedDocument<InferSchemaType<typeof logSchema>>;
export const AutomationLog = model('PanelAutomationLog', logSchema);
