import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { escapeHtml, getMailer } from '../../lib/mailer.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { HELP_ARTICLES, HELP_CATEGORIES } from './articles.js';
import { SupportRequest } from './supportRequest.model.js';

export const SUPPORT_TOPICS = ['WhatsApp connection', 'Messages and templates', 'Campaigns', 'Automations', 'Billing', 'Login and account', 'Something else'] as const;
const REQUESTS_PER_HOUR = 5;

/** Mounted at /api/workspaces/:workspaceId/help. */
export const helpRouter = Router({ mergeParams: true });

helpRouter.get('/', requirePermission('workspace:read'), (_req, res) => {
  res.json({
    categories: HELP_CATEGORIES,
    articles: HELP_ARTICLES,
    topics: SUPPORT_TOPICS,
    contact: { email: env.SUPPORT_EMAIL, phones: env.SUPPORT_PHONES.split(',').map((p) => p.trim()).filter(Boolean) },
  });
});

const requestSchema = z.object({
  topic: z.enum(SUPPORT_TOPICS),
  message: z.string().trim().min(10, 'Describe the problem in a few words.').max(4000),
  phone: z.string().trim().max(30).regex(/^[+\d][\d\s()-]{6,}$/, 'Enter a valid phone number.').optional(),
});

helpRouter.post('/requests', requirePermission('workspace:read'), async (req, res) => {
  const input = parse(requestSchema, req.body);
  const workspace = req.workspace!;
  const user = req.user!;
  const recent = await SupportRequest.countDocuments({ workspaceId: workspace._id, userId: user._id, createdAt: { $gt: new Date(Date.now() - 60 * 60_000) } });
  if (recent >= REQUESTS_PER_HOUR) throw new AppError(429, 'TOO_MANY_REQUESTS', 'You have sent several requests in the last hour. Please call or WhatsApp us if it is urgent.');

  const request = await SupportRequest.create({ workspaceId: workspace._id, userId: user._id, ...input });
  const reference = request.id.slice(-6).toUpperCase();
  const text = [
    `Support request ${reference}`,
    '',
    `Business: ${workspace.name} (${workspace.id})`,
    `From: ${user.name} <${user.email}>`,
    `Phone: ${input.phone ?? 'not given'}`,
    `Topic: ${input.topic}`,
    '',
    input.message,
  ].join('\n');
  try {
    // A line break in a name must not reach the subject header.
    const subject = `[${reference}] ${input.topic}: ${workspace.name}`.replace(/[\r\n]+/g, ' ');
    await getMailer().send({ to: env.SUPPORT_EMAIL, replyTo: user.email, subject, text, html: `<pre style="font-family:Arial,sans-serif;white-space:pre-wrap">${escapeHtml(text)}</pre>` });
    request.emailedAt = new Date();
    await request.save();
  } catch (err) {
    logger.error({ err, requestId: request.id }, 'Support request saved but not emailed');
  }
  res.status(201).json({ reference, emailed: !!request.emailedAt });
});
