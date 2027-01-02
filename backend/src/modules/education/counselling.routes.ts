import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Appointment } from '../appointments/appointment.model.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Contact } from '../contacts/contact.model.js';
import { addDays } from '../reminders/schedule.js';
import { seesOwnOnly } from '../roles.js';
import { byId, daySchema, enquiryScope, roleOf, today } from './access.js';
import { counsellorWork } from './counselling.service.js';
import { readPeriod, span } from './dashboard.service.js';
import { Enquiry } from './education.model.js';
import { DEMO_STATUSES } from './enquiry.service.js';

/** Mounted at /education/counselling. Counsellors get their own work, those who see everybody the whole team. */
export const counsellingRouter = Router({ mergeParams: true });
const LIST = 12;

counsellingRouter.get('/', requirePermission('students:manage'), async (req, res) => {
  const q = parse(z.object({ from: daySchema.optional(), to: daySchema.optional() }), req.query);
  const now = today(req);
  const p = readPeriod(req, { from: q.from ?? addDays(q.to ?? now, -29), to: q.to ?? now });
  const workspaceId = req.workspace!._id;
  const own = seesOwnOnly(roleOf(req));
  const mine = { assigneeId: req.user!._id };
  const day = span({ from: now, to: now }, req.workspace!.timezone);
  const [team, calls, demos, waiting] = await Promise.all([
    counsellorWork(req, p),
    FollowUp.find({ workspaceId, status: 'open', dueAt: { $lt: day.$lt }, ...(own ? mine : {}) }).sort({ dueAt: 1 }).limit(LIST).lean(),
    Appointment.find({ workspaceId, startAt: day, status: { $in: [...DEMO_STATUSES] } }).sort({ startAt: 1 }).limit(50).select('contactId service startAt status').lean(),
    // Newest enquiries nobody has contacted.
    Enquiry.find({ ...enquiryScope(req), workspaceId, archivedAt: null, status: 'open', stage: 'new' }).sort({ createdAt: -1 }).limit(LIST).select('contactId studentName createdAt source').lean(),
  ]);
  // A counsellor sees the demos of their own enquiries.
  const reach = own ? new Set((await Enquiry.distinct('contactId', { ...enquiryScope(req), workspaceId, contactId: { $in: demos.map((d) => d.contactId) } })).map(String)) : null;
  const shown = demos.filter((d) => !reach || reach.has(String(d.contactId))).slice(0, LIST);
  const contacts = byId(await Contact.find({ workspaceId, _id: { $in: [...calls, ...shown, ...waiting].map((x) => x.contactId) } }).select('name profileName phoneE164').lean());
  const who = (id: unknown) => {
    const c = contacts.get(String(id));
    return { contactId: String(id), name: c?.name || c?.profileName || c?.phoneE164 || 'Deleted contact', phone: c?.phoneE164 ?? null };
  };
  res.json({
    from: p.from,
    to: p.to,
    currency: req.workspace!.currency,
    own,
    me: String(req.user!._id),
    team,
    today: {
      calls: calls.map((f) => ({ id: String(f._id), ...who(f.contactId), note: f.note, dueAt: f.dueAt, late: f.dueAt < new Date() })),
      demos: shown.map((d) => ({ id: String(d._id), ...who(d.contactId), service: d.service, startAt: d.startAt, status: d.status })),
      waiting: waiting.map((e) => ({ id: String(e._id), ...who(e.contactId), ...(e.studentName ? { name: e.studentName } : {}), createdAt: e.createdAt, source: e.source })),
    },
  });
});
