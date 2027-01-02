import { Router, type Request } from 'express';
import { Types, type Model } from 'mongoose';
import { z } from 'zod';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { branchLimit, byId, changed, daySchema, enquiryScope, escapeRe, has, idSchema, invalid, moneySchema, studentScope, today } from '../education/access.js';
import { inBranch } from '../education/branch.model.js';
import { Enquiry, Student } from '../education/education.model.js';
import { checkBranch } from '../education/institute.routes.js';
import { tellFamilies } from '../education/notify.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { createInvoice, nextNumber } from '../fees/fees.service.js';
import { addDays } from '../reminders/schedule.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { Book, HostelRoll, HostelRoom, HostelStay, Loan, ROLL, Rider, TransportRoute, Vehicle, Visitor, type BookDoc, type LoanDoc, type RoomDoc, type RouteDoc, type VehicleDoc, type VisitorDoc } from './services.model.js';
import { fineOf, remindLoan } from './library.service.js';
import { PAGE, activeStudent, billMonth, billSchema, isDuplicate, pageSchema, pagesOf, peopleOf, phoneOf, searchSchema, serviceOn, timeSchema } from './services.shared.js';

/** Mounted at /education/services. Each part needs its own right and is off until the institute uses it. */
export const servicesRouter = Router({ mergeParams: true });

const wsId = (req: Request) => req.workspace!._id;
/** The person's branches first, then the branch chosen in the header. */
const inScope = async (req: Request, branchId?: string) => ({ workspaceId: wsId(req), $and: [branchLimit(req), await inBranch(wsId(req), branchId)] });
const branchInput = idSchema.nullable().optional();
const checkPlace = async (req: Request, b: string | null | undefined) => (b ? checkBranch(req, b) : undefined);
async function load<T>(M: Model<T>, req: Request, id: unknown, what: string) {
  const row = await M.findOne({ _id: objectId(id as string, what), workspaceId: wsId(req), ...branchLimit(req) } as never);
  if (!row) throw notFound(`${what} not found.`);
  return row;
}
const unique =
  (field: string, message: string) =>
  (err: unknown): never => {
    throw isDuplicate(err) ? invalid(field, message) : err;
  };
const LIVE = { liveKey: { $type: 'string' } };

/**
 * Gives a student a seat or a bed. Somebody who already has one moves. The places are counted again
 * after the change, so two people who click at the same moment never both get the last one.
 */
async function takePlace<T>(M: Model<T>, workspaceId: Types.ObjectId, studentId: Types.ObjectId, group: Record<string, Types.ObjectId>, more: Record<string, unknown>, from: string, max: number, full: string) {
  const Any = M as unknown as Model<{ workspaceId: Types.ObjectId; studentId: Types.ObjectId; to: string | null; liveKey?: string }>;
  const key = String(studentId);
  const taken = () => Any.countDocuments({ workspaceId, ...group, ...LIVE });
  const old = await Any.findOne({ workspaceId, liveKey: key });
  if (old && Object.entries(group).every(([k, v]) => (old.get(k) as Types.ObjectId).equals(v))) return void (await Any.updateOne({ _id: old._id, workspaceId }, { $set: more }));
  if ((await taken()) >= max) throw conflict('FULL', full);
  if (old) await Any.updateOne({ _id: old._id, workspaceId }, { $set: { to: from }, $unset: { liveKey: 1 } });
  const back = async () => {
    if (old) await Any.updateOne({ _id: old._id, workspaceId }, { $set: { to: null, liveKey: key } }).catch(() => undefined);
  };
  let row;
  try {
    row = await Any.create({ workspaceId, studentId, ...group, ...more, from, liveKey: key });
  } catch (err) {
    if (!isDuplicate(err)) await back();
    throw isDuplicate(err) ? conflict('TRY_AGAIN', 'Somebody changed this at the same time. Please try again.') : err;
  }
  if ((await taken()) > max) {
    await Any.deleteOne({ _id: row._id, workspaceId });
    await back();
    throw conflict('FULL', full);
  }
}

/** A short list to pick a student from, for people who cannot open the student pages. */
servicesRouter.get('/students', async (req, res) => {
  if (!has(req, 'transport:manage') && !has(req, 'library:manage') && !has(req, 'hostel:manage')) throw forbidden();
  const { q } = parse(z.object({ q: searchSchema }), req.query);
  const workspaceId = wsId(req);
  const number = /^\d{1,9}$/.test(q) ? [{ number: Number(q) }] : [];
  const rows = q ? await Student.find({ ...studentScope(req), workspaceId, status: 'active', archivedAt: null, $or: [{ name: { $regex: escapeRe(q), $options: 'i' } }, { rollNo: q }, ...number] }).sort({ name: 1 }).limit(20).select('_id').lean() : [];
  const person = await peopleOf(workspaceId, rows.map((r) => r._id));
  res.json({ students: rows.map((r) => person(r._id)) });
});

// ================ Reception ================

