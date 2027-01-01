import type { Types } from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Contact } from '../contacts/contact.model.js';
import { refuses } from '../contacts/consent.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { resetDomainInterest } from '../events/domainEvents.js';
import { queueOutboundMessage, type SendInput } from '../messages/message.service.js';
import { bookingLink } from '../rmdialer/rm.automation.js';
import { MessageTemplate } from '../templates/template.model.js';
import { sendRequirements } from '../templates/templateSend.js';
import type { TemplateComponent } from '../whatsapp/provider/types.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { Appointment, type AppointmentDoc } from './appointment.model.js';
import { changeText, type ChangeKind } from './booking.service.js';
import { manageUrl } from './bookingAccess.service.js';
import { languageOf, leadText, say, spokenService, whenText } from './bookingText.js';
import { BookingSettings, Doctor } from './clinic.model.js';
import { ReminderFlow, ReminderLog, type ReminderFlowDoc, type ReminderLogDoc, type ReminderStep } from './reminderFlow.model.js';
import { Message } from '../messages/message.model.js';
import { bookingSettings } from './slots.js';

const MIN = 60_000;
/** The two reminders that existed before the flow; their switches on the appointment stay in use. */
const LEGACY = { day: 'reminder24At', hours: 'reminder2At' } as const;
const legacyField = (key: string) => LEGACY[key as keyof typeof LEGACY] as 'reminder24At' | 'reminder2At' | undefined;

const duplicate = (err: unknown) => (err as { code?: number })?.code === 11000;

/** The workspace's flow. The first time, it is made from the older reminder settings, so nothing that was on stops. */
export async function reminderFlowOf(workspaceId: Types.ObjectId): Promise<ReminderFlowDoc> {
  const found = await ReminderFlow.findOne({ workspaceId });
  if (found) return found;
  const s = await bookingSettings(workspaceId);
  const inUse = !!(s.reminder24h?.enabled || s.reminder2h?.enabled || s.confirmation?.enabled);
  const on = (old?: { enabled?: boolean | null } | null) => (inUse ? !!old?.enabled : true);
  const step = (key: string, kind: ReminderStep['kind'], minutes: number, old?: { enabled?: boolean | null; templateId?: Types.ObjectId | null } | null) => ({ key, kind, minutes, enabled: on(old), templateId: old?.templateId ?? null });
  try {
    return await ReminderFlow.create({
      workspaceId,
      active: inUse,
      steps: [
        step('booked', 'booked', 0, s.confirmation),
        step('day', 'before', 24 * 60, s.reminder24h),
        step('hours', 'before', 2 * 60, s.reminder2h),
        step('rescheduled', 'rescheduled', 0, s.confirmation),
        // The old template said the visit is on, so it is never reused for a cancellation.
        { ...step('cancelled', 'cancelled', 0, s.confirmation), templateId: null },
      ],
    });
  } catch (err) {
    if (!duplicate(err)) throw err;
    return (await ReminderFlow.findOne({ workspaceId }))!;
  }
}

type OldSetting = { enabled: boolean; templateId: string | null };
/** The booking setup API still accepts the older three switches; they change the same flow. */
export async function applyOldSettings(workspaceId: Types.ObjectId, old: { reminder24h?: OldSetting; reminder2h?: OldSetting; confirmation?: OldSetting }): Promise<void> {
  if (!old.reminder24h && !old.reminder2h && !old.confirmation) return;
  const flow = await reminderFlowOf(workspaceId);
  if (!flow.active) for (const s of flow.steps) s.enabled = false;
  const put = (key: string, v?: OldSetting, template = true) => {
    const s = flow.steps.find((x) => x.key === key);
    if (!s || !v) return;
    s.enabled = v.enabled;
    if (template) s.set('templateId', v.templateId);
  };
  put('day', old.reminder24h);
  put('hours', old.reminder2h);
  put('booked', old.confirmation);
  put('rescheduled', old.confirmation);
  put('cancelled', old.confirmation, false);
  flow.active = flow.steps.some((s) => s.enabled);
  await flow.save();
}

