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
import { Workspace } from '../workspaces/workspace.model.js';
import { Appointment } from './appointment.model.js';
import { BlockedSlot, ClinicService, Doctor } from './clinic.model.js';
import { addToCalendarUrl, bookSlot, notifyCustomer } from './booking.service.js';
import { whenLabel } from './clinic.service.js';
import { applyOldSettings, oldSettingsOf, reminderChoices, reminderFlowOf } from './reminderFlow.service.js';
import { bookingSettings, freeSlots } from './slots.js';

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
  const [settings, flow, doctors, services, blocked] = await Promise.all([
    bookingSettings(workspaceId),
    reminderFlowOf(workspaceId),
    Doctor.find({ workspaceId }).sort({ name: 1 }).lean(),
    ClinicService.find({ workspaceId }).sort({ name: 1 }).lean(),
    BlockedSlot.find({ workspaceId, to: { $gte: new Date() } }).sort({ from: 1 }).limit(200).lean(),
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
      ...oldSettingsOf(flow),
      statusMap: settings.statusMap,
      bookingUrl: `${env.APP_URL.replace(/\/$/, '')}/book/${workspaceId}`,
    },
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name, specialty: d.specialty, branch: d.branch, hours: d.hours ?? null, active: d.active, ...(req.workspace!.panel === 'clinic' ? { userId: d.userId ? String(d.userId) : null } : {}) })),
    services: services.map((s) => ({ id: String(s._id), name: s.name, durationMinutes: s.durationMinutes, price: s.price, doctorIds: s.doctorIds.map(String), bookable: s.bookable, active: s.active })),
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
const serviceSchema = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), durationMinutes: z.number().int().min(5).max(600).default(30), price: z.number().min(0).nullable().default(null), doctorIds: z.array(id).max(100).default([]), bookable: z.boolean().default(true), active: z.boolean().default(true) });
const blockSchema = z.object({ doctorId: id.nullable().default(null), from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }), reason: z.string().trim().max(200).default('') }).refine((b) => new Date(b.to) > new Date(b.from), { message: 'End must be after the start.', path: ['to'] });