const reception = Router({ mergeParams: true });
servicesRouter.use('/visitors', serviceOn('reception'), requirePermission('visitors:manage'), reception);
const visitorView = (v: VisitorDoc) => ({ id: v.id as string, number: v.number, name: v.name, phone: v.phone ?? null, toMeet: v.toMeet, purpose: v.purpose, people: v.people, note: v.note, day: v.day, inAt: v.inAt, outAt: v.outAt ?? null, enquiryId: v.enquiryId ? String(v.enquiryId) : null, by: v.by });

reception.get('/', async (req, res) => {
  const q = parse(z.object({ q: searchSchema, from: daySchema.optional(), to: daySchema.optional(), state: z.enum(['all', 'inside']).default('all'), branchId: idSchema.optional(), page: pageSchema }), req.query);
  const scope = await inScope(req, q.branchId);
  const rx = { $regex: escapeRe(q.q), $options: 'i' };
  const where = { ...scope, ...(q.state === 'inside' ? { outAt: null } : q.from || q.to ? { day: { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) } } : {}), ...(q.q ? { $or: [{ name: rx }, { toMeet: rx }, { phone: { $regex: escapeRe(q.q.replace(/[\s-]/g, '')) } }] } : {}) };
  const day = today(req);
  const [rows, total, inside, todays] = await Promise.all([Visitor.find(where).sort({ inAt: -1 }).skip((q.page - 1) * PAGE).limit(PAGE), Visitor.countDocuments(where), Visitor.countDocuments({ ...scope, outAt: null }), Visitor.countDocuments({ ...scope, day })]);
  res.json({ today: day, visitors: rows.map(visitorView), total, pages: pagesOf(total), inside, todays });
});
const visitorFields = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(120), phone: z.string().trim().max(30), toMeet: z.string().trim().max(120), purpose: z.enum(['admission', 'meeting', 'parent', 'delivery', 'interview', 'other']), people: z.number().int().min(1, 'At least one person.').max(100), note: z.string().trim().max(500) });
reception.post('/', async (req, res) => {
  const input = parse(visitorFields.partial().extend({ name: visitorFields.shape.name, branchId: branchInput }), req.body);
  await checkPlace(req, input.branchId);
  const workspaceId = wsId(req);
  const phone = phoneOf(req, 'phone', input.phone);
  const v = await Visitor.create({ ...input, phone, workspaceId, number: await nextNumber(workspaceId, 'visitor'), day: today(req), inAt: new Date(), by: req.user!.name });
  changed(req);
  res.status(201).json({ visitor: visitorView(v) });
});
reception.patch('/:id', async (req, res) => {
  const input = parse(visitorFields.extend({ enquiryId: idSchema }).partial(), req.body);
  const v = await load(Visitor, req, req.params.id, 'Visitor');
  if (input.enquiryId && !(await Enquiry.exists({ ...enquiryScope(req), _id: input.enquiryId }))) throw invalid('enquiryId', 'Enquiry not found.');
  v.set({ ...input, ...(input.phone !== undefined ? { phone: phoneOf(req, 'phone', input.phone) } : {}) });
  await v.save();
  changed(req);
  res.json({ visitor: visitorView(v) });
});
reception.post('/:id/out', async (req, res) => {
  const v = await load(Visitor, req, req.params.id, 'Visitor');
  if (!v.outAt) {
    v.outAt = new Date();
    await v.save();
    changed(req);
  }
  res.json({ visitor: visitorView(v) });
});

// ================ Transport ================

const transport = Router({ mergeParams: true });
servicesRouter.use('/transport', serviceOn('transport'), requirePermission('transport:manage'), transport);

const vehicleView = (v: VehicleDoc) => ({ id: v.id as string, number: v.number, kind: v.kind, seats: v.seats, driverName: v.driverName, driverPhone: v.driverPhone ?? null, helperName: v.helperName, helperPhone: v.helperPhone ?? null, insuranceTill: v.insuranceTill ?? null, fitnessTill: v.fitnessTill ?? null, active: v.active, branchId: v.branchId ? String(v.branchId) : null });
const riding = async (workspaceId: Types.ObjectId, routeIds: Types.ObjectId[]) => Rider.aggregate<{ _id: { route: Types.ObjectId; stop: Types.ObjectId }; n: number }>([{ $match: { workspaceId, routeId: { $in: routeIds }, ...LIVE } }, { $group: { _id: { route: '$routeId', stop: '$stopId' }, n: { $sum: 1 } } }]);
async function routeViews(req: Request, rows: RouteDoc[]) {
  const workspaceId = wsId(req);
  const [vehicles, counts] = await Promise.all([Vehicle.find({ workspaceId, _id: { $in: rows.map((r) => r.vehicleId) } }), riding(workspaceId, rows.map((r) => r._id))]);
  return rows.map((r) => {
    const v = vehicles.find((x) => r.vehicleId?.equals(x._id));
    const mine = counts.filter((c) => c._id.route.equals(r._id));
    return {
      id: r.id as string,
      name: r.name,
      active: r.active,
      branchId: r.branchId ? String(r.branchId) : null,
      vehicle: v ? vehicleView(v) : null,
      riders: mine.reduce((n, c) => n + c.n, 0),
      stops: r.stops.map((s) => ({ id: String(s._id), name: s.name, pickup: s.pickup ?? null, drop: s.drop ?? null, fee: s.fee, riders: mine.find((c) => c._id.stop.equals(s._id))?.n ?? 0 })),
      notices: [...r.notices].reverse().slice(0, 10).map((n) => ({ id: String(n._id), at: n.at, text: n.text, by: n.by, sent: n.sent, failed: n.failed, reason: n.reason ?? null })),
    };
  });
}
transport.get('/', async (req, res) => {
  const { branchId } = parse(z.object({ branchId: idSchema.optional() }), req.query);
  const scope = await inScope(req, branchId);
  const [vehicles, routes] = await Promise.all([Vehicle.find(scope).sort({ active: -1, number: 1 }).limit(500), TransportRoute.find(scope).sort({ active: -1, name: 1 }).limit(500)]);
  res.json({ today: today(req), vehicles: vehicles.map(vehicleView), routes: await routeViews(req, routes) });
});

