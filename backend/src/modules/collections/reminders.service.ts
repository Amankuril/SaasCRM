import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { getMailer } from '../../lib/mailer.js';
import { publish } from '../../realtime/bus.js';
import { FollowUp } from '../audience/followUp.model.js';
import { User } from '../auth/user.model.js';
import { getEntitlements } from '../billing/billing.service.js';
import { formatMoney } from '../commerce/money.js';
import { Contact } from '../contacts/contact.model.js';
import { FeeInvoice, type FeeInvoiceDoc } from '../fees/fees.model.js';
import { balanceOf, dayIn, dayLabel, remind } from '../fees/fees.service.js';
import { addDays, daysBetween } from '../reminders/schedule.js';
import { WorkspaceMember } from '../workspaces/member.model.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { ALL_STEPS, AutopayCharge, CollectionSettings, Mandate, ReminderRun, type CollectionSettingsDoc, type ReminderRunDoc, type StepKind } from './collections.model.js';
import { isQuiet, type Quiet } from './timing.js';

/** A step missed while the server was down still goes out this many days later, then no more. */
export const GRACE_DAYS = 1;
const MAX_ATTEMPTS = 3;
const RETRY_MS = 30 * 60_000;
const STUCK_MS = 15 * 60_000;
const duplicate = (err: unknown) => (err as { code?: number }).code === 11000;

export async function collectionSettings(workspaceId: Types.ObjectId): Promise<CollectionSettingsDoc> {
  return (await CollectionSettings.findOneAndUpdate({ workspaceId }, { $setOnInsert: { workspaceId } }, { upsert: true, new: true, setDefaultsOnInsert: true }))!;
}

export const quietOf = (s: CollectionSettingsDoc): Quiet => ({ start: s.quiet?.start ?? '20:00', end: s.quiet?.end ?? '09:00' });

/** The day the steps count from: what they promised, else the due date. */
export const anchorOf = (i: Pick<FeeInvoiceDoc, 'dueDate' | 'hold'>): string => i.hold?.promise ?? i.dueDate;
export const isPaused = (i: Pick<FeeInvoiceDoc, 'hold'>, today: string): boolean => !!i.hold?.paused && (!i.hold.until || i.hold.until > today);

/** The workspace if its money automations may run now, else null. */
export async function collectingWorkspace(workspaceId: Types.ObjectId): Promise<WorkspaceDoc | null> {
  const ws = await Workspace.findById(workspaceId);
  if (!ws || !['education', 'clinic'].includes(ws.panel ?? 'general') || ws.status === 'suspended') return null;
  const e = await getEntitlements(workspaceId);
  return e.access && e.features.fees ? ws : null;
}

/** AutoPay is going to collect this bill, so the payer must not also be asked to pay by link. */
export async function autopayCollects(workspaceId: Types.ObjectId, invoice: FeeInvoiceDoc, autopayOn: boolean): Promise<boolean> {
  const last = await AutopayCharge.findOne({ workspaceId, invoiceId: invoice._id }).sort({ createdAt: -1 }).select('status anchor').lean();
  if (last && ['planned', 'notified', 'debiting'].includes(last.status)) return true;
  if (!autopayOn || (last?.status === 'failed' && last.anchor === anchorOf(invoice))) return false;
  return !!(await Mandate.exists({ workspaceId, subjectId: invoice.subjectId, status: 'approved', expireAt: { $gt: new Date() }, maxAmount: { $gte: balanceOf(invoice) }, $or: [{ firstInvoiceId: invoice._id }, { coversFrom: { $lte: anchorOf(invoice) } }] }));
}

/** Every minute: the steps whose day has come, in each business's own timezone. */
export async function feeRemindersTick(now = new Date()): Promise<void> {
  await closePaidTasks();
  // Stopped half way: it is not known whether it went out, so it is not tried again.
  await ReminderRun.updateMany({ status: 'running', startedAt: { $lt: new Date(now.getTime() - STUCK_MS) } }, { $set: { status: 'failed', reason: 'Interrupted. Check the chat before sending it again.' } }).setOptions({ skipTenantScope: true });
  const active = await CollectionSettings.find({ 'reminders.enabled': true }).setOptions({ skipTenantScope: true });
  for (const s of active) {
    try {
      await remindWorkspace(s, now);
    } catch (err) {
      logger.error({ err, workspaceId: String(s.workspaceId) }, 'Fee reminders failed');
    }
  }
}

interface Step {
  key: string;
  kind: StepKind;
  days: number;
  since: string;
}