export const oldSettingsOf = (flow: ReminderFlowDoc) => {
  const of = (key: string) => {
    const s = flow.steps.find((x) => x.key === key);
    return { enabled: !!(flow.active && s?.enabled), templateId: s?.templateId ? String(s.templateId) : null };
  };
  return { reminder24h: of('day'), reminder2h: of('hours'), confirmation: of('booked') };
};

/** Reminders a customer can choose while booking. */
export const reminderChoices = (flow: ReminderFlowDoc) =>
  flow.active ? flow.steps.filter((s) => s.kind === 'before' && s.enabled).sort((a, b) => b.minutes - a.minutes).map((s) => ({ key: s.key, minutes: s.minutes })) : [];

/** "1 day", "2 hours", "45 minutes". */
export const leadLabel = (minutes: number): string => leadText(minutes, 'en');

type Before = Pick<ReminderStep, 'key' | 'kind' | 'enabled' | 'templateId'>;
/** What was chosen for this one appointment wins over the flow. Null = this reminder is not wanted. */
function forAppointment<T extends Before>(step: T, appt: Pick<AppointmentDoc, 'reminders'>): T | null {
  if (step.kind !== 'before' || !appt.reminders) return step;
  const chosen = appt.reminders.find((r) => r.key === step.key);
  return chosen ? { ...step, templateId: chosen.templateId ?? step.templateId } : null;
}

/** Values for the template's {{1}}…{{7}} and the {{name}} style words of a step's own text. */
async function valuesOf(ws: WorkspaceDoc, appt: AppointmentDoc, contact: { name?: string | null; profileName?: string | null }) {
  const [settings, doctor] = await Promise.all([bookingSettings(ws._id), appt.doctorId ? Doctor.findOne({ _id: appt.doctorId, workspaceId: ws._id }).select('name').lean() : null]);
  const lang = languageOf(appt.language, settings.language);
  const words = {
    name: contact.name || contact.profileName || (lang === 'en' ? 'there' : 'ji'),
    service: spokenService(ws, appt.service, lang),
    date: whenText(appt.startAt, ws.timezone, lang),
    staff: doctor?.name ?? ws.name,
    business: ws.name,
    address: settings.address || bookingLink(ws._id),
    /** Opens this booking: see, move or cancel it. */
    link: manageUrl(ws._id, appt._id),
  };
  return { words, list: Object.values(words), lang };
}

/** A confirmation: the sentence, the link to the booking, and buttons to move or cancel it. Used by every channel. */
export async function confirmationMessage(ws: WorkspaceDoc, appt: AppointmentDoc, text: string) {
  const lang = languageOf(appt.language, (await bookingSettings(ws._id)).language);
  const link = manageUrl(ws._id, appt._id);
  const body = text.includes(link) ? text : `${text.slice(0, 1024 - link.length - 60)}\n\n${say(lang, 'manage', { link })}`;
  // These ids open the booking chat, which asks before it cancels.
  return { type: 'buttons' as const, text: body, buttons: [{ id: `bk:reschedule:${appt.id as string}`, title: say(lang, 'reschedule') }, { id: `bk:cancel:${appt.id as string}`, title: say(lang, 'cancel') }] };
}
const fill = (text: string, words: Record<string, string>) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, k: string) => words[k] ?? all);

/** The step's own words for a change made in the chat itself, or null to use the standard sentence. */
export async function ownChangeText(ws: WorkspaceDoc, appt: AppointmentDoc, kind: ChangeKind): Promise<string | null> {
  if (appt.status === 'requested') return null;
  const flow = await reminderFlowOf(ws._id);
  const step = flow.active ? flow.steps.find((s) => s.kind === kind && s.enabled && s.text) : null;
  const contact = step ? await Contact.findOne({ _id: appt.contactId, workspaceId: ws._id }) : null;
  return step && contact ? fill(step.text, (await valuesOf(ws, appt, contact)).words) : null;
}

