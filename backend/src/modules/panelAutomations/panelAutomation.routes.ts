import { Router } from 'express';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest } from '../../lib/errors.js';
import { parse } from '../../lib/validate.js';
import { requirePermission } from '../../middleware/workspace.js';
import { bookingSettings } from '../appointments/slots.js';
import { listStages, stageKeySchema } from '../audience/stage.service.js';
import { dayIn } from '../fees/fees.service.js';
import { panelSettings } from '../panel/panel.messages.js';
import { ReminderFlow } from '../appointments/reminderFlow.model.js';
import { audit } from '../audit/audit.service.js';
import { Contact } from '../contacts/contact.model.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { resetDomainInterest } from '../events/domainEvents.js';
import { Message } from '../messages/message.model.js';
import { RmIntegration, RmRule } from '../rmdialer/rm.model.js';
import type { WorkspaceDoc } from '../workspaces/workspace.model.js';
import { leadTakers, quietOf } from './leads.service.js';
import { defaultOfferStage } from './offers.service.js';
import { defaultReviewDays } from './reviews.service.js';
import { messageKey } from './log.js';
import { DAILY } from './students.service.js';
import { LOCKED_WORDS, PARENT_WORDS, normalWord, wordsView } from './parentWords.service.js';
import { AutomationLog, PanelAutomation, type PanelAutomationDoc } from './panelAutomation.model.js';

/** Mounted at /api/workspaces/:workspaceId/panel/automations. Owner and admins only. */
export const panelAutomationRouter = Router({ mergeParams: true });
panelAutomationRouter.use(requirePermission('workspace:update'));

const load = async (workspaceId: Types.ObjectId): Promise<PanelAutomationDoc> => (await PanelAutomation.findOneAndUpdate({ workspaceId }, { $setOnInsert: { workspaceId } }, { upsert: true, new: true, setDefaultsOnInsert: true }))!;

async function view(ws: WorkspaceDoc, s: PanelAutomationDoc) {
  const workspaceId = ws._id;
  const [members, flow, missedCall, rules, rm, stages, booking, panel] = await Promise.all([
    leadTakers(ws),
    ReminderFlow.exists({ workspaceId, active: true }),
    RmRule.exists({ workspaceId, trigger: 'missed_call', active: true }),
    RmRule.distinct('trigger', { workspaceId, active: true, trigger: { $in: ['new_lead', 'appointment_no_show'] }, 'actions.templateId': { $ne: null } }),
    RmIntegration.findOne({ workspaceId }).select('dailySummary').lean(),
    listStages(workspaceId),
    bookingSettings(workspaceId),
    panelSettings(workspaceId),
  ]);
  return {
    leads: {
      assign: { enabled: !!s.leads?.assign?.enabled, memberIds: (s.leads?.assign?.memberIds ?? []).map(String) },
      welcome: { enabled: !!s.leads?.welcome?.enabled },
      callTask: { enabled: !!s.leads?.callTask?.enabled, minutes: s.leads?.callTask?.minutes ?? 5 },
      followUp: { enabled: !!s.leads?.followUp?.enabled, hours: s.leads?.followUp?.hours ?? 24, max: s.leads?.followUp?.max ?? 3, days: s.leads?.followUp?.days ?? [], thenCall: !!s.leads?.followUp?.thenCall },
    },
    calls: { enabled: !!s.calls?.enabled },
    students:
      ws.panel === 'education'
        ? {
            present: { enabled: !!s.students?.present?.enabled },
            absence: { enabled: !!s.students?.absence?.enabled, days: s.students?.absence?.days ?? 3 },
            low: { enabled: !!s.students?.low?.enabled, below: s.students?.low?.below ?? 75 },
            report: { enabled: !!s.students?.report?.enabled },
            birthday: { enabled: !!s.students?.birthday?.enabled },
            homework: { enabled: !!s.students?.homework?.enabled },
            exam: { enabled: !!s.students?.exam?.enabled },
            event: { enabled: !!s.students?.event?.enabled },
            library: { enabled: !!s.students?.library?.enabled },
          }
        : null,
    words: ws.panel === 'education' ? await wordsView(workspaceId, s.words) : null,
    offer: { enabled: !!s.offer?.enabled, stage: s.offer?.stage || (await defaultOfferStage(workspaceId, ws.panel ?? '')) },
    review: { enabled: !!s.review?.enabled, days: s.review?.days ?? defaultReviewDays(ws.panel ?? '') },
    noShow: { enabled: !!s.noShow?.enabled },
    stages: stages.map((x) => ({ key: x.key, name: x.name })),
    bookingOn: !!booking.bookingEnabled,
    reviewLink: !!panel.reviewUrl,
    summary: { enabled: !!s.summary?.enabled, hour: s.summary?.hour ?? 21, phone: s.summary?.phone ?? '' },
    quiet: quietOf(s),
    members,
    /** What other parts of the app already do, so the screen can point there. */
    elsewhere: { appointmentReminders: !!flow, missedCall: !!missedCall, newLeadMessage: rules.includes('new_lead'), noShowMessage: rules.includes('appointment_no_show'), callingSummary: !!rm?.dailySummary?.enabled },
  };
}

