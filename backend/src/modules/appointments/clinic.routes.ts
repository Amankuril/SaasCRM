import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePanel, requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { findOrCreateContact, normalizePhone } from '../contacts/contact.service.js';
import { MessageTemplate } from '../templates/template.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { teachersForParent } from '../education/bookingLeads.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { BlockedSlot, ClinicService, Doctor, SERVICE_KINDS, type BookingSettingsDoc } from './clinic.model.js';
import { addToCalendarUrl, bookSlot, BY_CUSTOMER, cancelBooking, notifyCustomer, notOpen, pastCutoff, rescheduleTo } from './booking.service.js';
import { bookingAccess, manageToken, sendCode, verifyCode } from './bookingAccess.service.js';
import { bookingsDuring, offerNewTime, OPEN } from './bookingOffer.service.js';
import { canPayOnline, startPayment } from './bookingPayment.service.js';
import { BOOKING_LANGUAGES, languageOf } from './bookingText.js';
import { whenLabel } from './clinic.service.js';
import { applyOldSettings, oldSettingsOf, reminderChoices, reminderFlowOf } from './reminderFlow.service.js';
import { bookingSettings, freeSlots, localTime } from './slots.js';

const id = z.string().regex(/^[a-f0-9]{24}$/);
const hhmm = z.string().regex(/^(\d{2}:\d{2})?$/, 'Use HH:MM.');
const hoursSchema = z.object({ days: z.array(z.number().int().min(0).max(6)).max(7), start: hhmm, end: hhmm, breakStart: hhmm.default(''), breakEnd: hhmm.default('') });
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.');

// ---------------------------------------------------------------------------
// Staff: /api/workspaces/:workspaceId/clinic
// ---------------------------------------------------------------------------

export const clinicRouter = Router({ mergeParams: true });
const read = requirePermission('workspace:read');
const manage = requirePermission('calling:manage');

clinicRouter.get('/', read, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const [settings, flow, doctors, services, blocked, payOnline] = await Promise.all([
    bookingSettings(workspaceId),
    reminderFlowOf(workspaceId),
    Doctor.find({ workspaceId }).sort({ name: 1 }).lean(),
    ClinicService.find({ workspaceId }).sort({ name: 1 }).lean(),
    BlockedSlot.find({ workspaceId, to: { $gte: new Date() } }).sort({ from: 1 }).limit(200).lean(),
    canPayOnline(workspaceId),
  ]);
  res.json({
    settings: {
      bookingEnabled: settings.bookingEnabled,
      requireApproval: settings.requireApproval,
      hours: settings.hours,
      slotMinutes: settings.slotMinutes,
      noticeMinutes: settings.noticeMinutes,
      maxDaysAhead: settings.maxDaysAhead,
      parallel: settings.parallel,
      intro: settings.intro,
      address: settings.address,
      changeCutoffMinutes: settings.changeCutoffMinutes ?? 0,
      language: languageOf(settings.language),
      chatKeywords: settings.chatKeywords !== false,
      /** Razorpay is connected, so a paid service can be paid while booking. */
      payOnline,
      ...oldSettingsOf(flow),
      statusMap: settings.statusMap,
      bookingUrl: `${env.APP_URL.replace(/\/$/, '')}/book/${workspaceId}`,
    },
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name, specialty: d.specialty, branch: d.branch, hours: d.hours ?? null, active: d.active, ...(req.workspace!.panel !== 'general' ? { userId: d.userId ? String(d.userId) : null } : {}) })),
    services: services.map((s) => ({ id: String(s._id), name: s.name, durationMinutes: s.durationMinutes, price: s.price, doctorIds: s.doctorIds.map(String), bookable: s.bookable, active: s.active, kind: s.kind ?? 'other', onlinePayment: !!s.onlinePayment })),
    blocked: blocked.map((b) => ({ id: String(b._id), doctorId: b.doctorId ? String(b.doctorId) : null, from: b.from, to: b.to, reason: b.reason })),
  });
});

