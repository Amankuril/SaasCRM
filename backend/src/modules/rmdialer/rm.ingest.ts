import { Types } from 'mongoose';
import { logger } from '../../lib/logger.js';
import { FollowUp } from '../audience/followUp.model.js';
import { Contact, type ContactDoc } from '../contacts/contact.model.js';
import { findOrCreateContact } from '../contacts/contact.service.js';
import {
  RmBranch,
  RmCall,
  RmEmployee,
  RmEvent,
  RmIntegration,
  RmPaidClient,
  RmRecording,
  RmRemark,
  RmStatusChange,
  RmTransfer,
  type RmEventName,
  type RmIntegrationDoc,
} from './rm.model.js';
import {
  normalizeAssignedCall,
  normalizeCall,
  normalizeFollowup,
  normalizeLead,
  normalizePaidClient,
  normalizeRecording,
  normalizeRemark,
  normalizeTransfer,
  records,
  str,
  type NormalCall,
  type NormalFollowup,
  type NormalLead,
} from './rm.normalize.js';

/**
 * Writes RMDialer data into Zeta Connect. Everything is an upsert keyed by the
 * RMDialer id, so a re-sent webhook or an overlapping sync is harmless.
 * Contacts are the leads: matched by RMDialer lead id, then by phone number.
 */

type WsId = Types.ObjectId;

export interface IngestHooks {
  onNewCall?: (contact: ContactDoc | null, call: InstanceType<typeof RmCall>) => Promise<void>;
  onStatusChanged?: (contact: ContactDoc, from: string | null, to: string | null, source: 'rmdialer') => Promise<void>;
  onNewLead?: (contact: ContactDoc) => Promise<void>;
}

let hooks: IngestHooks = {};
/** The automation engine registers itself here (keeps imports one-way). */
export function setIngestHooks(h: IngestHooks): void {
  hooks = h;
}
/** A call placed from Zeta Connect finished: runs the same rules as one from RMDialer. */
export async function callFinished(contact: ContactDoc | null, call: InstanceType<typeof RmCall>): Promise<void> {
  await hooks.onNewCall?.(contact, call);
}

async function upsertEmployee(workspaceId: WsId, p: { id: string; name: string } | null): Promise<void> {
  if (!p?.id || p.id.startsWith('name:')) return;
  await RmEmployee.updateOne({ workspaceId, rmUserId: p.id }, { $set: { ...(p.name ? { name: p.name } : {}) }, $setOnInsert: { workspaceId, rmUserId: p.id } }, { upsert: true });
}

/** The contact for an RMDialer lead: by lead id, else by phone (linking it), else created. */
export async function leadContact(workspaceId: WsId, ref: { rmLeadId?: string | null; phoneE164?: string | null; name?: string | null }, create: { source: string; status?: string | null } | null): Promise<{ contact: ContactDoc | null; created: boolean }> {
  let contact: ContactDoc | null = null;
  if (ref.rmLeadId) contact = await Contact.findOne({ workspaceId, 'rm.leadId': ref.rmLeadId });
  if (!contact && ref.phoneE164) contact = await Contact.findOne({ workspaceId, phoneE164: ref.phoneE164 });
  let created = false;
  if (!contact && ref.phoneE164 && create) {
    contact = await findOrCreateContact(workspaceId, ref.phoneE164, 'rmdialer');
    created = !contact.rm;
  }
  if (!contact) return { contact: null, created: false };
  const set: Record<string, unknown> = {};
  if (!contact.rm) {
    set.rm = { leadId: ref.rmLeadId ?? null, status: create?.status ?? null, source: create?.source ?? null, origin: 'rmdialer', products: [], extra: {} };
  } else if (ref.rmLeadId && !contact.rm.leadId) set['rm.leadId'] = ref.rmLeadId;
  if (ref.name && !contact.name) set.name = ref.name;
  if (Object.keys(set).length) {
    await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: set });
    contact = (await Contact.findOne({ _id: contact._id, workspaceId }))!;
  }
  return { contact, created };
}

