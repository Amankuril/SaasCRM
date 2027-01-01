import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { Contact, IN_AUDIENCE } from '../contacts/contact.model.js';
import { enquiryScope, namesOf, studentScope, teacherStudentIds } from '../education/access.js';
import { Enquiry, Student } from '../education/education.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { User } from '../auth/user.model.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { visibilityFilter } from '../inbox/conversation.service.js';
import { doctorScope, ownPatientIds } from '../practice/access.js';
import { Patient } from '../practice/practice.model.js';
import { can, reaches, type Permission, type Role } from '../roles.js';

/**
 * One search box for people, at /api/workspaces/:workspaceId/search. Each kind follows the rules of
 * its own list: what someone cannot find there, they cannot find here.
 */
export const searchRouter = Router({ mergeParams: true });

const FOUND = 40;
const SHOWN = 8;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Hit {
  kind: 'student' | 'enquiry' | 'patient' | 'contact' | 'parent' | 'receipt' | 'staff';
  id: string;
  name: string;
  number: number | null;
  /** Parent, contact or relation: who else belongs to this line. */
  detail: string;
  status: string | null;
  phone: string | null;
  contactId: string | null;
  chatId: string | null;
  /** The oldest unpaid bill, for people who may send a payment link. */
  bill: { id: string; amount: number } | null;
}

searchRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2, 'Type at least 2 letters or numbers.').max(80) }), req.query);
  const role = req.membership!.role as Role;
  const has = (p: Permission) => can(req.membership!, p);
  const panel = req.workspace!.panel ?? 'general';
  const workspaceId = req.workspace!._id;
  // "098765 43210" is saved as +919876543210. A few digits need no letters around them to count as a phone search.
  const digits = q.replace(/\D/g, '').replace(/^0+/, '');
  const phone = digits.length >= 3 && !/\p{L}/u.test(q) ? { $regex: digits } : null;
  const name = { $regex: escapeRe(q), $options: 'i' };
  const seesContacts = reaches(role, '/contacts');

  const contacts = seesContacts ? await Contact.find({ workspaceId, ...IN_AUDIENCE, ...(phone ? { phoneE164: phone } : { $or: [{ name }, { profileName: name }] }) }).select('name profileName phoneE164').limit(FOUND).maxTimeMS(5000).lean() : [];
  const hits: Hit[] = [];
  if (panel === 'education' && has('students:view')) hits.push(...(await students(req, name, phone, digits)));
  if (panel === 'education' && has('students:manage')) hits.push(...(await enquiries(req, name, contacts.map((c) => c._id))));
  if (panel === 'education' && has('students:manage')) hits.push(...(await parents(req, name, phone)));
  if (panel === 'education' && has('fees:view')) hits.push(...(await receipts(req, q)));
  if (panel === 'education' && has('members:read') && !phone) hits.push(...(await staff(req, name)));
  if (panel === 'clinic' && has('patients:view')) hits.push(...(await patients(req, q, name, phone)));
  hits.push(...contacts.map((c): Hit => ({ kind: 'contact', id: String(c._id), name: c.name || c.profileName || c.phoneE164, number: null, detail: '', status: null, phone: c.phoneE164, contactId: String(c._id), chatId: null, bill: null })));

  // People whose name starts with the text come first.
  const start = q.toLowerCase();
  const rank = (h: Hit) => (h.name.toLowerCase().startsWith(start) ? 0 : 1);
  const results = (['student', 'parent', 'patient', 'enquiry', 'receipt', 'staff', 'contact'] as const).flatMap((kind) => hits.filter((h) => h.kind === kind).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, SHOWN));
  await Promise.all([addChats(req, seesContacts, results), addBills(req, has('fees:link'), results)]);
  res.set('Cache-Control', 'no-store').json({ results });
});

type Match = { $regex: string; $options?: string };