const settingsSchema = z.object({
  bookingEnabled: z.boolean(),
  requireApproval: z.boolean(),
  hours: hoursSchema,
  slotMinutes: z.number().int().min(5).max(240),
  noticeMinutes: z.number().int().min(0).max(7 * 24 * 60),
  maxDaysAhead: z.number().int().min(1).max(180),
  parallel: z.number().int().min(1).max(50),
  intro: z.string().trim().max(500),
  address: z.string().trim().max(300),
  changeCutoffMinutes: z.number().int().min(0).max(7 * 24 * 60),
  language: z.enum(BOOKING_LANGUAGES),
  chatKeywords: z.boolean(),
  reminder24h: z.object({ enabled: z.boolean(), templateId: id.nullable() }),
  reminder2h: z.object({ enabled: z.boolean(), templateId: id.nullable() }),
  confirmation: z.object({ enabled: z.boolean(), templateId: id.nullable() }),
  statusMap: z.object({ booked: z.string().trim().max(60), completed: z.string().trim().max(60), noShow: z.string().trim().max(60), cancelled: z.string().trim().max(60) }),
}).partial();

clinicRouter.put('/settings', manage, async (req, res) => {
  const body = parse(settingsSchema, req.body);
  const workspaceId = req.workspace!._id;
  for (const k of ['reminder24h', 'reminder2h', 'confirmation'] as const) {
    const r = body[k];
    if (k !== 'confirmation' && r?.enabled && !r.templateId) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [`${k}.templateId`]: ['Choose an approved template.'] });
    if (r?.templateId && !(await MessageTemplate.exists({ _id: r.templateId, workspaceId }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [`${k}.templateId`]: ['Template not found.'] });
  }
  const s = await bookingSettings(workspaceId);
  s.set(body);
  await s.save();
  await applyOldSettings(workspaceId, body);
  await audit(req, { workspaceId, action: 'rmdialer.clinic_settings_updated' });
  res.json({ ok: true });
});

const doctorSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(100), specialty: z.string().trim().max(100).default(''), branch: z.string().trim().max(100).default(''), hours: hoursSchema.nullable().default(null), active: z.boolean().default(true) });
const linkSchema = z.object({ userId: id.nullable() });
const serviceSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), durationMinutes: z.number().int().min(5).max(600).default(30), price: z.number().min(0).nullable().default(null), doctorIds: z.array(id).max(100).default([]), bookable: z.boolean().default(true), active: z.boolean().default(true), kind: z.enum(SERVICE_KINDS).optional(), onlinePayment: z.boolean().optional() });
const blockSchema = z.object({ doctorId: id.nullable().default(null), from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }), reason: z.string().trim().max(200).default('') }).refine((b) => new Date(b.to) > new Date(b.from), { message: 'End must be after the start.', path: ['to'] });

for (const [path, Model, schema] of [
  ['doctors', Doctor, doctorSchema],
  ['services', ClinicService, serviceSchema],
  ['blocked', BlockedSlot, blockSchema],
] as const) {
  clinicRouter.post(`/${path}`, manage, async (req, res) => {
    const body = parse(schema as z.ZodTypeAny, req.body) as Record<string, unknown>;
    const doc = await (Model as typeof Doctor).create({ ...body, workspaceId: req.workspace!._id });
    // A leave or holiday over existing bookings: the team has to tell these customers.
    const affected = path === 'blocked' ? (await bookingsDuring(req.workspace!._id, { doctorId: (body.doctorId as string | null) ?? null, from: new Date(body.from as string), to: new Date(body.to as string) })).length : undefined;
    res.status(201).json({ id: String(doc._id), ...(affected === undefined ? {} : { affected }) });
  });
  if (path !== 'blocked') {
    clinicRouter.put(`/${path}/:id`, manage, async (req, res) => {
      const body = parse(schema as z.ZodTypeAny, req.body) as Record<string, unknown>;
      const r = await (Model as typeof Doctor).updateOne({ _id: objectId(req.params.id, 'Item'), workspaceId: req.workspace!._id }, { $set: body });
      if (!r.matchedCount) throw notFound();
      res.json({ ok: true });
    });
  }
  clinicRouter.delete(`/${path}/:id`, manage, async (req, res) => {
    const r = await (Model as typeof Doctor).deleteOne({ _id: objectId(req.params.id, 'Item'), workspaceId: req.workspace!._id });
    if (!r.deletedCount) throw notFound();
    res.status(204).end();
  });
}