async function recordStatus(workspaceId: WsId, contactId: Types.ObjectId, from: string | null, to: string | null, source: 'rmdialer' | 'zeta' | 'automation' | 'appointment', by: string | null, at = new Date()) {
  if ((from ?? null) === (to ?? null)) return;
  await RmStatusChange.create({ workspaceId, contactId, from, to, source, by, at });
}

/** Lead create/update from RMDialer (webhook or sync). Older updates never overwrite newer data. */
export async function upsertLead(workspaceId: WsId, lead: NormalLead, opts: { live: boolean }): Promise<{ contact: ContactDoc | null; created: boolean }> {
  if (!lead.rmLeadId && !lead.phoneE164) return { contact: null, created: false };
  const { contact, created } = await leadContact(workspaceId, lead, { source: lead.source ?? 'RMDialer', status: lead.status });
  if (!contact) return { contact: null, created: false };
  const rm = contact.rm!;
  if (!created && lead.rmUpdatedAt && rm.rmUpdatedAt && lead.rmUpdatedAt.getTime() < rm.rmUpdatedAt.getTime()) return { contact, created };

  const set: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => {
    if (v !== null && v !== undefined) set[`rm.${k}`] = v;
  };
  put('leadId', lead.rmLeadId);
  put('source', lead.source);
  put('subSource', lead.subSource);
  put('interest', lead.interest);
  put('products', lead.products);
  put('budget', lead.budget);
  put('dealValue', lead.dealValue);
  put('expectedCloseDate', lead.expectedCloseDate);
  put('company', lead.company);
  put('city', lead.city);
  put('note', lead.note);
  put('assignedTo', lead.assignedTo);
  put('branchId', lead.branchId);
  put('dialerOutcome', lead.dialerOutcome);
  put('called', lead.called);
  put('remarkCount', lead.remarkCount);
  put('latestRemark', lead.latestRemark);
  put('lastInteractionAt', lead.lastInteractionAt);
  put('rmCreatedAt', lead.rmCreatedAt);
  put('rmUpdatedAt', lead.rmUpdatedAt);
  if (lead.nextFollowupAt !== undefined) set['rm.nextFollowupAt'] = lead.nextFollowupAt;
  if (lead.customFields) set['rm.extra'] = lead.customFields;
  if (lead.name && lead.name !== contact.name) set.name = lead.name;
  if (lead.email && !contact.email) set.email = lead.email.toLowerCase();

  const from = rm.status ?? null;
  const to = lead.status;
  // Our own push coming back as "lead edited": same value we sent a moment ago.
  const echo = !!to && rm.pushedStatus === to && !!rm.pushedAt && Date.now() - rm.pushedAt.getTime() < 15 * 60_000;
  const statusChanged = !!to && to !== from && !echo;
  if (to) set['rm.status'] = to;
  if (Object.keys(set).length) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: set });
  await upsertEmployee(workspaceId, lead.assignedTo);
  const fresh = (await Contact.findOne({ _id: contact._id, workspaceId }))!;
  if (statusChanged && !created) {
    await recordStatus(workspaceId, contact._id, from, to, 'rmdialer', lead.assignedTo?.name ?? null, lead.rmUpdatedAt ?? new Date());
    if (opts.live) await hooks.onStatusChanged?.(fresh, from, to, 'rmdialer');
  }
  if (created && opts.live) await hooks.onNewLead?.(fresh);
  return { contact: fresh, created };
}

