import { Router, type Request } from 'express';
import { Schema, Types, model, type InferSchemaType } from 'mongoose';
import { z } from 'zod';
import { tenantScoped, workspaceIdField } from '../../db/tenantPlugin.js';
import { notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { visibilityFilter } from '../inbox/conversation.service.js';
import { ParentConsent } from '../privacy/privacy.model.js';
import { changed, escapeRe, has, idSchema, invalid, studentScope } from './access.js';
import { inBranch } from './branch.model.js';
import { Student } from './education.model.js';

/**
 * More about a parent. The parent themselves is the contact of their children (one number, one
 * person), so all children of a family are found by that contact, never by name.
 */
const guardianSchema = new Schema(
  {
    workspaceId: workspaceIdField,
    contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
    fatherName: { type: String, trim: true, maxlength: 120, default: '' },
    motherName: { type: String, trim: true, maxlength: 120, default: '' },
    relation: { type: String, trim: true, maxlength: 40, default: '' },
    altPhone: { type: String, default: null },
    occupation: { type: String, trim: true, maxlength: 120, default: '' },
    address: { type: String, trim: true, maxlength: 500, default: '' },
    emergencyName: { type: String, trim: true, maxlength: 120, default: '' },
    emergencyPhone: { type: String, default: null },
  },
  { timestamps: true },
);
guardianSchema.plugin(tenantScoped);
guardianSchema.index({ workspaceId: 1, contactId: 1 }, { unique: true });
export const Guardian = model('EduGuardian', guardianSchema);
type GuardianRow = InferSchemaType<typeof guardianSchema>;

export const guardianRouter = Router({ mergeParams: true });
guardianRouter.use(requirePermission('students:manage'));
const PER_PAGE = 50;

const details = (g: GuardianRow | null) => ({
  fatherName: g?.fatherName ?? '',
  motherName: g?.motherName ?? '',
  relation: g?.relation ?? '',
  altPhone: g?.altPhone ?? null,
  occupation: g?.occupation ?? '',
  address: g?.address ?? '',
  emergencyName: g?.emergencyName ?? '',
  emergencyPhone: g?.emergencyPhone ?? null,
});
/** The latest answer for each child (privacy: a change of mind is a new line). */
async function consentOf(workspaceId: Types.ObjectId, studentIds: Types.ObjectId[]): Promise<Map<string, boolean>> {
  const rows = await ParentConsent.aggregate<{ _id: Types.ObjectId; given: boolean }>([{ $match: { workspaceId, studentId: { $in: studentIds } } }, { $sort: { _id: -1 } }, { $group: { _id: '$studentId', given: { $first: '$given' } } }]);
  return new Map(rows.map((r) => [String(r._id), r.given]));
}

guardianRouter.get('/', async (req, res) => {
  const input = parse(z.object({ q: z.string().trim().max(100).default(''), branchId: idSchema.optional(), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const workspaceId = req.workspace!._id;
  const and: Record<string, unknown>[] = [{ archivedAt: null }];
  if (input.branchId) and.push(await inBranch(workspaceId, input.branchId));
  if (input.q) {
    const rx = { $regex: escapeRe(input.q), $options: 'i' };
    const digits = input.q.replace(/\D/g, '').replace(/^0+/, '');
    const contacts = await Contact.find({ workspaceId, $or: [{ name: rx }, { profileName: rx }, ...(digits.length >= 3 ? [{ phoneE164: { $regex: digits } }] : [])] }).select('_id').limit(2000).lean();
    // Searching a child's name finds the parent.
    and.push({ $or: [{ name: rx }, { guardianName: rx }, { contactId: { $in: contacts.map((c) => c._id) } }] });
  }
  const [page] = await Student.aggregate<{ rows: { _id: Types.ObjectId; name: string }[]; total: { n: number }[] }>([
    { $match: { ...studentScope(req), workspaceId, $and: and } },
    { $sort: { name: 1 } },
    { $group: { _id: '$contactId', name: { $max: '$guardianName' } } },
    { $sort: { name: 1, _id: 1 } },
    { $facet: { rows: [{ $skip: (input.page - 1) * PER_PAGE }, { $limit: PER_PAGE }], total: [{ $count: 'n' }] } },
  ]);
  const ids = (page?.rows ?? []).map((r) => r._id);
  const [contacts, children, guardians, due] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: ids } }).select('name profileName phoneE164 email').lean(),
    Student.find({ ...studentScope(req), workspaceId, contactId: { $in: ids }, archivedAt: null }).select('name number status guardianName guardianRelation contactId').sort({ name: 1 }).lean(),
    Guardian.find({ workspaceId, contactId: { $in: ids } }).lean(),
    has(req, 'fees:view') ? FeeInvoice.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectType: 'student', contactId: { $in: ids }, status: { $in: ['open', 'partial'] } } }, { $group: { _id: '$contactId', n: { $sum: { $subtract: ['$total', '$paid'] } } } }]) : null,
  ]);
  const consent = await consentOf(workspaceId, children.map((s) => s._id));
  const total = page?.total[0]?.n ?? 0;
  res.json({
    parents: ids.map((id) => {
      const c = contacts.find((x) => x._id.equals(id));
      const mine = children.filter((s) => s.contactId.equals(id));
      const g = guardians.find((x) => x.contactId.equals(id));
      return {
        id: String(id),
        name: mine.find((s) => s.guardianName)?.guardianName || c?.name || c?.profileName || c?.phoneE164 || 'Deleted contact',
        relation: g?.relation || mine.find((s) => s.guardianRelation)?.guardianRelation || '',
        phone: c?.phoneE164 ?? null,
        email: c?.email ?? null,
        children: mine.map((s) => ({ id: String(s._id), name: s.name, number: s.number, status: s.status, consent: consent.get(String(s._id)) ?? null })),
        due: due ? (due.find((d) => d._id.equals(id))?.n ?? 0) : null,
      };
    }),
    total,
    pages: Math.max(1, Math.ceil(total / PER_PAGE)),
  });
});