const vehicleFields = z.object({ number: z.string().trim().min(2, 'Enter the vehicle number.').max(20), kind: z.enum(['bus', 'van', 'auto', 'other']), seats: z.number().int().min(1, 'Enter the seats.').max(200), driverName: z.string().trim().max(120), driverPhone: z.string().trim().max(30), helperName: z.string().trim().max(120), helperPhone: z.string().trim().max(30), insuranceTill: daySchema.nullable(), fitnessTill: daySchema.nullable(), active: z.boolean(), branchId: branchInput });
const vehicleSet = (req: Request, v: Partial<z.infer<typeof vehicleFields>>) => ({ ...v, ...(v.driverPhone !== undefined ? { driverPhone: phoneOf(req, 'driverPhone', v.driverPhone) } : {}), ...(v.helperPhone !== undefined ? { helperPhone: phoneOf(req, 'helperPhone', v.helperPhone) } : {}) });
const sameVehicle = unique('number', 'You already have this vehicle.');
transport.post('/vehicles', async (req, res) => {
  const input = parse(vehicleFields.partial().extend({ number: vehicleFields.shape.number, seats: vehicleFields.shape.seats }), req.body);
  await checkPlace(req, input.branchId);
  const v = (await Vehicle.create({ ...vehicleSet(req, input), workspaceId: wsId(req) } as never).catch(sameVehicle)) as unknown as VehicleDoc;
  changed(req);
  res.status(201).json({ vehicle: vehicleView(v) });
});
transport.patch('/vehicles/:id', async (req, res) => {
  const input = parse(vehicleFields.partial(), req.body);
  await checkPlace(req, input.branchId);
  const v = await load(Vehicle, req, req.params.id, 'Vehicle');
  const routes = await TransportRoute.find({ workspaceId: wsId(req), vehicleId: v._id, active: true }).select('name').lean();
  if (input.active === false && routes.length) throw conflict('VEHICLE_IN_USE', `This vehicle drives ${routes.map((r) => r.name).join(', ')}. Give the route another vehicle first.`);
  if (input.seats !== undefined) {
    for (const r of routes) {
      const n = await Rider.countDocuments({ workspaceId: wsId(req), routeId: r._id, ...LIVE });
      if (n > input.seats) throw invalid('seats', `${n} students ride on ${r.name}.`);
    }
  }
  v.set(vehicleSet(req, input));
  await v.save().catch(sameVehicle);
  changed(req);
  res.json({ vehicle: vehicleView(v) });
});