function lineFor(integration: RmIntegrationDoc, simSlot: string | null): { label: string | null; ads: boolean } {
  if (simSlot === null || simSlot === undefined) return { label: null, ads: false };
  const labels = integration.lineLabels ?? { sim0: 'Clinic number', sim1: 'Ads number', adsSim: '1' };
  const slot = String(simSlot).replace(/\D/g, '') || '0';
  // RMDialer numbers SIM slots from 0 (and sometimes 1-based "SIM 1/2").
  const second = slot === '1' || slot === '2';
  return { label: (second ? labels.sim1 : labels.sim0) ?? null, ads: (second ? '1' : '0') === (labels.adsSim ?? '1') };
}

/** One call. New unknown numbers become leads ("Missed call" / "Incoming call"). */
export async function upsertCall(integration: RmIntegrationDoc, call: NormalCall, opts: { live: boolean }): Promise<{ isNew: boolean } | null> {
  const workspaceId = integration.workspaceId;
  const line = lineFor(integration, call.simSlot);
  await upsertEmployee(workspaceId, call.employee);
  const existing = await RmCall.findOne({ workspaceId, rmCallId: call.rmCallId });

  let contact: ContactDoc | null = null;
  let createdLead = false;
  if (call.phoneE164 && !call.spam) {
    const source = call.callType === 'missed' ? 'Missed call' : call.callType === 'incoming' ? 'Incoming call' : 'Outgoing call';
    const res = await leadContact(workspaceId, { rmLeadId: call.lead?.id ?? null, phoneE164: call.phoneE164, name: call.lead?.name ?? call.contactName }, { source, status: call.lead?.status ?? 'New' });
    contact = res.contact;
    createdLead = res.created;
    if (createdLead && contact && line.label) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { 'rm.subSource': line.label } });
  }

  const doc = {
    contactId: contact?._id ?? null,
    rmLeadId: call.lead?.id ?? contact?.rm?.leadId ?? null,
    phoneE164: call.phoneE164,
    rawNumber: call.rawNumber,
    contactName: call.contactName,
    callType: call.callType,
    callAt: call.callAt,
    durationSeconds: call.durationSeconds,
    connected: call.connected,
    spam: call.spam,
    video: call.video,
    lostLead: call.lostLead,
    missedLead: call.missedLead,
    simSlot: call.simSlot,
    lineLabel: line.label,
    isAdsLine: line.ads,
    location: call.location,
    employee: call.employee,
    via: call.via,
    channel: call.channel,
    leadStatus: call.lead?.status ?? null,
    recordingUrl: call.recordingUrl,
    syncedAt: call.syncedAt,
  };
  const res = await RmCall.findOneAndUpdate({ workspaceId, rmCallId: call.rmCallId }, { $set: doc, $setOnInsert: { workspaceId, rmCallId: call.rmCallId } }, { upsert: true, new: true });
  const isNew = !existing;

  if (contact && isNew) {
    const later = !contact.rm?.lastCallAt || contact.rm.lastCallAt.getTime() < call.callAt.getTime();
    await Contact.updateOne(
      { _id: contact._id, workspaceId },
      {
        $inc: { 'rm.callCount': 1, 'rm.talkSeconds': call.durationSeconds },
        $set: { ...(later ? { 'rm.lastCallAt': call.callAt } : {}), ...(call.callType === 'outgoing' ? { 'rm.called': true } : {}) },
      },
    );
    contact = await Contact.findOne({ _id: contact._id, workspaceId });
  }
  if (isNew && opts.live) {
    if (createdLead && contact) await hooks.onNewLead?.(contact);
    await hooks.onNewCall?.(contact, res);
  }
  return { isNew };
}