/** A parent is the contact of their children. */
async function parents(req: Request, name: Match, phone: Match | null): Promise<Hit[]> {
  const workspaceId = req.workspace!._id;
  const contacts = phone ? await Contact.find({ workspaceId, phoneE164: phone }).select('_id').limit(1000).lean() : [];
  const rows = await Student.find({ ...studentScope(req), workspaceId, archivedAt: null, ...(phone ? { contactId: { $in: contacts.map((c) => c._id) } } : { guardianName: name }) }).select('name guardianName contactId').limit(FOUND).maxTimeMS(5000).lean();
  const phones = await Contact.find({ workspaceId, _id: { $in: rows.map((s) => s.contactId) } }).select('name phoneE164').lean();
  return [...new Set(rows.map((s) => String(s.contactId)))].map((id) => {
    const children = rows.filter((s) => String(s.contactId) === id);
    const c = phones.find((x) => String(x._id) === id);
    return { kind: 'parent', id, name: children.find((s) => s.guardianName)?.guardianName || c?.name || c?.phoneE164 || 'Parent', number: null, detail: children.map((s) => s.name).join(', '), status: null, phone: c?.phoneE164 ?? null, contactId: id, chatId: null, bill: null };
  });
}

/** By receipt number ("1024", "#1024") or the payment reference. */
async function receipts(req: Request, q: string): Promise<Hit[]> {
  const workspaceId = req.workspace!._id;
  const number = /^#?\d{1,9}$/.test(q) ? Number(q.replace('#', '')) : null;
  const or = [...(number !== null ? [{ receipt: number }] : []), ...(q.length >= 5 ? [{ reference: q }] : [])];
  if (!or.length) return [];
  const reach = req.membership!.branchIds?.length ? { subjectId: { $in: await Student.distinct('_id', { ...studentScope(req), workspaceId }) } } : {};
  const rows = await FeePayment.find({ ...reach, workspaceId, $or: or }).select('receipt invoiceId subjectId amount day').limit(SHOWN).maxTimeMS(5000).lean();
  const bills = await FeeInvoice.find({ workspaceId, _id: { $in: rows.map((r) => r.invoiceId) } }).select('subjectName title').lean();
  return rows.map((r) => {
    const bill = bills.find((b) => b._id.equals(r.invoiceId));
    return { kind: 'receipt', id: String(r.invoiceId), name: `Receipt ${r.receipt}`, number: r.receipt, detail: [bill?.subjectName, bill?.title, r.day].filter(Boolean).join(' · '), status: null, phone: null, contactId: null, chatId: null, bill: null };
  });
}

async function staff(req: Request, name: Match): Promise<Hit[]> {
  const members = await WorkspaceMember.find({ workspaceId: req.workspace!._id }).select('userId role').limit(2000).lean();
  const users = await User.find({ _id: { $in: members.map((m) => m.userId) }, $or: [{ name }, { email: name }] }).select('name').limit(SHOWN).lean();
  const names = await namesOf(users.map((u) => u._id));
  return users.map((u) => ({ kind: 'staff', id: String(u._id), name: names.get(String(u._id)) ?? 'Member', number: null, detail: members.find((m) => m.userId.equals(u._id))?.role.replace('_', ' ') ?? '', status: null, phone: null, contactId: null, chatId: null, bill: null }));
}

async function students(req: Request, name: Match, phone: Match | null, digits: string): Promise<Hit[]> {
  const workspaceId = req.workspace!._id;
  const teacher = req.membership!.role === 'teacher';
  // Teachers do not see phone numbers or parents, so they cannot search by them either.
  const parents = !teacher && phone ? await Contact.find({ workspaceId, phoneE164: phone }).select('_id').limit(1000).lean() : [];
  const or: Record<string, unknown>[] = phone ? [...(/^\d{1,9}$/.test(digits) ? [{ number: Number(digits) }] : []), ...(teacher ? [] : [{ contactId: { $in: parents.map((c) => c._id) } }])] : [{ name }, ...(teacher ? [] : [{ guardianName: name }])];
  if (!or.length) return [];
  const rows = await Student.find({ ...studentScope(req), workspaceId, archivedAt: null, ...(teacher ? { _id: { $in: await teacherStudentIds(req) } } : {}), $or: or }).select('name number status guardianName contactId').limit(FOUND).maxTimeMS(5000).lean();
  const phones = teacher ? [] : await Contact.find({ workspaceId, _id: { $in: rows.map((s) => s.contactId) } }).select('phoneE164').lean();
  return rows.map((s) => ({ kind: 'student', id: String(s._id), name: s.name, number: s.number, detail: teacher ? '' : s.guardianName, status: s.status, phone: phones.find((c) => c._id.equals(s.contactId))?.phoneE164 ?? null, contactId: teacher ? null : String(s.contactId), chatId: null, bill: null }));
}

