import type { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { getMailer } from '../../lib/mailer.js';
import { Appointment } from '../appointments/appointment.model.js';
import { getEntitlements } from '../billing/billing.service.js';
import { escapeHtml, ownerEmails } from '../collections/reminders.service.js';
import { localMinutes } from '../collections/timing.js';
import { formatMoney } from '../commerce/money.js';
import { Contact, IN_AUDIENCE } from '../contacts/contact.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import { Attendance, Enquiry, Enrolment } from '../education/education.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { dayIn, dayLabel } from '../fees/fees.service.js';
import { Message } from '../messages/message.model.js';
import { sendPanelMessage } from '../panel/panel.messages.js';
import { Visit } from '../practice/practice.model.js';
import { addDays, zonedToUtc } from '../reminders/schedule.js';
import { buildDailySummary } from '../rmdialer/rm.automation.js';
import { RmIntegration } from '../rmdialer/rm.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { claim, end, messageKey } from './log.js';
import { AutomationLog, PanelAutomation } from './panelAutomation.model.js';

async function money(workspaceId: Types.ObjectId, day: string, currency: string) {
  const left = { $subtract: ['$total', '$paid'] };
  const [paid, open] = await Promise.all([
    FeePayment.aggregate<{ n: number }>([{ $match: { workspaceId, day } }, { $group: { _id: null, n: { $sum: { $cond: [{ $eq: ['$type', 'refund'] }, { $multiply: ['$amount', -1] }, '$amount'] } } } }]),
    FeeInvoice.aggregate<{ due: number; overdue: number }>([{ $match: { workspaceId, status: { $in: ['open', 'partial'] }, dueDate: { $lte: day } } }, { $group: { _id: null, due: { $sum: { $cond: [{ $eq: ['$dueDate', day] }, left, 0] } }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', day] }, left, 0] } } } }]),
  ]);
  return { collected: formatMoney(paid[0]?.n ?? 0, currency), due: formatMoney(open[0]?.due ?? 0, currency), overdue: formatMoney(open[0]?.overdue ?? 0, currency) };
}

/** Today's numbers of an Education or Clinic workspace. Only totals: no names and nothing clinical. */
export async function buildPanelSummary(ws: WorkspaceDoc, now = new Date()): Promise<{ values: Record<string, string>; lines: string[] }> {
  const workspaceId = ws._id;
  const day = dayIn(ws.timezone, now);
  const range = { $gte: zonedToUtc(day, '00:00', ws.timezone), $lt: zonedToUtc(addDays(day, 1), '00:00', ws.timezone) };
  const fees = (await getEntitlements(workspaceId)).features.fees ? await money(workspaceId, day, ws.currency) : { collected: '-', due: '-', overdue: '-' };
  const date = dayLabel(day);
  if (ws.panel === 'education') {
    const [enquiries, admissions, marks, failed] = await Promise.all([
      Enquiry.countDocuments({ workspaceId, createdAt: range }),
      Enrolment.countDocuments({ workspaceId, createdAt: range }),
      Attendance.aggregate<{ total: number; here: number }>([{ $match: { workspaceId, day } }, { $unwind: '$marks' }, { $match: { 'marks.status': { $ne: 'leave' } } }, { $group: { _id: null, total: { $sum: 1 }, here: { $sum: { $cond: [{ $eq: ['$marks.status', 'absent'] }, 0, 1] } } } }]),
      Message.countDocuments({ workspaceId, direction: 'outbound', status: 'failed', createdAt: range }),
    ]);
    const m = marks[0];
    const attendance = m ? `${m.here} of ${m.total} present (${Math.round((m.here / m.total) * 100)}%)` : 'not taken today';
    return { values: { date, enquiries: String(enquiries), admissions: String(admissions), attendance, ...fees, failed: String(failed) }, lines: [`New enquiries: ${enquiries}`, `Admissions: ${admissions}`, `Attendance: ${attendance}`, `Fees collected: ${fees.collected}`, `Due today, not paid: ${fees.due}`, `Overdue: ${fees.overdue}`, `Messages not delivered: ${failed}`] };
  }
  const [leads, visits, noShows] = await Promise.all([Contact.countDocuments({ workspaceId, ...IN_AUDIENCE, createdAt: range }), Visit.countDocuments({ workspaceId, day, status: { $ne: 'left' } }), Appointment.countDocuments({ workspaceId, status: 'no_show', startAt: range })]);
  return { values: { date, leads: String(leads), visits: String(visits), no_shows: String(noShows), ...fees }, lines: [`New leads: ${leads}`, `Visits: ${visits}`, `No-shows: ${noShows}`, `Collected: ${fees.collected}`, `Due today, not paid: ${fees.due}`, `Overdue: ${fees.overdue}`] };
}

/** Every minute: the evening summary, once a day for each workspace, at its own local hour. */
export async function panelSummaryTick(now = new Date()): Promise<void> {
  const all = await PanelAutomation.find({ 'summary.enabled': true }).setOptions({ skipTenantScope: true });
  for (const s of all) {
    const { workspaceId } = s;
    try {
      const ws = await Workspace.findById(workspaceId);
      if (!ws || ws.status === 'suspended' || !['education', 'clinic'].includes(ws.panel ?? 'general')) continue;
      if (localMinutes(now, ws.timezone) < (s.summary?.hour ?? 21) * 60) continue;
      const key = `summary:${dayIn(ws.timezone, now)}`;
      if ((await AutomationLog.exists({ workspaceId, key })) || !(await getEntitlements(workspaceId)).access) continue;
      const l = await claim(workspaceId, 'summary', key);
      if (!l) continue;
      const { values, lines } = await buildPanelSummary(ws, now);
      // With RMDialer connected its call numbers are in the same email: one summary, not two.
      if (await RmIntegration.exists({ workspaceId, status: { $nin: ['setup', 'paused'] } })) lines.push(...(await buildDailySummary(workspaceId, now)).lines.slice(1, 3));
      const phone = s.summary?.phone;
      const wa = phone ? await sendPanelMessage(ws, await findOrCreateContact(workspaceId, phone, 'manual_send'), ws.panel === 'education' ? 'summary_education' : 'summary_clinic', values, messageKey(l)) : null;
      let mails = 0;
      for (const to of await ownerEmails(workspaceId)) {
        await getMailer()
          .send({ to, subject: `${ws.name}: summary for ${values.date}`, text: lines.join('\n'), html: `<p>${lines.map(escapeHtml).join('<br>')}</p>` })
          .then(() => mails++, (err: unknown) => logger.warn({ err }, 'Daily summary email failed'));
      }
      const parts = [mails ? 'Email sent' : 'The email could not be sent', wa ? (wa.sent ? 'WhatsApp sent' : `WhatsApp not sent: ${wa.reason}`) : null].filter(Boolean).join('. ');
      await end(l, mails || wa?.sent ? 'done' : 'failed', parts, !!wa?.sent);
    } catch (err) {
      logger.error({ err, workspaceId: String(workspaceId) }, 'Panel summary failed');
    }
  }
}