/** Sends one step for one appointment, at most once per appointment time. Never throws. Returns whether a message went out. */
async function sendStep(ws: WorkspaceDoc, step: ReminderStep, appt: AppointmentDoc, now: Date): Promise<boolean> {
  const wsId = ws._id;
  // An accepted request ("booked" after "requested") is news again.
  const dedupe = `${step.key}:${appt.startAt.getTime()}${step.kind === 'before' ? '' : `:${appt.status}`}`;
  let log: ReminderLogDoc;
  try {
    log = await ReminderLog.create({ workspaceId: wsId, appointmentId: appt._id, contactId: appt.contactId, stepKey: step.key, kind: step.kind, minutes: step.minutes, dedupe, service: appt.service, startAt: appt.startAt });
  } catch (err) {
    if (!duplicate(err)) logger.error({ err, appointmentId: String(appt._id) }, 'Reminder log could not be written');
    return false;
  }
  return deliver(ws, step, appt, log, now);
}

/** A reminder is tried three times in all, five and ten minutes apart. */
const MAX_ATTEMPTS = 3;
const nextTry = (attempts: number, now: Date) => (attempts < MAX_ATTEMPTS ? new Date(now.getTime() + attempts * 5 * MIN) : null);

async function deliver(ws: WorkspaceDoc, step: ReminderStep, appt: AppointmentDoc, log: ReminderLogDoc, now: Date): Promise<boolean> {
  const wsId = ws._id;
  const end = async (status: 'skipped' | 'failed', reason: string) => {
    log.set({ status, reason: reason.slice(0, 300), retryAt: status === 'failed' && step.kind === 'before' ? nextTry(log.attempts ?? 1, now) : null });
    await log.save();
    return false;
  };
  try {
    const contact = await Contact.findOne({ _id: appt.contactId, workspaceId: wsId });
    if (!contact) return await end('skipped', 'The customer was deleted.');
    if (contact.blocked) return await end('skipped', 'This customer is blocked.');
    if (refuses(contact, 'service')) return await end('skipped', 'This customer opted out of messages.');
    if (step.kind === 'before') {
      // Booked or moved after this reminder's time, and just told about it: a reminder now says nothing new.
      const due = appt.startAt.getTime() - step.minutes * MIN;
      if ((appt.timeSetAt ?? appt.createdAt).getTime() > due) return await end('skipped', 'Booked or moved after this reminder was due.');
      const told = await ReminderLog.exists({ workspaceId: wsId, appointmentId: appt._id, startAt: appt.startAt, kind: { $in: ['booked', 'rescheduled'] }, status: 'queued', createdAt: { $gt: new Date(due) } });
      if (told) return await end('skipped', 'Booked after this reminder was due; the booking message was sent instead.');
    }
    const { words, list, lang } = await valuesOf(ws, appt, contact);
    const open = isInServiceWindow(contact);
    let input: SendInput | null = null;
    if (open && (step.kind !== 'before' || step.text || !step.templateId)) {
      const to = contact.phoneE164;
      if (step.kind === 'before') {
        const text = step.text ? fill(step.text, words) : say(lang, 'reminder', { name: words.name, service: words.service, when: words.date });
        const button = (id: string, title: string) => ({ id: `rem:${id}:${appt.id as string}`, title });
        input = { to, type: 'buttons', text, buttons: [button('confirm', say(lang, 'confirm')), button('reschedule', say(lang, 'reschedule')), button('cancel', say(lang, 'cancel'))] } as SendInput;
      } else {
        const text = step.text && appt.status !== 'requested' ? fill(step.text, words) : await changeText(ws, appt, step.kind as ChangeKind);
        input = step.kind !== 'cancelled' && appt.status !== 'requested' ? { to, ...(await confirmationMessage(ws, appt, text)) } : { to, type: 'text', text };
      }
    } else if (appt.status === 'requested') {
      return await end('skipped', 'Waiting for your team to accept the booking.');
    } else {
      if (!step.templateId) return await end('skipped', 'The customer has not written in 24 hours and this step has no template.');
      const template = await MessageTemplate.findOne({ _id: step.templateId, workspaceId: wsId });
      if (template?.status !== 'APPROVED') return await end('skipped', template ? `The template "${template.name}" is not approved by Meta.` : 'The template was deleted.');
      const need = sendRequirements(template.components as TemplateComponent[]);
      // Media saved with the template is attached by queueOutboundMessage.
      input = { to: contact.phoneE164, type: 'template', templateId: template.id as string, bodyParams: Array.from({ length: need.body }, (_, i) => list[i] ?? ''), headerParams: need.header ? [ws.name] : undefined } as SendInput;
    }
    const again = (log.attempts ?? 1) > 1 ? `-try${log.attempts}` : '';
    const { message } = await queueOutboundMessage(ws, null, input, `remflow-${appt.id as string}-${log.dedupe}${again}`, { source: 'chatbot' });
    log.set({ messageId: message._id, status: 'queued', reason: '', retryAt: null });
    await log.save();
    if (step.kind === 'before') {
      const field = legacyField(step.key);
      await Appointment.updateOne({ _id: appt._id, workspaceId: wsId }, { $set: { remindedAt: now, ...(field ? { [field]: now } : {}) } });
      // An answer can follow at once.
      resetDomainInterest(wsId);
    }
    return true;
  } catch (err) {
    logger.warn({ err, appointmentId: appt.id }, 'Appointment message failed');
    const details = err instanceof AppError ? Object.values((err.details ?? {}) as Record<string, string[]>).flat().join(' ') : '';
    return end('failed', err instanceof AppError ? details || err.message : 'Something went wrong while sending.').catch(() => false);
  }
}

