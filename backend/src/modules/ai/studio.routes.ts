import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { enqueue } from '../../jobs/queue.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { docxText, readTable, sheetKind } from '../../lib/sheet.js';
import { objectId, parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { assertFeature } from '../billing/billing.service.js';
import { AiAgent, AiQuestion, AiVersion, type AiQuestionDoc } from './ai.model.js';
import { LEAD_FIELDS } from './leadCapture.js';
import { KnowledgeSource } from './knowledge.model.js';
import { csvToText, indexSource } from './knowledge.service.js';
import { PLATFORM_RULES, PROFILE_FIELDS, configOf, configSchema, draftOf, ensureFirstVersion, profileLabel, publishConfig, type AiConfig } from './studio.service.js';

/** Mounted inside the AI router: draft, versions, uploads and the list of unanswered questions. */
export const studioRouter = Router({ mergeParams: true });
const manage = requirePermission('ai:manage');

async function agentOf(req: Request) {
  const workspaceId = req.workspace!._id;
  await ensureFirstVersion(workspaceId);
  return (await AiAgent.findOne({ workspaceId })) ?? new AiAgent({ workspaceId });
}

async function view(req: Request) {
  const workspaceId = req.workspace!._id;
  const agent = await agentOf(req);
  const [versions, openQuestions] = await Promise.all([AiVersion.find({ workspaceId }).sort({ number: -1 }).limit(50).lean(), AiQuestion.countDocuments({ workspaceId, status: 'open' })]);
  return {
    mode: !agent.enabled ? 'off' : agent.autoReply ? 'auto' : 'suggest',
    live: agent.publishedVersion ? configOf(agent) : null,
    liveVersion: agent.publishedVersion ?? null,
    draft: draftOf(agent),
    hasDraft: !!agent.draft,
    profileFields: PROFILE_FIELDS.map((f) => ({ key: f.key, label: profileLabel(f.key, req.workspace!.panel ?? 'general') })),
    platformRules: PLATFORM_RULES,
    leadFields: LEAD_FIELDS,
    versions: versions.map((v) => ({ number: v.number, kind: v.kind, note: v.note, restoredFrom: v.restoredFrom ?? null, by: v.by ?? null, at: v.createdAt, live: v.number === agent.publishedVersion })),
    openQuestions,
  };
}

studioRouter.get('/studio', manage, async (req, res) => {
  res.json(await view(req));
});

/** Saves changes that customers do not see yet. */
studioRouter.put('/studio/draft', manage, async (req, res) => {
  const change = parse(configSchema.omit({ strict: true }).partial(), req.body);
  const workspaceId = req.workspace!._id;
  const agent = await agentOf(req);
  // Never used before: it starts with the studio's stricter answers.
  if (agent.isNew) await AiAgent.updateOne({ workspaceId }, { $setOnInsert: { workspaceId, strict: true } }, { upsert: true, setDefaultsOnInsert: true });
  const draft: AiConfig = { ...draftOf(agent), ...change };
  await AiAgent.updateOne({ workspaceId }, { $set: { draft } });
  res.json(await view(req));
});

studioRouter.delete('/studio/draft', manage, async (req, res) => {
  await AiAgent.updateOne({ workspaceId: req.workspace!._id }, { $set: { draft: null } });
  res.json(await view(req));
});

studioRouter.post('/studio/publish', manage, async (req, res) => {
  const { note } = parse(z.object({ note: z.string().trim().max(200).default('') }), req.body ?? {});
  const workspaceId = req.workspace!._id;
  const agent = await agentOf(req);
  const config = parse(configSchema, draftOf(agent));
  const v = await publishConfig(workspaceId, config, { kind: 'publish', by: req.user!.name, note });
  await audit(req, { workspaceId, action: 'ai.published', targetType: 'ai_version', targetId: v.id as string, metadata: { version: v.number } });
  res.json(await view(req));
});

studioRouter.get('/studio/versions/:number', manage, async (req, res) => {
  const v = await AiVersion.findOne({ workspaceId: req.workspace!._id, number: Number(req.params.number) || 0 }).lean();
  if (!v) throw notFound('Version not found.');
  res.json({ version: { number: v.number, kind: v.kind, note: v.note, by: v.by ?? null, at: v.createdAt, config: v.config } });
});

/** Goes back to an old version: a copy of it becomes the newest one. */
studioRouter.post('/studio/versions/:number/restore', manage, async (req, res) => {
  const workspaceId = req.workspace!._id;
  const agent = await agentOf(req);
  const old = await AiVersion.findOne({ workspaceId, number: Number(req.params.number) || 0 }).lean();
  if (!old) throw notFound('Version not found.');
  if (old.number === agent.publishedVersion) throw conflict('ALREADY_LIVE', 'This version is live now.');
  const v = await publishConfig(workspaceId, parse(configSchema, old.config), { kind: 'restore', by: req.user!.name, restoredFrom: old.number, note: `Copy of version ${old.number}` });
  await audit(req, { workspaceId, action: 'ai.version_restored', targetType: 'ai_version', targetId: v.id as string, metadata: { version: v.number, from: old.number } });
  res.json(await view(req));
});

// ---- files: PDF, text and price lists ----

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FILE_TYPES = ['application/pdf', 'text/plain', 'text/csv', XLSX, DOCX];

/** The words of an uploaded file that needs no AI to read. */
function fileText(type: string, data: Buffer): string {
  if (type === XLSX || type === DOCX) {
    if (sheetKind(data, '') !== (type === XLSX ? 'xlsx' : 'docx')) throw badRequest('INVALID_FILE', `This is not a real ${type === XLSX ? 'Excel (.xlsx)' : 'Word (.docx)'} file.`);
    if (type === DOCX) return docxText(data);
    const t = readTable(data, 'xlsx', 5000);
    const rows = t.rows.map((r) => t.columns.map((c) => r.cells[c]).join(' | ')).filter((r) => r.replace(/[|\s]/g, ''));
    return csvToText([t.columns.join(' | '), ...rows].map((r) => r.replace(/\s*\n\s*/g, ' ')).join('\n'));
  }
  if (data.includes(0)) throw badRequest('INVALID_FILE', 'This file is not plain text. Save it as CSV and try again.');
  const text = data.toString('utf8');
  return type === 'text/csv' ? csvToText(text) : text.replace(/^\uFEFF/, '');
}
const MAX_FILE = 8 * 1024 * 1024;

studioRouter.post('/knowledge/files', manage, express.raw({ type: FILE_TYPES, limit: MAX_FILE + 1024 }), async (req, res) => {
  const type = (req.get('content-type') ?? '').split(';')[0]!.trim();
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(200) }), req.query);
  const workspaceId = req.workspace!._id;
  const data = req.body as unknown;
  if (!Buffer.isBuffer(data) || !data.length || !FILE_TYPES.includes(type)) throw badRequest('INVALID_FILE', 'Upload a PDF, Word, Excel, CSV or text file.');
  if (data.length > MAX_FILE) throw badRequest('FILE_TOO_LARGE', 'Files can be up to 8 MB.');
  await assertFeature(workspaceId, 'ai');
  if ((await KnowledgeSource.countDocuments({ workspaceId })) >= 200) throw conflict('KNOWLEDGE_LIMIT', 'A workspace can have at most 200 knowledge sources.');
  const base = { workspaceId, type: 'file' as const, title: name, createdBy: req.user!._id };
  let id: string;
  if (type === 'application/pdf') {
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest('INVALID_FILE', 'This is not a PDF file.');
    const source = await KnowledgeSource.create({ ...base, status: 'processing', file: data });
    id = source.id as string;
    await enqueue('ai.file', { workspaceId: String(workspaceId), sourceId: id });
  } else {
    const content = fileText(type, data);
    if (content.trim().length < 20) throw badRequest('INVALID_FILE', 'There is no text in this file.');
    if (content.length > 200_000) throw badRequest('FILE_TOO_LARGE', 'This file has too much text. Split it into smaller files.');
    const source = new KnowledgeSource({ ...base, content });
    id = source.id as string;
    await indexSource(source);
  }
  await audit(req, { workspaceId, action: 'ai.knowledge_added', targetType: 'knowledge', targetId: id, metadata: { type: 'file', title: name } });
  const saved = await KnowledgeSource.findOne({ _id: id, workspaceId }).lean();
  res.status(201).json({ source: { id, status: saved?.status ?? 'processing', error: saved?.error ?? null } });
});

