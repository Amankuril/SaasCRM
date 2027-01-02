import { Schema, model, type HydratedDocument, type InferSchemaType } from 'mongoose';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';

const id = Schema.Types.ObjectId;

/** What has to be taught in a course, subject by subject. */
const chapterSchema = new Schema({
  workspaceId: workspaceIdField,
  courseId: { type: id, required: true },
  subjectId: { type: id, default: null },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  pos: { type: Number, required: true },
});
chapterSchema.plugin(tenantScoped);
chapterSchema.index({ workspaceId: 1, courseId: 1, subjectId: 1, pos: 1 });
export type ChapterDoc = HydratedDocument<InferSchemaType<typeof chapterSchema>>;
export const Chapter = model('EduChapter', chapterSchema);

export const CHAPTER_STATES = ['open', 'doing', 'done'] as const;
/** How far one batch is with a chapter. None = not started. */
const progressSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    batchId: { type: id, required: true },
    chapterId: { type: id, required: true },
    state: { type: String, enum: CHAPTER_STATES, default: 'open' },
    /** Should be finished by, YYYY-MM-DD. */
    dueOn: { type: String, default: null },
    doneOn: { type: String, default: null },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
progressSchema.plugin(tenantScoped);
progressSchema.index({ workspaceId: 1, batchId: 1, chapterId: 1 }, { unique: true });
export const ChapterProgress = model('EduChapterProgress', progressSchema);

/** A class on the internet: live at a time (Meet, Zoom, YouTube), its recording, or only a recording. */
const lectureSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    title: { type: String, required: true, trim: true, maxlength: 160 },
    subjectId: { type: id, default: null },
    chapter: { type: String, trim: true, maxlength: 160, default: '' },
    note: { type: String, trim: true, maxlength: 2000, default: '' },
    batchIds: { type: [id], required: true },
    /** Null = only a recording. */
    startsAt: { type: Date, default: null },
    minutes: { type: Number, default: 60, min: 5, max: 600 },
    joinUrl: { type: String, default: '' },
    videoUrl: { type: String, default: '' },
    userId: { type: id, required: true },
    by: { type: String, default: '' },
  },
  { timestamps: true },
);
lectureSchema.plugin(tenantScoped);
lectureSchema.index({ workspaceId: 1, batchIds: 1, startsAt: -1 });
export type LectureDoc = HydratedDocument<InferSchemaType<typeof lectureSchema>>;
export const Lecture = model('EduLecture', lectureSchema);

/** Who joined or watched, from the portal. */
const viewSchema = new Schema({ workspaceId: workspaceIdField, lectureId: { type: id, required: true }, studentId: { type: id, required: true }, joinedAt: { type: Date, default: null }, watchedAt: { type: Date, default: null }, times: { type: Number, default: 0 } });
viewSchema.plugin(tenantScoped);
viewSchema.index({ workspaceId: 1, lectureId: 1, studentId: 1 }, { unique: true });
export const LectureView = model('EduLectureView', viewSchema);
