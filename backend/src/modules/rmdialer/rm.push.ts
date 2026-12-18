import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { decryptSecret } from '../../lib/crypto.js';
import { AppError, conflict } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { safeRequest } from '../../lib/safeFetch.js';
import { enqueue } from '../../jobs/queue.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { clickToCall } from './rm.client.js';
import { RmIntegration, RmPush, type RmIntegrationDoc } from './rm.model.js';

/**
 * Zeta Connect -> RMDialer. New leads and status/remark updates go to the
 * workspace's Custom Webhook ("Send Data to Our CRM"). RMDialer matches by
 * phone, so a known number updates that lead.
 */

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

function secret(enc: string | null | undefined): string | null {
  if (!enc) return null;
  try {
    return decryptSecret(enc);
  } catch {
    return null;
  }
}

export function leadPayload(contact: ContactDoc, extra: { remark?: string | null; status?: string | null } = {}): Record<string, unknown> {
  const rm = contact.rm;
  return {
    name: contact.name || contact.profileName || '',
    phone: contact.phoneE164.replace(/^\+/, ''),
    phone_e164: contact.phoneE164,
    email: contact.email ?? '',
    status: extra.status ?? rm?.status ?? 'New',
    source: rm?.source ?? contact.source ?? 'Zeta Connect',
    sub_source: rm?.subSource ?? (contact.attribution?.campaignName || ''),
    city: rm?.city ?? '',
    company: rm?.company ?? '',
    interest: rm?.interest ?? '',
    budget: rm?.budget ?? '',
    deal_value: rm?.dealValue ?? '',
    products: (rm?.products ?? []).join(', '),
    lead_note: rm?.note ?? '',
    ...(extra.remark ? { remark: extra.remark } : {}),
    zeta_contact_id: String(contact._id),
  };
}

/**
 * Queues a push of one lead to RMDialer. `kind` create = new lead from Zeta
 * (ads, website, WhatsApp); update = status or remark changed here.
 */
export async function queueLeadPush(workspaceId: Types.ObjectId, contactId: Types.ObjectId, kind: 'create' | 'update', extra: { remark?: string | null; status?: string | null } = {}): Promise<boolean> {
  const integration = await RmIntegration.findOne({ workspaceId });
  if (!integration?.customWebhookUrlEnc || integration.status === 'paused') return false;
  if (kind === 'create' && !integration.pushNewLeads) return false;
  if (kind === 'update' && !integration.pushStatusChanges) return false;
  const contact = await Contact.findOne({ _id: contactId, workspaceId });
  if (!contact) return false;
  if (kind === 'create' && contact.rm?.origin === 'rmdialer' && contact.rm.leadId) return false;
  const payload = leadPayload(contact, extra);
  if (extra.status) await Contact.updateOne({ _id: contactId, workspaceId }, { $set: { 'rm.pushedStatus': extra.status, 'rm.pushedAt': new Date() } });
  if (kind === 'create' && !contact.rm) {
    await Contact.updateOne({ _id: contactId, workspaceId }, { $set: { rm: { origin: 'zeta', status: payload.status, source: payload.source, products: [], extra: {} } } });
  }
  const push = await RmPush.create({ workspaceId, contactId, kind, payload });
  await enqueue('rm.push', { workspaceId: String(workspaceId), pushId: String(push._id) }, { jobId: `rm-push-${push._id}` });
  return true;
}

function resultCode(body: string): string | null {
  const m = /\b(NEW|UPD|SAME|DUP|BAD)\b/.exec(body);
  if (m) return m[1] ?? null;
  if (/updat/i.test(body)) return 'UPD';
  if (/duplicate/i.test(body)) return 'DUP';
  if (/creat|added|success/i.test(body)) return 'NEW';
  return null;
}

export async function sendToWebhook(integration: RmIntegrationDoc, payload: Record<string, unknown>): Promise<{ httpStatus: number; body: string; result: string | null }> {
  const url = secret(integration.customWebhookUrlEnc);
  if (!url) throw conflict('RM_NO_WEBHOOK', 'Add the RMDialer Custom Webhook URL first.');
  const res = await safeRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 20_000,
    maxBytes: 4000,
    allowPrivate: env.ALLOW_PRIVATE_OUTBOUND_URLS,
  });
  return { httpStatus: res.status, body: res.body.slice(0, 1000), result: resultCode(res.body) };
}

/** Queue processor: one push, with its own retry schedule (1 min, 5 min, 30 min, 2 h). */
export async function processRmPush(data: { workspaceId: string; pushId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const push = await RmPush.findOne({ _id: data.pushId, workspaceId });
  if (!push || push.status === 'sent') return;
  const integration = await RmIntegration.findOne({ workspaceId });
  if (!integration) return;
  let ok = false;
  let httpStatus: number | null = null;
  let response = '';
  let result: string | null = null;
  try {
    const res = await sendToWebhook(integration, push.payload as Record<string, unknown>);
    httpStatus = res.httpStatus;
    response = res.body;
    result = res.result;
    ok = res.httpStatus >= 200 && res.httpStatus < 300 && result !== 'BAD';
  } catch (err) {
    response = err instanceof Error ? err.message : String(err);
  }
  const attempts = push.attempts + 1;
  const retry = !ok && attempts <= RETRY_DELAYS_MS.length && !(httpStatus && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429);
  await RmPush.updateOne(
    { _id: push._id, workspaceId },
    { $set: { status: ok ? 'sent' : retry ? 'pending' : 'failed', httpStatus, response: response.slice(0, 1000), result, attempts, nextAttemptAt: retry ? new Date(Date.now() + (RETRY_DELAYS_MS[attempts - 1] ?? 0)) : null } },
  );
  if (retry) await enqueue('rm.push', data, { jobId: `rm-push-${push._id}-${attempts}`, delayMs: RETRY_DELAYS_MS[attempts - 1] });
  if (!ok && !retry) logger.warn({ workspaceId: data.workspaceId, pushId: data.pushId, httpStatus }, 'RMDialer push failed');
}

/** "Call" button: rings the staff phone signed in to RMDialer. The key never reaches the browser. */
export async function ringStaffPhone(workspaceId: Types.ObjectId, number: string): Promise<{ devices: number | null; message: string }> {
  const integration = await RmIntegration.findOne({ workspaceId });
  const key = secret(integration?.clickToCallKeyEnc);
  if (!key) throw new AppError(409, 'RM_NO_C2C_KEY', 'Add the RMDialer Click-to-Call key in Calling → Settings first.');
  const res = await clickToCall(key, { number: number.replace(/^\+91/, ''), requestId: randomUUID() });
  if (res.devices === 0) throw new AppError(409, 'RM_NO_DEVICE', 'No phone is signed in to RMDialer. Open the RMDialer app on the staff phone and sign in.');
  return res;
}
