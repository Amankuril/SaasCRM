import { Router } from 'express';
import { attendanceRouter, testRouter } from './attendance.routes.js';
import { batchRouter, courseRouter } from './batch.routes.js';
import { enquiryRouter } from './enquiry.routes.js';
import { overviewRouter } from './overview.routes.js';
import { studentRouter } from './student.routes.js';

/** Mounted at /api/workspaces/:workspaceId/education (right panel and active plan already checked). */
export const educationRouter = Router({ mergeParams: true });
educationRouter.use('/enquiries', enquiryRouter);
educationRouter.use('/students', studentRouter);
educationRouter.use('/courses', courseRouter);
educationRouter.use('/batches', batchRouter);
educationRouter.use('/attendance', attendanceRouter);
educationRouter.use('/tests', testRouter);
educationRouter.use('/', overviewRouter);
