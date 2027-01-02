import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;
/** written: in words or as photos of the page; a teacher gives the marks. */
export const QUESTION_KINDS = ['single', 'multiple', 'number', 'written'] as const;
/** Label of the PrivateFiles that are the question paper of a test. */
export const PAPER = 'paper';
export const LEVELS = ['easy', 'medium', 'hard'] as const;

/** What a question says and what is right. The same in the bank and inside a test. */
const content = {
  kind: { type: String, enum: QUESTION_KINDS, default: 'single' },
  text: { type: String, trim: true, maxlength: 5000, default: '' },
  options: { type: [String], default: [] },
  /** Places of the right options, from 0. */
  answer: { type: [Number], default: [] },
  /** Right value of a question answered with a number, and how far off still counts. */
  number: { type: Number, default: null },
  tolerance: { type: Number, default: 0, min: 0 },
  explanation: { type: String, trim: true, maxlength: 5000, default: '' },
  /** A PrivateFile that belongs to the question in the bank. */
  imageId: { type: id, default: null },
};

const questionSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    ...content,
    subjectId: { type: id, default: null },
    chapter: { type: String, trim: true, maxlength: 120, default: '' },
    level: { type: String, enum: LEVELS, default: 'medium' },
    /** Removed from the bank. Kept, because a test may still show its picture. */
    archivedAt: { type: Date, default: null },
    userId: { type: id, required: true },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
questionSchema.plugin(tenantScoped);
questionSchema.index({ workspaceId: 1, archivedAt: 1, subjectId: 1, chapter: 1 });
export type QuestionDoc = HydratedDocument<InferSchemaType<typeof questionSchema>>;
export const Question = model('EduQuestion', questionSchema);

/** A question as it stands in a test: a copy, so that a later change in the bank does not change a test somebody took. */
const itemSchema = new Schema({
  ...content,
  questionId: { type: id, default: null },
  marks: { type: Number, required: true, min: 0, max: 1000 },
  negative: { type: Number, default: 0, min: 0, max: 1000 },
  /** The question was wrong: everybody gets its marks. */
  bonus: { type: Boolean, default: false },
});

const quizSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** online: in the parent portal. omr: on paper, the sheets are read from photos. */
    mode: { type: String, enum: ['online', 'omr'], default: 'online' },
    /** omr only: the circles are filled in the portal, with the same clock as an online test. */
    onPhone: { type: Boolean, default: false },
    /** When the test is over and everything has marks, the result goes out by itself, with a message. */
    autoResult: { type: Boolean, default: false },
    batchIds: { type: [id], required: true },
    subjectId: { type: id, default: null },
    instructions: { type: String, trim: true, maxlength: 3000, default: '' },
    items: { type: [itemSchema], default: [] },
    opensAt: { type: Date, required: true },
    closesAt: { type: Date, required: true },
    minutes: { type: Number, required: true, min: 1, max: 600 },
    shuffle: { type: Boolean, default: true },
    /** now: the student sees the marks right after handing in, and the answers after the test has closed. later: all when the result is published. */
    show: { type: String, enum: ['now', 'later'], default: 'later' },
    publishedAt: { type: Date, default: null },
    /** Ranks and answers are out, and the marks stand with the other class tests. */
    resultsAt: { type: Date, default: null },
    userId: { type: id, required: true },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
quizSchema.plugin(tenantScoped);
quizSchema.index({ workspaceId: 1, batchIds: 1, opensAt: -1 });
quizSchema.index({ autoResult: 1, resultsAt: 1, closesAt: 1 });
export type QuizDoc = HydratedDocument<InferSchemaType<typeof quizSchema>>;
export const Quiz = model('EduQuiz', quizSchema);

/** One student's test. `answers`: id of the item -> { c: chosen places }, { n: number } or { t: text, f: files }. */
const attemptSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    quizId: { type: id, required: true },
    studentId: { type: id, required: true },
    batchId: { type: id, required: true },
    via: { type: String, enum: ['portal', 'omr'], default: 'portal' },
    answers: { type: Schema.Types.Mixed, default: {} },
    /** What the teacher gave for written answers: id of the item -> { m: marks, note }. */
    given: { type: Schema.Types.Mixed, default: {} },
    /** Written answers that have no marks yet. */
    toMark: { type: Number, default: 0 },
    startedAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    submittedAt: { type: Date, default: null },
    /** How often the student left the page of the test. A hint for the teacher, nothing more. */
    left: { type: Number, default: 0 },
    score: { type: Number, default: null },
    correct: { type: Number, default: 0 },
    wrong: { type: Number, default: 0 },
    blank: { type: Number, default: 0 },
  },
  { timestamps: true, minimize: false },
);
attemptSchema.plugin(tenantScoped);
attemptSchema.index({ workspaceId: 1, quizId: 1, studentId: 1 }, { unique: true });
attemptSchema.index({ workspaceId: 1, studentId: 1 });
export type AttemptDoc = HydratedDocument<InferSchemaType<typeof attemptSchema>>;
export const Attempt = model('EduQuizAttempt', attemptSchema);
