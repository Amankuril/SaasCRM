import { processWebhookDelivery } from '../modules/developer/webhook.service.js';
import { processCampaignDispatch } from '../modules/campaigns/campaign.service.js';
import { processFlowResume } from '../modules/flows/engine.js';
import { processSendJob } from '../modules/messages/message.service.js';
import { saveMessageMedia } from '../modules/messages/messageMedia.service.js';
import { processWebhookJob } from '../modules/whatsapp/webhook.processor.js';
import { processBillingSweep } from '../modules/billing/billing.jobs.js';
import { pollSheets } from '../modules/integrations/sheets.service.js';
import { processTemplateSync, reconcileTemplates } from '../modules/templates/templateSync.js';
import { importSampleMedia } from '../modules/templates/templateMedia.js';
import { tickReminders } from '../modules/reminders/reminder.service.js';
import { rollupRecentDays } from '../modules/reports/messagePricing.service.js';
import { syncAllMetaCosts } from '../modules/reports/metaCosts.service.js';
import { processDomainEvents } from '../modules/events/domainEvents.js';
import { processSequenceRun, retrySequenceMessage, tickSequences } from '../modules/sequences/sequence.engine.js';
import { runDailyTriggers } from '../modules/sequences/sequence.daily.js';
import { autoSync, runSync } from '../modules/fbads/fbads.service.js';
import { processLead } from '../modules/fbads/fbleads.service.js';
import { sendAppointmentReminders } from '../modules/integrations/calendar.service.js';
import { pullAllCalendars } from '../modules/integrations/calendarPull.service.js';
import { processRmEvent } from '../modules/rmdialer/rm.ingest.js';
import { processRmSync, scheduleSyncs } from '../modules/rmdialer/rm.sync.js';
import { processRmPush } from '../modules/rmdialer/rm.push.js';
import { pullAllLeads } from '../modules/googleads/googleads.service.js';
import { sendNoticeEmails } from '../modules/workspaces/noticeEmails.js';
import { commerceTick } from '../modules/commerce/commerce.tick.js';
import { processCatalogSync } from '../modules/commerce/catalog.service.js';
import { reconcileCalls } from '../modules/calling/call.service.js';
import { rmAutomationTick } from '../modules/rmdialer/rm.automation.js';
import '../modules/rmdialer/rm.listeners.js';
import { sendClinicReminders } from '../modules/appointments/clinic.service.js';
import { processKnowledgeFile } from '../modules/ai/knowledge.service.js';
import { runImport, stuckImports, undoImport } from '../modules/education/import/run.js';
import { aiCallsTick, processAiCallResult } from '../modules/aicalls/aicalls.service.js';
import '../modules/aicalls/aicalls.triggers.js';
import { removeOldRecordings } from '../modules/privacy/recordings.job.js';
import { feeRemindersTick } from '../modules/collections/reminders.service.js';
import { autopayTick } from '../modules/collections/autopay.service.js';
import { leadAutomationTick } from '../modules/panelAutomations/leads.service.js';
import { studentAutomationTick } from '../modules/panelAutomations/students.service.js';
import { panelSummaryTick } from '../modules/panelAutomations/summary.service.js';
import { tickLeadSync } from '../modules/leadsync/leadsync.send.js';
import { syncAllAudiences } from '../modules/leadsync/retarget.js';
import { checkAllGuards } from '../modules/leadsync/adGuard.js';
import { processSocialEvent } from '../modules/social/social.engine.js';
import { tickSocial } from '../modules/social/social.tick.js';
import { Types } from 'mongoose';
import { env } from '../config/env.js';
import { processEduTell } from '../modules/events/event.service.js';
import { sendReportCards } from '../modules/exams/exam.service.js';
import { enqueue, registerProcessor, registerRepeating } from './queue.js';
import { publishDue } from '../modules/quiz/quiz.service.js';

