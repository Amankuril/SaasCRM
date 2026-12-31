import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { Appointment } from '../appointments/appointment.model.js';
import { hasAccess } from '../billing/billing.service.js';
import { Contact } from '../contacts/contact.model.js';
import { Enquiry, Student } from '../education/education.model.js';
import { graph, type CallContext } from '../fbads/fbads.graph.js';
import { FbConnection, FbEntity } from '../fbads/fbads.model.js';
import { asAppError, refreshEntity, requireConnection } from '../fbads/fbads.service.js';
import { FbLead, FbLeadForm } from '../fbads/fbleads.model.js';
import { Workspace, type Panel, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { LeadQuality, LeadSyncSettings, RetargetAudience, RetargetMember, RetargetRun, type RetargetDoc, type RetargetKind } from './leadsync.model.js';
import { DAY, mappingOf } from './leadsync.outbox.js';
import { moneyFrom } from './leadsync.send.js';

/** Names Meta sees. Neutral on purpose: an audience that hints at health is blocked. */
const NAMES: Record<RetargetKind, string> = { form_dropoff: 'Form opened, not sent', no_show: 'Booked, did not come' };
const BATCH = 10_000;
const LOCK_MS = 30 * 60_000;
export const CLINIC_REASON = 'A list of people who booked at a clinic tells Meta something about their health. Meta does not allow it, so it is not offered for clinics.';

/** Meta's rule for phones: digits with the country code, no zeros in front. */
export const phoneHash = (phoneE164: string) => createHash('sha256').update(phoneE164.replace(/\D/g, '').replace(/^0+/, '')).digest('hex');

export interface Missed {
  hashes: Set<string>;
  left: { noConsent: number; junk: number; done: number };
}

/** People who missed a demo or appointment and may be reached with an ad. Checked fresh at every sync. */
export async function missedPeople(workspace: WorkspaceDoc, days: number, now = new Date()): Promise<Missed> {
  const workspaceId = workspace._id;
  const out: Missed = { hashes: new Set(), left: { noConsent: 0, junk: 0, done: 0 } };
  const panel = (workspace.panel ?? 'general') as Panel;
  if (panel === 'clinic') return out;
  const missed = await Appointment.distinct('contactId', { workspaceId, status: 'no_show', startAt: { $gte: new Date(now.getTime() - days * DAY), $lte: now } });
  if (!missed.length) return out;
  const has = { workspaceId, contactId: { $in: missed } };
  const [contacts, quality, spam, came, settings, admitted, students, money] = await Promise.all([
    Contact.find({ workspaceId, _id: { $in: missed } }).select('phoneE164 consent blocked lifecycleStage').lean(),
    LeadQuality.find(has).select('contactId junk junkAt reached').lean(),
    FbLead.distinct('contactId', { ...has, spam: true }),
    // Came after all, or has a new date.
    Appointment.distinct('contactId', { ...has, $or: [{ status: { $in: ['checked_in', 'completed'] } }, { status: { $in: ['requested', 'scheduled', 'confirmed'] }, startAt: { $gt: now } }] }),
    LeadSyncSettings.findOne({ workspaceId }).select('mapping').lean(),
    Enquiry.distinct('contactId', { ...has, status: 'admitted' }),
    Student.distinct('contactId', has),
    moneyFrom(workspaceId, missed, workspace.currency),
  ]);
  const mapping = mappingOf(settings, panel);
  const q = new Map(quality.map((x) => [String(x.contactId), x]));
  const spamSet = new Set(spam.map(String));
  const done = new Set([...came, ...admitted, ...students].map(String).concat(money.map((m) => m.contactId)));
  for (const c of contacts) {
    const id = String(c._id);
    const mine = q.get(id);
    if (c.blocked || c.consent?.status !== 'opted_in') out.left.noConsent++;
    else if (mine?.junk || (spamSet.has(id) && !mine?.junkAt)) out.left.junk++;
    else if (done.has(id) || mine?.reached?.converted || mapping[c.lifecycleStage ?? ''] === 'converted') out.left.done++;
    else out.hashes.add(phoneHash(c.phoneE164));
  }
  return out;
}

async function sendPeople(ctx: CallContext, metaId: string, hashes: string[], remove: boolean) {
  await graph(ctx, { method: 'POST', path: `/${metaId}/users`, params: { ...(remove ? { method: 'DELETE' } : {}), payload: { schema: ['PHONE'], data: hashes.map((h) => [h]) } }, once: true });
}

/** Its number is kept the moment Meta names it, so a later hiccup never makes a second one. */
async function make(r: RetargetDoc, ctx: CallContext, account: string, params: Record<string, unknown>, forms = 0) {
  const { workspaceId } = r;
  const { id } = await graph<{ id: string }>(ctx, { method: 'POST', path: `/${account}/customaudiences`, params, once: true }).catch((err) => asAppError(workspaceId, err, 'Meta did not create the audience'));
  r.set({ metaId: String(id), adAccountId: account, forms });
  await RetargetAudience.updateOne({ _id: r._id, workspaceId }, { metaId: r.metaId, adAccountId: account, forms });
  // Only for the list under Meta Ads; the 6-hourly sync brings it too.
  await refreshEntity(workspaceId, 'audience', String(id)).catch((err) => logger.warn({ err }, 'New audience could not be read back'));
}

/** Brings the list at Meta in line with who may be on it. Removing comes first and never waits for a plan. */
async function syncList(workspace: WorkspaceDoc, r: RetargetDoc, done: { added: number; removed: number }) {
  const workspaceId = workspace._id;
  const { ctx, account } = await requireConnection(workspaceId);
  const allowed = r.enabled && !!r.confirmedAt && workspace.panel !== 'clinic' && workspace.status !== 'suspended' && (await hasAccess(workspaceId));
  const want = allowed ? (await missedPeople(workspace, r.days)).hashes : new Set<string>();
  const doing = 'Meta did not take the change to the list';
  if (r.metaId) {
    // Another ad account now: the old list is emptied before a new one is made.
    const moved = r.adAccountId !== account;
    const gone = (await RetargetMember.find({ workspaceId, metaId: r.metaId }).select('hash').lean()).map((m) => m.hash).filter((h) => moved || !want.has(h));
    for (let i = 0; i < gone.length; i += BATCH) {
      const part = gone.slice(i, i + BATCH);
      await sendPeople(ctx, r.metaId, part, true).catch((err) => asAppError(workspaceId, err, 'Meta did not remove people from the list'));
      await RetargetMember.deleteMany({ workspaceId, metaId: r.metaId, hash: { $in: part } });
      done.removed += part.length;
    }
    if (moved) r.set({ metaId: null, adAccountId: null });
  }
  if (!allowed) return;
  if (!r.metaId) {
    if (!want.size) return;
    await make(r, ctx, account, { name: NAMES.no_show, subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY' });
  }
  const metaId = r.metaId!;
  const there = new Set((await RetargetMember.find({ workspaceId, metaId, confirmed: true }).select('hash').lean()).map((m) => m.hash));
  const fresh = [...want].filter((h) => !there.has(h));
  for (let i = 0; i < fresh.length; i += BATCH) {
    const part = fresh.slice(i, i + BATCH);
    // Noted before sending: whoever may have arrived can always be taken out again.
    await RetargetMember.bulkWrite(part.map((hash) => ({ updateOne: { filter: { workspaceId, metaId, hash }, update: { $setOnInsert: { confirmed: false } }, upsert: true } })));
    await sendPeople(ctx, metaId, part, false).catch((err) => asAppError(workspaceId, err, doing));
    await RetargetMember.updateMany({ workspaceId, metaId, hash: { $in: part } }, { confirmed: true });
    done.added += part.length;
  }
}

/** Meta's own list of people who opened a form and closed it. We send form numbers, nobody's details. */
export const formRule = (formIds: string[], days: number) => {
  const rule = (value: string) => ({ operator: 'or', rules: [{ event_sources: formIds.map((id) => ({ id, type: 'lead' })), retention_seconds: days * 86_400, filter: { operator: 'and', filters: [{ field: 'event', operator: 'eq', value }] } }] });
  return { inclusions: rule('lead_generation_dropoff'), exclusions: rule('lead_generation_submitted') };
};

async function syncForm(workspace: WorkspaceDoc, r: RetargetDoc) {
  const workspaceId = workspace._id;
  const { ctx, account } = await requireConnection(workspaceId);
  if (r.metaId && !r.enabled) {
    await graph(ctx, { method: 'DELETE', path: `/${r.metaId}` }).catch((err) => asAppError(workspaceId, err, 'Meta did not delete the audience. An ad may still use it'));
    await FbEntity.updateOne({ workspaceId, kind: 'audience', metaId: r.metaId }, { deletedAt: new Date(), status: 'DELETED', effectiveStatus: 'DELETED' });
    return void r.set({ metaId: null, adAccountId: null, forms: 0 });
  }
  if (!r.enabled || (r.metaId && r.adAccountId === account)) return;
  if (workspace.status === 'suspended' || !(await hasAccess(workspaceId))) return;
  const forms = (await FbLeadForm.find({ workspaceId }).select('formId').lean()).map((f) => f.formId);
  if (!forms.length) throw conflict('NO_FORMS', 'No lead form is known yet. Choose your Page in the Meta Ads setup first, then try again.');
  await make(r, ctx, account, { name: NAMES.form_dropoff, rule: JSON.stringify(formRule(forms, r.days)), prefill: 1 }, forms.length);
}

/** One audience, one run at a time. Errors are kept for the screen and thrown on. */
export async function syncAudience(workspace: WorkspaceDoc, kind: RetargetKind, by: string | null = null): Promise<void> {
  const workspaceId = workspace._id;
  const r = await RetargetAudience.findOneAndUpdate({ workspaceId, kind, $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(Date.now() - LOCK_MS) } }] }, { lockedAt: new Date() }, { new: true });
  if (!r) throw conflict('SYNC_RUNNING', 'It is being updated right now. Try again in a minute.');
  const done = { added: 0, removed: 0 };
  let error: string | null = null;
  try {
    await (kind === 'no_show' ? syncList(workspace, r, done) : syncForm(workspace, r));
  } catch (err) {
    error = err instanceof AppError ? err.message.slice(0, 500) : 'Something went wrong on our side.';
    throw err;
  } finally {
    await RetargetAudience.updateOne({ _id: r._id, workspaceId }, { lockedAt: null, error, metaId: r.metaId, adAccountId: r.adAccountId, forms: r.forms, ...(error ? {} : { syncedAt: new Date() }) });
    const total = r.metaId ? await RetargetMember.countDocuments({ workspaceId, metaId: r.metaId }) : 0;
    // Quiet hours are not written down.
    if (by || done.added || done.removed || (error && error !== r.error)) await RetargetRun.create({ workspaceId, kind, ...done, total, error, by });
  }
}

/** Job, every hour. A switched-off list stays in the round until nobody is on it any more. */
export async function syncAllAudiences(): Promise<void> {
  const all = { skipTenantScope: true };
  for (const r of await RetargetAudience.find({ $or: [{ enabled: true }, { metaId: { $ne: null } }] }).select('workspaceId kind enabled metaId').setOptions(all).lean()) {
    if (!r.enabled && r.kind === 'no_show' && !(await RetargetMember.exists({ workspaceId: r.workspaceId, metaId: r.metaId! }))) continue;
    try {
      const workspace = await Workspace.findById(r.workspaceId);
      // Without a login nothing can change; the screen already says so.
      if (!workspace || !(await FbConnection.exists({ workspaceId: r.workspaceId, status: 'connected' }))) continue;
      await syncAudience(workspace, r.kind);
    } catch (err) {
      if (!(err instanceof AppError)) logger.error({ err, workspaceId: String(r.workspaceId) }, 'Audience could not be updated');
    }
  }
}

export const memberCount = (workspaceId: Types.ObjectId, metaId: string | null | undefined) => (metaId ? RetargetMember.countDocuments({ workspaceId, metaId }) : 0);