async function parentView(req: Request, contactId: Types.ObjectId) {
  const workspaceId = req.workspace!._id;
  const children = await Student.find({ ...studentScope(req), workspaceId, contactId }).select('name number status guardianName guardianRelation joinedOn').sort({ name: 1 }).lean();
  if (!children.length) throw notFound('Parent not found.');
  const [contact, guardian, chat, due] = await Promise.all([
    Contact.findOne({ _id: contactId, workspaceId }).select('name profileName phoneE164 email consent').lean(),
    Guardian.findOne({ workspaceId, contactId }).lean(),
    Conversation.findOne({ workspaceId, contactId, ...visibilityFilter(req.membership!) }).select('_id').lean(),
    has(req, 'fees:view') ? FeeInvoice.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { workspaceId, subjectId: { $in: children.map((c) => c._id) }, status: { $in: ['open', 'partial'] } } }, { $group: { _id: '$subjectId', n: { $sum: { $subtract: ['$total', '$paid'] } } } }]) : null,
  ]);
  const consent = await consentOf(workspaceId, children.map((s) => s._id));
  return {
    parent: {
      id: String(contactId),
      name: children.find((s) => s.guardianName)?.guardianName || contact?.name || contact?.profileName || contact?.phoneE164 || 'Deleted contact',
      phone: contact?.phoneE164 ?? null,
      email: contact?.email ?? null,
      optedOut: contact?.consent?.status === 'opted_out',
      chatId: chat ? String(chat._id) : null,
      ...details(guardian),
      relation: guardian?.relation || children.find((s) => s.guardianRelation)?.guardianRelation || '',
    },
    children: children.map((s) => ({ id: String(s._id), name: s.name, number: s.number, status: s.status, joinedOn: s.joinedOn, consent: consent.get(String(s._id)) ?? null, due: due ? (due.find((d) => d._id.equals(s._id))?.n ?? 0) : null })),
  };
}
guardianRouter.get('/:contactId', async (req, res) => {
  res.json(await parentView(req, objectId(req.params.contactId, 'Parent')));
});

const text = (max: number) => z.string().trim().max(max);
const editSchema = z
  .object({
    name: text(120).min(1, 'Enter a name.'),
    email: z.string().trim().email('Enter a valid email address.').max(254).or(z.literal('')),
    fatherName: text(120),
    motherName: text(120),
    relation: text(40),
    altPhone: text(30),
    occupation: text(120),
    address: text(500),
    emergencyName: text(120),
    emergencyPhone: text(30),
  })
  .partial();
guardianRouter.patch('/:contactId', async (req, res) => {
  const { name, email, altPhone, emergencyPhone, ...fields } = parse(editSchema, req.body);
  const workspaceId = req.workspace!._id;
  const contactId = objectId(req.params.contactId, 'Parent');
  await parentView(req, contactId);
  const phone = (v: string | undefined, field: string) => {
    if (v === undefined) return {};
    const p = v ? normalizePhone(v, req.workspace!.country) : null;
    if (v && !p) throw invalid(field, 'Enter a valid phone number.');
    return { [field]: p };
  };
  const set = { ...fields, ...phone(altPhone, 'altPhone'), ...phone(emergencyPhone, 'emergencyPhone') };
  if (Object.keys(set).length) await Guardian.updateOne({ workspaceId, contactId }, { $set: set, $setOnInsert: { workspaceId, contactId } }, { upsert: true });
  // Shown on every child and on the chat, so the name is the same everywhere.
  if (name !== undefined || fields.relation !== undefined) await Student.updateMany({ workspaceId, contactId }, { $set: { ...(name !== undefined ? { guardianName: name } : {}), ...(fields.relation !== undefined ? { guardianRelation: fields.relation } : {}) } });
  if (name !== undefined || email !== undefined) {
    const contact = await Contact.findOne({ _id: contactId, workspaceId });
    if (contact) {
      if (name !== undefined) contact.name = name;
      if (email !== undefined) contact.email = email.toLowerCase() || null;
      await contact.save();
    }
  }
  await audit(req, { workspaceId, action: 'education.parent_updated', targetType: 'parent', targetId: String(contactId), metadata: { fields: Object.keys(req.body as object) } });
  changed(req);
  res.json(await parentView(req, contactId));
});
