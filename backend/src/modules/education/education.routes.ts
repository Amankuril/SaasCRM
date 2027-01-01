import { Router } from 'express';
import { attendanceRouter, testRouter } from './attendance.routes.js';
import { batchRouter, courseRouter } from './batch.routes.js';
import { applicationRouter } from './application.routes.js';
import { dashboardRouter } from './dashboard.routes.js';
import { importRouter } from './import/import.routes.js';
import { enquiryRouter } from './enquiry.routes.js';
import { guardianRouter } from './guardian.routes.js';
import { branchRouter, instituteRouter } from './institute.routes.js';
import { overviewRouter } from './overview.routes.js';
import { studentRouter } from './student.routes.js';

/** Mounted at /api/workspaces/:workspaceId/education (right panel and active plan already checked). */
export const educationRouter = Router({ mergeParams: true });
educationRouter.use('/institute', instituteRouter);
educationRouter.use('/branches', branchRouter);
educationRouter.use('/parents', guardianRouter);
educationRouter.use('/dashboard', dashboardRouter);
educationRouter.use('/imports', importRouter);
educationRouter.use('/enquiries', applicationRouter);
educationRouter.use('/enquiries', enquiryRouter);
educationRouter.use('/students', studentRouter);
educationRouter.use('/courses', courseRouter);
educationRouter.use('/batches', batchRouter);
educationRouter.use('/attendance', attendanceRouter);
educationRouter.use('/tests', testRouter);
educationRouter.use('/', overviewRouter);