/** Registers every job processor. Imported by both the API and the worker process. */
// Education uploads: saved in the background; one that stopped with the server goes on after ten minutes.
registerProcessor('edu.import', (data) => (data.action === 'run' ? runImport(data) : undoImport(data)));
registerProcessor('edu.import.resume', async () => {
  for (const j of await stuckImports(new Date(Date.now() - 10 * 60_000))) await enqueue('edu.import', { workspaceId: String(j.workspaceId), importId: String(j._id), action: j.status === 'running' ? 'run' : 'undo', by: j.userName }, { jobId: `edu-import-${String(j._id)}-${Date.now()}` });
});
registerRepeating('edu.import.resume', 5 * 60_000);
registerProcessor('edu.tell', processEduTell);
registerProcessor('exam.cards', sendReportCards);
registerProcessor('media.save', saveMessageMedia);
registerProcessor('whatsapp.send', processSendJob);
registerProcessor('webhook.process', processWebhookJob);
registerProcessor('campaign.dispatch', processCampaignDispatch);
registerProcessor('flow.resume', processFlowResume);
registerProcessor('integration.webhook', processWebhookDelivery);
registerProcessor('billing.sweep', async () => {
  await processBillingSweep();
});
registerRepeating('billing.sweep', 60 * 60 * 1000);
// Google Sheets campaigns: pick up new rows (live sheet edits) and send due ones.
registerProcessor('sheets.poll', async () => {
  await pollSheets();
});
registerRepeating('sheets.poll', env.SHEETS_POLL_SECONDS * 1000);
// Template statuses: re-read Meta while anything is in review, so approvals arrive even without webhooks.
registerProcessor('templates.sync', processTemplateSync);
registerProcessor('templates.reconcile', async () => {
  await reconcileTemplates();
  // Templates without a saved file yet: copy the sample Meta approved.
  await importSampleMedia();
});
registerRepeating('templates.reconcile', 60_000);
// Date reminders: send what is due (and retry what could not be sent yet).
registerProcessor('reminders.tick', async () => {
  await tickReminders();
});
registerRepeating('reminders.tick', 30_000);
// Message pricing report: sum up finished days so long ranges load fast.
registerProcessor('pricing.rollup', async () => {
  await rollupRecentDays();
});
registerRepeating('pricing.rollup', 60 * 60 * 1000);
// Meta's own daily charges: refresh recent days for every connected number.
registerProcessor('pricing.meta', async () => {
  await syncAllMetaCosts();
});
registerRepeating('pricing.meta', 3 * 60 * 60 * 1000);
// Sequences: contact events (triggers, goals, STOP), the due-time scheduler and date triggers.
registerProcessor('domain.events', processDomainEvents);
registerProcessor('sequence.run', processSequenceRun);
registerProcessor('sequence.retry', retrySequenceMessage);
registerProcessor('sequences.tick', async () => {
  await tickSequences();
});
registerRepeating('sequences.tick', 30_000);
registerProcessor('sequences.daily', async () => {
  await runDailyTriggers();
});
registerRepeating('sequences.daily', 15 * 60_000);
// Facebook Ads: sync jobs, and an automatic sync every 6 hours.
registerProcessor('fbads.sync', async (data) => {
  await runSync(new Types.ObjectId(data.workspaceId));
});
registerProcessor('fbads.autosync', async () => {
  await autoSync();
});
registerRepeating('fbads.autosync', 60 * 60_000);
// Lead Ads: read each Instant Form lead, AI clean-up, contact, WhatsApp follow-up.
registerProcessor('fbleads.process', processLead);
// Google Calendar: optional WhatsApp reminder to the customer before an appointment.
registerProcessor('appointments.remind', async () => {
  await sendAppointmentReminders();
});
registerRepeating('appointments.remind', 60_000);
// Changes made in Google Calendar: moved or deleted events, and times that are no longer free.
registerProcessor('calendar.pull', async () => {
  await pullAllCalendars();
});
registerRepeating('calendar.pull', 2 * 60_000);
// RMDialer: stored webhook deliveries, Outbound API syncs, pushes to the Custom Webhook,
// and a minute tick (nightly reconcile, health, follow-up / recall rules, daily summary).
registerProcessor('rm.event', processRmEvent);
registerProcessor('rm.sync', processRmSync);
registerProcessor('rm.push', processRmPush);
registerProcessor('rm.tick', async () => {
  await scheduleSyncs();
  await rmAutomationTick();
  await reconcileCalls();
  await sendClinicReminders();
});
registerRepeating('rm.tick', 60_000);
// Google Ads lead forms become contacts.
registerProcessor('googleads.leads', async () => {
  await pullAllLeads();
});
registerRepeating('googleads.leads', 10 * 60_000);
// Emails about chats, orders and leads, for people who switched them on.
registerProcessor('notices.email', async () => {
  await sendNoticeEmails();
});
registerRepeating('notices.email', 5 * 60_000);
// Catalog: send changed products to Meta, then read its verdict; and unpaid payment links.
registerProcessor('catalog.sync', processCatalogSync);
registerProcessor('catalog.tick', commerceTick);
registerRepeating('catalog.tick', 5 * 60_000);
// Education and Clinic: fee reminders, UPI AutoPay, new leads, missed appointments and the owner's summary.
registerProcessor('collections.tick', async () => {
  await feeRemindersTick();
});
registerRepeating('collections.tick', 60_000);
registerProcessor('autopay.tick', async () => {
  await autopayTick();
});
registerRepeating('autopay.tick', 60_000);
registerProcessor('panel.automations', async () => {
  await leadAutomationTick();
  await panelSummaryTick();
  await studentAutomationTick();
});
registerRepeating('panel.automations', 60_000);
// Results of online tests that are over, where the teacher wants them out by themselves.
registerProcessor('quiz.tick', async () => {
  await publishDue();
});
registerRepeating('quiz.tick', 60_000);
// AI: read uploaded PDFs into the knowledge base.
registerProcessor('ai.file', processKnowledgeFile);
// AI calls: queue what is due, place calls that pass every check, and collect results.
registerProcessor('aicalls.result', processAiCallResult);
registerProcessor('aicalls.tick', async () => {
  await aiCallsTick();
});
registerRepeating('aicalls.tick', 60_000);
// Privacy: links to call recordings older than the business wants to keep them.
registerProcessor('privacy.recordings', async () => {
  await removeOldRecordings();
});
registerRepeating('privacy.recordings', 6 * 60 * 60_000);
// Lead quality sync: what became of ad leads, back to Meta and Google (off until the owner turns it on).
registerProcessor('leadsync.tick', async () => {
  await tickLeadSync();
});
registerRepeating('leadsync.tick', 60_000);
// Campaigns over the owner's cost-per-lead limit.
registerProcessor('ads.guard', async () => {
  await checkAllGuards();
});
registerRepeating('ads.guard', 60 * 60_000);
// Retargeting lists at Meta: people who opted out, converted or are junk leave within the hour.
registerProcessor('ads.audiences', async () => {
  await syncAllAudiences();
});
registerRepeating('ads.audiences', 60 * 60_000);
// Facebook and Instagram: replies to comments and messages, and planned posts.
registerProcessor('social.event', processSocialEvent);
registerProcessor('social.tick', async () => {
  await tickSocial();
});
registerRepeating('social.tick', 30_000);