/** Tells the customer about a change made outside the chat, when the flow has that step on. Never throws. */
export async function notifyCustomer(ws: WorkspaceDoc, appt: AppointmentDoc, kind: ChangeKind, now = new Date()): Promise<void> {
  try {
    if (appt.startAt.getTime() < now.getTime()) return;
    const flow = await reminderFlowOf(ws._id);
    const step = flow.active ? flow.steps.find((s) => s.kind === kind && s.enabled) : null;
    if (step) await sendStep(ws, plain(step), appt, now);
  } catch (err) {
    logger.warn({ err, appointmentId: String(appt._id) }, 'Appointment confirmation message failed');
  }
}
const plain = (s: ReminderStep): ReminderStep => ({ key: s.key, kind: s.kind, minutes: s.minutes, enabled: s.enabled, templateId: s.templateId, text: s.text });

/**
 * Reminders WhatsApp could not take or deliver go out again. A booking that was moved, cancelled or
 * has begun in the meantime gets none. After the last try the team sees it in its notifications.
 */
async function retryReminders(now: Date): Promise<number> {
  const across = { skipTenantScope: true };
  const recent = await ReminderLog.find({ kind: 'before', status: 'queued', messageId: { $ne: null }, createdAt: { $gt: new Date(now.getTime() - 6 * 60 * MIN) } }).setOptions(across).select('messageId attempts').limit(2000).lean();
  const failed = recent.length ? await Message.find({ _id: { $in: recent.map((l) => l.messageId) }, status: 'failed' }).setOptions(across).select('error').lean() : [];
  for (const m of failed) {
    const l = recent.find((x) => String(x.messageId) === String(m._id))!;
    const reason = (m.error as { message?: string } | null)?.message ?? 'WhatsApp could not deliver this message.';
    await ReminderLog.updateOne({ _id: l._id, status: 'queued', messageId: m._id }, { $set: { status: 'failed', reason: reason.slice(0, 300), messageId: null, retryAt: nextTry(l.attempts ?? 1, now) } }).setOptions(across);
  }
  let sent = 0;
  for (const l of await ReminderLog.find({ retryAt: { $lte: now } }).setOptions(across).limit(500)) {
    const workspaceId = l.workspaceId;
    // One server takes it.
    const log = await ReminderLog.findOneAndUpdate({ _id: l._id, workspaceId, status: 'failed', retryAt: l.retryAt }, { $set: { retryAt: null }, $inc: { attempts: 1 } }, { new: true });
    if (!log) continue;
    const [workspace, appt, flow] = await Promise.all([Workspace.findById(workspaceId), Appointment.findOne({ _id: l.appointmentId, workspaceId }), ReminderFlow.findOne({ workspaceId })]);
    const step = flow?.active ? flow.steps.find((s) => s.key === l.stepKey && s.enabled) : null;
    const mine = step && appt ? forAppointment(plain(step), appt) : null;
    const current = appt && ['scheduled', 'confirmed'].includes(appt.status) && appt.startAt.getTime() === l.startAt.getTime() && appt.startAt > now;
    if (!workspace || workspace.status === 'suspended' || !appt || !current || !mine) {
      log.set({ status: 'skipped', reason: 'The booking or the reminder was changed before it could be tried again.' });
      await log.save();
    } else if (await deliver(workspace, mine, appt, log, now)) sent++;
  }
  return sent;
}