async function remindWorkspace(s: CollectionSettingsDoc, now: Date): Promise<void> {
  const ws = await collectingWorkspace(s.workspaceId);
  if (!ws || isQuiet(now, ws.timezone, quietOf(s))) return;
  const workspaceId = ws._id;
  const today = dayIn(ws.timezone, now);
  const steps: Step[] = (s.reminders?.steps ?? []).flatMap((x) => {
    const def = ALL_STEPS.find((d) => d.key === x.key);
    return def && x.enabled && x.since ? [{ key: x.key, kind: def.kind, days: x.days, since: x.since }] : [];
  });
  const alerts: { run: ReminderRunDoc; invoice: FeeInvoiceDoc }[] = [];

  // A step belongs to the bills whose day for it is today (or the last days, after downtime), and
  // not before the step was switched on: old bills never set off a wave of messages.
  const windows = steps.map((step) => {
    const first = addDays(today, -GRACE_DAYS);
    return { from: addDays(step.since > first ? step.since : first, -step.days), to: addDays(today, -step.days) };
  });
  if (steps.length) {
    const ranges = windows.map((w) => ({ $gte: w.from, $lte: w.to }));
    const bills = FeeInvoice.find({ workspaceId, status: { $in: ['open', 'partial'] }, $or: ranges.flatMap((r) => [{ dueDate: r, 'hold.promise': null }, { 'hold.promise': r }]) }).cursor();
    for await (const invoice of bills) {
      if (!balanceOf(invoice) || isPaused(invoice, today)) continue;
      const anchor = anchorOf(invoice);
      const due = steps.filter((step, i) => anchor >= windows[i]!.from && anchor <= windows[i]!.to && !(invoice.hold?.promise && step.days < 0)).sort((a, b) => b.days - a.days);
      if (!due.length) continue;
      const known = new Set((await ReminderRun.find({ workspaceId, invoiceId: invoice._id, anchor }).select('step').lean()).map((r) => r.step));
      for (const [n, step] of due.entries()) {
        if (known.has(step.key)) continue;
        const run = await claim(invoice, anchor, step, now);
        if (!run) continue;
        // After downtime two steps can be due at once: only the latest counts. A message and a call on the same day both do.
        if (n > 0 && step.days < due[0]!.days) await finish(run, 'skipped', 'A later step was already due.');
        else await perform(ws, s, run, now, alerts);
      }
    }
  }

  const again = await ReminderRun.find({ workspaceId, status: 'retry', nextTryAt: { $lte: now } }).limit(200);
  for (const r of again) {
    const run = await ReminderRun.findOneAndUpdate({ _id: r._id, workspaceId, status: 'retry' }, { $set: { status: 'running', startedAt: now }, $inc: { attempts: 1 } }, { new: true });
    if (run) await perform(ws, s, run, now, alerts);
  }
  if (alerts.length) await alertOwners(ws, alerts, today);
}

/** Null when this step was already taken for this bill and date, also by another worker. */
async function claim(invoice: FeeInvoiceDoc, anchor: string, step: Step, now: Date): Promise<ReminderRunDoc | null> {
  try {
    return await ReminderRun.create({ workspaceId: invoice.workspaceId, invoiceId: invoice._id, anchor, step: step.key, kind: step.kind, subjectName: invoice.subjectName, title: invoice.title, startedAt: now });
  } catch (err) {
    if (duplicate(err)) return null;
    throw err;
  }
}

async function finish(run: ReminderRunDoc, status: 'done' | 'skipped' | 'failed', reason = '', extra: Record<string, unknown> = {}): Promise<void> {
  await ReminderRun.updateOne({ _id: run._id, workspaceId: run.workspaceId }, { $set: { status, reason: reason.slice(0, 300), nextTryAt: null, ...extra } });
}