const stopSchema = z.object({ id: idSchema.optional(), name: z.string().trim().min(1, 'Enter the name of the stop.').max(80), pickup: timeSchema.nullable().default(null), drop: timeSchema.nullable().default(null), fee: moneySchema.default(0) });
const routeFields = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80), vehicleId: idSchema.nullable(), stops: z.array(stopSchema).min(1, 'Add at least one stop.').max(60), active: z.boolean(), branchId: branchInput });
const sameRoute = unique('name', 'There is already a route with this name.');
async function checkRoute(req: Request, input: Partial<z.infer<typeof routeFields>>, riders = 0) {
  await checkPlace(req, input.branchId);
  if (input.vehicleId) {
    const v = await Vehicle.findOne({ _id: input.vehicleId, workspaceId: wsId(req), ...branchLimit(req), active: true }).select('seats').lean();
    if (!v) throw invalid('vehicleId', 'Choose a vehicle from the list.');
    if (v.seats < riders) throw invalid('vehicleId', `This vehicle has ${v.seats} seats, but ${riders} students ride on the route.`);
  }
}
const stopsOf = (stops: z.infer<typeof stopSchema>[]) => stops.map(({ id, ...s }) => ({ ...s, _id: id ? new Types.ObjectId(id) : new Types.ObjectId() }));
const oneRoute = async (req: Request, r: RouteDoc) => ({ route: (await routeViews(req, [r]))[0] });
transport.post('/routes', async (req, res) => {
  const input = parse(routeFields.partial().extend({ name: routeFields.shape.name, stops: routeFields.shape.stops }), req.body);
  await checkRoute(req, input);
  const r = (await TransportRoute.create({ ...input, stops: stopsOf(input.stops.map((s) => ({ ...s, id: undefined }))), workspaceId: wsId(req) } as never).catch(sameRoute)) as unknown as RouteDoc;
  changed(req);
  res.status(201).json(await oneRoute(req, r));
});
transport.patch('/routes/:id', async (req, res) => {
  const { stops, ...input } = parse(routeFields.partial(), req.body);
  const r = await load(TransportRoute, req, req.params.id, 'Route');
  const counts = await riding(wsId(req), [r._id]);
  const riders = counts.reduce((n, c) => n + c.n, 0);
  await checkRoute(req, input, riders);
  if (input.active === false && riders) throw conflict('ROUTE_IN_USE', `${riders} students still ride on this route.`);
  if (stops) {
    const known = new Set(r.stops.map((s) => String(s._id)));
    if (stops.some((s) => s.id && !known.has(s.id))) throw invalid('stops', 'This stop is not on the route any more.');
    const gone = r.stops.find((s) => !stops.some((x) => x.id === String(s._id)) && counts.some((c) => c._id.stop.equals(s._id)));
    if (gone) throw conflict('STOP_IN_USE', `Students still get on at ${gone.name}. Move them to another stop first.`);
    r.set('stops', stopsOf(stops));
  }
  r.set(input);
  await r.save().catch(sameRoute);
  changed(req);
  res.json(await oneRoute(req, r));
});
/** Tells every family on the route, once, and keeps it for the portal. */
transport.post('/routes/:id/notify', async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(3, 'Write what changes.').max(500) }), req.body);
  const r = await load(TransportRoute, req, req.params.id, 'Route');
  const ids = await Rider.distinct('studentId', { workspaceId: wsId(req), routeId: r._id, ...LIVE });
  if (!ids.length) throw conflict('NO_RIDERS', 'No student rides on this route.');
  const _id = new Types.ObjectId();
  const told = await tellFamilies(req.workspace!, ids, 'transport_notice', () => ({ route: r.name, text }), (c) => `route:${String(_id)}:${c}`, true);
  await TransportRoute.updateOne({ _id: r._id, workspaceId: wsId(req) }, { $push: { notices: { $each: [{ _id, at: new Date(), text, by: req.user!.name, sent: told.sent, failed: told.failed, reason: told.reason }], $slice: -50 } } });
  await audit(req, { workspaceId: wsId(req), action: 'services.route_notice', targetType: 'route', targetId: r.id as string, metadata: { name: r.name, sent: told.sent, failed: told.failed } });
  changed(req);
  res.json({ sent: told.sent, failed: told.failed, reason: told.reason });
});

const ridersOn = async (req: Request, routeIds: Types.ObjectId[]) => Rider.find({ workspaceId: wsId(req), routeId: { $in: routeIds }, ...LIVE }).lean();
transport.get('/routes/:id/riders', async (req, res) => {
  const r = await load(TransportRoute, req, req.params.id, 'Route');
  const rows = await ridersOn(req, [r._id]);
  const person = await peopleOf(wsId(req), rows.map((x) => x.studentId));
  const order = new Map(r.stops.map((s, i) => [String(s._id), i]));
  res.json({ riders: rows.map((x) => ({ id: String(x._id), student: person(x.studentId), stopId: String(x.stopId), from: x.from })).sort((a, b) => (order.get(a.stopId) ?? 0) - (order.get(b.stopId) ?? 0) || a.student.name.localeCompare(b.student.name)) });
});
transport.post('/riders', async (req, res) => {
  const input = parse(z.object({ studentId: idSchema, routeId: idSchema, stopId: idSchema, from: daySchema.optional() }), req.body);
  const [s, r] = [await activeStudent(req, input.studentId), await load(TransportRoute, req, input.routeId, 'Route')];
  if (!r.active) throw conflict('ROUTE_OFF', 'This route does not run any more.');
  const stop = r.stops.find((x) => String(x._id) === input.stopId);
  if (!stop) throw invalid('stopId', 'Choose a stop from the list.');
  const v = r.vehicleId ? await Vehicle.findOne({ _id: r.vehicleId, workspaceId: wsId(req) }).select('seats').lean() : null;
  if (!v) throw conflict('NO_VEHICLE', 'Give this route a vehicle first.');
  await takePlace(Rider, wsId(req), s._id, { routeId: r._id }, { stopId: stop._id }, input.from ?? today(req), v.seats, `All ${v.seats} seats of this route are taken.`);
  changed(req);
  res.status(201).json({ ok: true });
});
transport.post('/riders/:id/end', async (req, res) => {
  const r = await Rider.findOneAndUpdate({ _id: objectId(req.params.id, 'Student'), workspaceId: wsId(req), routeId: { $in: await TransportRoute.distinct('_id', { workspaceId: wsId(req), ...branchLimit(req) }) }, ...LIVE }, { $set: { to: today(req) }, $unset: { liveKey: 1 } });
  if (!r) throw notFound('This student has no seat any more.');
  changed(req);
  res.json({ ok: true });
});
transport.post('/bills', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(billSchema.extend({ routeId: idSchema.optional() }), req.body);
  const routes = input.routeId ? [await load(TransportRoute, req, input.routeId, 'Route')] : await TransportRoute.find({ workspaceId: wsId(req), ...branchLimit(req), active: true });
  const fee = new Map(routes.flatMap((r) => r.stops.map((s) => [String(s._id), s.fee] as const)));
  const r = await billMonth(req, 'transport', 'Transport fee', (await ridersOn(req, routes.map((x) => x._id))).map((x) => ({ studentId: x.studentId, fee: fee.get(String(x.stopId)) ?? 0 })), input);
  if (!input.preview) {
    await audit(req, { workspaceId: wsId(req), action: 'services.transport_billed', metadata: { month: input.month, bills: r.count } });
    changed(req);
  }
  res.status(input.preview ? 200 : 201).json(r);
});