/** Which team member is this doctor (they then see their patients) or teacher (parents can then book a meeting with them). */
clinicRouter.put('/doctors/:id/login', requirePanel('clinic', 'education'), requirePermission('members:manage'), async (req, res) => {
  const { userId } = parse(linkSchema, req.body);
  const workspaceId = req.workspace!._id;
  const role = req.workspace!.panel === 'education' ? 'teacher' : 'doctor';
  if (userId && !(await WorkspaceMember.exists({ workspaceId, userId, role: { $in: [role, 'owner'] } }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { userId: [`Choose a team member with the ${role === 'teacher' ? 'Teacher' : 'Doctor'} role.`] });
  const doctorId = objectId(req.params.id, 'Doctor');
  const r = await Doctor.updateOne({ _id: doctorId, workspaceId }, { $set: { userId } });
  if (!r.matchedCount) throw notFound('Doctor not found.');
  await audit(req, { workspaceId, action: role === 'teacher' ? 'booking.teacher_login_changed' : 'clinic.doctor_login_changed', targetType: 'doctor', targetId: String(doctorId), metadata: { userId } });
  publish(String(workspaceId), { type: 'panel.changed' });
  res.json({ ok: true });
});

clinicRouter.get('/slots', read, async (req, res) => {
  const q = parse(z.object({ date: dateSchema, serviceId: id.optional(), doctorId: id.optional(), durationMinutes: z.coerce.number().int().min(5).max(600).optional() }), req.query);
  // Staff may book inside the notice period.
  res.json({ slots: await freeSlots(req.workspace!._id, req.workspace!.timezone, q, new Date(Date.now() - 7 * 24 * 3_600_000)).then((s) => s.filter((x) => new Date(x.startAt) > new Date())) });
});

/** Front desk: today's list by doctor. */
clinicRouter.get('/today', read, async (req, res) => {
  const q = parse(z.object({ date: dateSchema.optional() }), req.query);
  const workspaceId = req.workspace!._id;
  const tz = req.workspace!.timezone;
  const date = q.date ?? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const from = localTime(date, '00:00', tz);
  const to = new Date(from.getTime() + 86_400_000);
  const items = await Appointment.find({ workspaceId, startAt: { $gte: from, $lt: to } }).sort({ startAt: 1 }).lean();
  const [contacts, doctors, flow] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: items.map((a) => a.contactId) } }).select('name profileName phoneE164 rm.status').lean(),
    Doctor.find({ workspaceId }).select('name').lean(),
    reminderFlowOf(workspaceId),
  ]);
  const reminders = await Promise.all(items.map((a) => reminderTimes(workspaceId, a, flow)));
  res.json({
    date,
    items: items.map((a, i) => {
      const c = contacts.find((x) => String(x._id) === String(a.contactId));
      return { id: String(a._id), name: c ? c.name || c.profileName || c.phoneE164 : 'Unknown', phone: c?.phoneE164 ?? null, contactId: String(a.contactId), leadStatus: c?.rm?.status ?? null, service: a.service, startAt: a.startAt, durationMinutes: a.durationMinutes, status: a.status, source: a.source, reply: a.reply, doctorId: a.doctorId ? String(a.doctorId) : null, doctor: doctors.find((d) => String(d._id) === String(a.doctorId))?.name ?? null, payment: a.payment ? { status: a.payment.status, amount: a.payment.amount, currency: a.payment.currency } : null, rescheduledFrom: a.rescheduledFrom ?? null, notes: a.notes, reminders: reminders[i] };
    }),
  });
});