async function perform(ws: WorkspaceDoc, s: CollectionSettingsDoc, run: ReminderRunDoc, now: Date, alerts: { run: ReminderRunDoc; invoice: FeeInvoiceDoc }[]): Promise<void> {
  const workspaceId = ws._id;
  const today = dayIn(ws.timezone, now);
  try {
    // Read again: it may have been paid, cancelled, paused or moved since the list was made.
    const invoice = await FeeInvoice.findOne({ _id: run.invoiceId, workspaceId });
    if (!invoice || !balanceOf(invoice)) return await finish(run, 'skipped', 'The bill is paid or cancelled.');
    if (anchorOf(invoice) !== run.anchor) return await finish(run, 'skipped', 'The date to pay was changed.');
    if (isPaused(invoice, today)) return await finish(run, 'skipped', 'Reminders are paused for this bill.');
    if (await autopayCollects(workspaceId, invoice, !!s.autopay?.enabled)) return await finish(run, 'skipped', 'AutoPay collects this bill.');
    if (run.kind === 'alert') return void alerts.push({ run, invoice });
    if (run.kind === 'task') {
      const contact = invoice.contactId ? await Contact.findOne({ _id: invoice.contactId, workspaceId }).select('ownerId').lean() : null;
      if (!contact) return await finish(run, 'skipped', 'There is no phone number to call.');
      const task = await FollowUp.create({ workspaceId, contactId: contact._id, dueAt: now, note: `Call about ${invoice.title} of ${invoice.subjectName}: ${formatMoney(balanceOf(invoice), invoice.currency)} due since ${dayLabel(invoice.dueDate)}`, assigneeId: contact.ownerId ?? null, source: 'automation' });
      publish(String(workspaceId), { type: 'panel.changed' });
      return await finish(run, 'done', '', { followUpId: task._id, taskOpen: true });
    }
    if (invoice.remindedAt && dayIn(ws.timezone, invoice.remindedAt) === today) return await finish(run, 'skipped', 'A reminder was already sent today.');
    const r = await remind(ws, invoice, null, messageKey(run));
    await finish(run, r.sent ? 'done' : 'skipped', r.sent ? '' : r.reason);
  } catch (err) {
    const reason = err instanceof AppError ? err.message : 'Something went wrong on our side.';
    if (!(err instanceof AppError)) logger.error({ err, runId: String(run._id) }, 'A fee reminder failed');
    // Nothing was sent yet (the payment link could not be made), and the message key stops a double send.
    if (run.attempts < MAX_ATTEMPTS && run.kind === 'message') await ReminderRun.updateOne({ _id: run._id, workspaceId }, { $set: { status: 'retry', reason: reason.slice(0, 300), nextTryAt: new Date(now.getTime() + RETRY_MS) } });
    else await finish(run, 'failed', reason);
  }
}

/** Finds the WhatsApp message of a run, to show whether it was delivered. */
export const messageKey = (run: { _id: unknown }): string => `fee-step:${String(run._id)}`;

export async function ownerEmails(workspaceId: Types.ObjectId): Promise<string[]> {
  const owners = await WorkspaceMember.find({ workspaceId, role: 'owner' }).select('userId').lean();
  return (await User.find({ _id: { $in: owners.map((o) => o.userId) }, status: 'active' }).select('email').lean()).map((u) => u.email);
}
export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** One email with every bill that reached the owner step, not one for each. */
async function alertOwners(ws: WorkspaceDoc, list: { run: ReminderRunDoc; invoice: FeeInvoiceDoc }[], today: string): Promise<void> {
  const lines = list.map(({ invoice: i }) => `${i.subjectName}, ${i.title}: ${formatMoney(balanceOf(i), i.currency)}, ${daysBetween(i.dueDate, today)} days late`);
  const text = `${lines.join('\n')}\n\nOpen ${ws.panel === 'education' ? 'Fees' : 'Billing'} in your workspace to see them.`;
  let sent = 0;
  for (const to of await ownerEmails(ws._id)) {
    await getMailer()
      .send({ to, subject: `${ws.name}: ${list.length} unpaid ${list.length === 1 ? 'bill needs' : 'bills need'} your attention`, text, html: `<p>${lines.map(escapeHtml).join('<br>')}</p>` })
      .then(() => sent++, (err: unknown) => logger.warn({ err }, 'Owner alert email failed'));
  }
  for (const { run } of list) await finish(run, sent ? 'done' : 'failed', sent ? '' : 'The email to the owner could not be sent.');
}

/** Paid, cancelled or refunded: the call is no longer needed. */
async function closePaidTasks(): Promise<void> {
  const open = await ReminderRun.find({ taskOpen: true }).setOptions({ skipTenantScope: true }).select('workspaceId invoiceId followUpId').lean();
  for (const r of open) {
    const where = { _id: r.followUpId, workspaceId: r.workspaceId };
    const task = await FollowUp.findOne(where).select('status').lean();
    const invoice = await FeeInvoice.findOne({ _id: r.invoiceId, workspaceId: r.workspaceId });
    if (task?.status === 'open' && invoice && balanceOf(invoice)) continue;
    if (task?.status === 'open') await FollowUp.updateOne(where, { $set: { status: 'done', completedAt: new Date() } });
    await ReminderRun.updateOne({ _id: r._id, workspaceId: r.workspaceId }, { $set: { taskOpen: false } });
  }
}
