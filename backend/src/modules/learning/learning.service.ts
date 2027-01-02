import type { Request, Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { Subject } from '../academics/academics.model.js';
import { batchesOf } from '../academics/timetable.service.js';
import { cardOf } from '../checkin/checkin.service.js';
import { byId } from '../education/access.js';
import type { BatchDoc } from '../education/education.model.js';
import { studentsIn, tellFamilies, whereToLook, portalUrl, type Told } from '../education/notify.service.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Chapter, ChapterProgress, Lecture, LectureView, type LectureDoc } from './learning.model.js';

/** The chapters of a batch, subject by subject, with how far it is. */
export async function syllabusOf(workspaceId: Types.ObjectId, batch: Pick<BatchDoc, '_id' | 'courseId'>) {
  const [chapters, progress] = await Promise.all([Chapter.find({ workspaceId, courseId: batch.courseId }).sort({ pos: 1 }).lean(), ChapterProgress.find({ workspaceId, batchId: batch._id }).lean()]);
  const names = byId(await Subject.find({ workspaceId, _id: { $in: chapters.map((c) => c.subjectId) } }).select('name').lean());
  const of = new Map(progress.map((p) => [String(p.chapterId), p]));
  const groups = new Map<string, { id: string | null; name: string; done: number; chapters: { id: string; name: string; state: 'open' | 'doing' | 'done'; dueOn: string | null; doneOn: string | null; by: string }[] }>();
  for (const c of chapters) {
    const key = String(c.subjectId ?? '');
    const g = groups.get(key) ?? { id: c.subjectId ? key : null, name: names.get(key)?.name ?? '', done: 0, chapters: [] };
    const p = of.get(String(c._id));
    if (p?.state === 'done') g.done++;
    g.chapters.push({ id: String(c._id), name: c.name, state: p?.state ?? 'open', dueOn: p?.dueOn ?? null, doneOn: p?.doneOn ?? null, by: p?.by ?? '' });
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function tellLecture(ws: WorkspaceDoc, l: LectureDoc, about: 'live' | 'recording'): Promise<Told> {
  const page = portalUrl(ws);
  const when = l.startsAt?.toLocaleString('en-IN', { timeZone: ws.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) ?? '';
  const values = { title: l.title, when, link: page ? `${page}/classes` : about === 'live' ? l.joinUrl || whereToLook(ws) : l.videoUrl };
  return tellFamilies(ws, await studentsIn(ws._id, l.batchIds), about === 'live' ? 'live_class' : 'class_recording', (s) => ({ ...values, student: s.name }), (s) => `edu-${about}:${l.id as string}:${about === 'live' ? l.startsAt!.getTime() : ''}:${s}`);
}

interface Person {
  workspaceId: Types.ObjectId;
  student: { _id: Types.ObjectId };
}
/** The link of a live class works from this many minutes before it. */
const DOORS = 15;

/** Syllabus, classes on the internet and the ID card in the family's portal. `child` checks who is asking. */
export function learningPortal(router: Router, one: string, child: (req: Request) => Promise<Person>): void {
  router.get(`${one}/card`, async (req, res) => {
    const { workspaceId, student } = await child(req);
    res.set('Cache-Control', 'private, no-store').json({ code: await cardOf(workspaceId, student._id) });
  });
  router.get(`${one}/syllabus`, async (req, res) => {
    const { workspaceId, student } = await child(req);
    const batches = await batchesOf(workspaceId, student._id);
    const list = await Promise.all(batches.map(async (b) => ({ id: b.id as string, name: b.name, subjects: (await syllabusOf(workspaceId, b)).map((s) => ({ name: s.name, done: s.done, chapters: s.chapters.map((c) => ({ id: c.id, name: c.name, state: c.state, doneOn: c.doneOn })) })) })));
    res.json({ batches: list.filter((b) => b.subjects.length) });
  });

  const mine = async (p: Person) => ({ workspaceId: p.workspaceId, batchIds: { $in: (await batchesOf(p.workspaceId, p.student._id)).map((b) => b._id) } });
  const open = (l: Pick<LectureDoc, 'startsAt' | 'minutes'>, now = Date.now()) => !!l.startsAt && now >= l.startsAt.getTime() - DOORS * 60_000 && now <= l.startsAt.getTime() + (l.minutes + 30) * 60_000;
  router.get(`${one}/classes`, async (req, res) => {
    const p = await child(req);
    const { workspaceId } = p;
    const docs = await Lecture.find({ ...(await mine(p)), workspaceId }).sort({ startsAt: -1, _id: -1 }).limit(200);
    const [subjects, seen] = await Promise.all([Subject.find({ workspaceId, _id: { $in: docs.map((d) => d.subjectId) } }).select('name').lean().then(byId), LectureView.find({ workspaceId, studentId: p.student._id, lectureId: { $in: docs.map((d) => d._id) } }).lean()]);
    const now = Date.now();
    res.json({
      now: new Date(now),
      classes: docs.flatMap((d) => {
        const over = !d.startsAt || d.startsAt.getTime() + d.minutes * 60_000 < now;
        // A past class without a recording has nothing to offer.
        if (over && !d.videoUrl && !open(d, now)) return [];
        return [{ id: d.id as string, title: d.title, subject: subjects.get(String(d.subjectId))?.name ?? '', chapter: d.chapter, note: d.note, startsAt: d.startsAt ?? null, minutes: d.minutes, live: open(d, now) && !!d.joinUrl, over, video: !!d.videoUrl, watched: seen.some((v) => v.lectureId.equals(d._id) && v.watchedAt) }];
      }),
    });
  });
  /** Gives the link, and notes that this student came. */
  router.post(`${one}/classes/:lectureId/open`, async (req, res) => {
    const { what } = parse(z.object({ what: z.enum(['join', 'watch']) }), req.body);
    const p = await child(req);
    const { workspaceId } = p;
    const doc = await Lecture.findOne({ ...(await mine(p)), workspaceId, _id: objectId(req.params.lectureId, 'Class') });
    if (!doc || (what === 'watch' && !doc.videoUrl)) throw notFound('Class not found.');
    if (what === 'join' && (!doc.joinUrl || !open(doc))) throw conflict('CLASS_CLOSED', 'This class can be joined from 15 minutes before it starts.');
    const now = new Date();
    const where = { workspaceId, lectureId: doc._id, studentId: p.student._id };
    const field = what === 'join' ? 'joinedAt' : 'watchedAt';
    const write = () => LectureView.updateOne(where, { $inc: { times: 1 } }, { upsert: true });
    await write().catch((err: { code?: number }) => {
      if (err.code === 11000) return write();
      throw err;
    });
    // The first time counts.
    await LectureView.updateOne({ ...where, [field]: null }, { $set: { [field]: now } });
    res.json({ url: what === 'join' ? doc.joinUrl : doc.videoUrl });
  });
}
