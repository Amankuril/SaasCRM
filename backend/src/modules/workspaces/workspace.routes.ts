import { Router } from 'express';
import { z } from 'zod';
import { parse, timezoneSchema } from '../../lib/validate.js';
import { limitRoleArea, loadWorkspace, requirePanel, requirePermission, requirePlanForChanges } from '../../middleware/workspace.js';
import { audit } from '../audit/audit.service.js';
import { auditRouter } from '../audit/audit.routes.js';
import { invitationRouter } from '../invitations/invitation.routes.js';
import { campaignRouter } from '../campaigns/campaign.routes.js';
import { segmentRouter } from '../campaigns/segment.routes.js';
import { aiRouter } from '../ai/ai.routes.js';
import { analyticsRouter } from '../analytics/analytics.routes.js';
import { reportsRouter } from '../reports/messagePricing.routes.js';
import { sequenceRouter } from '../sequences/sequence.routes.js';
import { fbAdsRouter } from '../fbads/fbads.routes.js';
import { fbLeadsRouter } from '../fbads/fbleads.routes.js';
import { billingRouter } from '../billing/billing.routes.js';
import { getEntitlements, trialOffer } from '../billing/billing.service.js';
import { developerRouter } from '../developer/developer.routes.js';
import { contactRouter } from '../contacts/contact.routes.js';
import { flowRouter } from '../flows/flow.routes.js';
import { fileRouter } from '../files/file.routes.js';
import { formRouter } from '../forms/form.routes.js';
import { tagRouter } from '../contacts/tag.routes.js';
import { conversationRouter } from '../inbox/conversation.routes.js';
import { messageRouter } from '../messages/message.routes.js';
import { templateRouter } from '../templates/template.routes.js';
import { taskColumnRouter, taskRouter } from '../tasks/task.routes.js';
import { appointmentRouter } from '../appointments/appointment.routes.js';
import { contactListRouter } from '../contacts/contactList.routes.js';
import { audienceRouter, customFieldRouter, followUpRouter, stageRouter } from '../audience/audience.routes.js';
import { autoReplyRouter } from '../autoreplies/autoReply.routes.js';
import { connectionRouter } from '../whatsapp/connection.routes.js';
import { WorkspaceMember } from './member.model.js';
import { staffRouter } from '../staff/staff.routes.js';
import { scheduledRouter } from '../scheduled/scheduled.routes.js';
import { educationRouter } from '../education/education.routes.js';
import { practiceRouter } from '../practice/practice.routes.js';
import { feesRouter } from '../fees/fees.routes.js';
import { panelRouter } from '../panel/panel.routes.js';
import { privateFileRouter } from '../panel/privateFile.routes.js';
import { memberRouter } from './member.routes.js';
import { roleRouter } from './customRole.routes.js';
import { INSTITUTE_MODES, PANELS, toPublicWorkspace } from './workspace.model.js';
import { createWorkspace, listUserWorkspaces, workspaceContext } from './workspace.service.js';
import { sheetsRouter } from '../integrations/sheets.routes.js';
import { calendarRouter } from '../integrations/calendar.routes.js';
import { reminderRouter } from '../reminders/reminder.routes.js';
import { rescheduleWorkspace } from '../reminders/reminder.service.js';
import { helpRouter } from '../help/help.routes.js';
import { assistantRouter } from '../help/assistant.routes.js';
import { whatsappOverviewRouter } from '../whatsapp/overview.routes.js';
import { googleAdsRouter } from '../googleads/googleads.routes.js';
import { settingsRouter } from './settings.routes.js';
import { dashboardRouter } from './dashboard.routes.js';
import { rmRouter } from '../rmdialer/rm.routes.js';
import { catalogRouter, orderRouter } from '../commerce/commerce.routes.js';
import { aiCallsRouter } from '../aicalls/aicalls.routes.js';
import { callingRouter } from '../calling/calling.routes.js';
import { reminderFlowRouter } from '../appointments/reminderFlow.routes.js';
import { clinicRouter } from '../appointments/clinic.routes.js';
import { workspaceSecurityRouter } from '../auth/twoFactor.routes.js';
import { twoFactorDeadline } from '../auth/twoFactor.service.js';
import { privacyRouter } from '../privacy/privacy.routes.js';
import { searchRouter } from '../search/search.routes.js';
import { adsHubRouter } from '../leadsync/leadsync.routes.js';
import { socialRouter } from '../social/social.routes.js';
import { cannedReplyRouter } from '../inbox/cannedReply.routes.js';

const workspaceFields = {
  name: z.string().trim().min(2, 'Business name must be at least 2 characters.').max(100),
  timezone: timezoneSchema,
  country: z.string().trim().length(2, 'Use a 2-letter country code.').toUpperCase(),
  currency: z.string().trim().length(3, 'Use a 3-letter currency code.').toUpperCase(),
  industry: z.string().trim().max(60).nullish(),
};

const createSchema = z.object({ ...workspaceFields, panel: z.enum(PANELS).default('general'), mode: z.enum(INSTITUTE_MODES).optional() });
const updateSchema = z
  .object({ ...workspaceFields, language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'Choose a language.') })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update.');

/** Mounted at /api/workspaces behind requireAuth. */
export const workspacesRouter = Router();

workspacesRouter.get('/', async (req, res) => {
  res.json({ workspaces: await listUserWorkspaces(req.user!._id) });
});

/** Whether the next workspace starts with a free trial. */
workspacesRouter.get('/offer', async (req, res) => {
  res.json(await trialOffer(req.user!._id));
});