for (const [path, Model, schema] of [
  ['doctors', Doctor, doctorSchema],
  ['services', ClinicService, serviceSchema],
  ['blocked', BlockedSlot, blockSchema],
] as const) {
  clinicRouter.post(`/${path}`, manage, async (req, res) => {
    const body = parse(schema as z.ZodTypeAny, req.body) as Record<string, unknown>;
    const doc = await (Model as typeof Doctor).create({ ...body, workspaceId: req.workspace!._id });
    res.status(201).json({ id: String(doc._id) });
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

/** Clinic panel: which team member signs in as this doctor. They then see this doctor's patients. */
clinicRouter.put('/doctors/:id/login', requirePanel('clinic'), requirePermission('members:manage'), async (req, res) => {
  const { userId } = parse(linkSchema, req.body);
  const workspaceId = req.workspace!._id;
  if (userId && !(await WorkspaceMember.exists({ workspaceId, userId, role: { $in: ['doctor', 'owner'] } }))) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { userId: ['Choose a team member with the Doctor role.'] });
  const doctorId = objectId(req.params.id, 'Doctor');
  const r = await Doctor.updateOne({ _id: doctorId, workspaceId }, { $set: { userId } });
  if (!r.matchedCount) throw notFound('Doctor not found.');
  await audit(req, { workspaceId, action: 'clinic.doctor_login_changed', targetType: 'doctor', targetId: String(doctorId), metadata: { userId } });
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
  const { localTime } = await import('./slots.js');
  const from = localTime(date, '00:00', tz);
  const to = new Date(from.getTime() + 86_400_000);
  const items = await Appointment.find({ workspaceId, startAt: { $gte: from, $lt: to } }).sort({ startAt: 1 }).lean();
  const [contacts, doctors] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: items.map((a) => a.contactId) } }).select('name profileName phoneE164 rm.status').lean(),
    Doctor.find({ workspaceId }).select('name').lean(),
  ]);
  res.json({
    date,
    items: items.map((a) => {
      const c = contacts.find((x) => String(x._id) === String(a.contactId));
      return { id: String(a._id), name: c ? c.name || c.profileName || c.phoneE164 : 'Unknown', phone: c?.phoneE164 ?? null, contactId: String(a.contactId), leadStatus: c?.rm?.status ?? null, service: a.service, startAt: a.startAt, durationMinutes: a.durationMinutes, status: a.status, source: a.source, reply: a.reply, doctorId: a.doctorId ? String(a.doctorId) : null, doctor: doctors.find((d) => String(d._id) === String(a.doctorId))?.name ?? null };
    }),
  });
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
function limit(req: Request, max: number) {
  const key = `${req.ip}:${req.params.workspaceId}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 10 * 60_000);
  if (recent.length >= max) throw new AppError(429, 'RATE_LIMITED', 'Too many tries. Please wait a few minutes or call the clinic.');
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
}

async function openClinic(req: Request) {
  const raw = String(req.params.workspaceId ?? '');
  if (!Types.ObjectId.isValid(raw)) throw notFound('Clinic not found.');
  const workspaceId = new Types.ObjectId(raw);
  const workspace = await Workspace.findById(workspaceId);
  const settings = workspace ? await bookingSettings(workspaceId) : null;
  if (!workspace || !settings?.bookingEnabled) throw notFound('Online booking is not open for this clinic.');
  return { workspace, settings, workspaceId };
}

bookingRouter.get('/:workspaceId', async (req, res) => {
  const { workspace, settings, workspaceId } = await openClinic(req);
  const [flow, doctors, services] = await Promise.all([reminderFlowOf(workspaceId), Doctor.find({ workspaceId, active: true }).sort({ name: 1 }).lean(), ClinicService.find({ workspaceId, active: true, bookable: true }).sort({ name: 1 }).lean()]);
  res.json({
    reminders: reminderChoices(flow),
    clinic: { name: workspace.name, intro: settings.intro, address: settings.address, timezone: workspace.timezone, maxDaysAhead: settings.maxDaysAhead },
    doctors: doctors.map((d) => ({ id: String(d._id), name: d.name, specialty: d.specialty })),
    services: services.map((s) => ({ id: String(s._id), name: s.name, durationMinutes: s.durationMinutes, price: s.price, doctorIds: s.doctorIds.map(String) })),
  });
});

bookingRouter.get('/:workspaceId/slots', async (req, res) => {
  limit(req, 300);
  const { workspace, workspaceId } = await openClinic(req);
  const q = parse(z.object({ date: dateSchema, serviceId: id.optional(), doctorId: id.optional() }), req.query);
  const slots = await freeSlots(workspaceId, workspace.timezone, q);
  res.json({ slots: slots.map((s) => ({ startAt: s.startAt, label: new Intl.DateTimeFormat('en-IN', { timeZone: workspace.timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(s.startAt)) })) });
});

const bookSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(100),
  phone: z.string().trim().min(8, 'Enter your mobile number.').max(20),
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
  limit(req, 8);
  const { workspace, settings, workspaceId } = await openClinic(req);
  const body = parse(bookSchema, req.body);
  const phone = normalizePhone(body.phone, workspace.country ?? 'IN');
  if (!phone) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { phone: ['Enter a valid mobile number.'] });
  const service = await ClinicService.findOne({ _id: body.serviceId, workspaceId, active: true, bookable: true }).lean();
  if (!service) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { serviceId: ['Choose a service.'] });
  const tz = workspace.timezone;
  // One open online booking per number per day keeps spam down.
  const contact = await findOrCreateContact(workspaceId, phone, 'booking_page');
  if (!contact.name) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { name: body.name } });
  const dup = await Appointment.exists({ workspaceId, contactId: contact._id, source: 'booking_page', status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: new Date() } });
  if (dup) throw new AppError(409, 'ALREADY_BOOKED', 'You already have an upcoming booking. The clinic will contact you to change it.');
  if (body.email) await Contact.updateOne({ _id: contact._id, workspaceId, email: null }, { $set: { email: body.email.toLowerCase() } });
  const appt = await bookSlot(workspace, { contactId: contact._id, service: service.name, serviceId: String(service._id), doctorId: body.doctorId ?? null, startAt: new Date(body.startAt), durationMinutes: service.durationMinutes, notes: body.note, reminders: body.reminders, source: 'booking_page' }, 'Booking page');
  await notifyCustomer(workspace, appt, 'booked');
  const doctor = appt.doctorId ? await Doctor.findOne({ _id: appt.doctorId, workspaceId }).select('name').lean() : null;
  res.status(201).json({ booked: { service: service.name, doctor: doctor?.name ?? null, when: whenLabel(appt.startAt, tz), status: appt.status, calendarUrl: appt.status === 'requested' ? null : addToCalendarUrl(workspace, appt, settings.address) } });
});