// ================ Library ================

const library = Router({ mergeParams: true });
servicesRouter.use('/library', serviceOn('library'), requirePermission('library:manage'), library);
const bookView = (b: BookDoc) => ({ id: b.id as string, title: b.title, author: b.author, isbn: b.isbn, category: b.category, shelf: b.shelf, copies: b.copies, out: b.out, active: b.active, branchId: b.branchId ? String(b.branchId) : null });

library.get('/books', async (req, res) => {
  const q = parse(z.object({ q: searchSchema, category: z.string().trim().max(60).default(''), state: z.enum(['active', 'free', 'archived']).default('active'), branchId: idSchema.optional(), page: pageSchema }), req.query);
  const scope = await inScope(req, q.branchId);
  const rx = { $regex: escapeRe(q.q), $options: 'i' };
  const where = { ...scope, active: q.state !== 'archived', ...(q.state === 'free' ? { $expr: { $lt: ['$out', '$copies'] } } : {}), ...(q.category ? { category: q.category } : {}), ...(q.q ? { $or: [{ title: rx }, { author: rx }, { isbn: rx }] } : {}) };
  const day = today(req);
  const mine = await Book.distinct('_id', scope);
  const [rows, total, categories, out, late] = await Promise.all([Book.find(where).sort({ title: 1, _id: 1 }).skip((q.page - 1) * PAGE).limit(PAGE), Book.countDocuments(where), Book.distinct('category', scope), Loan.countDocuments({ workspaceId: wsId(req), bookId: { $in: mine }, returnedOn: null }), Loan.countDocuments({ workspaceId: wsId(req), bookId: { $in: mine }, returnedOn: null, dueOn: { $lt: day } })]);
  res.json({ today: day, books: rows.map(bookView), total, pages: pagesOf(total), categories: categories.filter(Boolean).sort(), out, late, rules: instituteOf(req.workspace!).library });
});
const bookFields = z.object({ title: z.string().trim().min(1, 'Enter a title.').max(200), author: z.string().trim().max(160), isbn: z.string().trim().max(20), category: z.string().trim().max(60), shelf: z.string().trim().max(40), copies: z.number().int().min(1, 'At least one copy.').max(10_000), active: z.boolean(), branchId: branchInput });
library.post('/books', async (req, res) => {
  const input = parse(bookFields.partial().extend({ title: bookFields.shape.title, copies: bookFields.shape.copies }), req.body);
  await checkPlace(req, input.branchId);
  const b = (await Book.create({ ...input, workspaceId: wsId(req) } as never)) as unknown as BookDoc;
  changed(req);
  res.status(201).json({ book: bookView(b) });
});
library.patch('/books/:id', async (req, res) => {
  const input = parse(bookFields.partial(), req.body);
  await checkPlace(req, input.branchId);
  const b = await load(Book, req, req.params.id, 'Book');
  // Checked together with the change: a copy may be lent at this very moment.
  const r = await Book.findOneAndUpdate({ _id: b._id, workspaceId: wsId(req), ...(input.active === false ? { out: 0 } : input.copies !== undefined ? { out: { $lte: input.copies } } : {}) }, { $set: input }, { new: true });
  if (!r) throw conflict('BOOK_OUT', input.active === false ? 'Copies of this book are still out. Take them back first.' : 'More copies than that are out.');
  changed(req);
  res.json({ book: bookView(r) });
});

