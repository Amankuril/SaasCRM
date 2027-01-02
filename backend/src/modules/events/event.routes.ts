import { Router, type Request } from 'express';
import { z } from 'zod';
import { enqueue } from '../../jobs/queue.js';
import { conflict, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { batchScope, byId, changed, daySchema, has, idSchema, invalid, isTeacher, today } from '../education/access.js';
import { Batch, Student, Test } from '../education/education.model.js';
import { checkBranch } from '../education/institute.routes.js';
import { Exam } from '../exams/exam.model.js';
import { addDays } from '../reminders/schedule.js';
import { EVENT_TYPES, EduEvent, EventGuest, Notice, type EventDoc, type NoticeDoc } from './event.model.js';
import { audienceOf, familiesOf } from './event.service.js';

/** Mounted at /education/events and /education/notices. The team reads; planning needs batches:manage. */
export const eventRouter = Router({ mergeParams: true });
export const noticeRouter = Router({ mergeParams: true });
eventRouter.use(requirePermission('students:view'));
noticeRouter.use(requirePermission('students:view'));
const manage = requirePermission('batches:manage');
const plans = (req: Request) => has(req, 'batches:manage');

type Scoped = { batchIds: { toString(): string }[]; branchId?: { toString(): string } | null };
/** A teacher sees what concerns their batches; people of certain branches see theirs. */
async function visible<T extends Scoped>(req: Request, rows: T[]): Promise<T[]> {
  const own = (req.membership!.branchIds ?? []).map(String);
  const mine = isTeacher(req) || own.length ? new Set((await Batch.distinct('_id', { ...batchScope(req), workspaceId: req.workspace!._id })).map(String)) : null;
  return rows.filter((r) => (!r.branchId || !own.length || own.includes(String(r.branchId))) && (!mine || !r.batchIds.length || r.batchIds.some((b) => mine.has(String(b)))));
}
async function checkTarget(req: Request, input: { batchIds?: string[] | undefined; branchId?: string | null | undefined }) {
  if (input.branchId) await checkBranch(req, input.branchId);
  if (input.batchIds?.length && (await Batch.countDocuments({ ...batchScope(req), workspaceId: req.workspace!._id, _id: { $in: input.batchIds } })) !== new Set(input.batchIds).size) throw invalid('batchIds', 'Choose batches from the list.');
}
const batchNames = async (req: Request, rows: Scoped[]) => byId(await Batch.find({ workspaceId: req.workspace!._id, _id: { $in: rows.flatMap((r) => r.batchIds) } }).select('name').lean());
const named = (names: Map<string, { name: string }>, r: Scoped) => r.batchIds.map((b) => ({ id: String(b), name: names.get(String(b))?.name ?? 'Batch' }));

async function eventViews(req: Request, rows: EventDoc[]) {
  const workspaceId = req.workspace!._id;
  const [names, guests] = await Promise.all([batchNames(req, rows), EventGuest.find({ workspaceId, eventId: { $in: rows.map((r) => r._id) } }).select('eventId invitedAt answer came').lean()]);
  return rows.map((e) => {
    const mine = guests.filter((g) => g.eventId.equals(e._id));
    return {
      id: e.id as string, title: e.title, type: e.type, from: e.from, to: e.to, start: e.start ?? null, end: e.end ?? null, place: e.place, text: e.text, batches: named(names, e), branchId: e.branchId ? String(e.branchId) : null, families: e.families, enquiries: e.enquiries, rsvp: e.rsvp, status: e.status, by: e.by,
      told: e.told ?? null,
      guests: { invited: mine.filter((g) => g.invitedAt).length, yes: mine.filter((g) => g.answer === 'yes').length, no: mine.filter((g) => g.answer === 'no').length, came: mine.filter((g) => g.came).length },
    };
  });
}

/** The calendar: events, holidays and the days of exam papers. Drafts only for those who plan. */
eventRouter.get('/', async (req, res) => {
  const q = parse(z.object({ from: daySchema.optional(), to: daySchema.optional() }), req.query);
  const from = q.from ?? `${today(req).slice(0, 7)}-01`;
  const to = q.to ?? addDays(from, 41);
  if (to < from || to > addDays(from, 400)) throw invalid('to', 'Choose up to a year.');
  const workspaceId = req.workspace!._id;
  const events = await visible(req, await EduEvent.find({ workspaceId, from: { $lte: to }, to: { $gte: from }, ...(plans(req) ? {} : { status: { $ne: 'draft' } }) }).sort({ from: 1, start: 1 }).limit(1000));
  const papers = await Test.find({ workspaceId, examId: { $ne: null }, day: { $gte: from, $lte: to } }).select('name examId batchId day start end room').sort({ day: 1, start: 1 }).lean();
  const [exams, batches] = await Promise.all([Exam.find({ workspaceId, _id: { $in: papers.map((p) => p.examId) }, ...(has(req, 'attendance:mark') ? {} : { status: { $ne: 'draft' } }) }).select('name status').lean(), Batch.find({ ...batchScope(req), workspaceId, _id: { $in: papers.map((p) => p.batchId) } }).select('name').lean()]);
  const [examOf, batchOf] = [byId(exams), byId(batches)];
  res.json({
    from,
    to,
    today: today(req),
    events: await eventViews(req, events),
    papers: papers.filter((p) => examOf.has(String(p.examId)) && batchOf.has(String(p.batchId))).map((p) => ({ id: String(p._id), examId: String(p.examId), name: p.name, batch: batchOf.get(String(p.batchId))!.name, day: p.day, start: p.start ?? null, end: p.end ?? null, room: p.room, draft: examOf.get(String(p.examId))!.status === 'draft' })),
  });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.');
const eventSchema = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(120),
  type: z.enum(EVENT_TYPES),
  from: daySchema,
  to: daySchema,
  start: time.nullable(),
  end: time.nullable(),
  place: z.string().trim().max(160),
  text: z.string().trim().max(4000),
  batchIds: z.array(idSchema).max(200),
  branchId: idSchema.nullable(),
  families: z.boolean(),
  enquiries: z.boolean(),
  rsvp: z.boolean(),
});
const checkEvent = (e: Pick<EventDoc, 'from' | 'to' | 'start' | 'end' | 'rsvp' | 'type' | 'families' | 'enquiries'>) => {
  if (e.to < e.from) throw invalid('to', 'The event must end after it starts.');
  if (e.start && e.end && e.from === e.to && e.end <= e.start) throw invalid('end', 'The event must end after it starts.');
  if (e.type === 'holiday' && e.rsvp) throw invalid('rsvp', 'A holiday needs no answer.');
  if (!e.families && !e.enquiries) throw invalid('families', 'Choose who it is for.');
};
async function loadEvent(req: Request): Promise<EventDoc> {
  const e = await EduEvent.findOne({ _id: objectId(req.params.eventId, 'Event'), workspaceId: req.workspace!._id, ...(plans(req) ? {} : { status: { $ne: 'draft' } }) });
  if (!e || !(await visible(req, [e])).length) throw notFound('Event not found.');
  return e;
}
const one = async (req: Request, e: EventDoc) => ({ event: (await eventViews(req, [e]))[0] });

eventRouter.post('/', manage, async (req, res) => {
  const input = parse(eventSchema.extend({ start: time.nullable().default(null), end: time.nullable().default(null), place: z.string().trim().max(160).default(''), text: z.string().trim().max(4000).default(''), batchIds: z.array(idSchema).max(200).default([]), branchId: idSchema.nullable().default(null), families: z.boolean().default(true), enquiries: z.boolean().default(false), rsvp: z.boolean().default(false) }), req.body);
  await checkTarget(req, input);
  const e = new EduEvent({ ...input, workspaceId: req.workspace!._id, by: req.user!.name });
  checkEvent(e);
  await e.save();
  changed(req);
  res.status(201).json(await one(req, e));
});
/** How many a message would go to, before anything is sent. */
eventRouter.get('/:eventId', async (req, res) => {
  const e = await loadEvent(req);
  const a = plans(req) ? await audienceOf(req.workspace!._id, e) : null;
  res.json({ ...(await one(req, e)), audience: a ? { families: a.families.length, enquiries: a.enquirers.length } : null });
});
eventRouter.patch('/:eventId', manage, async (req, res) => {
  const input = parse(eventSchema.partial(), req.body);
  const e = await loadEvent(req);
  if (e.status === 'cancelled') throw conflict('EVENT_CANCELLED', 'This event was cancelled.');
  await checkTarget(req, input);
  e.set(input);
  checkEvent(e);
  await e.save();
  changed(req);
  res.json(await one(req, e));
});
eventRouter.post('/:eventId/publish', manage, async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const e = await loadEvent(req);
  if (e.status === 'cancelled') throw conflict('EVENT_CANCELLED', 'This event was cancelled.');
  if (tell && e.to < today(req)) throw conflict('EVENT_OVER', 'This event is over, so nobody is told.');
  if (e.status === 'draft') {
    e.set({ status: 'published', publishedAt: new Date() });
    await e.save();
  }
  if (tell) await enqueue('edu.tell', { workspaceId: req.workspace!.id as string, kind: 'event', id: e.id as string });
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.event_published', targetType: 'event', targetId: e.id as string, metadata: { title: e.title, tell } });
  changed(req);
  res.json(await one(req, await loadEvent(req)));
});
eventRouter.post('/:eventId/cancel', manage, async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const e = await loadEvent(req);
  if (e.status !== 'published') throw conflict('NOT_PUBLISHED', 'Only a published event can be cancelled.');
  // Nobody hears about the end of something they were never told about.
  const known = e.rsvp ? !!(await EventGuest.exists({ workspaceId: e.workspaceId, eventId: e._id, invitedAt: { $ne: null } })) : !!e.told;
  e.set({ status: 'cancelled', cancelledAt: new Date(), told: null });
  await e.save();
  if (tell && known) await enqueue('edu.tell', { workspaceId: req.workspace!.id as string, kind: 'cancelled', id: e.id as string });
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.event_cancelled', targetType: 'event', targetId: e.id as string, metadata: { title: e.title, tell } });
  changed(req);
  res.json(await one(req, await loadEvent(req)));
});
eventRouter.delete('/:eventId', manage, async (req, res) => {
  const e = await loadEvent(req);
  if (e.status === 'published' && (e.told || (await EventGuest.exists({ workspaceId: e.workspaceId, eventId: e._id })))) throw conflict('EVENT_KNOWN', 'People already know about this event. Cancel it instead.');
  await EventGuest.deleteMany({ workspaceId: e.workspaceId, eventId: e._id });
  await EduEvent.deleteOne({ _id: e._id, workspaceId: e.workspaceId });
  changed(req);
  res.status(204).end();
});