export async function upsertRecording(workspaceId: WsId, r: NonNullable<ReturnType<typeof normalizeRecording>>): Promise<void> {
  const { contact } = await leadContact(workspaceId, { rmLeadId: r.rmLeadId, phoneE164: r.phoneE164 }, null);
  await RmRecording.updateOne(
    { workspaceId, rmRecordingId: r.rmRecordingId },
    { $set: { ...r, contactId: contact?._id ?? null }, $setOnInsert: { workspaceId } },
    { upsert: true },
  );
  if (r.rmCallId && r.recordingUrl) await RmCall.updateOne({ workspaceId, rmCallId: r.rmCallId }, { $set: { recordingUrl: r.recordingUrl } });
  else if (r.recordingUrl && r.phoneE164 && r.recordedAt) {
    // No call id: attach to the call of that number closest in time (within 10 minutes).
    const near = await RmCall.findOne({ workspaceId, phoneE164: r.phoneE164, recordingUrl: null, callAt: { $gte: new Date(r.recordedAt.getTime() - 10 * 60_000), $lte: new Date(r.recordedAt.getTime() + 10 * 60_000) } });
    if (near) {
      await RmCall.updateOne({ _id: near._id, workspaceId }, { $set: { recordingUrl: r.recordingUrl } });
      await RmRecording.updateOne({ workspaceId, rmRecordingId: r.rmRecordingId }, { $set: { rmCallId: near.rmCallId } });
    }
  }
}

export async function upsertRemark(workspaceId: WsId, r: NonNullable<ReturnType<typeof normalizeRemark>>): Promise<void> {
  const { contact } = await leadContact(workspaceId, { rmLeadId: r.rmLeadId, phoneE164: r.phoneE164 }, { source: 'RMDialer' });
  if (!contact) return;
  if (r.rmRemarkId) {
    const res = await RmRemark.updateOne(
      { workspaceId, rmRemarkId: r.rmRemarkId },
      { $set: { contactId: contact._id, text: r.text, writtenBy: r.writtenBy, at: r.at }, $setOnInsert: { workspaceId, source: 'rmdialer' } },
      { upsert: true },
    );
    if (!res.upsertedCount) return;
  } else {
    // Webhook remark without an id: skip if the same text is already there.
    const dup = await RmRemark.findOne({ workspaceId, contactId: contact._id, text: r.text, at: { $gte: new Date(r.at.getTime() - 5 * 60_000) } });
    if (dup) return;
    await RmRemark.create({ workspaceId, contactId: contact._id, text: r.text, writtenBy: r.writtenBy, at: r.at, source: 'rmdialer' });
  }
  await upsertEmployee(workspaceId, r.writtenBy);
  const newer = !contact.rm?.lastInteractionAt || contact.rm.lastInteractionAt.getTime() <= r.at.getTime();
  // RMDialer's own remark_count may already include this one: never count it twice.
  const stored = await RmRemark.countDocuments({ workspaceId, contactId: contact._id });
  await Contact.updateOne({ _id: contact._id, workspaceId }, { $max: { 'rm.remarkCount': stored }, $set: newer ? { 'rm.latestRemark': r.text, 'rm.lastInteractionAt': r.at } : {} });
}

async function userForEmployee(workspaceId: WsId, nameOrId: string | null): Promise<Types.ObjectId | null> {
  if (!nameOrId) return null;
  const emp = await RmEmployee.findOne({ workspaceId, $or: [{ rmUserId: nameOrId }, { name: nameOrId }] }).select('userId').lean();
  return emp?.userId ?? null;
}

/** Next open follow-up of a lead, kept on the contact for list sorting and filters. */
export async function refreshNextFollowup(workspaceId: WsId, contactId: Types.ObjectId): Promise<void> {
  const next = await FollowUp.findOne({ workspaceId, contactId, status: 'open' }).sort({ dueAt: 1 }).select('dueAt').lean();
  await Contact.updateOne({ _id: contactId, workspaceId }, { $set: { 'rm.nextFollowupAt': next?.dueAt ?? null } });
}