/** Not the admitted ones: those are students now. */
async function enquiries(req: Request, name: Match, contactIds: Types.ObjectId[]): Promise<Hit[]> {
  const workspaceId = req.workspace!._id;
  const rows = await Enquiry.find({ ...enquiryScope(req), workspaceId, status: { $ne: 'admitted' }, $or: [{ studentName: name }, { contactId: { $in: contactIds } }] }).select('studentName contactId status').limit(FOUND).maxTimeMS(5000).lean();
  const people = await Contact.find({ workspaceId, _id: { $in: rows.map((e) => e.contactId) } }).select('name profileName phoneE164').lean();
  return rows.map((e) => {
    const c = people.find((x) => x._id.equals(e.contactId));
    const who = c ? c.name || c.profileName || c.phoneE164 : '';
    return { kind: 'enquiry', id: String(e._id), name: e.studentName || who || 'Enquiry', number: null, detail: e.studentName && who !== e.studentName ? who : '', status: e.status, phone: c?.phoneE164 ?? null, contactId: c ? String(c._id) : null, chatId: null, bill: null };
  });
}

/** Names and numbers only: nothing about visits, illness or treatment. */
async function patients(req: Request, q: string, name: Match, phone: Match | null): Promise<Hit[]> {
  const workspaceId = req.workspace!._id;
  const scope = await doctorScope(req);
  const number = /^#?\d{1,9}$/.test(q) ? Number(q.replace('#', '')) : null;
  const or = [...(phone ? [{ phoneE164: phone }] : [{ name }]), ...(number !== null ? [{ number }] : [])];
  const rows = await Patient.find({ workspaceId, archived: false, ...(scope ? { _id: { $in: await ownPatientIds(workspaceId, scope) } } : {}), $or: or }).select('name number relation phoneE164 contactId').limit(FOUND).maxTimeMS(5000).lean();
  return rows.map((p) => ({ kind: 'patient', id: String(p._id), name: p.name, number: p.number, detail: p.relation, status: null, phone: p.phoneE164, contactId: String(p.contactId), chatId: null, bill: null }));
}

/** Only chats the inbox would show this person. */
async function addChats(req: Request, inbox: boolean, hits: Hit[]): Promise<void> {
  if (!inbox) return;
  const ids = hits.flatMap((h) => (h.contactId ? [new Types.ObjectId(h.contactId)] : []));
  const chats = await Conversation.find({ workspaceId: req.workspace!._id, contactId: { $in: ids }, ...visibilityFilter(req.membership!) }).select('contactId').lean();
  for (const h of hits) h.chatId = chats.find((c) => String(c.contactId) === h.contactId)?._id.toString() ?? null;
}

async function addBills(req: Request, allowed: boolean, hits: Hit[]): Promise<void> {
  const people = hits.filter((h) => h.kind === 'student' || h.kind === 'patient');
  if (!allowed || !people.length) return;
  const open = await FeeInvoice.find({ workspaceId: req.workspace!._id, subjectId: { $in: people.map((h) => new Types.ObjectId(h.id)) }, status: { $in: ['open', 'partial'] } }).sort({ dueDate: 1, _id: 1 }).select('subjectId total paid').lean();
  for (const h of people) {
    const bill = open.find((i) => String(i.subjectId) === h.id && i.total > i.paid);
    if (bill) h.bill = { id: String(bill._id), amount: bill.total - bill.paid };
  }
}
