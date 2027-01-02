import { Router, type Request } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { publish } from '../../realtime/bus.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { Enquiry, Student } from '../education/education.model.js';
import { FeePayment } from '../fees/fees.model.js';
import { dayIn } from '../fees/fees.service.js';
import { ClinicLead, Patient, Visit } from '../practice/practice.model.js';
import { addDays, isRealDate, zonedToUtc } from '../reminders/schedule.js';
import { can, seesOwnOnly, type Role } from '../roles.js';

/** Mounted at /api/workspaces/:workspaceId/panel/referrals. */
export const referralRouter = Router({ mergeParams: true });
const roleOf = (req: Request) => req.membership!.role as Role;
const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });

/** One person who was sent, by whom, and whose bills count as theirs. */
interface Referred {
  by: Types.ObjectId;
  joined: boolean;
  subjects: Types.ObjectId[];
}
const range = (from: string, to: string, tz: string) => ({ $gte: zonedToUtc(from, '00:00', tz), $lt: zonedToUtc(addDays(to, 1), '00:00', tz) });

async function educationReferrals(workspaceId: Types.ObjectId, from: string, to: string, tz: string): Promise<Referred[]> {
  const enquiries = await Enquiry.find({ workspaceId, referredBy: { $ne: null }, createdAt: range(from, to, tz) }).select('referredBy contactId studentName studentId').lean();
  // Asking about two courses is still one person.
  const people = new Map<string, Referred>();
  for (const e of enquiries) {
    const key = `${String(e.referredBy)}:${String(e.contactId)}:${e.studentName.toLowerCase()}`;
    const p = people.get(key) ?? { by: e.referredBy!, joined: false, subjects: [] };
    if (e.studentId) {
      p.joined = true;
      if (!p.subjects.some((x) => x.equals(e.studentId!))) p.subjects.push(e.studentId);
    }
    people.set(key, p);
  }
  return [...people.values()];
}

async function clinicReferrals(workspaceId: Types.ObjectId, from: string, to: string, tz: string): Promise<Referred[]> {
  const sent = { workspaceId, referredBy: { $ne: null }, referredAt: range(from, to, tz) };
  const [patients, leads] = await Promise.all([Patient.find(sent).select('referredBy contactId').lean(), ClinicLead.find(sent).select('referredBy contactId').lean()]);
  const onLeads = await Patient.find({ workspaceId, contactId: { $in: leads.map((l) => l.contactId) } }).select('contactId referredBy').lean();
  // A lead who became a patient is counted as that patient.
  const open = leads.filter((l) => !onLeads.some((p) => p.contactId.equals(l.contactId) && p.referredBy?.equals(l.referredBy!)));
  const rows = [...patients.map((p) => ({ by: p.referredBy!, subjects: [p._id] })), ...open.map((l) => ({ by: l.referredBy!, subjects: onLeads.filter((p) => p.contactId.equals(l.contactId)).map((p) => p._id) }))];
  const visited = new Set((await Visit.distinct('patientId', { workspaceId, patientId: { $in: rows.flatMap((r) => r.subjects) }, status: { $ne: 'left' } })).map(String));
  return rows.map((r) => ({ ...r, joined: r.subjects.some((x) => visited.has(String(x))) }));
}

/** Who sent people, how many of them joined or came in, and what those paid so far. */
referralRouter.get('/report', requirePermission('batches:manage'), async (req, res) => {
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const day = z.string().refine(isRealDate, 'Choose a date.').optional();
  const q = parse(z.object({ from: day, to: day }), req.query);
  const to = q.to ?? dayIn(ws.timezone);
  const from = q.from ?? addDays(to, -29);
  if (from > to || from < addDays(to, -366)) throw invalid('from', 'Choose a period of at most one year.');
  const education = ws.panel === 'education';
  if (!education && ws.panel !== 'clinic') throw notFound('Not found.');
  const rows = await (education ? educationReferrals : clinicReferrals)(workspaceId, from, to, ws.timezone);
  const money = can(req.membership!, 'fees:view');
  const who = { workspaceId, _id: { $in: rows.map((r) => r.by) } };
  const [names, payments] = await Promise.all([
    education ? Student.find(who).select('name number').lean() : Patient.find(who).select('name number').lean(),
    money ? FeePayment.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectId: { $in: rows.flatMap((r) => r.subjects) } } }, { $group: { _id: '$subjectId', n: { $sum: { $cond: [{ $eq: ['$type', 'refund'] }, { $multiply: ['$amount', -1] }, '$amount'] } } } }]) : [],
  ]);
  const paid = new Map(payments.map((p) => [String(p._id), p.n]));
  const by = new Map<string, { people: number; joined: number; subjects: Set<string> }>();
  for (const r of rows) {
    const t = by.get(String(r.by)) ?? { people: 0, joined: 0, subjects: new Set<string>() };
    t.people++;
    if (r.joined) t.joined++;
    for (const s of r.subjects) t.subjects.add(String(s));
    by.set(String(r.by), t);
  }
  const list = [...by].map(([id, t]) => {
    const p = names.find((n) => String(n._id) === id);
    return { id: p ? id : null, name: p?.name ?? 'Deleted record', people: t.people, joined: t.joined, ...(money ? { received: [...t.subjects].reduce((n, s) => n + (paid.get(s) ?? 0), 0) } : {}) };
  });
  res.json({ from, to, currency: ws.currency, referrers: list.sort((a, b) => b.joined - a.joined || b.people - a.people) });
});