export async function upsertFollowup(workspaceId: WsId, f: NormalFollowup): Promise<void> {
  if (!f.scheduledAt) return;
  const { contact } = await leadContact(workspaceId, { rmLeadId: f.rmLeadId, phoneE164: f.phoneE164, name: f.leadName }, { source: 'RMDialer' });
  if (!contact) return;
  const assigneeId = (await userForEmployee(workspaceId, contact.rm?.assignedTo?.id ?? null)) ?? (await userForEmployee(workspaceId, f.createdBy));
  const set = {
    contactId: contact._id,
    dueAt: f.scheduledAt,
    note: f.note.slice(0, 1000),
    status: f.done ? 'done' : 'open',
    completedAt: f.done ? (f.completedAt ?? new Date()) : null,
    rmCreatedBy: f.createdBy,
    source: 'rmdialer',
    ...(assigneeId ? { assigneeId } : {}),
  };
  if (f.rmFollowupId) {
    await FollowUp.updateOne({ workspaceId, rmFollowupId: f.rmFollowupId }, { $set: set, $setOnInsert: { workspaceId, rmFollowupId: f.rmFollowupId } }, { upsert: true });
  } else {
    const same = await FollowUp.findOne({ workspaceId, contactId: contact._id, dueAt: f.scheduledAt });
    if (same) await FollowUp.updateOne({ _id: same._id, workspaceId }, { $set: set });
    else await FollowUp.create({ workspaceId, ...set });
  }
  await refreshNextFollowup(workspaceId, contact._id);
}

export async function upsertPaidClient(workspaceId: WsId, p: NonNullable<ReturnType<typeof normalizePaidClient>>, raw: unknown): Promise<void> {
  const { contact } = await leadContact(workspaceId, { rmLeadId: p.rmLeadId, phoneE164: p.phoneE164, name: p.name }, p.phoneE164 ? { source: 'RMDialer' } : null);
  const { rmLeadId: _lead, ...rest } = p;
  await RmPaidClient.updateOne({ workspaceId, rmPaidClientId: p.rmPaidClientId }, { $set: { ...rest, contactId: contact?._id ?? null, raw }, $setOnInsert: { workspaceId } }, { upsert: true });
}

export async function upsertBranches(workspaceId: WsId, rows: Record<string, unknown>[]): Promise<void> {
  for (const r of rows) {
    const id = str(r.id);
    if (id) await RmBranch.updateOne({ workspaceId, rmBranchId: id }, { $set: { name: str(r.branch_name ?? r.name) ?? '' }, $setOnInsert: { workspaceId } }, { upsert: true });
  }
}

export async function upsertEmployees(workspaceId: WsId, rows: Record<string, unknown>[]): Promise<void> {
  for (const r of rows) {
    const id = str(r.id);
    if (!id) continue;
    // Outbound API: `branches` is a list ({id, name} or ids); older shapes used branch / branch_id.
    const first = Array.isArray(r.branches) ? (r.branches as unknown[])[0] : undefined;
    const branch =
      first !== undefined
        ? str(first && typeof first === 'object' ? (first as { id?: unknown }).id : first)
        : r.branch && typeof r.branch === 'object'
          ? str((r.branch as { id?: unknown }).id)
          : str(r.branch_id);
    const activeRaw = r.is_active ?? r.active;
    await RmEmployee.updateOne(
      { workspaceId, rmUserId: id },
      { $set: { name: str(r.name) ?? '', mobile: str(r.mobile ?? r.phone), rmBranchId: branch, active: activeRaw === undefined || activeRaw === null ? true : activeRaw === true || activeRaw === 1 || activeRaw === '1' || activeRaw === 'true' }, $setOnInsert: { workspaceId } },
      { upsert: true },
    );
  }
}

