import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { hasAccess } from '../billing/billing.service.js';
import { currencyDigits } from '../commerce/money.js';
import { Order } from '../commerce/commerce.model.js';
import { Contact } from '../contacts/contact.model.js';
import { FbError, graph } from '../fbads/fbads.graph.js';
import { FbConnection } from '../fbads/fbads.model.js';
import { loadConnection, tokenOf } from '../fbads/fbads.service.js';
import { FbLead } from '../fbads/fbleads.model.js';
import { FeeInvoice, FeePayment } from '../fees/fees.model.js';
import { GoogleAdsLead } from '../googleads/googleads.model.js';
import { withAds } from '../googleads/googleads.service.js';
import { Message } from '../messages/message.model.js';
import { credentialsOf, getConnection } from '../whatsapp/connection.service.js';
import { Patient } from '../practice/practice.model.js';
import { Workspace, type Panel, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { DATA_MANAGER_SCOPE, DataManagerError, dataManager, googleEmailHash, googlePhoneHash } from './dataManager.client.js';
import { LeadEvent, LeadQuality, LeadSyncSettings, type LeadEventDoc, type LeadStep, type SyncPlatform } from './leadsync.model.js';
import { DAY, JUNK_SKIP, WHATSAPP_STEPS, googleSource, type Settings } from './leadsync.outbox.js';

const MINUTE = 60_000;
const MAX_ATTEMPTS = 6;
const STUCK_MS = 10 * MINUTE;
/** Meta takes events of the last 7 days; an hour is kept back for retries. */
const META_MAX_AGE = 7 * DAY - 60 * MINUTE;
const GOOGLE_MAX_AGE = 90 * DAY;

export const META_EVENT: Record<LeadStep, (panel: Panel) => string> = {
  lead: () => 'Lead',
  qualified: () => 'Qualified',
  booked: (panel) => (panel === 'clinic' ? 'AppointmentBooked' : 'DemoBooked'),
  converted: () => 'Converted',
};

/** The names Meta documents for chats that began with an ad. */
export const WHATSAPP_EVENT: Partial<Record<LeadStep, string>> = { lead: 'LeadSubmitted', qualified: 'QualifiedLead' };
export const eventName = (platform: SyncPlatform, step: LeadStep, panel: Panel) => (platform === 'whatsapp' ? (WHATSAPP_EVENT[step] ?? step) : META_EVENT[step](panel));

type Outcome = { status: 'sent' } | { status: 'checking'; requestId: string } | { status: 'skipped' | 'failed'; reason: string; unclear?: boolean } | { status: 'waiting'; reason: string; wait?: number };
const UNCLEAR = 'Meta did not answer, so it may be counted already. It is not sent again.';
type Ev = Pick<LeadEventDoc, '_id' | 'platform' | 'step' | 'eventId' | 'contactId' | 'leadId' | 'leadAt' | 'occurredAt' | 'attempts'> & { workspaceId: Types.ObjectId };

/** Why this person's details may not be shared, or null. */
export async function consentProblem(workspaceId: Types.ObjectId, contactId: Types.ObjectId, formConsent: boolean): Promise<string | null> {
  const contact = await Contact.findOne({ _id: contactId, workspaceId }).select('consent blocked').lean();
  if (!contact) return 'The contact was deleted.';
  if (contact.blocked) return 'The contact is blocked.';
  if (contact.consent?.status === 'opted_out') return 'The person opted out.';
  const patients = await Patient.find({ workspaceId, contactId }).select('consents').lean();
  if (patients.some((p) => p.consents.length && !p.consents.at(-1)!.given)) return 'The patient did not give consent.';
  if (contact.consent?.status !== 'opted_in' && !formConsent) return 'No consent on record for this person.';
  return null;
}

/** Everything that forbids sending, checked right before each try. */
async function blocker(ev: Ev, s: Settings | null, now: Date): Promise<string | null> {
  if (!s?.[ev.platform]?.enabled) return 'Sending was switched off.';
  const age = now.getTime() - ev.occurredAt.getTime();
  if (ev.platform !== 'google' && age > META_MAX_AGE) return 'Older than 7 days. Meta does not accept it any more.';
  if (ev.platform === 'google' && (age > GOOGLE_MAX_AGE || ev.occurredAt.getTime() - ev.leadAt.getTime() > GOOGLE_MAX_AGE)) return 'More than 90 days after the ad click. Google does not match it any more.';
  if (ev.step !== 'lead' && (await LeadQuality.exists({ workspaceId: ev.workspaceId, contactId: ev.contactId, junk: true }))) return JUNK_SKIP;
  // The form's permission text says nothing about people who only wrote on WhatsApp.
  return consentProblem(ev.workspaceId, ev.contactId, ev.platform !== 'whatsapp' && !!s.formConsent);
}

/** Money received from this person since the lead, without refunds and mistakes. Smallest unit. */
export async function moneyFrom(workspaceId: Types.ObjectId, contactIds: Types.ObjectId[], currency: string): Promise<{ contactId: string; at: Date; amount: number }[]> {
  const [invoices, orders] = await Promise.all([
    FeeInvoice.find({ workspaceId, contactId: { $in: contactIds }, currency }).select('contactId').lean(),
    Order.find({ workspaceId, contactId: { $in: contactIds }, currency, 'payment.status': 'paid' }).select('contactId total payment.paidAt createdAt').lean(),
  ]);
  const payer = new Map(invoices.map((i) => [String(i._id), String(i.contactId)]));
  const payments = await FeePayment.find({ workspaceId, invoiceId: { $in: invoices.map((i) => i._id) } }).select('invoiceId type amount createdAt').lean();
  return [
    ...payments.map((p) => ({ contactId: payer.get(String(p.invoiceId))!, at: p.createdAt, amount: p.type === 'refund' ? -p.amount : p.amount })),
    ...orders.map((o) => ({ contactId: String(o.contactId), at: o.payment?.paidAt ?? o.createdAt, amount: o.total })),
  ];
}

async function valueOf(workspace: Pick<WorkspaceDoc, '_id' | 'currency'>, ev: Ev): Promise<number | null> {
  if (ev.step !== 'converted') return null;
  const sum = (await moneyFrom(workspace._id, [ev.contactId], workspace.currency)).filter((m) => m.at >= ev.leadAt).reduce((n, m) => n + m.amount, 0);
  return sum > 0 ? sum : null;
}

const retry = (ev: Ev, reason: string, wait?: number): Outcome =>
  ev.attempts >= MAX_ATTEMPTS ? { status: 'failed', reason: `${reason} Tried ${ev.attempts} times.` } : { status: 'waiting', reason, wait: Math.max(wait ?? 0, 2 ** ev.attempts * MINUTE) };

/** The whole body: a lead id, a neutral event name and, for a conversion, an amount. */
export function metaBody(v: { name: string; eventId: string; at: Date; leadgenId: string; value: number | null; currency: string; testCode?: string }) {
  return {
    data: [
      {
        event_name: v.name,
        event_time: Math.floor(v.at.getTime() / 1000),
        event_id: v.eventId,
        action_source: 'system_generated',
        user_data: { lead_id: v.leadgenId },
        custom_data: { event_source: 'crm', lead_event_source: 'Zeta Connect', ...(v.value !== null ? { value: v.value / 10 ** currencyDigits(v.currency), currency: v.currency } : {}) },
      },
    ],
    ...(v.testCode ? { test_event_code: v.testCode } : {}),
  };
}

async function postMeta(workspaceId: Types.ObjectId, datasetId: string, body: ReturnType<typeof metaBody>) {
  const conn = await loadConnection(workspaceId);
  if (!conn?.accessTokenEnc || conn.status === 'disconnected') throw new FbError('Facebook is not connected.', 'auth');
  if (conn.status === 'error') throw new FbError('The Facebook login stopped working. Reconnect Facebook, then retry.', 'auth');
  await graph({ workspaceId, token: tokenOf(conn) }, { method: 'POST', path: `/${datasetId}/events`, params: body, once: true });
}

async function sendMeta(ev: Ev, s: Settings, workspace: WorkspaceDoc, value: number | null): Promise<Outcome> {
  if (!s.meta?.datasetId) return { status: 'failed', reason: 'Choose a dataset in the lead sync settings.' };
  const lead = await FbLead.findOne({ _id: ev.leadId, workspaceId: ev.workspaceId }).select('leadgenId').lean();
  if (!lead) return { status: 'skipped', reason: 'The lead was deleted.' };
  try {
    await postMeta(ev.workspaceId, s.meta.datasetId, metaBody({ name: META_EVENT[ev.step](workspace.panel as Panel), eventId: ev.eventId, at: ev.occurredAt, leadgenId: lead.leadgenId, value, currency: workspace.currency }));
    return { status: 'sent' };
  } catch (err) {
    if (!(err instanceof FbError)) throw err;
    // Sending again after an unclear answer is safe: Meta drops a repeated event id.
    if (err.kind === 'rate_limit' || err.kind === 'transient') return retry(ev, err.message, err.retryAfterMs ?? undefined);
    if (err.kind === 'auth') await FbConnection.updateOne({ workspaceId: ev.workspaceId, status: 'connected' }, { status: 'error', lastError: err.message });
    return { status: 'failed', reason: metaReason(err) };
  }
}

const metaReason = (err: FbError) => (err.code === 10 || err.code === 3 || (err.code !== null && err.code >= 200 && err.code < 300) ? `Meta says a permission is missing (ads_management, or access to this dataset): ${err.message}` : err.message);

/** Meta's documented body for a chat that began with an ad: the click, our account, and a neutral name. */
export const whatsappBody = (v: { name: string; at: Date; wabaId: string; clickId: string }) => ({
  data: [{ event_name: v.name, event_time: Math.floor(v.at.getTime() / 1000), action_source: 'business_messaging', messaging_channel: 'whatsapp', user_data: { whatsapp_business_account_id: v.wabaId, ctwa_clid: v.clickId } }],
});

const whatsappReason = (err: FbError) => (err.code === 10 || err.code === 3 || (err.code !== null && err.code >= 200 && err.code < 300) ? `Meta says a permission is missing (whatsapp_business_manage_events): ${err.message}` : err.kind === 'auth' ? 'WhatsApp did not accept the login. Connect WhatsApp again, then retry.' : err.message);

async function whatsappAccount(workspaceId: Types.ObjectId) {
  const conn = await getConnection(workspaceId, true);
  if (!conn || conn.status !== 'connected') throw conflict('WHATSAPP_NOT_CONNECTED', 'Connect WhatsApp first.');
  // Simulated numbers never reach the real Meta.
  if (conn.provider === 'sandbox' && env.ADS_PROVIDER !== 'sandbox') throw conflict('WHATSAPP_NOT_CONNECTED', 'This is a test number. Connect a real WhatsApp number first.');
  const { accessToken: token, wabaId } = credentialsOf(conn);
  return { ctx: { workspaceId, token }, wabaId };
}

/** The dataset of the WhatsApp account; Meta answers with the existing one when there is one. */
export async function whatsappDataset(workspaceId: Types.ObjectId): Promise<{ datasetId: string; wabaId: string }> {
  const { ctx, wabaId } = await whatsappAccount(workspaceId);
  try {
    const r = await graph<{ id?: string }>(ctx, { method: 'POST', path: `/${wabaId}/dataset`, once: true });
    if (!r.id) throw new FbError('Meta did not name the dataset.', 'permanent');
    return { datasetId: String(r.id), wabaId };
  } catch (err) {
    if (err instanceof FbError) throw new AppError(422, 'WHATSAPP_DATASET_FAILED', whatsappReason(err));
    throw err;
  }
}

async function sendWhatsApp(ev: Ev, s: Settings, workspace: WorkspaceDoc): Promise<Outcome> {
  const name = WHATSAPP_EVENT[ev.step];
  if (!name || !WHATSAPP_STEPS((workspace.panel ?? 'general') as Panel).includes(ev.step)) return { status: 'skipped', reason: 'This step is not sent for WhatsApp chats.' };
  const m = await Message.findOne({ _id: ev.leadId, workspaceId: ev.workspaceId }).select('content.referral').lean();
  const clickId = (m?.content as { referral?: { ctwa_clid?: string } } | undefined)?.referral?.ctwa_clid;
  if (!clickId) return { status: 'skipped', reason: 'The message was deleted.' };
  try {
    const { ctx, wabaId } = await whatsappAccount(ev.workspaceId);
    if (!s.whatsapp?.datasetId || s.whatsapp.wabaId !== wabaId) return { status: 'failed', reason: 'The WhatsApp account changed. Switch this off and on again in the lead sync settings.' };
    await graph(ctx, { method: 'POST', path: `/${s.whatsapp.datasetId}/events`, params: whatsappBody({ name, at: ev.occurredAt, wabaId, clickId }), once: true });
    return { status: 'sent' };
  } catch (err) {
    if (err instanceof AppError) return { status: 'failed', reason: err.message };
    if (!(err instanceof FbError)) throw err;
    if (err.kind === 'rate_limit') return retry(ev, err.message, err.retryAfterMs ?? undefined);
    if (err.kind === 'transient') return { status: 'failed', unclear: true, reason: UNCLEAR };
    return { status: 'failed', reason: whatsappReason(err) };
  }
}

const NO_SCOPE = 'Google has not been allowed to receive lead results. Press "Allow lead sync" and tick the permission.';

async function googleInput(workspace: WorkspaceDoc, contactId: Types.ObjectId, leadId: Types.ObjectId | null) {
  const [contact, lead, quality] = await Promise.all([
    Contact.findOne({ _id: contactId, workspaceId: workspace._id }).select('phoneE164 email').lean(),
    leadId ? GoogleAdsLead.findOne({ _id: leadId, workspaceId: workspace._id }).select('gclid').lean() : null,
    leadId ? null : LeadQuality.findOne({ workspaceId: workspace._id, contactId }).select('click').lean(),
  ]);
  return {
    gclid: lead?.gclid ?? quality?.click?.gclid ?? null,
    gbraid: quality?.click?.gbraid ?? null,
    wbraid: quality?.click?.wbraid ?? null,
    emailHash: contact?.email ? googleEmailHash(contact.email) : null,
    phoneHash: contact?.phoneE164 ? googlePhoneHash(contact.phoneE164) : null,
  };
}

const googleReason = (err: DataManagerError) => (err.kind === 'denied' ? `Google refused access. The Data Manager API must be on, and your login needs access to the Google Ads account: ${err.message}` : err.kind === 'auth' ? 'Google refused the login. Connect Google Ads again, then retry.' : err.message);

async function google<T>(workspaceId: Types.ObjectId, fn: (accessToken: string, account: { customerId: string; managerId: string | null }) => Promise<T>): Promise<T> {
  return withAds(workspaceId, (login, conn) => {
    if (!conn.scopes.includes(DATA_MANAGER_SCOPE)) throw new DataManagerError(NO_SCOPE, 'invalid');
    return fn(login.accessToken, { customerId: login.customerId, managerId: login.managerId });
  });
}

function googleOutcome(ev: Ev, err: unknown): Outcome {
  if (err instanceof DataManagerError) return err.kind === 'busy' ? retry(ev, err.message) : { status: 'failed', reason: googleReason(err) };
  if (err instanceof AppError) return err.status === 502 ? retry(ev, err.message) : { status: 'failed', reason: err.message };
  throw err;
}

async function sendGoogle(ev: Ev, s: Settings, workspace: WorkspaceDoc, value: number | null): Promise<Outcome> {
  const actionId = ev.step === 'lead' ? null : s.google?.actions?.[ev.step];
  if (!actionId) return { status: 'skipped', reason: 'No conversion action is chosen for this step.' };
  try {
    const ids = await googleInput(workspace, ev.contactId, ev.leadId ?? null);
    const requestId = await google(ev.workspaceId, (token, account) =>
      dataManager().ingest(token, { ...account, ...ids, actionId, transactionId: ev.eventId, at: ev.occurredAt, value: value === null ? null : value / 10 ** currencyDigits(workspace.currency), currency: workspace.currency, validateOnly: false }),
    );
    // Accepted is not yet counted: Google says later whether it could use it.
    return requestId ? { status: 'checking', requestId } : { status: 'sent' };
  } catch (err) {
    return googleOutcome(ev, err);
  }
}

async function finish(ev: Ev, out: Outcome, value: number | null, currency: string, now: Date) {
  const set: Record<string, unknown> = { status: out.status, lockedAt: null, reason: 'reason' in out ? out.reason.slice(0, 500) : null };
  if ('unclear' in out && out.unclear) set.unclear = true;
  if (out.status === 'sent' || out.status === 'checking') Object.assign(set, { sentAt: now, value, currency: value === null ? null : currency });
  if (out.status === 'checking') Object.assign(set, { requestId: out.requestId, nextAt: new Date(now.getTime() + 30 * MINUTE), attempts: 0 });
  if (out.status === 'waiting') set.nextAt = new Date(now.getTime() + (out.wait ?? MINUTE));
  await LeadEvent.updateOne({ _id: ev._id, workspaceId: ev.workspaceId, status: 'sending' }, { $set: set });
}

async function deliver(ev: Ev, now: Date): Promise<void> {
  const workspace = await Workspace.findById(ev.workspaceId);
  const s = await LeadSyncSettings.findOne({ workspaceId: ev.workspaceId }).lean();
  const currency = workspace?.currency ?? 'INR';
  if (!workspace) return finish(ev, { status: 'skipped', reason: 'The workspace was deleted.' }, null, currency, now);
  const why = await blocker(ev, s, now);
  if (why) return finish(ev, { status: 'skipped', reason: why }, null, currency, now);
  if (workspace.status === 'suspended' || !(await hasAccess(ev.workspaceId))) {
    // Not a try: it goes out when the plan is active again, as long as it is not too old.
    await LeadEvent.updateOne({ _id: ev._id, workspaceId: ev.workspaceId, status: 'sending' }, { $set: { status: 'waiting', reason: 'Waiting for an active plan.', lockedAt: null, nextAt: new Date(now.getTime() + 60 * MINUTE) }, $inc: { attempts: -1 } });
    return;
  }
  const value = await valueOf(workspace, ev);
  await finish(ev, await (ev.platform === 'whatsapp' ? sendWhatsApp(ev, s!, workspace) : (ev.platform === 'meta' ? sendMeta : sendGoogle)(ev, s!, workspace, value)), value, currency, now);
}

/** Google reads what it accepted later; only then is an event really in. */
async function check(ev: Ev & { requestId?: string | null; sentAt?: Date | null }, now: Date): Promise<void> {
  const where = { _id: ev._id, workspaceId: ev.workspaceId, status: 'checking' };
  try {
    const r = await google(ev.workspaceId, (token) => dataManager().status(token, ev.requestId ?? ''));
    if (r.state === 'done') await LeadEvent.updateOne(where, { status: 'sent', reason: null });
    else if (r.state === 'failed') await LeadEvent.updateOne(where, { status: 'failed', reason: `Google did not use it: ${r.reason}.`.slice(0, 500) });
    else if (now.getTime() - (ev.sentAt?.getTime() ?? 0) > 3 * DAY) await LeadEvent.updateOne(where, { status: 'failed', reason: 'Google received it but never said whether it was used.' });
  } catch (err) {
    if (!(err instanceof AppError) && !(err instanceof DataManagerError)) throw err;
    await LeadEvent.updateOne(where, { reason: `Sent. Google's answer could not be read yet: ${err.message}`.slice(0, 500) });
  }
}

const LOCK = { skipTenantScope: true, new: true };

/** Every minute. Safe to run twice at once: each row is taken by one run only. */
export async function tickLeadSync(now = new Date(), max = 500): Promise<number> {
  // A process that died while sending: the event id makes a repeat harmless, except for WhatsApp.
  await LeadEvent.updateMany({ platform: 'whatsapp', status: 'sending', lockedAt: { $lt: new Date(now.getTime() - STUCK_MS) } }, { status: 'failed', unclear: true, lockedAt: null, reason: UNCLEAR }).setOptions({ skipTenantScope: true });
  await LeadEvent.updateMany({ status: 'sending', lockedAt: { $lt: new Date(now.getTime() - STUCK_MS) } }, { status: 'waiting', lockedAt: null, nextAt: now }).setOptions({ skipTenantScope: true });
  let done = 0;
  for (; done < max; done++) {
    const ev = await LeadEvent.findOneAndUpdate({ status: 'waiting', nextAt: { $lte: now } }, { $set: { status: 'sending', lockedAt: now }, $inc: { attempts: 1 } }, { ...LOCK, sort: { nextAt: 1 } }).lean();
    if (!ev) break;
    try {
      await deliver(ev, now);
    } catch (err) {
      logger.error({ err, eventId: String(ev._id) }, 'Lead event could not be sent');
      await finish(ev, ev.platform === 'whatsapp' ? { status: 'failed', unclear: true, reason: UNCLEAR } : retry(ev, 'Something went wrong on our side.'), null, 'INR', now);
    }
  }
  for (let i = 0; i < max; i++) {
    const ev = await LeadEvent.findOneAndUpdate({ status: 'checking', nextAt: { $lte: now } }, { nextAt: new Date(now.getTime() + 60 * MINUTE) }, { ...LOCK, sort: { nextAt: 1 } }).lean();
    if (!ev) break;
    await check(ev, now).catch((err) => logger.error({ err, eventId: String(ev._id) }, 'Google lead result could not be read'));
  }
  return done;
}

export async function retryEvents(workspaceId: Types.ObjectId, id: Types.ObjectId | null): Promise<number> {
  const r = await LeadEvent.updateMany({ workspaceId, unclear: { $ne: true }, ...(id ? { _id: id, status: { $in: ['failed', 'skipped'] } } : { status: 'failed' }) }, { status: 'waiting', attempts: 0, reason: null, nextAt: new Date() });
  return r.modifiedCount;
}

/** Proves the connection with a real recent lead: Meta shows it under "Test events", Google only validates it. */
export async function sendTest(workspace: WorkspaceDoc, s: Settings, platform: 'meta' | 'google', testCode: string): Promise<{ message: string }> {
  const workspaceId = workspace._id;
  if (platform === 'meta') {
    if (!s.meta?.datasetId) throw conflict('NO_DATASET', 'Choose a dataset and save first.');
    const leads = await FbLead.find({ workspaceId, isTest: false, contactId: { $ne: null }, leadCreatedAt: { $gte: new Date(Date.now() - META_MAX_AGE) } }).sort({ leadCreatedAt: -1 }).limit(20).lean();
    for (const lead of leads) {
      if (await consentProblem(workspaceId, lead.contactId!, !!s.formConsent)) continue;
      try {
        await postMeta(workspaceId, s.meta.datasetId, metaBody({ name: 'Lead', eventId: `zc_${String(lead._id)}_lead`, at: new Date(lead.leadCreatedAt!.getTime() + 1000), leadgenId: lead.leadgenId, value: null, currency: workspace.currency, testCode }));
      } catch (err) {
        if (err instanceof FbError) throw new AppError(422, 'TEST_FAILED', metaReason(err));
        throw err;
      }
      return { message: 'Meta accepted the test. It shows under Test events in Events Manager.' };
    }
    throw conflict('NO_TEST_LEAD', 'A test needs a real Facebook or Instagram form lead from the last 7 days with consent.');
  }
  const actionId = s.google?.actions?.qualified ?? s.google?.actions?.booked ?? s.google?.actions?.converted;
  if (!actionId) throw conflict('NO_ACTION', 'Choose a conversion action and save first.');
  const recent = await GoogleAdsLead.find({ workspaceId, contactId: { $ne: null }, submittedAt: { $gte: new Date(Date.now() - GOOGLE_MAX_AGE) } }).sort({ submittedAt: -1 }).limit(20).select('contactId').lean();
  const clicks = await LeadQuality.find({ workspaceId, 'click.at': { $gte: new Date(Date.now() - GOOGLE_MAX_AGE) } }).sort({ 'click.at': -1 }).limit(20).select('contactId').lean();
  for (const { contactId } of [...recent, ...clicks]) {
    if (await consentProblem(workspaceId, contactId!, !!s.formConsent)) continue;
    const source = await googleSource(workspaceId, contactId!);
    if (!source) continue;
    const ids = await googleInput(workspace, contactId!, source.leadId);
    try {
      await google(workspaceId, (token, account) => dataManager().ingest(token, { ...account, ...ids, actionId, transactionId: `zc_test_${Date.now()}`, at: new Date(), value: null, currency: null, validateOnly: true }));
    } catch (err) {
      if (err instanceof DataManagerError) throw new AppError(422, 'TEST_FAILED', googleReason(err));
      throw err;
    }
    return { message: 'Google checked the test and accepted it. Nothing was counted.' };
  }
  throw conflict('NO_TEST_LEAD', 'A test needs a real Google lead with consent.');
}