// ---- questions the AI could not answer ----

const toQuestion = (q: AiQuestionDoc) => ({ id: q.id as string, question: q.question, reason: q.reason, count: q.count, lastAskedAt: q.lastAskedAt, conversationId: q.conversationId ? String(q.conversationId) : null, status: q.status, answer: q.answer, approvedBy: q.approvedBy ?? null, approvedAt: q.approvedAt ?? null });

studioRouter.get('/questions', manage, async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['open', 'answered', 'dismissed']).default('open') }), req.query);
  const rows = await AiQuestion.find({ workspaceId: req.workspace!._id, status }).sort({ count: status === 'open' ? -1 : 1, lastAskedAt: -1 }).limit(100);
  res.json({ questions: rows.map(toQuestion) });
});

/** Saves an answer. With `approve` it becomes knowledge and the AI uses it from then on. */
studioRouter.put('/questions/:id', manage, async (req, res) => {
  const input = parse(z.object({ question: z.string().trim().min(3).max(500), answer: z.string().trim().min(2, 'Write the answer.').max(5000), approve: z.boolean().default(false) }), req.body);
  const workspaceId = req.workspace!._id;
  const _id = objectId(req.params.id, 'Question');
  const q = await AiQuestion.findOne({ _id, workspaceId });
  if (!q) throw notFound('Question not found.');
  if (!input.approve) {
    const saved = await AiQuestion.findOneAndUpdate({ _id, workspaceId }, { $set: { question: input.question, answer: input.answer } }, { new: true });
    res.json({ question: toQuestion(saved!) });
    return;
  }
  // One of two people approving at the same time wins, so there is one source for it.
  const claimed = await AiQuestion.findOneAndUpdate({ _id, workspaceId, status: { $ne: 'answered' } }, { $set: { status: 'answered', question: input.question, answer: input.answer, approvedBy: req.user!.name, approvedAt: new Date() } }, { new: true });
  if (!claimed) throw conflict('ALREADY_ANSWERED', 'This question was already answered.');
  try {
    // Answered before and asked again: the old answer is replaced.
    const source = (q.sourceId ? await KnowledgeSource.findOne({ _id: q.sourceId, workspaceId }) : null) ?? new KnowledgeSource({ workspaceId, type: 'faq', createdBy: req.user!._id });
    source.set({ title: input.question.slice(0, 200), content: `Q: ${input.question}\nA: ${input.answer}` });
    await indexSource(source);
    claimed.sourceId = source._id;
    await claimed.save();
  } catch (err) {
    await AiQuestion.updateOne({ _id, workspaceId }, { $set: { status: 'open', approvedBy: null, approvedAt: null } });
    throw err;
  }
  await audit(req, { workspaceId, action: 'ai.answer_approved', targetType: 'ai_question', targetId: String(_id) });
  res.json({ question: toQuestion(claimed) });
});

studioRouter.post('/questions/:id/:action', manage, async (req, res) => {
  const { action } = parse(z.object({ action: z.enum(['dismiss', 'reopen']) }), { action: req.params.action });
  const from = action === 'dismiss' ? 'open' : 'dismissed';
  const q = await AiQuestion.findOneAndUpdate({ _id: objectId(req.params.id, 'Question'), workspaceId: req.workspace!._id, status: from }, { $set: { status: action === 'dismiss' ? 'dismissed' : 'open' } }, { new: true });
  if (!q) throw notFound('Question not found.');
  res.json({ question: toQuestion(q) });
});