panelAutomationRouter.get('/', async (req, res) => {
  res.json(await view(req.workspace!, await load(req.workspace!._id)));
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');
const schema = z
  .object({
    leads: z.object({
      assign: z.object({ enabled: z.boolean(), memberIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(100) }),
      welcome: z.object({ enabled: z.boolean() }),
      callTask: z.object({ enabled: z.boolean(), minutes: z.number().int().min(1).max(240) }),
      followUp: z.object({ enabled: z.boolean(), hours: z.number().int().min(24, 'Wait at least 24 hours.').max(168, 'Wait at most 7 days.'), max: z.number().int().min(1).max(3), days: z.array(z.number().int().min(1).max(14)).max(3).optional(), thenCall: z.boolean().optional() }),
    }),
    calls: z.object({ enabled: z.boolean() }),
    students: z.object({
      present: z.object({ enabled: z.boolean() }),
      absence: z.object({ enabled: z.boolean(), days: z.number().int().min(2).max(10) }),
      low: z.object({ enabled: z.boolean(), below: z.number().int().min(30).max(95) }),
      report: z.object({ enabled: z.boolean() }),
      birthday: z.object({ enabled: z.boolean() }),
      homework: z.object({ enabled: z.boolean() }).optional(),
      exam: z.object({ enabled: z.boolean() }).optional(),
      event: z.object({ enabled: z.boolean() }).optional(),
      library: z.object({ enabled: z.boolean() }).optional(),
    }),
    words: z.object({ enabled: z.boolean(), off: z.array(z.enum(PARENT_WORDS.map((w) => w.key) as [string, ...string[]])).max(20), extra: z.record(z.string(), z.array(z.string().trim().min(1).max(40)).max(15)) }),
    offer: z.object({ enabled: z.boolean(), stage: stageKeySchema.or(z.literal('')) }),
    review: z.object({ enabled: z.boolean(), days: z.number().int().min(0).max(90) }),
    noShow: z.object({ enabled: z.boolean() }),
    summary: z.object({ enabled: z.boolean(), hour: z.number().int().min(0).max(23), phone: z.string().trim().max(30) }),
    quiet: z.object({ start: time, end: time }),
  })
  .partial();

panelAutomationRouter.patch('/', async (req, res) => {
  const body = parse(schema, req.body);
  const ws = req.workspace!;
  const workspaceId = ws._id;
  const old = await load(workspaceId);
  const invalid = (field: string, message: string) => badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { [field]: [message] });
  const now = new Date();
  const set: Record<string, unknown> = {};
  if (body.leads) {
    const { assign, followUp } = body.leads;
    const able = new Set((await leadTakers(ws)).map((m) => m.id));
    const known = new Set((old.leads?.assign?.memberIds ?? []).map(String));
    // Someone chosen earlier who left or changed role is dropped; anyone else must be able to take leads.
    if (assign.memberIds.some((m) => !able.has(m) && !known.has(m))) throw invalid('memberIds', 'Choose team members who can work on leads.');
    const memberIds = [...new Set(assign.memberIds)].filter((m) => able.has(m));
    if (assign.enabled && !memberIds.length) throw invalid('memberIds', 'Choose at least one team member.');
    const days = followUp.days ?? old.leads?.followUp?.days ?? [];
    if (days.some((d, i) => i > 0 && d <= days[i - 1]!)) throw invalid('followUpDays', 'Put the days in order, like 1, 3 and 7.');
    set.leads = { ...body.leads, assign: { enabled: assign.enabled, memberIds }, followUp: { ...followUp, days, thenCall: followUp.thenCall ?? !!old.leads?.followUp?.thenCall, since: followUp.enabled ? (old.leads?.followUp?.enabled ? (old.leads.followUp.since ?? now) : now) : null } };
  }
  if (body.calls) set.calls = body.calls;
  if ((body.students || body.words) && ws.panel !== 'education') throw badRequest('NOT_FOR_THIS_PANEL', 'This is only for institutes.');
  for (const k of ['present', 'absence', 'low', 'report', 'birthday', 'homework', 'exam', 'event', 'library'] as const) if (body.students?.[k]) set[`students.${k}`] = body.students[k];
  // Something new is on: today's round may still do it.
  if (body.students && DAILY.some((k) => body.students![k]?.enabled && !old.students?.[k]?.enabled)) set['students.doneOn'] = null;
  if (body.words) {
    const { extra } = body.words;
    const taken = new Map<string, string>(PARENT_WORDS.flatMap((w) => w.words.map((x) => [normalWord(x), w.label] as const)));
    const clean: Record<string, string[]> = {};
    for (const w of PARENT_WORDS) {
      clean[w.key] = [...new Set((extra[w.key] ?? []).map(normalWord).filter(Boolean))];
      for (const x of clean[w.key]!) {
        if (LOCKED_WORDS.includes(x)) throw invalid(`words.${w.key}`, `"${x}" is fixed and always stops or starts messages.`);
        if (taken.has(x)) throw invalid(`words.${w.key}`, `"${x}" is already used for "${taken.get(x)}".`);
        taken.set(x, w.label);
      }
    }
    Object.assign(set, { 'words.enabled': body.words.enabled, 'words.off': body.words.off, 'words.extra': clean });
  }
  if (body.offer) {
    if (body.offer.enabled && !(await listStages(workspaceId)).some((x) => x.key === body.offer!.stage)) throw invalid('offerStage', 'Choose a step of your pipeline.');
    set.offer = body.offer;
  }
  if (body.review) {
    if (body.review.enabled && !(await panelSettings(workspaceId)).reviewUrl) throw invalid('review', 'Save your Google review link first, further down on this page.');
    set.review = { ...body.review, since: body.review.enabled ? (old.review?.enabled ? (old.review.since ?? dayIn(ws.timezone, now)) : dayIn(ws.timezone, now)) : null };
  }
  if (body.noShow) set.noShow = { enabled: body.noShow.enabled, since: body.noShow.enabled ? (old.noShow?.enabled ? (old.noShow.since ?? now) : now) : null };
  if (body.summary) {
    const phone = body.summary.phone ? normalizePhone(body.summary.phone, ws.country) : '';
    if (phone === null) throw invalid('phone', 'Enter a valid phone number.');
    set.summary = { ...body.summary, phone };
  }
  if (body.quiet) set.quiet = body.quiet;
  const s = (await PanelAutomation.findOneAndUpdate({ workspaceId }, { $set: set }, { new: true }))!;
  resetDomainInterest(workspaceId);
  await audit(req, { workspaceId, action: 'panel.automations_updated', metadata: { changed: Object.keys(body) } });
  res.json(await view(ws, s));
});

/** The last things the automations did, or why they did not. */
panelAutomationRouter.get('/log', async (req, res) => {
  const workspaceId = req.workspace!._id;
  const rows = await AutomationLog.find({ workspaceId }).sort({ createdAt: -1 }).limit(100).lean();
  const [contacts, messages] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: rows.map((r) => r.contactId).filter(Boolean) } }).select('name profileName phoneE164').lean(),
    Message.find({ workspaceId, idempotencyKey: { $in: rows.filter((r) => r.message).map(messageKey) } }).select('idempotencyKey status').lean(),
  ]);
  res.json({
    log: rows.map((r) => {
      const c = contacts.find((x) => r.contactId?.equals(x._id));
      const undelivered = messages.find((m) => m.idempotencyKey === messageKey(r))?.status === 'failed';
      return { id: String(r._id), kind: r.kind, status: undelivered ? 'failed' : r.status, detail: undelivered ? 'WhatsApp could not deliver it. The chat shows why.' : r.detail, contact: c ? { id: String(c._id), name: c.name || c.profileName || c.phoneE164 } : null, at: r.createdAt };
    }),
  });
});