/** Bookings that fall in a leave or holiday and still have to be moved. */
clinicRouter.get('/affected', read, async (req, res) => {
  const q = parse(z.object({ doctorId: id.optional(), from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) }), req.query);
  const workspaceId = req.workspace!._id;
  const rows = await bookingsDuring(workspaceId, { doctorId: q.doctorId ?? null, from: new Date(q.from), to: new Date(q.to) });
  const [contacts, doctors] = await Promise.all([Contact.find({ workspaceId, _id: { $in: rows.map((a) => a.contactId) } }).select('name profileName phoneE164').lean(), Doctor.find({ workspaceId }).select('name').lean()]);
  res.json({
    items: rows.map((a) => {
      const c = contacts.find((x) => String(x._id) === String(a.contactId));
      return { id: a.id as string, contactId: String(a.contactId), name: c ? c.name || c.profileName || c.phoneE164 : 'Unknown', phone: c?.phoneE164 ?? null, service: a.service, startAt: a.startAt, doctor: doctors.find((d) => String(d._id) === String(a.doctorId))?.name ?? null };
    }),
  });
});

/** Sends "please choose a new time" on WhatsApp, and says for each customer whether it went out. */
clinicRouter.post('/offers', requirePermission('contacts:manage'), async (req, res) => {
  const body = parse(z.object({ ids: z.array(id).min(1).max(100), why: z.enum(['leave', 'no_show']) }), req.body);
  const workspaceId = req.workspace!._id;
  const rows = await Appointment.find({ workspaceId, _id: { $in: body.ids }, ...(body.why === 'leave' ? { status: { $in: [...OPEN] }, startAt: { $gt: new Date() } } : { status: 'no_show' }) });
  const results: { id: string; sent: boolean; reason?: string }[] = [];
  for (const ref of body.ids) {
    const appt = rows.find((a) => String(a._id) === ref);
    results.push({ id: ref, ...(appt ? await offerNewTime(req.workspace!, appt, body.why) : { sent: false, reason: 'This booking was changed in the meantime.' }) });
  }
  await audit(req, { workspaceId, action: 'booking.new_time_offered', metadata: { why: body.why, sent: results.filter((r) => r.sent).length, notSent: results.filter((r) => !r.sent).length } });
  res.json({ results });
});

clinicRouter.get('/report', read, async (req, res) => {
  const q = parse(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
  const workspaceId = req.workspace!._id;
  const from = new Date(Date.now() - q.days * 86_400_000);
  const match = { workspaceId, startAt: { $gte: from, $lte: new Date() } };
  const [byStatus, bySource, byDoctor, byService] = await Promise.all([
    Appointment.aggregate<{ _id: string; n: number }>([{ $match: match }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Appointment.aggregate<{ _id: string; n: number }>([{ $match: { workspaceId, createdAt: { $gte: from } } }, { $group: { _id: '$source', n: { $sum: 1 } } }]),
    Appointment.aggregate<{ _id: Types.ObjectId | null; n: number; done: number; noShow: number }>([{ $match: match }, { $group: { _id: '$doctorId', n: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } }, noShow: { $sum: { $cond: [{ $eq: ['$status', 'no_show'] }, 1, 0] } } } }]),
    Appointment.aggregate<{ _id: string; n: number; done: number }>([{ $match: match }, { $group: { _id: '$service', n: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } } } }, { $sort: { n: -1 } }, { $limit: 20 }]),
  ]);
  const doctors = await Doctor.find({ workspaceId }).select('name').lean();
  const total = byStatus.reduce((s, x) => s + x.n, 0);
  const count = (k: string) => byStatus.find((x) => x._id === k)?.n ?? 0;
  const ended = count('completed') + count('no_show');
  res.json({
    total,
    completed: count('completed'),
    noShow: count('no_show'),
    cancelled: count('cancelled'),
    showRate: ended ? count('completed') / ended : null,
    byStatus: byStatus.map((x) => ({ status: x._id, count: x.n })),
    bySource: bySource.map((x) => ({ source: x._id, count: x.n })),
    byDoctor: byDoctor.map((x) => ({ doctor: doctors.find((d) => String(d._id) === String(x._id))?.name ?? 'Any doctor', count: x.n, completed: x.done, noShow: x.noShow })),
    byService: byService.map((x) => ({ service: x._id, count: x.n, completed: x.done })),
  });
});

