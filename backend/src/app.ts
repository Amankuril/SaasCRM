import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { requireAuth, requirePlatformAdmin } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { requestId } from './middleware/requestContext.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { publicPagesRouter } from './modules/admin/sitePages.js';
import { publicBrandingRouter } from './modules/admin/branding.routes.js';
import { googleAdsOAuthRouter } from './modules/googleads/googleads.routes.js';
import { fbOAuthRouter } from './modules/fbads/fbads.routes.js';
import { leadgenWebhookRouter } from './modules/fbads/fbleads.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { billingWebhookRouter } from './modules/billing/billing.routes.js';
import { publicApiRouter } from './modules/developer/publicApi.routes.js';
import { publicInvitationRouter } from './modules/invitations/invitation.routes.js';
import { portalRouter } from './modules/portal/portal.routes.js';
import { webhookRouter } from './modules/whatsapp/webhook.routes.js';
import { googleCallbackRouter } from './modules/integrations/sheets.routes.js';
import { publicFileRouter } from './modules/files/file.routes.js';
import { workspacesRouter } from './modules/workspaces/workspace.routes.js';
import { rmWebhookRouter } from './modules/rmdialer/rm.routes.js';
import { callingWebhookRouter, recordingRouter } from './modules/calling/calling.routes.js';
import { aiCallRecordingRouter, aiCallsWebhookRouter } from './modules/aicalls/aicalls.routes.js';
import { commerceWebhookRouter } from './modules/commerce/commerce.routes.js';
import { bookingRouter } from './modules/appointments/clinic.routes.js';
import { machineRouter } from './modules/checkin/machine.routes.js';
import './jobs/index.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      // Keep request logs short and free of headers/cookies.
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: env.APP_URL, credentials: true }));
  // Before express.json(): webhook signatures are checked against the raw body.
  app.use('/api/webhooks', webhookRouter);
  app.use('/api/webhooks', billingWebhookRouter);
  app.use('/api/webhooks', leadgenWebhookRouter);
  app.use('/api/webhooks', rmWebhookRouter);
  app.use('/api/webhooks', callingWebhookRouter);
  app.use('/api/webhooks', commerceWebhookRouter);
  app.use('/api/webhooks', aiCallsWebhookRouter);
  // The path is fixed in the attendance machines.
  app.use('/iclock', machineRouter);
  // Large enough for CSV contact imports (up to 5,000 rows).
  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', db: mongoose.connection.readyState === 1 ? 'up' : 'down' });
  });

  // Public REST API (workspace API keys). Server-to-server: no cookies, no CORS.
  app.use('/api/v1', publicApiRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/pages', publicPagesRouter);
  app.use('/api/public/book', bookingRouter);
  app.use('/api/public/portal', portalRouter);
  // Uploaded automation files, fetched by WhatsApp when it delivers them.
  app.use('/api/files', publicFileRouter);
  app.use('/api/calling', recordingRouter);
  app.use('/api/ai-calls', aiCallRecordingRouter);
  app.use('/api/branding', publicBrandingRouter);
  app.use('/api/integrations', googleCallbackRouter);
  app.use('/api/facebook-ads', fbOAuthRouter);
  app.use('/api/google-ads', googleAdsOAuthRouter);
  app.use('/api/invitations', publicInvitationRouter);
  app.use('/api/workspaces', requireAuth, workspacesRouter);
  app.use('/api/admin', requireAuth, requirePlatformAdmin, adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
