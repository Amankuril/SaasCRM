import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/errors.js';
import { uploadFileName } from '../../lib/fileName.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { nextNumber } from '../fees/fees.service.js';
import { PRIVATE_TYPES, storePrivateFile, toPublicPrivateFile } from '../panel/privateFile.service.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { changed, invalid } from './access.js';
import { DOCUMENT_STATUSES } from './education.model.js';
import { load, one } from './enquiry.routes.js';
import { admissionStages, mirrorStage } from './enquiry.service.js';

/** The admission form of an enquiry: start, documents, review, approval. Part of /education/enquiries. */
export const applicationRouter = Router({ mergeParams: true });

const DOCUMENTS = { coaching: ['Photo', 'Identity proof (Aadhaar)', 'Last marksheet'], school: ['Photo', 'Birth certificate', 'Aadhaar card', 'Transfer certificate', 'Last report card', 'Address proof'] };
const openOnly = async (req: Request) => {
  const e = await load(req);
  if (e.status !== 'open') throw conflict('ENQUIRY_CLOSED', 'This enquiry is closed.');
  return e;
};
const withForm = async (req: Request) => {
  const e = await openOnly(req);
  if (!e.application) throw notFound('This enquiry has no application yet.');
  return { e, form: e.application };
};

/** Starting the application moves the enquiry to that stage, when the pipeline has one. */
applicationRouter.post('/:enquiryId/application', requirePermission('students:manage'), async (req, res) => {
  const { documents } = parse(z.object({ documents: z.array(z.string().trim().min(1).max(100)).max(20).optional() }), req.body ?? {});
  const e = await openOnly(req);
  if (!e.application) {
    const names = [...new Set(documents ?? DOCUMENTS[instituteOf(req.workspace!).mode])];
    const number = await nextNumber(e.workspaceId, 'edu_application');
    e.set('application', { number, documents: names.map((name) => ({ name })) });
    e.events.push({ at: new Date(), text: `Application ${number} started`, by: req.user!.name });
    const stage = (await admissionStages(e.workspaceId)).find((s) => s.key === 'application');
    if (stage && e.stage !== stage.key) e.set({ stage: stage.key, stageAt: new Date() });
    await e.save();
    await mirrorStage(e.workspaceId, e);
    changed(req);
  }
  res.status(201).json({ enquiry: await one(req, e) });
});

applicationRouter.patch('/:enquiryId/application/documents/:documentId', requirePermission('students:manage'), async (req, res) => {
  const input = parse(z.object({ status: z.enum(DOCUMENT_STATUSES), note: z.string().trim().max(300).default('') }), req.body);
  const { e, form } = await withForm(req);
  const doc = form.documents.find((d) => String(d._id) === req.params.documentId);
  if (!doc) throw notFound('Document not found.');
  if (input.status === 'rejected' && !input.note) throw invalid('note', 'Say what is wrong with this document.');
  doc.set(input);
  await e.save();
  changed(req);
  res.json({ enquiry: await one(req, e) });
});

/** Adds one more document to the list. */
applicationRouter.post('/:enquiryId/application/documents', requirePermission('students:manage'), async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1, 'Enter a name.').max(100) }), req.body);
  const { e, form } = await withForm(req);
  if (form.documents.length >= 20) throw invalid('name', 'An application has at most 20 documents.');
  if (form.documents.some((d) => d.name.toLowerCase() === name.toLowerCase())) throw invalid('name', 'This document is already on the list.');
  form.documents.push({ name });
  await e.save();
  changed(req);
  res.status(201).json({ enquiry: await one(req, e) });
});

applicationRouter.post('/:enquiryId/files', requirePermission('students:manage'), express.raw({ type: PRIVATE_TYPES, limit: '11mb' }), async (req, res) => {
  const e = await openOnly(req);
  const documentId = typeof req.query.documentId === 'string' ? req.query.documentId : null;
  const doc = documentId ? e.application?.documents.find((d) => String(d._id) === documentId) : null;
  if (documentId && !doc) throw notFound('Document not found.');
  const file = await storePrivateFile({ workspaceId: e.workspaceId, userId: req.user!._id, scope: 'student', ownerId: e._id, label: doc?.name ?? String(req.query.label ?? '').trim().slice(0, 100), name: uploadFileName(req.headers['x-file-name'], 'document'), mimeType: String(req.headers['content-type'] ?? '').split(';')[0]!.trim(), data: req.body });
  if (doc) doc.set({ fileId: file._id, status: 'received', note: '' });
  e.events.push({ at: new Date(), text: `Document added: ${doc?.name ?? file.name}`, by: req.user!.name });
  await e.save();
  changed(req);
  res.status(201).json({ file: toPublicPrivateFile(file), enquiry: await one(req, e) });
});

/** Ready for review: anybody on admissions. Approving and rejecting needs its own permission. */
applicationRouter.post('/:enquiryId/application/review', requirePermission('students:manage'), async (req, res) => {
  const { e, form } = await withForm(req);
  if (form.status === 'approved') throw conflict('ALREADY_APPROVED', 'This application is already approved.');
  Object.assign(form, { status: 'review', decidedAt: null, decidedBy: null, note: '' });
  e.events.push({ at: new Date(), text: 'Application sent for review', by: req.user!.name });
  await e.save();
  changed(req);
  res.json({ enquiry: await one(req, e) });
});
applicationRouter.post('/:enquiryId/application/decision', requirePermission('admissions:approve'), async (req, res) => {
  const input = parse(z.object({ approve: z.boolean(), note: z.string().trim().max(500).default('') }), req.body);
  const { e, form } = await withForm(req);
  if (!input.approve && !input.note) throw invalid('note', 'Say why the application is rejected.');
  const missing = form.documents.filter((d) => d.status !== 'verified').map((d) => d.name);
  if (input.approve && missing.length) throw conflict('DOCUMENTS_NOT_VERIFIED', `Check these documents first: ${missing.join(', ')}.`);
  Object.assign(form, { status: input.approve ? 'approved' : 'rejected', note: input.note, decidedAt: new Date(), decidedBy: req.user!.name });
  e.events.push({ at: new Date(), text: input.approve ? 'Application approved' : `Application rejected: ${input.note}`.slice(0, 500), by: req.user!.name });
  await e.save();
  await audit(req, { workspaceId: e.workspaceId, action: input.approve ? 'education.application_approved' : 'education.application_rejected', targetType: 'enquiry', targetId: e.id as string, metadata: { number: form.number, note: input.note } });
  changed(req);
  res.json({ enquiry: await one(req, e) });
});
