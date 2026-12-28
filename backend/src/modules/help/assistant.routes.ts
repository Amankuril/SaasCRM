import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { AssistantChat, askAssistant, toPublicChat } from './assistant.service.js';

/** Mounted at /api/workspaces/:workspaceId/assistant. Everyone sees only their own questions. */
export const assistantRouter = Router({ mergeParams: true });

assistantRouter.get('/', requirePermission('workspace:read'), async (req, res) => {
  const chats = await AssistantChat.find({ workspaceId: req.workspace!._id, userId: req.user!._id, outcome: { $ne: 'pending' } }).sort({ createdAt: -1 }).limit(20).lean();
  res.json({ chats: chats.reverse().map(toPublicChat) });
});

assistantRouter.post('/', requirePermission('workspace:read'), async (req, res) => {
  const { question } = parse(z.object({ question: z.string().trim().min(2, 'Write a question.').max(500) }), req.body);
  res.status(201).json({ chat: await askAssistant(req.workspace!._id, req.user!._id, question) });
});