async function loanViews(req: Request, rows: LoanDoc[]) {
  const workspaceId = wsId(req);
  const [books, person] = await Promise.all([Book.find({ workspaceId, _id: { $in: rows.map((l) => l.bookId) } }).select('title author').lean().then(byId), peopleOf(workspaceId, rows.map((l) => l.studentId))]);
  const day = today(req);
  const { finePerDay } = instituteOf(req.workspace!).library;
  return rows.map((l) => ({ id: l.id as string, book: { id: String(l.bookId), title: books.get(String(l.bookId))?.title ?? 'Deleted book', author: books.get(String(l.bookId))?.author ?? '' }, student: person(l.studentId), issuedOn: l.issuedOn, dueOn: l.dueOn, renewals: l.renewals, returnedOn: l.returnedOn ?? null, lost: l.lost, late: !l.returnedOn && l.dueOn < day, fineNow: l.returnedOn ? 0 : fineOf(l.dueOn, day, finePerDay), fine: l.fine, fineState: l.fineState, fineNote: l.fineNote, invoiceId: l.invoiceId ? String(l.invoiceId) : null, remindedOn: l.remindedOn ?? null }));
}
const myBooks = async (req: Request, branchId?: string) => Book.distinct('_id', await inScope(req, branchId));
library.get('/loans', async (req, res) => {
  const q = parse(z.object({ q: searchSchema, state: z.enum(['out', 'late', 'returned']).default('out'), studentId: idSchema.optional(), branchId: idSchema.optional(), page: pageSchema }), req.query);
  const workspaceId = wsId(req);
  const rx = { $regex: escapeRe(q.q), $options: 'i' };
  const [students, titles] = q.q ? await Promise.all([Student.distinct('_id', { ...studentScope(req), workspaceId, name: rx }), Book.distinct('_id', { workspaceId, title: rx })]) : [[], []];
  const where = { workspaceId, bookId: { $in: await myBooks(req, q.branchId) }, ...(q.state === 'returned' ? { returnedOn: { $ne: null } } : { returnedOn: null, ...(q.state === 'late' ? { dueOn: { $lt: today(req) } } : {}) }), ...(q.studentId ? { studentId: q.studentId } : {}), ...(q.q ? { $or: [{ studentId: { $in: students } }, { bookId: { $in: titles } }] } : {}) };
  const [rows, total] = await Promise.all([Loan.find(where).sort(q.state === 'returned' ? { returnedOn: -1, _id: -1 } : { dueOn: 1, _id: 1 }).skip((q.page - 1) * PAGE).limit(PAGE), Loan.countDocuments(where)]);
  res.json({ loans: await loanViews(req, rows), total, pages: pagesOf(total) });
});
library.post('/loans', async (req, res) => {
  const input = parse(z.object({ bookId: idSchema, studentId: idSchema, dueOn: daySchema.optional() }), req.body);
  const workspaceId = wsId(req);
  const [s, b] = [await activeStudent(req, input.studentId), await load(Book, req, input.bookId, 'Book')];
  const { days, max } = instituteOf(req.workspace!).library;
  const day = today(req);
  const dueOn = input.dueOn ?? addDays(day, days);
  if (dueOn < day) throw invalid('dueOn', 'Choose a day from today on.');
  if ((await Loan.countDocuments({ workspaceId, studentId: s._id, returnedOn: null })) >= max) throw conflict('TOO_MANY_BOOKS', `${s.name} already has ${max} ${max === 1 ? 'book' : 'books'}.`);
  const took = await Book.updateOne({ _id: b._id, workspaceId, active: true, $expr: { $lt: ['$out', '$copies'] } }, { $inc: { out: 1 } });
  if (!took.modifiedCount) throw conflict('NO_COPY', 'No copy of this book is free.');
  try {
    const l = await Loan.create({ workspaceId, bookId: b._id, studentId: s._id, issuedOn: day, dueOn, liveKey: `${b.id as string}:${s.id as string}`, by: req.user!.name });
    changed(req);
    res.status(201).json({ loan: (await loanViews(req, [l]))[0] });
  } catch (err) {
    await Book.updateOne({ _id: b._id, workspaceId }, { $inc: { out: -1 } });
    throw isDuplicate(err) ? conflict('HAS_BOOK', `${s.name} already has this book.`) : err;
  }
});
async function loadLoan(req: Request): Promise<LoanDoc> {
  const l = await Loan.findOne({ _id: objectId(req.params.id, 'Loan'), workspaceId: wsId(req), bookId: { $in: await myBooks(req) } });
  if (!l) throw notFound('Loan not found.');
  return l;
}
library.post('/loans/:id/renew', async (req, res) => {
  const l = await loadLoan(req);
  const day = today(req);
  if (l.returnedOn) throw conflict('RETURNED', 'This book is back already.');
  if (l.dueOn < day) throw conflict('LATE', 'This book is late. Take it back first, then lend it again.');
  if (l.renewals >= 3) throw conflict('RENEWED', 'A book can be extended 3 times.');
  l.set({ dueOn: addDays(day, instituteOf(req.workspace!).library.days), renewals: l.renewals + 1 });
  await l.save();
  changed(req);
  res.json({ loan: (await loanViews(req, [l]))[0] });
});
/** Back on the shelf, or lost. A fine goes on a bill of the student, or is let off with a reason. */
library.post('/loans/:id/return', async (req, res) => {
  const input = parse(z.object({ lost: z.boolean().default(false), fine: moneySchema.default(0), waive: z.boolean().default(false), note: z.string().trim().max(300).default('') }), req.body);
  const workspaceId = wsId(req);
  const l = await loadLoan(req);
  const day = today(req);
  if (l.returnedOn) throw conflict('RETURNED', 'This book is back already.');
  const due = fineOf(l.dueOn, day, instituteOf(req.workspace!).library.finePerDay);
  if (input.waive && !input.note) throw invalid('note', 'Write why the fine is let off.');
  if (!input.waive && input.fine < due && !input.note) throw invalid('note', 'Write why the fine is lower.');
  const fine = input.waive ? due : input.fine;
  let invoiceId: Types.ObjectId | null = null;
  if (fine > 0 && !input.waive) {
    await assertFeature(workspaceId, 'fees');
    const [s, b] = [await Student.findOne({ _id: l.studentId, workspaceId }), await Book.findOne({ _id: l.bookId, workspaceId }).select('title').lean()];
    if (!s) throw notFound('Student not found.');
    const batchKey = `library:${l.id as string}`;
    const title = `${input.lost ? 'Lost book' : 'Library fine'}: ${b?.title ?? 'book'}`.slice(0, 150);
    // The bill first: when something breaks here, the book is still out and the button can be pressed again.
    try {
      invoiceId = (await createInvoice(req.workspace!, { subjectType: 'student', subjectId: s._id, subjectName: s.name, contactId: s.contactId, title, items: [{ name: title, quantity: 1, price: fine }], dueDate: day, head: 'Library fine', batchKey, by: req.user!.name, userId: req.user!._id }))._id;
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      invoiceId = (await FeeInvoice.findOne({ workspaceId, batchKey }).select('_id').lean())?._id ?? null;
    }
  }
  const done = await Loan.findOneAndUpdate({ _id: l._id, workspaceId, returnedOn: null }, { $set: { returnedOn: day, lost: input.lost, fine, fineState: !fine ? 'none' : input.waive ? 'waived' : 'billed', fineNote: input.note, invoiceId }, $unset: { liveKey: 1 } }, { new: true });
  if (!done) throw conflict('RETURNED', 'This book is back already.');
  // A lost copy does not come back to the shelf. The last one: the book leaves the list.
  await Book.updateOne({ _id: l.bookId, workspaceId }, input.lost ? [{ $set: { out: { $subtract: ['$out', 1] }, copies: { $max: [1, { $subtract: ['$copies', 1] }] }, active: { $and: ['$active', { $gt: ['$copies', 1] }] } } }] : { $inc: { out: -1 } });
  if (fine) await audit(req, { workspaceId, action: input.waive ? 'services.fine_waived' : 'services.fine_billed', targetType: 'loan', targetId: l.id as string, metadata: { fine, note: input.note } });
  changed(req);
  res.json({ loan: (await loanViews(req, [done]))[0] });
});
/** One message a day for each book, however often the button is pressed. */
library.post('/remind', async (req, res) => {
  const input = parse(z.object({ loanId: idSchema.optional() }), req.body);
  const day = today(req);
  const rows = await Loan.find({ workspaceId: wsId(req), bookId: { $in: await myBooks(req) }, returnedOn: null, ...(input.loanId ? { _id: input.loanId } : { dueOn: { $lt: day } }) }).limit(500);
  if (!rows.length) throw conflict('NOTHING_LATE', 'No book is late.');
  const out = { sent: 0, failed: 0, reason: null as string | null };
  for (let i = 0; i < rows.length; i += 10) {
    for (const r of await Promise.all(rows.slice(i, i + 10).map((l) => remindLoan(req.workspace!, l, day)))) {
      out.sent += r.sent;
      out.failed += r.failed;
      out.reason ??= r.reason;
    }
  }
  changed(req);
  res.json(out);
});