/** How late a reminder may still go out (a restart, or a visit booked after its time). */
const graceOf = (minutes: number) => Math.min(240, Math.round(minutes * 0.75));

/**
 * Every minute: the "before" steps that are due. Nothing is planned ahead, so a moved appointment
 * moves its reminders and a cancelled one has none.
 */
export async function sendClinicReminders(now = new Date()): Promise<number> {
  // Workspaces that used reminders before the flow existed get theirs now.
  const known = await ReminderFlow.distinct('workspaceId').setOptions({ skipTenantScope: true });
  const older = await BookingSettings.find({ workspaceId: { $nin: known }, $or: [{ 'reminder24h.enabled': true }, { 'reminder2h.enabled': true }, { 'confirmation.enabled': true }] }).setOptions({ skipTenantScope: true });
  for (const s of older) await reminderFlowOf(s.workspaceId);

  let sent = await retryReminders(now);
  const flows = await ReminderFlow.find({ active: true, steps: { $elemMatch: { kind: 'before', enabled: true } } }).setOptions({ skipTenantScope: true });
  for (const flow of flows) {
    const workspace = await Workspace.findById(flow.workspaceId);
    if (!workspace || workspace.status === 'suspended') continue;
    for (const step of flow.steps.filter((s) => s.kind === 'before' && s.enabled)) {
      const field = legacyField(step.key);
      const due = await Appointment.find({
        workspaceId: flow.workspaceId,
        status: { $in: ['scheduled', 'confirmed'] },
        startAt: { $gt: new Date(now.getTime() + (step.minutes - graceOf(step.minutes)) * MIN), $lte: new Date(now.getTime() + step.minutes * MIN) },
        ...(field ? { [field]: null } : {}),
      }).limit(1000);
      if (!due.length) continue;
      const done = await ReminderLog.find({ workspaceId: flow.workspaceId, stepKey: step.key, appointmentId: { $in: due.map((a) => a._id) } }).select('appointmentId startAt').lean();
      const seen = new Set(done.map((d) => `${String(d.appointmentId)}:${d.startAt.getTime()}`));
      for (const appt of due) {
        if (seen.has(`${appt.id as string}:${appt.startAt.getTime()}`)) continue;
        const mine = forAppointment(plain(step), appt);
        if (mine && (await sendStep(workspace, mine, appt, now))) sent++;
      }
    }
  }
  return sent;
}

/** The next reminders that will go out, soonest first. */
export async function upcomingReminders(workspaceId: Types.ObjectId, now = new Date(), limit = 20) {
  const flow = await reminderFlowOf(workspaceId);
  const steps = flow.active ? flow.steps.filter((s) => s.kind === 'before' && s.enabled) : [];
  if (!steps.length) return [];
  const longest = Math.max(...steps.map((s) => s.minutes));
  const appts = await Appointment.find({ workspaceId, status: { $in: ['scheduled', 'confirmed'] }, startAt: { $gt: now, $lt: new Date(now.getTime() + (longest + 7 * 1440) * MIN) } }).sort({ startAt: 1 }).limit(300);
  return appts
    .flatMap((a) => steps.filter((s) => forAppointment(plain(s), a)).map((s) => ({ appointment: a, minutes: s.minutes, at: new Date(a.startAt.getTime() - s.minutes * MIN) })))
    .filter((x) => x.at > now)
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, limit);
}