// ---- Clinic: who sent this patient or lead. Education keeps it on the enquiry. ----

const clinicOnly = requirePermission('patients:manage');
const load = async (req: Request) => {
  const p = req.workspace!.panel === 'clinic' ? await Patient.findOne({ _id: objectId(req.params.id, 'Patient'), workspaceId: req.workspace!._id }) : null;
  if (!p) throw notFound('Patient not found.');
  return p;
};
async function referrer(req: Request) {
  const { referredBy } = parse(z.object({ referredBy: z.string().regex(/^[a-f0-9]{24}$/, 'Choose a patient.').nullable() }), req.body);
  if (!referredBy) return null;
  const p = await Patient.findOne({ _id: referredBy, workspaceId: req.workspace!._id }).select('contactId').lean();
  if (!p) throw invalid('referredBy', 'Choose a patient.');
  return p;
}
const ref = (p: { _id: unknown; name: string; number: number }) => ({ id: String(p._id), name: p.name, number: p.number });

referralRouter.get('/patients/:id', clinicOnly, async (req, res) => {
  const p = await load(req);
  const workspaceId = req.workspace!._id;
  const [by, sent, leads] = await Promise.all([p.referredBy ? Patient.findOne({ _id: p.referredBy, workspaceId }).select('name number').lean() : null, Patient.find({ workspaceId, referredBy: p._id }).select('name number contactId').sort({ createdAt: -1 }).limit(100).lean(), ClinicLead.find({ workspaceId, referredBy: p._id }).select('contactId').lean()]);
  res.json({ referredBy: by ? ref(by) : null, referred: sent.map(ref), leads: leads.filter((l) => !sent.some((x) => x.contactId.equals(l.contactId))).length });
});

referralRouter.put('/patients/:id', clinicOnly, async (req, res) => {
  const p = await load(req);
  const by = await referrer(req);
  if (by?._id.equals(p._id) || (by && (await Patient.exists({ _id: by._id, workspaceId: req.workspace!._id, referredBy: p._id })))) throw invalid('referredBy', 'Choose another patient.');
  await Patient.updateOne({ _id: p._id, workspaceId: req.workspace!._id }, { $set: { referredBy: by?._id ?? null, referredAt: by ? (p.referredBy ? (p.referredAt ?? new Date()) : new Date()) : null } });
  await audit(req, { workspaceId: req.workspace!._id, action: 'clinic.referral_changed', targetType: 'patient', targetId: p.id as string, metadata: { referredBy: by ? String(by._id) : null } });
  publish(req.workspace!.id as string, { type: 'panel.changed' });
  res.json({ ok: true });
});

referralRouter.put('/leads/:id', clinicOnly, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const contact = req.workspace!.panel === 'clinic' ? await Contact.findOne({ _id: objectId(req.params.id, 'Lead'), workspaceId }).select('ownerId').lean() : null;
  if (!contact || (seesOwnOnly(roleOf(req)) && contact.ownerId && !contact.ownerId.equals(req.user!._id))) throw notFound('Lead not found.');
  const by = await referrer(req);
  if (by?.contactId.equals(contact._id)) throw invalid('referredBy', 'Choose another patient.');
  const old = await ClinicLead.findOne({ workspaceId, contactId: contact._id }).lean();
  await ClinicLead.updateOne({ workspaceId, contactId: contact._id }, { $set: { referredBy: by?._id ?? null, referredAt: by ? (old?.referredAt ?? new Date()) : null } }, { upsert: true });
  await audit(req, { workspaceId, action: 'clinic.referral_changed', targetType: 'contact', targetId: String(contact._id), metadata: { referredBy: by ? String(by._id) : null } });
  publish(req.workspace!.id as string, { type: 'panel.changed' });
  res.json({ ok: true });
});