// ================ Hostel ================

const hostel = Router({ mergeParams: true });
servicesRouter.use('/hostel', serviceOn('hostel'), requirePermission('hostel:manage'), hostel);
const roomView = (r: RoomDoc, taken: number) => ({ id: r.id as string, name: r.name, block: r.block, kind: r.kind, beds: r.beds, fee: r.fee, active: r.active, taken, branchId: r.branchId ? String(r.branchId) : null });

hostel.get('/', async (req, res) => {
  const { branchId } = parse(z.object({ branchId: idSchema.optional() }), req.query);
  const rooms = await HostelRoom.find(await inScope(req, branchId)).sort({ active: -1, block: 1, name: 1 }).limit(1000);
  const stays = await HostelStay.find({ workspaceId: wsId(req), roomId: { $in: rooms.map((r) => r._id) }, ...LIVE }).lean();
  const person = await peopleOf(wsId(req), stays.map((s) => s.studentId));
  res.json({ today: today(req), rooms: rooms.map((r) => roomView(r, stays.filter((s) => s.roomId.equals(r._id)).length)), stays: stays.map((s) => ({ id: String(s._id), roomId: String(s.roomId), from: s.from, student: person(s.studentId) })).sort((a, b) => a.student.name.localeCompare(b.student.name)) });
});
const roomFields = z.object({ name: z.string().trim().min(1, 'Enter the room number.').max(40), block: z.string().trim().max(60), kind: z.enum(['any', 'boys', 'girls']), beds: z.number().int().min(1, 'At least one bed.').max(200), fee: moneySchema, active: z.boolean(), branchId: branchInput });
const sameRoom = unique('name', 'There is already a room with this number in the block.');
hostel.post('/rooms', async (req, res) => {
  const input = parse(roomFields.partial().extend({ name: roomFields.shape.name, beds: roomFields.shape.beds }), req.body);
  await checkPlace(req, input.branchId);
  const r = (await HostelRoom.create({ ...input, workspaceId: wsId(req) } as never).catch(sameRoom)) as unknown as RoomDoc;
  changed(req);
  res.status(201).json({ room: roomView(r, 0) });
});
hostel.patch('/rooms/:id', async (req, res) => {
  const input = parse(roomFields.partial(), req.body);
  await checkPlace(req, input.branchId);
  const r = await load(HostelRoom, req, req.params.id, 'Room');
  const taken = await HostelStay.countDocuments({ workspaceId: wsId(req), roomId: r._id, ...LIVE });
  if (input.active === false && taken) throw conflict('ROOM_IN_USE', `${taken} ${taken === 1 ? 'student lives' : 'students live'} in this room.`);
  if (input.beds !== undefined && input.beds < taken) throw invalid('beds', `${taken} beds are taken.`);
  r.set(input);
  await r.save().catch(sameRoom);
  changed(req);
  res.json({ room: roomView(r, taken) });
});
hostel.post('/stays', async (req, res) => {
  const input = parse(z.object({ studentId: idSchema, roomId: idSchema, from: daySchema.optional() }), req.body);
  const [s, r] = [await activeStudent(req, input.studentId), await load(HostelRoom, req, input.roomId, 'Room')];
  if (!r.active) throw conflict('ROOM_OFF', 'This room is not used any more.');
  if ((r.kind === 'boys' && s.gender === 'female') || (r.kind === 'girls' && s.gender === 'male')) throw invalid('roomId', r.kind === 'boys' ? 'This room is for boys.' : 'This room is for girls.');
  await takePlace(HostelStay, wsId(req), s._id, { roomId: r._id }, {}, input.from ?? today(req), r.beds, 'All beds of this room are taken.');
  changed(req);
  res.status(201).json({ ok: true });
});
const myRooms = (req: Request) => HostelRoom.distinct('_id', { workspaceId: wsId(req), ...branchLimit(req) });
hostel.post('/stays/:id/end', async (req, res) => {
  const r = await HostelStay.findOneAndUpdate({ _id: objectId(req.params.id, 'Student'), workspaceId: wsId(req), roomId: { $in: await myRooms(req) }, ...LIVE }, { $set: { to: today(req) }, $unset: { liveKey: 1 } });
  if (!r) throw notFound('This student has no bed any more.');
  changed(req);
  res.json({ ok: true });
});
const livedOn = async (req: Request, day: string) => HostelStay.find({ workspaceId: wsId(req), roomId: { $in: await myRooms(req) }, from: { $lte: day }, $or: [{ to: null }, { to: { $gt: day } }] }).lean();
hostel.get('/roll', async (req, res) => {
  const day = parse(z.object({ day: daySchema.optional() }), req.query).day ?? today(req);
  const stays = await livedOn(req, day);
  const ids = stays.map((s) => s.studentId);
  const [marks, rooms, person] = await Promise.all([HostelRoll.find({ workspaceId: wsId(req), day, studentId: { $in: ids } }).lean(), HostelRoom.find({ workspaceId: wsId(req), _id: { $in: stays.map((s) => s.roomId) } }).select('name block').lean().then(byId), peopleOf(wsId(req), ids)]);
  res.json({ day, today: today(req), by: marks[0]?.by ?? null, people: stays.map((s) => ({ student: person(s.studentId), room: [rooms.get(String(s.roomId))?.block, rooms.get(String(s.roomId))?.name].filter(Boolean).join(' '), status: marks.find((m) => m.studentId.equals(s.studentId))?.status ?? null })).sort((a, b) => a.room.localeCompare(b.room, 'en', { numeric: true }) || a.student.name.localeCompare(b.student.name)) });
});
hostel.put('/roll', async (req, res) => {
  const input = parse(z.object({ day: daySchema, marks: z.array(z.object({ studentId: idSchema, status: z.enum(ROLL) })).min(1, 'Mark at least one student.').max(2000) }), req.body);
  if (input.day > today(req)) throw invalid('day', 'Choose a day up to today.');
  const lives = new Set((await livedOn(req, input.day)).map((s) => String(s.studentId)));
  if (input.marks.some((m) => !lives.has(m.studentId))) throw new AppError(400, 'NOT_A_RESIDENT', 'Somebody in this list did not live in the hostel on that day. Open the list again.');
  const workspaceId = wsId(req);
  await HostelRoll.bulkWrite(input.marks.map((m) => ({ updateOne: { filter: { workspaceId, day: input.day, studentId: new Types.ObjectId(m.studentId) }, update: { $set: { status: m.status, by: req.user!.name } }, upsert: true } })), { ordered: false });
  changed(req);
  res.json({ saved: input.marks.length });
});
hostel.post('/bills', requirePermission('fees:manage'), async (req, res) => {
  const input = parse(billSchema, req.body);
  const rooms = await HostelRoom.find({ workspaceId: wsId(req), ...branchLimit(req) }).select('fee').lean().then(byId);
  const stays = await HostelStay.find({ workspaceId: wsId(req), roomId: { $in: [...rooms.values()].map((r) => r._id) }, ...LIVE }).lean();
  const r = await billMonth(req, 'hostel', 'Hostel fee', stays.map((s) => ({ studentId: s.studentId, fee: rooms.get(String(s.roomId))?.fee ?? 0 })), input);
  if (!input.preview) {
    await audit(req, { workspaceId: wsId(req), action: 'services.hostel_billed', metadata: { month: input.month, bills: r.count } });
    changed(req);
  }
  res.status(input.preview ? 200 : 201).json(r);
});
