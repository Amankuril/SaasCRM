import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { decryptSecret, encryptSecret } from '../../lib/crypto.js';
import { AppError, badRequest, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { publish } from '../../realtime/bus.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { normalizePhone } from '../contacts/contact.service.js';
import { DATA_MANAGER_SCOPE } from '../leadsync/dataManager.client.js';
import { recordNewLead } from '../leadsync/leadsync.outbox.js';
import { tagId } from '../fbads/fbleads.service.js';
import { SheetAccessError, encodeState, exchangeCode, googleAuthUrl, googleOAuthConfigured, refreshAccessToken } from '../integrations/googleSheets.js';
import { Workspace, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import { GoogleAdsError, googleAdsClient, type AdsLogin, type GoogleLeadRow } from './googleads.client.js';
import { GoogleAdsConnection, GoogleAdsLead, type GoogleAdsConnectionDoc } from './googleads.model.js';

export const GOOGLE_ADS_SCOPE = 'https://www.googleapis.com/auth/adwords';
export const GOOGLE_ADS_REDIRECT = '/api/google-ads/oauth/callback';
export const GOOGLE_LEAD_TAG = 'google-lead';
const DAY = 86_400_000;

const sandbox = () => env.GOOGLE_ADS_PROVIDER === 'sandbox';
export const googleAdsConfigured = () => sandbox() || (googleOAuthConfigured() && !!env.GOOGLE_ADS_DEVELOPER_TOKEN);

/** `leadSync` also asks for the permission to send lead results back (Data Manager API). */
export function connectUrl(workspaceId: string, userId: string, leadSync = false): string {
  if (!googleAdsConfigured()) throw conflict('GOOGLE_ADS_NOT_CONFIGURED', 'Google Ads is not set up on this server yet. The platform owner adds the Google keys and the developer token in Super Admin → Configurations.');
  const state = encodeState({ workspaceId, userId, campaignId: leadSync ? 'sync' : '', purpose: 'ads' });
  if (sandbox()) return `${env.PUBLIC_API_URL}${GOOGLE_ADS_REDIRECT}?code=sandbox&state=${encodeURIComponent(state)}`;
  return googleAuthUrl(state, [GOOGLE_ADS_SCOPE, ...(leadSync ? [DATA_MANAGER_SCOPE] : [])], { redirectPath: GOOGLE_ADS_REDIRECT, onlyExtra: true });
}

export async function completeConnect(workspaceId: Types.ObjectId, userId: Types.ObjectId, code: string, leadSync = false): Promise<void> {
  const t = sandbox() ? { refreshToken: 'sandbox-refresh', email: 'ads@example.com', scope: [GOOGLE_ADS_SCOPE, ...(leadSync ? [DATA_MANAGER_SCOPE] : [])].join(' ') } : await exchangeCode(code, GOOGLE_ADS_REDIRECT);
  // Google lets people untick single permissions.
  if (!t.scope.split(' ').includes(GOOGLE_ADS_SCOPE)) throw new SheetAccessError('GOOGLE_AUTH', 'Tick the Google Ads permission on Google’s page, then try again.');
  const old = await GoogleAdsConnection.findOne({ workspaceId }).select('customerId').lean();
  await GoogleAdsConnection.updateOne(
    { workspaceId },
    { $set: { refreshTokenEnc: encryptSecret(t.refreshToken), email: t.email, scopes: t.scope.split(' '), status: old?.customerId ? 'connected' : 'pending', lastError: null, connectedBy: userId, connectedAt: new Date() } },
    { upsert: true },
  );
}

async function accessToken(conn: GoogleAdsConnectionDoc): Promise<string> {
  return sandbox() ? 'sandbox' : (await refreshAccessToken(decryptSecret(conn.refreshTokenEnc))).accessToken;
}

/** Google's errors as errors the screens can show; a refused login marks the connection. */
async function asAppError(workspaceId: Types.ObjectId, err: unknown): Promise<never> {
  const auth = err instanceof SheetAccessError ? err.code === 'GOOGLE_AUTH' : err instanceof GoogleAdsError && err.kind === 'auth';
  if (auth) {
    await GoogleAdsConnection.updateOne({ workspaceId }, { status: 'error', lastError: 'Google refused the login. Connect again.' });
    throw conflict('GOOGLE_ADS_RECONNECT', 'Google refused the login. Connect Google Ads again.');
  }
  if (err instanceof SheetAccessError) throw new AppError(502, 'GOOGLE_ADS_ERROR', err.message);
  if (err instanceof GoogleAdsError) throw new AppError(err.kind === 'busy' ? 502 : 422, 'GOOGLE_ADS_ERROR', `Google Ads: ${err.message}`);
  throw err;
}

export async function listCustomers(workspaceId: Types.ObjectId) {
  const conn = await GoogleAdsConnection.findOne({ workspaceId }).select('+refreshTokenEnc');
  if (!conn) throw conflict('GOOGLE_ADS_NOT_CONNECTED', 'Connect Google Ads first.');
  try {
    return await googleAdsClient().customers(await accessToken(conn));
  } catch (err) {
    return asAppError(workspaceId, err);
  }
}

export async function chooseCustomer(workspaceId: Types.ObjectId, customerId: string): Promise<void> {
  const found = (await listCustomers(workspaceId)).find((c) => c.id === customerId);
  if (!found) throw badRequest('VALIDATION_ERROR', 'Some fields are invalid.', { customerId: ['This account is not available to your Google login.'] });
  await GoogleAdsConnection.updateOne({ workspaceId }, { customerId: found.id, customerName: found.name, managerId: found.managerId, currency: found.currency, timezone: found.timezone, status: 'connected', lastError: null, leadsReadAt: null });
}

/** Runs one call on the chosen account. */
export async function withAds<T>(workspaceId: Types.ObjectId, fn: (login: AdsLogin, conn: GoogleAdsConnectionDoc) => Promise<T>): Promise<T> {
  const conn = await GoogleAdsConnection.findOne({ workspaceId }).select('+refreshTokenEnc');
  if (!conn) throw conflict('GOOGLE_ADS_NOT_CONNECTED', 'Connect Google Ads first.');
  if (conn.status === 'error') throw conflict('GOOGLE_ADS_RECONNECT', 'Google refused the login. Connect Google Ads again.');
  if (!conn.customerId) throw conflict('GOOGLE_ADS_NO_ACCOUNT', 'Choose a Google Ads account first.');
  try {
    return await fn({ accessToken: await accessToken(conn), customerId: conn.customerId, managerId: conn.managerId ?? null }, conn);
  } catch (err) {
    return asAppError(workspaceId, err);
  }
}

// ---- leads ----

const field = (row: GoogleLeadRow, ...names: string[]) => names.map((n) => row.fields.find((f) => f.name === n)?.value.trim()).find(Boolean) ?? null;

/** Reads new lead forms and makes contacts of them. Returns how many were new. */
export async function pullLeads(workspaceId: Types.ObjectId, now = new Date()): Promise<number> {
  const workspace = await Workspace.findById(workspaceId);
  if (!workspace || workspace.status === 'suspended') return 0;
  return withAds(workspaceId, async (login, conn) => {
    // One day back each time: Google can deliver a form late.
    const since = new Date((conn.leadsReadAt?.getTime() ?? now.getTime() - 6 * DAY) - DAY);
    const rows = await googleAdsClient().leads(login, since);
    const known = new Set((await GoogleAdsLead.find({ workspaceId, customerId: login.customerId, leadId: { $in: rows.map((r) => r.id) }, contactId: { $ne: null } }).select('leadId').lean()).map((l) => l.leadId));
    const fresh = rows.filter((r) => !known.has(r.id));
    let added = 0;
    if (fresh.length) {
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const names = new Map((await googleAdsClient().campaigns(login, day(now), day(now))).map((c) => [c.id, c]));
      for (const row of fresh) if (await storeLead(workspace, login.customerId, row, (row.campaignId && names.get(row.campaignId)) || null)) added++;
    }
    await GoogleAdsConnection.updateOne({ workspaceId }, { leadsReadAt: now, lastError: null });
    if (added) publish(String(workspaceId), { type: 'contacts.changed' });
    return added;
  });
}

async function storeLead(workspace: WorkspaceDoc, customerId: string, row: GoogleLeadRow, campaign: { name: string; type: string } | null): Promise<boolean> {
  const campaignName = campaign?.name ?? null;
  const workspaceId = workspace._id;
  const name = field(row, 'FULL_NAME') ?? ([field(row, 'FIRST_NAME'), field(row, 'LAST_NAME')].filter(Boolean).join(' ') || null);
  const email = field(row, 'EMAIL', 'WORK_EMAIL')?.toLowerCase() ?? null;
  const raw = field(row, 'PHONE_NUMBER', 'WORK_PHONE');
  const phoneE164 = raw ? normalizePhone(raw, workspace.country) : null;
  const saved = await GoogleAdsLead.updateOne(
    { workspaceId, customerId, leadId: row.id },
    { $setOnInsert: { campaignId: row.campaignId, campaignName, campaignType: campaign?.type ?? null, gclid: row.gclid ?? null, submittedAt: row.submittedAt, fields: row.fields.slice(0, 40).map((f) => ({ name: f.name.slice(0, 300), value: f.value.slice(0, 2000) })), name, email, phoneE164 } },
    { upsert: true },
  );
  if (phoneE164) {
    // Also on a later run, when the contact could not be saved the first time.
    const contact = await leadContact(workspaceId, { phoneE164, name, email, campaignName });
    await GoogleAdsLead.updateOne({ workspaceId, customerId, leadId: row.id }, { contactId: contact._id });
    await recordNewLead(workspaceId, contact._id);
  }
  return saved.upsertedCount > 0;
}

async function leadContact(workspaceId: Types.ObjectId, lead: { phoneE164: string; name: string | null; email: string | null; campaignName: string | null }): Promise<ContactDoc> {
  const tag = await tagId(workspaceId, GOOGLE_LEAD_TAG);
  const fill = async (c: ContactDoc) => {
    c.callingOnly = false;
    if (!c.name && lead.name) c.name = lead.name;
    if (!c.email && lead.email) c.email = lead.email;
    if (!c.tags.some((t) => t.equals(tag))) c.tags.push(tag);
    if (!c.attribution?.source) c.attribution = { source: 'ad', campaignId: null, campaignName: lead.campaignName, adTitle: 'Google Ads', at: new Date() };
    await c.save();
    return c;
  };
  const existing = await Contact.findOne({ workspaceId, phoneE164: lead.phoneE164 });
  try {
    return await fill(existing ?? new Contact({ workspaceId, phoneE164: lead.phoneE164, source: 'google_lead' }));
  } catch (err) {
    // Created at the same moment by another path: update that one.
    if ((err as { code?: number }).code !== 11000) throw err;
    return fill((await Contact.findOne({ workspaceId, phoneE164: lead.phoneE164 }))!);
  }
}

/** Job: every connected account, one after the other. */
export async function pullAllLeads(): Promise<void> {
  if (!googleAdsConfigured()) return;
  const all = await GoogleAdsConnection.find({ status: 'connected', customerId: { $ne: null } }).setOptions({ skipTenantScope: true }).select('workspaceId').lean();
  for (const c of all) {
    try {
      await pullLeads(c.workspaceId);
    } catch (err) {
      await GoogleAdsConnection.updateOne({ workspaceId: c.workspaceId }, { lastError: (err as Error).message.slice(0, 300) });
      if (!(err instanceof AppError)) logger.error({ err, workspaceId: String(c.workspaceId) }, 'Google Ads leads could not be read');
    }
  }
}
