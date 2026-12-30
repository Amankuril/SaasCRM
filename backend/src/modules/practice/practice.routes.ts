import { Router } from 'express';
import { billRouter } from './bills.routes.js';
import { leadRouter } from './leads.routes.js';
import { overviewRouter } from './overview.routes.js';
import { patientRouter } from './patients.routes.js';
import { queueRouter } from './queue.routes.js';

/** Mounted at /api/workspaces/:workspaceId/practice (right panel and active plan already checked). */
export const practiceRouter = Router({ mergeParams: true });
practiceRouter.use(overviewRouter);
practiceRouter.use(queueRouter);
practiceRouter.use(billRouter);
practiceRouter.use('/patients', patientRouter);
practiceRouter.use('/leads', leadRouter);
