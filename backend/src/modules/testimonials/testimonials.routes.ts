import { Router, type Request } from 'express';
import { z } from 'zod';
import { forbidden, notFound } from '../../lib/errors.js';
import { objectId, parse } from '../../lib/validate.js';
import { publish } from '../../realtime/bus.js';
import { audit } from '../audit/audit.service.js';
import { Student } from '../education/education.model.js';
import { dayIn } from '../fees/fees.service.js';
import { Patient } from '../practice/practice.model.js';
import { isRealDate } from '../reminders/schedule.js';
import { can, type Role } from '../roles.js';
import { Testimonial, type TestimonialDoc } from './testimonial.model.js';

/** Mounted at /api/workspaces/:workspaceId/panel/testimonials. For the people who manage students or patients. */
export const testimonialRouter = Router({ mergeParams: true });

const KINDS = { students: { type: 'student', panel: 'education', needs: 'students:manage' }, patients: { type: 'patient', panel: 'clinic', needs: 'patients:manage' } } as const;

async function subject(req: Request, path: unknown, id: unknown) {
  const kind = KINDS[path as keyof typeof KINDS];
  const ws = req.workspace!;
  if (!kind || ws.panel !== kind.panel) throw notFound('Not found.');
  if (!can(req.membership!.role as Role, kind.needs)) throw forbidden();
  const q = { _id: objectId(id, 'Person'), workspaceId: ws._id };
  if (!(kind.type === 'student' ? await Student.exists(q) : await Patient.exists(q))) throw notFound('Person not found.');
  return { workspaceId: ws._id, subjectType: kind.type, subjectId: q._id };
}

function view(t: TestimonialDoc) {
  const p = t.permissions.at(-1)!;
  return { id: t.id as string, text: t.text, saidOn: t.saidOn, recordedBy: t.recordedBy ?? null, permission: { given: p.given, name: p.name, photo: p.photo, at: p.at, by: p.by ?? null }, withdrawn: !p.given && t.permissions.some((x) => x.given) };
}

const answer = z.object({ given: z.boolean(), name: z.boolean().default(false), photo: z.boolean().default(false) });
/** Without permission for the words, there is none for the name or a photo either. */
const answerOf = (req: Request, a: z.infer<typeof answer>) => ({ given: a.given, name: a.given && a.name, photo: a.given && a.photo, at: new Date(), by: req.user!.name });
const changed = (req: Request) => publish(req.workspace!.id as string, { type: 'panel.changed' });

testimonialRouter.get('/:kind/:id', async (req, res) => {
  const who = await subject(req, req.params.kind, req.params.id);
  res.json({ testimonials: (await Testimonial.find(who).sort({ createdAt: -1 }).limit(100)).map(view) });
});

testimonialRouter.post('/:kind/:id', async (req, res) => {
  const who = await subject(req, req.params.kind, req.params.id);
  const today = dayIn(req.workspace!.timezone);
  const body = parse(z.object({ text: z.string().trim().min(1, 'Enter what they said.').max(2000), saidOn: z.string().refine((d) => isRealDate(d) && d <= today, 'Choose today or an earlier day.'), permission: answer }), req.body);
  const t = await Testimonial.create({ ...who, text: body.text, saidOn: body.saidOn, recordedBy: req.user!.name, permissions: [answerOf(req, body.permission)] });
  await audit(req, { workspaceId: who.workspaceId, action: 'testimonial.recorded', targetType: who.subjectType, targetId: String(who.subjectId), metadata: { testimonialId: t.id as string, ...body.permission } });
  changed(req);
  res.status(201).json({ testimonial: view(t) });
});

testimonialRouter.put('/:kind/:id/:testimonialId/permission', async (req, res) => {
  const who = await subject(req, req.params.kind, req.params.id);
  const body = parse(answer, req.body);
  const t = await Testimonial.findOneAndUpdate({ ...who, _id: objectId(req.params.testimonialId, 'Testimonial') }, { $push: { permissions: answerOf(req, body) } }, { new: true });
  if (!t) throw notFound('Testimonial not found.');
  await audit(req, { workspaceId: who.workspaceId, action: 'testimonial.permission_changed', targetType: who.subjectType, targetId: String(who.subjectId), metadata: { testimonialId: t.id as string, ...body } });
  changed(req);
  res.json({ testimonial: view(t) });
});
