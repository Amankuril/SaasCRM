import type { Types } from 'mongoose';
import { byId, namesOf } from '../education/access.js';
import { Batch, Course, Enrolment, type BatchDoc } from '../education/education.model.js';
import { holidaysOf } from '../events/event.model.js';
import { addDays } from '../reminders/schedule.js';
import { Subject, TimetableChange } from './academics.model.js';

export interface ClassView {
  batchId: string;
  batch: string;
  course: string;
  day: string;
  start: string;
  end: string;
  subject: string;
  subjectId: string | null;
  teacherId: string | null;
  teacher: string;
  /** Someone stands in for this person. */
  insteadOf: string;
  room: string;
  state: 'normal' | 'cancelled' | 'changed' | 'extra' | 'holiday';
  note: string;
  changeId: string | null;
  /** Start of the regular class in the weekly timetable. */
  slotStart: string | null;
}
export const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

type TimetableBatch = Pick<BatchDoc, '_id' | 'name' | 'courseId' | 'teacherId' | 'branchId' | 'room' | 'slots' | 'cover' | 'startDate' | 'endDate'>;

/** Every class of these batches from one day to another: the weekly timetable with holidays, leave cover and changes of single days. */
export async function classesBetween(workspaceId: Types.ObjectId, list: TimetableBatch[], from: string, to: string): Promise<ClassView[]> {
  // Batches read without Mongoose defaults have no cover when they were saved before leave cover existed.
  const batches = list.map((b) => ({ _id: b._id, name: b.name, courseId: b.courseId, teacherId: b.teacherId, branchId: b.branchId, room: b.room ?? '', slots: b.slots ?? [], cover: b.cover ?? [], startDate: b.startDate, endDate: b.endDate }));
  const [changes, holiday, courses, subjects] = await Promise.all([
    TimetableChange.find({ workspaceId, batchId: { $in: batches.map((b) => b._id) }, day: { $gte: from, $lte: to } }).lean(),
    holidaysOf(workspaceId, from, to),
    Course.find({ workspaceId, _id: { $in: batches.map((b) => b.courseId) } }).select('name').lean(),
    Subject.find({ workspaceId }).select('name').lean(),
  ]);
  const names = await namesOf([...batches.flatMap((b) => [b.teacherId, ...b.slots.map((s) => s.teacherId), ...b.cover.map((c) => c.userId)]), ...changes.map((c) => c.teacherId)]);
  const [courseOf, subjectOf] = [byId(courses), byId(subjects)];
  const nameOf = (i: unknown) => (i ? (names.get(String(i)) ?? 'Former member') : '');
  const out: ClassView[] = [];
  for (const b of batches) {
    const mine = changes.filter((c) => c.batchId.equals(b._id));
    const base = { batchId: String(b._id), batch: b.name, course: courseOf.get(String(b.courseId))?.name ?? '' };
    const subject = (i: unknown) => ({ subjectId: i ? String(i) : null, subject: i ? (subjectOf.get(String(i))?.name ?? '') : '' });
    for (let day = from > b.startDate ? from : b.startDate; day <= to && (!b.endDate || day <= b.endDate); day = addDays(day, 1)) {
      const closed = holiday(day, b);
      for (const s of b.slots.filter((x) => x.day === weekdayOf(day))) {
        const regular = s.teacherId ?? b.teacherId ?? null;
        // Cover made by a change of one class is shown by that change, not for the whole day.
        const cover = regular ? b.cover.find((c) => !c.changeId && c.from <= day && c.to >= day && (c.forId ?? b.teacherId)?.equals(regular)) : undefined;
        const change = mine.find((c) => c.day === day && c.slotStart === s.start);
        const teacher = change?.teacherId ?? cover?.userId ?? regular;
        const swapped = !!regular && !!teacher && !teacher.equals(regular);
        out.push({
          ...base,
          ...subject(change?.subjectId ?? s.subjectId),
          day,
          start: change?.start ?? s.start,
          end: change?.end ?? s.end,
          teacherId: teacher ? String(teacher) : null,
          teacher: nameOf(teacher),
          insteadOf: swapped ? nameOf(regular) : '',
          room: change?.room || s.room || b.room,
          state: closed ? 'holiday' : change?.kind === 'cancelled' ? 'cancelled' : change || swapped ? 'changed' : 'normal',
          note: closed ?? change?.note ?? '',
          changeId: change ? String(change._id) : null,
          slotStart: s.start,
        });
      }
      for (const c of mine.filter((x) => x.day === day && x.kind === 'extra')) {
        const teacher = c.teacherId ?? b.teacherId ?? null;
        out.push({ ...base, ...subject(c.subjectId), day, start: c.start, end: c.end, teacherId: teacher ? String(teacher) : null, teacher: nameOf(teacher), insteadOf: '', room: c.room || b.room, state: 'extra', note: c.note, changeId: String(c._id), slotStart: null });
      }
    }
  }
  return out.sort((a, b) => a.day.localeCompare(b.day) || a.start.localeCompare(b.start) || a.batch.localeCompare(b.batch));
}

/** Batches a student is in now. */
export async function batchesOf(workspaceId: Types.ObjectId, studentId: Types.ObjectId): Promise<BatchDoc[]> {
  const ids = await Enrolment.distinct('batchId', { workspaceId, studentId, status: 'active', batchId: { $ne: null } });
  return Batch.find({ workspaceId, _id: { $in: ids }, status: 'active' });
}
