import { Router } from 'express';
import { requirePermission } from '../../middleware/workspace.js';
import { CommerceSettings } from '../commerce/commerce.model.js';
import { FeeInvoice } from '../fees/fees.model.js';
import { MessageTemplate } from '../templates/template.model.js';
import { getConnection } from '../whatsapp/connection.service.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { instituteOf } from '../workspaces/workspace.model.js';
import { Attendance, Batch, Course, Student } from './education.model.js';

/** Mounted at /education/setup: how far a new institute is. Read from the records, so nobody ticks anything off. */
export const setupRouter = Router({ mergeParams: true });

setupRouter.get('/', requirePermission('batches:manage'), async (req, res) => {
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const info = instituteOf(ws);
  const [conn, courses, batches, students, bills, approved, waiting, members, attendance, shop] = await Promise.all([
    getConnection(workspaceId),
    Course.countDocuments({ workspaceId, active: true }),
    Batch.countDocuments({ workspaceId, status: 'active' }),
    Student.countDocuments({ workspaceId, status: 'active' }),
    FeeInvoice.countDocuments({ workspaceId, subjectType: 'student' }),
    MessageTemplate.countDocuments({ workspaceId, name: /^auto_/, status: 'APPROVED' }),
    MessageTemplate.countDocuments({ workspaceId, name: /^auto_/, status: 'PENDING' }),
    WorkspaceMember.countDocuments({ workspaceId }),
    Attendance.countDocuments({ workspaceId }),
    CommerceSettings.findOne({ workspaceId }).select('razorpayKeyId razorpaySecretEnc').lean(),
  ]);
  // `count` is what there is so far; `waiting` is what Meta still has to read.
  res.json({
    steps: {
      details: { done: !!(info.address && info.phone), count: 0 },
      whatsapp: { done: !!conn && conn.status !== 'error', count: 0 },
      templates: { done: approved > 0, count: approved, waiting },
      courses: { done: courses > 0, count: courses },
      batches: { done: batches > 0, count: batches },
      students: { done: students > 0, count: students },
      fees: { done: bills > 0, count: bills },
      team: { done: members > 1, count: members - 1 },
      attendance: { done: attendance > 0, count: attendance },
      payments: { done: !!(shop?.razorpayKeyId && shop.razorpaySecretEnc), count: 0 },
      portal: { done: info.portal, count: 0 },
    },
  });
});