// ---- Guests ----

eventRouter.get('/:eventId/guests', requirePermission('students:manage'), async (req, res) => {
  const e = await loadEvent(req);
  const workspaceId = req.workspace!._id;
  const guests = await EventGuest.find({ workspaceId, eventId: e._id }).limit(5000).lean();
  const ids = guests.map((g) => g.contactId);
  const [contacts, students] = await Promise.all([Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164').lean(), Student.find({ workspaceId, contactId: { $in: ids }, status: 'active' }).select('name contactId').lean()]);
  const contactOf = byId(contacts);
  res.json({
    guests: guests
      .map((g) => {
        const c = contactOf.get(String(g.contactId));
        return { contactId: String(g.contactId), name: c ? c.name || c.profileName || c.phoneE164 : 'Deleted contact', phone: c?.phoneE164 ?? '', students: students.filter((s) => s.contactId.equals(g.contactId)).map((s) => s.name), invitedAt: g.invitedAt ?? null, answer: g.answer ?? null, answeredAt: g.answeredAt ?? null, via: g.via ?? null, came: g.came ?? null };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});
/** Someone who registered at the desk or by phone. */
eventRouter.post('/:eventId/guests', requirePermission('students:manage'), async (req, res) => {
  const input = parse(z.object({ name: z.string().trim().max(120).default(''), phone: z.string().trim().min(5, 'Enter a phone number.').max(30) }), req.body);
  const e = await loadEvent(req);
  if (e.status === 'cancelled') throw conflict('EVENT_CANCELLED', 'This event was cancelled.');
  const workspace = req.workspace!;
  const phone = normalizePhone(input.phone, workspace.country);
  if (!phone) throw invalid('phone', 'Enter a valid phone number.');
  const contact = await findOrCreateContact(workspace._id, phone, 'manual');
  if (input.name && !contact.name) {
    contact.name = input.name;
    await contact.save();
  }
  await EventGuest.updateOne({ workspaceId: workspace._id, eventId: e._id, contactId: contact._id }, { $set: { answer: 'yes', answeredAt: new Date(), via: 'staff' } }, { upsert: true });
  changed(req);
  res.status(201).json({ contactId: contact.id as string });
});
eventRouter.patch('/:eventId/guests/:contactId', requirePermission('students:manage'), async (req, res) => {
  const input = parse(z.object({ answer: z.enum(['yes', 'no']).optional(), came: z.boolean().nullable().optional() }), req.body);
  const e = await loadEvent(req);
  if (input.came && e.from > today(req)) throw invalid('came', 'The event has not started yet.');
  const r = await EventGuest.updateOne({ workspaceId: req.workspace!._id, eventId: e._id, contactId: objectId(req.params.contactId, 'Guest') }, { $set: { ...(input.answer ? { answer: input.answer, answeredAt: new Date(), via: 'staff' } : {}), ...(input.came !== undefined ? { came: input.came } : {}) } });
  if (!r.matchedCount) throw notFound('Guest not found.');
  changed(req);
  res.json({ ok: true });
});

// ---- Notices to families ----

const noticeView = (names: Map<string, { name: string }>) => (n: NoticeDoc) => ({ id: n.id as string, title: n.title, text: n.text, batches: named(names, n), branchId: n.branchId ? String(n.branchId) : null, publishedAt: n.publishedAt ?? null, by: n.by, told: n.told ?? null, createdAt: n.createdAt });
noticeRouter.get('/', async (req, res) => {
  const rows = await visible(req, await Notice.find({ workspaceId: req.workspace!._id, ...(plans(req) ? {} : { publishedAt: { $ne: null } }) }).sort({ createdAt: -1 }).limit(200));
  res.json({ notices: rows.map(noticeView(await batchNames(req, rows))) });
});
const noticeSchema = z.object({ title: z.string().trim().min(1, 'Enter a title.').max(120), text: z.string().trim().min(1, 'Write the notice.').max(2000), batchIds: z.array(idSchema).max(200).default([]), branchId: idSchema.nullable().default(null) });
async function loadNotice(req: Request) {
  const n = await Notice.findOne({ _id: objectId(req.params.noticeId, 'Notice'), workspaceId: req.workspace!._id });
  if (!n || !(await visible(req, [n])).length) throw notFound('Notice not found.');
  return n;
}
noticeRouter.post('/', manage, async (req, res) => {
  const input = parse(noticeSchema, req.body);
  await checkTarget(req, input);
  const n = await Notice.create({ ...input, workspaceId: req.workspace!._id, by: req.user!.name });
  changed(req);
  res.status(201).json({ notice: noticeView(await batchNames(req, [n]))(n), families: (await familiesOf(req.workspace!._id, n)).length });
});
noticeRouter.get('/:noticeId', manage, async (req, res) => {
  const n = await loadNotice(req);
  res.json({ notice: noticeView(await batchNames(req, [n]))(n), families: (await familiesOf(req.workspace!._id, n)).length });
});
noticeRouter.patch('/:noticeId', manage, async (req, res) => {
  const input = parse(noticeSchema, req.body);
  const n = await loadNotice(req);
  if (n.told) throw conflict('NOTICE_SENT', 'This notice was already sent. Write a new one.');
  await checkTarget(req, input);
  n.set(input);
  await n.save();
  changed(req);
  res.json({ notice: noticeView(await batchNames(req, [n]))(n) });
});
/** Shows it in the portal; with `tell` every family also gets a message, once. */
noticeRouter.post('/:noticeId/publish', manage, async (req, res) => {
  const { tell } = parse(z.object({ tell: z.boolean().default(false) }), req.body);
  const n = await loadNotice(req);
  n.publishedAt ??= new Date();
  await n.save();
  if (tell) await enqueue('edu.tell', { workspaceId: req.workspace!.id as string, kind: 'notice', id: n.id as string });
  await audit(req, { workspaceId: req.workspace!._id, action: 'education.notice_published', targetType: 'notice', targetId: n.id as string, metadata: { title: n.title, tell } });
  changed(req);
  const now = await loadNotice(req);
  res.json({ notice: noticeView(await batchNames(req, [now]))(now) });
});
noticeRouter.delete('/:noticeId', manage, async (req, res) => {
  const n = await loadNotice(req);
  await Notice.deleteOne({ _id: n._id, workspaceId: n.workspaceId });
  changed(req);
  res.status(204).end();
});