workspacesRouter.post('/', async (req, res) => {
  const input = parse(createSchema, req.body);
  const workspace = await createWorkspace(req.user!, input);
  await audit(req, { workspaceId: workspace._id, action: 'workspace.created', targetType: 'workspace', targetId: workspace.id });
  res.status(201).json({ workspace: { ...toPublicWorkspace(workspace), role: 'owner' } });
});

// Everything below is scoped to one workspace the user is a member of.
const scoped = Router({ mergeParams: true });
workspacesRouter.use('/:workspaceId', loadWorkspace, limitRoleArea, scoped);

scoped.get('/', requirePermission('workspace:read'), async (req, res) => {
  if (!req.supportAccess) await WorkspaceMember.updateOne({ _id: req.membership!._id, workspaceId: req.workspace!._id }, { $set: { lastUsedAt: new Date() } });
  const e = await getEntitlements(req.workspace!._id);
  const s = e.subscription;
  res.json({
    ...(await workspaceContext(req.workspace!, req.membership!)),
    supportAccess: req.supportAccess ?? false,
    // The day an owner or admin must have an authenticator app, while they have none.
    twoFactorDeadline: req.supportAccess ? null : twoFactorDeadline(req.workspace!, req.membership!, req.user!),
    // Enough for the app-wide plan banner; details live on the Billing page.
    subscription: { planCode: s.planCode, planName: e.plan.name, status: s.status, access: e.access, trialEndsAt: s.trialEndsAt, graceEndsAt: s.graceEndsAt, currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd, features: e.features },
  });
});

scoped.patch('/', requirePermission('workspace:update'), async (req, res) => {
  const changes = parse(updateSchema, req.body);
  const workspace = req.workspace!;
  const before = Object.fromEntries(Object.keys(changes).map((k) => [k, workspace.get(k)]));
  const timezoneChanged = changes.timezone !== undefined && changes.timezone !== workspace.timezone;
  workspace.set(changes);
  await workspace.save();
  // Reminder times are wall-clock times in the workspace timezone.
  if (timezoneChanged) await rescheduleWorkspace(workspace);
  await audit(req, {
    workspaceId: workspace._id,
    action: 'workspace.updated',
    targetType: 'workspace',
    targetId: workspace.id,
    metadata: { before, after: changes },
  });
  res.json(await workspaceContext(workspace, req.membership!));
});

scoped.use('/settings', settingsRouter);
scoped.use('/security', workspaceSecurityRouter);
scoped.use('/search', searchRouter);
scoped.use('/privacy', privacyRouter);
scoped.use('/ads-hub', adsHubRouter);
scoped.use('/social', socialRouter);
scoped.use('/members', memberRouter);
scoped.use('/roles', roleRouter);
scoped.use('/invitations', invitationRouter);
scoped.use('/audit-logs', auditRouter);
scoped.use('/whatsapp', connectionRouter);
scoped.use('/whatsapp', whatsappOverviewRouter);
scoped.use('/templates', templateRouter);
scoped.use('/messages', messageRouter);
scoped.use('/files', fileRouter);
scoped.use('/contacts', contactRouter);
scoped.use('/contact-lists', contactListRouter);
scoped.use('/audience', audienceRouter);
scoped.use('/pipeline-stages', stageRouter);
scoped.use('/custom-fields', customFieldRouter);
scoped.use('/follow-ups', followUpRouter);
scoped.use('/tasks', taskRouter);
scoped.use('/task-columns', taskColumnRouter);
scoped.use('/appointments', appointmentRouter);
scoped.use('/rmdialer', rmRouter);
scoped.use('/calling', callingRouter);
scoped.use('/ai-calls', aiCallsRouter);
scoped.use('/catalog', catalogRouter);
scoped.use('/orders', orderRouter);
scoped.use('/clinic', clinicRouter);
scoped.use('/reminder-flow', reminderFlowRouter);
scoped.use('/tags', tagRouter);
scoped.use('/conversations', conversationRouter);
scoped.use('/canned-replies', cannedReplyRouter);
scoped.use('/campaigns', campaignRouter);
scoped.use('/segments', segmentRouter);
scoped.use('/flows', flowRouter);
scoped.use('/sequences', sequenceRouter);
scoped.use('/google-campaigns', googleAdsRouter);
scoped.use('/facebook-ads', fbAdsRouter);
scoped.use('/facebook-ads', fbLeadsRouter);
scoped.use('/auto-replies', autoReplyRouter);
scoped.use('/integrations/google-sheets', sheetsRouter);
scoped.use('/integrations/google-calendar', calendarRouter);
scoped.use('/ai', aiRouter);
scoped.use('/forms', formRouter);
scoped.use('/developer', developerRouter);
scoped.use('/billing', billingRouter);
scoped.use('/analytics', analyticsRouter);
// Industry panels.
const industry = requirePanel('education', 'clinic');
scoped.use('/education', requirePanel('education'), requirePlanForChanges, educationRouter);
scoped.use('/staff', requirePanel('education'), requirePlanForChanges, staffRouter);
scoped.use('/practice', requirePanel('clinic'), requirePlanForChanges, practiceRouter);
scoped.use('/fees', industry, requirePlanForChanges, feesRouter);
scoped.use('/panel', industry, requirePlanForChanges, panelRouter);
scoped.use('/private-files', industry, requirePlanForChanges, privateFileRouter);
scoped.use('/reports', reportsRouter);
scoped.use('/dashboard', dashboardRouter);
scoped.use('/reminders', reminderRouter);
scoped.use('/scheduled', scheduledRouter);
scoped.use('/help', helpRouter);
scoped.use('/assistant', assistantRouter);