/** Parses and applies one stored Post Data delivery. */
export async function applyEvent(integration: RmIntegrationDoc, event: RmEventName, body: unknown): Promise<string> {
  const workspaceId = integration.workspaceId;
  const live = { live: true };
  let n = 0;
  switch (event) {
    case 'calls-synced':
      for (const r of records(body, ['calls', 'call_logs', 'callLogs', 'logs'])) {
        const c = normalizeCall(r);
        if (c && (await upsertCall(integration, c, live))) n++;
      }
      return `${n} call(s)`;
    case 'recording-uploaded':
      for (const r of records(body, ['recordings', 'recording'])) {
        const rec = normalizeRecording(r);
        if (rec) {
          await upsertRecording(workspaceId, rec);
          n++;
        }
      }
      return `${n} recording(s)`;
    case 'lead-added':
    case 'lead-edited':
      for (const r of records(body, ['leads', 'lead'])) {
        const res = await upsertLead(workspaceId, normalizeLead(r), live);
        if (res.contact) n++;
      }
      return `${n} lead(s)`;
    case 'assigned-lead-called':
      for (const r of records(body, ['lead', 'assigned_lead'])) {
        const a = normalizeAssignedCall(r);
        const { contact } = await leadContact(workspaceId, a, null);
        if (!contact) continue;
        await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { 'rm.called': true, ...(a.outcome ? { 'rm.dialerOutcome': a.outcome } : {}), 'rm.lastInteractionAt': new Date() } });
        if (a.remark) await upsertRemark(workspaceId, { rmRemarkId: null, rmLeadId: a.rmLeadId, phoneE164: a.phoneE164, text: a.remark, writtenBy: null, at: new Date() });
        n++;
      }
      return `${n} lead(s) marked called`;
    case 'remark-added':
      for (const r of records(body, ['remarks', 'remark'])) {
        const rem = normalizeRemark(r);
        if (rem) {
          await upsertRemark(workspaceId, rem);
          n++;
        }
      }
      return `${n} remark(s)`;
    case 'lead-transferred':
      for (const r of records(body, ['transfers', 'lead'])) {
        const t = normalizeTransfer(r);
        const { contact } = await leadContact(workspaceId, t, null);
        await RmTransfer.create({ workspaceId, contactId: contact?._id ?? null, rmLeadId: t.rmLeadId, fromName: t.from?.name ?? null, toName: t.to?.name ?? null, at: t.at });
        if (contact && t.to) await Contact.updateOne({ _id: contact._id, workspaceId }, { $set: { 'rm.assignedTo': t.to } });
        await upsertEmployee(workspaceId, t.to);
        n++;
      }
      return `${n} transfer(s)`;
    case 'followup-scheduled':
    case 'followup-changed':
      for (const r of records(body, ['followups', 'followup', 'follow_up'])) {
        await upsertFollowup(workspaceId, normalizeFollowup(r));
        n++;
      }
      return `${n} follow-up(s)`;
    case 'paid-client-added':
    case 'paid-client-edited':
      for (const r of records(body, ['paid_clients', 'paid_client', 'client'])) {
        const p = normalizePaidClient(r);
        if (p) {
          await upsertPaidClient(workspaceId, p, r);
          n++;
        }
      }
      return `${n} paid client(s)`;
    default:
      return 'ignored';
  }
}

/** Queue processor: one stored webhook delivery. */
export async function processRmEvent(data: { workspaceId: string; eventId: string }): Promise<void> {
  const workspaceId = new Types.ObjectId(data.workspaceId);
  const ev = await RmEvent.findOne({ _id: data.eventId, workspaceId });
  if (!ev || ev.status === 'processed') return;
  const integration = await RmIntegration.findOne({ workspaceId });
  if (!integration) return;
  try {
    const result = await applyEvent(integration, ev.event as RmEventName, ev.body);
    await RmEvent.updateOne({ _id: ev._id, workspaceId }, { $set: { status: result === 'ignored' ? 'ignored' : 'processed', result, processedAt: new Date(), error: null }, $inc: { attempts: 1 } });
  } catch (err) {
    logger.warn({ err, eventId: data.eventId }, 'RMDialer event failed');
    await RmEvent.updateOne({ _id: ev._id, workspaceId }, { $set: { status: 'failed', error: (err as Error).message.slice(0, 500) }, $inc: { attempts: 1 } });
    throw err;
  }
}

export { recordStatus };