// ---------------------------------------------------------------------------
// Public booking page: /api/public/book/:workspaceId
// ---------------------------------------------------------------------------

export const bookingRouter = Router();

const hits = new Map<string, number[]>();
/** Each kind of request has its own count: looking at many days must not stop the booking. */
function limit(req: Request, kind: string, max: number) {
  const key = `${kind}:${req.ip}:${req.params.workspaceId}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= max) throw new AppError(429, 'RATE_LIMITED', 'Too many tries. Please wait a few minutes or call us.');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

/** The business, also when it takes no new bookings: existing ones can still be seen and cancelled. */
async function business(req: Request) {
  const raw = String(req.params.workspaceId ?? '');
  if (!Types.ObjectId.isValid(raw)) throw notFound('This booking page does not exist.');
  const workspaceId = new Types.ObjectId(raw);
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace || workspace.status === 'suspended') throw notFound('This booking page does not exist.');
  return { workspace, settings: await bookingSettings(workspaceId), workspaceId };
}

async function openClinic(req: Request) {
  const found = await business(req);
  if (!found.settings.bookingEnabled) throw notFound('Online booking is not open right now.');
  return found;
}

/** What anyone may know about the business. */
const publicInfo = (workspace: WorkspaceDoc, settings: BookingSettingsDoc, conn: Awaited<ReturnType<typeof getConnection>>) => ({
  name: workspace.name,
  intro: settings.intro,
  address: settings.address,
  timezone: workspace.timezone,
  maxDaysAhead: settings.maxDaysAhead,
  openDays: settings.hours.days,
  panel: workspace.panel ?? 'general',
  logoUrl: workspace.logoUrl ?? null,
  language: languageOf(settings.language),
  changeCutoffMinutes: settings.changeCutoffMinutes ?? 0,
  whatsapp: conn?.status === 'connected' ? (conn.displayPhoneNumber ?? null) : null,
});

const phoneOf = (raw: string, country: string | null | undefined): string => {
  const phone = normalizePhone(raw, country ?? 'IN');
  if (!phone) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { phone: ['Enter a valid mobile number.'] });
  return phone;
};
const phoneInput = z.string().trim().min(8, 'Enter your mobile number.').max(20);

/** When the reminders of a booking will go out. */
async function reminderTimes(workspaceId: Types.ObjectId, appt: Pick<AppointmentDoc, 'status' | 'startAt'> & { reminders?: { key: string }[] | null }, flow?: Awaited<ReturnType<typeof reminderFlowOf>>) {
  if (!['scheduled', 'confirmed'].includes(appt.status)) return [];
  return reminderChoices(flow ?? (await reminderFlowOf(workspaceId)))
    .filter((r) => !appt.reminders || appt.reminders.some((x) => x.key === r.key))
    .map((r) => ({ minutes: r.minutes, at: new Date(appt.startAt.getTime() - r.minutes * 60_000) }))
    .filter((r) => r.at.getTime() > Date.now());
}

bookingRouter.get('/:workspaceId', async (req, res) => {
  const { workspace, settings, workspaceId } = await openClinic(req);
  const [conn, payOnline] = await Promise.all([getConnection(workspaceId), canPayOnline(workspaceId)]);
  const [flow, doctors, services] = await Promise.all([reminderFlowOf(workspaceId), Doctor.find({ workspaceId, active: true }).sort({ name: 1 }).lean(), ClinicService.find({ workspaceId, active: true, bookable: true }).sort({ name: 1 }).lean()]);
  res.json({
    reminders: reminderChoices(flow),
    clinic: publicInfo(workspace, settings, conn),
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name, specialty: d.specialty })),
    services: services.map((s) => ({ id: String(s._id), name: s.name, durationMinutes: s.durationMinutes, price: s.price, doctorIds: s.doctorIds.map(String), parentsOnly: s.kind === 'parent_meeting', payOnline: payOnline && !!s.onlinePayment && (s.price ?? 0) > 0 })),
  });
});

bookingRouter.get('/:workspaceId/slots', async (req, res) => {
  limit(req, 'slots', 300);
  const { workspace, workspaceId } = await openClinic(req);
  const q = parse(z.object({ date: dateSchema, serviceId: id.optional(), doctorId: id.optional() }), req.query);
  const slots = await freeSlots(workspaceId, workspace.timezone, q);
  res.json({ slots: slots.map((s) => ({ startAt: s.startAt, label: new Intl.DateTimeFormat('en-IN', { timeZone: workspace.timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(s.startAt)) })) });
});

const bookSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(100),
  phone: phoneInput,
  language: z.enum(BOOKING_LANGUAGES).optional(),
  /** Pay now instead of at the visit, for services that allow it. */
  payNow: z.boolean().default(false),
  serviceId: id,
  doctorId: id.nullable().optional(),
  startAt: z.string().datetime({ offset: true }),
  email: z.string().trim().email('Enter a valid email.').max(254).optional().or(z.literal('')),
  note: z.string().trim().max(500).default(''),
  /** Keys of the reminders the customer wants; left out = all. */
  reminders: z.array(z.string().max(20)).max(8).optional(),
  website: z.string().max(0).optional(), // honeypot
});

bookingRouter.post('/:workspaceId', async (req, res) => {
  limit(req, 'book', 8);
  const { workspace, settings, workspaceId } = await openClinic(req);
  const body = parse(bookSchema, req.body);
  const phone = phoneOf(body.phone, workspace.country);
  // Someone who confirmed this number with a code.
  const proven = req.get('authorization') ? bookingAccess(workspaceId, req.get('authorization')).phone === phone : false;
  const service = await ClinicService.findOne({ _id: body.serviceId, workspaceId, active: true, bookable: true }).lean();
  if (!service) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { serviceId: ['Choose a service.'] });
  const tz = workspace.timezone;
  // One open online booking per number per day keeps spam down.
  if (service.kind === 'parent_meeting') {
    const parent = proven ? await Contact.findOne({ workspaceId, phoneE164: phone }).select('_id').lean() : null;
    const teachers = parent ? await teachersForParent(workspaceId, parent._id) : [];
    if (!teachers.some((t) => t.id === body.doctorId)) throw new AppError(403, 'PARENTS_ONLY', 'This meeting is for registered parents, with the teacher of their own child.');
  }
  const contact = await findOrCreateContact(workspaceId, phone, 'booking_page');
  if (!contact.name) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { name: body.name } });
  const dup = !proven && await Appointment.exists({ workspaceId, contactId: contact._id, source: 'booking_page', status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } });
  if (dup) throw new AppError(409, 'ALREADY_BOOKED', 'You already have an upcoming booking. Open "My booking" to see or change it.');
  if (body.email) await Contact.updateOne({ _id: contact._id, workspaceId, email: null }, { $set: { email: body.email.toLowerCase() } });
  const appt = await bookSlot(workspace, { contactId: contact._id, service: service.name, serviceId: String(service._id), doctorId: body.doctorId ?? null, startAt: new Date(body.startAt), durationMinutes: service.durationMinutes, notes: body.note, reminders: body.reminders, language: body.language ?? null, source: 'booking_page' }, BY_CUSTOMER.page);
  const payUrl = body.payNow && service.onlinePayment && service.price ? await startPayment(workspace, appt, { phoneE164: phone, name: contact.name || body.name }, service.price) : null;
  await notifyCustomer(workspace, appt, 'booked');
  const doctor = appt.doctorId ? await Doctor.findOne({ _id: appt.doctorId, workspaceId }).select('name').lean() : null;
  res.status(201).json({
    booked: {
      service: service.name,
      doctor: doctor?.name ?? null,
      when: whenLabel(appt.startAt, tz),
      startAt: appt.startAt,
      status: appt.status,
      calendarUrl: appt.status === 'requested' ? null : addToCalendarUrl(workspace, appt, settings.address),
      reminders: await reminderTimes(workspaceId, appt),
      /** Opens only this booking under "My booking". */
      key: manageToken(workspaceId, appt._id),
      price: service.price ?? null,
      payUrl,
    },
  });
});

// "My booking": nothing is shown without the link to the booking or a code sent to the number.

/** The head of the page. Also when booking is closed, but only for a business that has taken bookings. */
bookingRouter.get('/:workspaceId/about', async (req, res) => {
  const { workspace, settings, workspaceId } = await business(req);
  if (!settings.bookingEnabled && !(await Appointment.exists({ workspaceId }))) throw notFound('This booking page does not exist.');
  res.json({ clinic: publicInfo(workspace, settings, await getConnection(workspaceId)) });
});

/** Always the same answer, whether the number is known or not. */
bookingRouter.post('/:workspaceId/code', async (req, res) => {
  limit(req, 'code', 10);
  const { workspace, settings } = await business(req);
  const body = parse(z.object({ phone: phoneInput, language: z.enum(BOOKING_LANGUAGES).optional() }), req.body);
  await sendCode(workspace, phoneOf(body.phone, workspace.country), languageOf(body.language, settings.language));
  res.json({ ok: true });
});

bookingRouter.post('/:workspaceId/verify', async (req, res) => {
  limit(req, 'verify', 30);
  const { workspace } = await business(req);
  const body = parse(z.object({ phone: phoneInput, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6 digits.') }), req.body);
  const r = await verifyCode(workspace, phoneOf(body.phone, workspace.country), body.code);
  res.json({ key: r.session, minutes: r.minutes });
});

/** The caller's own bookings, and only those. */
async function ownBookings(req: Request, workspaceId: Types.ObjectId, appointmentId?: Types.ObjectId): Promise<AppointmentDoc[]> {
  const access = bookingAccess(workspaceId, req.get('authorization'));
  if (access.appointmentId) {
    if (appointmentId && !appointmentId.equals(access.appointmentId)) return [];
    return Appointment.find({ _id: access.appointmentId, workspaceId });
  }
  const contact = await Contact.findOne({ workspaceId, phoneE164: access.phone }).select('_id').lean();
  if (!contact) return [];
  return Appointment.find({ workspaceId, contactId: contact._id, ...(appointmentId ? { _id: appointmentId } : { startAt: { $gt: new Date(Date.now() - 30 * 86_400_000) } }) })
    .sort({ startAt: -1 })
    .limit(20);
}

async function showOwn(workspace: { _id: Types.ObjectId; name: string; timezone: string }, settings: BookingSettingsDoc, rows: AppointmentDoc[]) {
  const doctors = await Doctor.find({ workspaceId: workspace._id, _id: { $in: rows.map((a) => a.doctorId).filter(Boolean) } }).select('name').lean();
  return Promise.all(
    rows.map(async (a) => {
      const open = (OPEN as readonly string[]).includes(a.status) && a.startAt.getTime() > Date.now();
      return {
        id: a.id as string,
        service: a.service,
        doctor: doctors.find((d) => String(d._id) === String(a.doctorId))?.name ?? null,
        startAt: a.startAt,
        when: whenLabel(a.startAt, workspace.timezone),
        durationMinutes: a.durationMinutes,
        status: a.status,
        canChange: open && !pastCutoff(settings, a),
        tooLate: open && pastCutoff(settings, a),
        reminders: open ? await reminderTimes(workspace._id, a) : [],
        history: a.history.filter((h) => h.kind !== 'status').map((h) => ({ at: h.at, kind: h.kind, from: h.from ?? null, to: h.to ?? null })),
        payment: a.payment ? { status: a.payment.status, amount: a.payment.amount, currency: a.payment.currency, url: open && a.payment.status === 'pending' ? (a.payment.linkUrl ?? null) : null } : null,
        calendarUrl: open && a.status !== 'requested' ? addToCalendarUrl(workspace, a, settings.address) : null,
      };
    }),
  );
}

bookingRouter.get('/:workspaceId/mine', async (req, res) => {
  limit(req, 'mine', 120);
  const { workspace, settings, workspaceId } = await business(req);
  res.json({ bookings: await showOwn(workspace, settings, await ownBookings(req, workspaceId)) });
});

/** The children's teachers a parent may meet. Needs the code: it says who their children are. */
bookingRouter.get('/:workspaceId/teachers', async (req, res) => {
  limit(req, 'mine', 120);
  const { workspaceId } = await openClinic(req);
  const { phone } = bookingAccess(workspaceId, req.get('authorization'));
  const contact = phone ? await Contact.findOne({ workspaceId, phoneE164: phone }).select('_id').lean() : null;
  res.json({ teachers: contact ? await teachersForParent(workspaceId, contact._id) : [] });
});

async function oneOwn(req: Request, workspaceId: Types.ObjectId): Promise<AppointmentDoc> {
  const [appt] = await ownBookings(req, workspaceId, objectId(req.params.id, 'Booking'));
  if (!appt) throw notFound('Booking not found.');
  return appt;
}
function assertChangeable(settings: BookingSettingsDoc, appt: AppointmentDoc) {
  if (!(OPEN as readonly string[]).includes(appt.status) || appt.startAt.getTime() <= Date.now()) throw notOpen();
  if (pastCutoff(settings, appt)) throw new AppError(409, 'TOO_LATE', 'It is too close to your appointment to change it here. Please call us.');
}

bookingRouter.get('/:workspaceId/mine/:id/slots', async (req, res) => {
  limit(req, 'slots', 300);
  const { workspace, workspaceId } = await business(req);
  const { date } = parse(z.object({ date: dateSchema }), req.query);
  const appt = await oneOwn(req, workspaceId);
  const slots = await freeSlots(workspaceId, workspace.timezone, { date, serviceId: appt.serviceId ? String(appt.serviceId) : null, doctorId: appt.doctorId ? String(appt.doctorId) : null, durationMinutes: appt.durationMinutes, ignoreAppointmentId: appt._id });
  res.json({ slots: slots.filter((s) => new Date(s.startAt).getTime() !== appt.startAt.getTime()).map((s) => ({ startAt: s.startAt })) });
});

bookingRouter.post('/:workspaceId/mine/:id/reschedule', async (req, res) => {
  limit(req, 'change', 20);
  const { workspace, settings, workspaceId } = await business(req);
  const { startAt } = parse(z.object({ startAt: z.string().datetime({ offset: true }) }), req.body);
  const appt = await oneOwn(req, workspaceId);
  assertChangeable(settings, appt);
  await rescheduleTo(workspace, appt, new Date(startAt), BY_CUSTOMER.link);
  await notifyCustomer(workspace, appt, 'rescheduled');
  res.json({ booking: (await showOwn(workspace, settings, [appt]))[0] });
});

bookingRouter.post('/:workspaceId/mine/:id/cancel', async (req, res) => {
  limit(req, 'change', 20);
  const { workspace, settings, workspaceId } = await business(req);
  const appt = await oneOwn(req, workspaceId);
  assertChangeable(settings, appt);
  await cancelBooking(workspace, appt, BY_CUSTOMER.link);
  await notifyCustomer(workspace, appt, 'cancelled');
  res.json({ booking: (await showOwn(workspace, settings, [appt]))[0] });
});
