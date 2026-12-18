import { createHash } from 'node:crypto';
import { normalizePhone } from '../contacts/contact.service.js';

/**
 * Turns RMDialer payloads (Outbound API rows and Post Data webhook bodies) into
 * plain records. RMDialer does not publish the webhook bodies, so every reader
 * accepts the field names of the Outbound API plus the common alternatives, and
 * the raw body is always kept next to the result.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function pick(r: Obj, ...keys: string[]): unknown {
  for (const k of keys) {
    const v = k.includes('.') ? k.split('.').reduce<unknown>((o, p) => (isObj(o) ? o[p] : undefined), r) : r[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function str(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (isObj(v)) return str(v.name ?? v.title ?? v.label ?? v.value ?? null);
  return null;
}

function num(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function bool(v: unknown): boolean | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).toLowerCase();
  if (['1', 'true', 'yes', 'y'].includes(s)) return true;
  if (['0', 'false', 'no', 'n'].includes(s)) return false;
  return null;
}

/** RMDialer times are India time; values without a zone are read as +05:30. */
export function rmDate(v: unknown): Date | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
  const s = String(v).trim();
  if (/^\d{10,13}$/.test(s)) return rmDate(Number(s));
  const plain = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(\.\d+)?$/.exec(s);
  const d = plain ? new Date(`${plain[1]}T${plain[2]!.length === 5 ? `${plain[2]}:00` : plain[2]}+05:30`) : /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00+05:30`) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function rmPhone(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  return normalizePhone(s, 'IN');
}

function person(v: unknown, idKey?: unknown, nameKey?: unknown): { id: string; name: string } | null {
  if (isObj(v)) {
    const id = str(v.id ?? v.user_id ?? v.employee_id);
    const name = str(v.name ?? v.full_name) ?? '';
    return id || name ? { id: id ?? `name:${name}`, name } : null;
  }
  const id = str(idKey);
  const name = str(nameKey) ?? (typeof v === 'string' ? v : '');
  if (!id && !name) return null;
  return { id: id ?? `name:${name}`, name };
}

/**
 * The records inside a webhook body: an array, `data` (array or object), or a
 * named list (`calls`, `call_logs`, `leads`...). Falls back to the body itself.
 */
export function records(body: unknown, hints: string[] = []): Obj[] {
  if (Array.isArray(body)) return body.filter(isObj);
  if (!isObj(body)) return [];
  const places = [body, isObj(body.data) ? (body.data as Obj) : null, isObj(body.payload) ? (body.payload as Obj) : null].filter(Boolean) as Obj[];
  for (const place of places) {
    for (const h of [...hints, 'data', 'records', 'items', 'rows']) {
      const v = place[h];
      if (Array.isArray(v) && v.some(isObj)) return v.filter(isObj);
      if (isObj(v) && place !== body.data && h !== 'data' && hints.includes(h)) return [v];
    }
  }
  if (isObj(body.data)) return [body.data as Obj];
  if (isObj(body.payload)) return [body.payload as Obj];
  return [body];
}

export interface NormalCall {
  rmCallId: string;
  phoneE164: string | null;
  rawNumber: string | null;
  contactName: string | null;
  callType: string;
  callAt: Date;
  durationSeconds: number;
  connected: boolean;
  spam: boolean;
  video: boolean;
  lostLead: boolean;
  missedLead: boolean;
  simSlot: string | null;
  location: string | null;
  employee: { id: string; name: string } | null;
  via: string | null;
  channel: string;
  lead: { id: string | null; name: string | null; status: string | null } | null;
  recordingUrl: string | null;
  syncedAt: Date | null;
}

const CALL_TYPE_ALIASES: Record<string, string> = {
  in: 'incoming',
  inbound: 'incoming',
  incoming: 'incoming',
  out: 'outgoing',
  outbound: 'outgoing',
  outgoing: 'outgoing',
  missed: 'missed',
  miss: 'missed',
  rejected: 'rejected',
  reject: 'rejected',
  declined: 'rejected',
  voicemail: 'voicemail',
  blocked: 'blocked',
  answered_elsewhere: 'answered_elsewhere',
  'answered elsewhere': 'answered_elsewhere',
};

export function callType(v: unknown): string {
  const s = (str(v) ?? 'outgoing').toLowerCase().replace(/[-\s]+/g, '_');
  return CALL_TYPE_ALIASES[s] ?? CALL_TYPE_ALIASES[s.replace(/_/g, ' ')] ?? s;
}

export function normalizeCall(r: Obj): NormalCall | null {
  const rawPhone = pick(r, 'phone_number', 'number', 'phone', 'mobile', 'raw_number', 'lead.phone_number');
  const callAt = rmDate(pick(r, 'call_at', 'call_time', 'called_at', 'start_time', 'date_time', 'timestamp', 'date', 'created_at'));
  if (!callAt || !rawPhone) return null;
  const type = callType(pick(r, 'call_type', 'type', 'direction'));
  const duration = num(pick(r, 'duration_seconds', 'duration', 'call_duration', 'talk_time')) ?? 0;
  const id = str(pick(r, 'id', 'call_id', 'call_log_id', 'log_id', 'uuid'));
  const phoneE164 = rmPhone(rawPhone);
  const lead = isObj(r.lead) ? r.lead : null;
  return {
    // Calls without an id (some webhook bodies) get a stable one from number + time + type.
    rmCallId: id ?? `h:${createHash('sha1').update(`${phoneE164 ?? str(rawPhone)}|${callAt.toISOString()}|${type}`).digest('hex').slice(0, 20)}`,
    phoneE164,
    rawNumber: str(pick(r, 'raw_number', 'number', 'phone_number')),
    contactName: str(pick(r, 'contact_name', 'name', 'caller_name')),
    callType: type,
    callAt,
    durationSeconds: Math.max(0, Math.round(duration)),
    connected: bool(r.connected) ?? (duration > 0 && !['missed', 'rejected', 'blocked'].includes(type)),
    spam: bool(r.spam) ?? false,
    video: bool(r.video) ?? false,
    lostLead: bool(pick(r, 'lost_lead')) ?? false,
    missedLead: bool(pick(r, 'missed_lead')) ?? false,
    simSlot: str(pick(r, 'sim_slot', 'sim', 'sim_id')),
    location: str(r.location),
    employee: person(pick(r, 'called_by', 'employee', 'user', 'agent'), pick(r, 'called_by_id', 'employee_id', 'user_id'), pick(r, 'called_by_name', 'employee_name', 'user_name')),
    via: str(pick(r, 'via', 'called_via')),
    channel: (str(pick(r, 'channel', 'call_channel')) ?? (bool(r.whatsapp) ? 'whatsapp' : 'sim')).toLowerCase(),
    lead: lead || pick(r, 'lead_id') ? { id: str(lead ? lead.id : r.lead_id), name: str(lead?.name), status: str(lead?.status ?? r.lead_status) } : null,
    recordingUrl: str(pick(r, 'recording_url', 'recording', 'recording_link')),
    syncedAt: rmDate(pick(r, 'synced_at', 'updated_at')),
  };
}

export interface NormalLead {
  rmLeadId: string | null;
  phoneE164: string | null;
  name: string | null;
  email: string | null;
  company: string | null;
  city: string | null;
  status: string | null;
  source: string | null;
  subSource: string | null;
  interest: string | null;
  products: string[] | null;
  budget: string | null;
  dealValue: number | null;
  expectedCloseDate: Date | null;
  note: string | null;
  assignedTo: { id: string; name: string } | null;
  branchId: string | null;
  dialerOutcome: string | null;
  called: boolean | null;
  remarkCount: number | null;
  latestRemark: string | null;
  nextFollowupAt: Date | null | undefined;
  lastInteractionAt: Date | null;
  customFields: Obj | null;
  rmCreatedAt: Date | null;
  rmUpdatedAt: Date | null;
}

function products(v: unknown): string[] | null {
  if (v === undefined || v === null || v === '') return null;
  if (Array.isArray(v)) return v.map((p) => str(p)).filter((p): p is string => !!p);
  return String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function normalizeLead(r: Obj): NormalLead {
  const lead = isObj(r.lead) && !pick(r, 'phone_number', 'phone') ? (r.lead as Obj) : r;
  const next = pick(lead, 'next_followup_at', 'next_follow_up_at', 'followup_at');
  return {
    rmLeadId: str(pick(lead, 'id', 'lead_id')),
    phoneE164: rmPhone(pick(lead, 'phone_number', 'phone', 'mobile', 'number')),
    name: str(pick(lead, 'name', 'lead_name', 'full_name')),
    email: str(lead.email),
    company: str(lead.company),
    city: str(lead.city),
    status: str(pick(lead, 'status', 'lead_status', 'status_name')),
    source: str(pick(lead, 'source', 'lead_source')),
    subSource: str(pick(lead, 'sub_source')),
    interest: str(pick(lead, 'interest', 'requirement')),
    products: products(lead.products),
    budget: str(lead.budget),
    dealValue: num(pick(lead, 'deal_value', 'amount')),
    expectedCloseDate: rmDate(pick(lead, 'expected_close_at', 'expected_close_date')),
    note: str(pick(lead, 'lead_note', 'note', 'notes')),
    assignedTo: person(pick(lead, 'assigned_to', 'assignee', 'employee'), pick(lead, 'assigned_to_id', 'employee_id'), pick(lead, 'assigned_to_name', 'employee_name')),
    branchId: str(pick(lead, 'branch.id', 'branch_id', 'branch')),
    dialerOutcome: str(pick(lead, 'dialer_outcome', 'outcome')),
    called: bool(lead.called),
    remarkCount: num(lead.remark_count),
    latestRemark: str(pick(lead, 'latest_remark', 'remark')),
    nextFollowupAt: next === undefined ? undefined : rmDate(next),
    lastInteractionAt: rmDate(lead.last_interaction_at),
    customFields: isObj(lead.custom_fields) ? (lead.custom_fields as Obj) : null,
    rmCreatedAt: rmDate(lead.created_at),
    rmUpdatedAt: rmDate(pick(lead, 'updated_at', 'modified_at')),
  };
}

export interface NormalFollowup {
  rmFollowupId: string | null;
  rmLeadId: string | null;
  phoneE164: string | null;
  leadName: string | null;
  note: string;
  scheduledAt: Date | null;
  done: boolean;
  completedAt: Date | null;
  createdBy: string | null;
}

export function normalizeFollowup(r: Obj): NormalFollowup {
  const lead = isObj(r.lead) ? (r.lead as Obj) : {};
  return {
    rmFollowupId: str(pick(r, 'id', 'followup_id', 'follow_up_id')),
    rmLeadId: str(pick(r, 'lead_id', 'lead.id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'lead.phone_number')),
    leadName: str(lead.name),
    note: str(pick(r, 'note', 'notes', 'remark')) ?? '',
    scheduledAt: rmDate(pick(r, 'scheduled_at', 'followup_at', 'due_at', 'date_time', 'date')),
    done: bool(pick(r, 'done', 'is_done', 'completed')) ?? (str(r.status)?.toLowerCase() === 'done'),
    completedAt: rmDate(r.completed_at),
    createdBy: str(pick(r, 'created_by', 'assigned_to')),
  };
}

export interface NormalRemark {
  rmRemarkId: string | null;
  rmLeadId: string | null;
  phoneE164: string | null;
  text: string;
  writtenBy: { id: string; name: string } | null;
  at: Date;
}

export function normalizeRemark(r: Obj): NormalRemark | null {
  const text = str(pick(r, 'remark', 'text', 'note', 'comment'));
  if (!text) return null;
  return {
    rmRemarkId: str(pick(r, 'id', 'remark_id')),
    rmLeadId: str(pick(r, 'lead_id', 'lead.id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'lead.phone_number')),
    text,
    writtenBy: person(pick(r, 'written_by', 'created_by', 'user'), pick(r, 'user_id'), pick(r, 'user_name')),
    at: rmDate(pick(r, 'created_at', 'at', 'date')) ?? new Date(),
  };
}

export interface NormalRecording {
  rmRecordingId: string;
  rmCallId: string | null;
  rmLeadId: string | null;
  phoneE164: string | null;
  recordingUrl: string | null;
  fileName: string | null;
  mimeType: string | null;
  durationSeconds: number;
  sizeBytes: number;
  recordedAt: Date | null;
  recordedBy: { id: string; name: string } | null;
  uploadedAt: Date | null;
}

export function normalizeRecording(r: Obj): NormalRecording | null {
  const url = str(pick(r, 'recording_url', 'url', 'file_url', 'recording'));
  const id = str(pick(r, 'id', 'recording_id')) ?? (url ? `u:${createHash('sha1').update(url).digest('hex').slice(0, 20)}` : null);
  if (!id) return null;
  return {
    rmRecordingId: id,
    rmCallId: str(pick(r, 'call_id', 'call_log_id', 'call.id')),
    rmLeadId: str(pick(r, 'lead_id', 'lead.id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'lead.phone_number')),
    recordingUrl: url,
    fileName: str(r.file_name),
    mimeType: str(r.mime_type),
    durationSeconds: Math.round(num(pick(r, 'duration_seconds', 'duration')) ?? 0),
    sizeBytes: num(r.size_bytes) ?? 0,
    recordedAt: rmDate(pick(r, 'recorded_at', 'call_at', 'created_at')),
    recordedBy: person(pick(r, 'recorded_by', 'user', 'employee'), undefined, undefined),
    uploadedAt: rmDate(r.uploaded_at),
  };
}

export interface NormalPaidClient {
  rmPaidClientId: string;
  rmLeadId: string | null;
  phoneE164: string | null;
  name: string | null;
  packageName: string | null;
  finalAmount: number;
  paidAmount: number;
  status: string | null;
  expiryDate: Date | null;
  addedBy: string | null;
}

export function normalizePaidClient(r: Obj): NormalPaidClient | null {
  const id = str(pick(r, 'id', 'paid_client_id', 'client_id'));
  if (!id) return null;
  return {
    rmPaidClientId: id,
    rmLeadId: str(pick(r, 'lead_id', 'lead.id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'mobile', 'lead.phone_number')),
    name: str(pick(r, 'name', 'client_name', 'lead.name')),
    packageName: str(pick(r, 'package', 'package_name', 'plan')),
    finalAmount: num(pick(r, 'final_amount', 'total_amount', 'amount')) ?? 0,
    paidAmount: num(pick(r, 'paid_amount', 'amount_paid', 'paid')) ?? 0,
    status: str(r.status),
    expiryDate: rmDate(pick(r, 'expiry_date', 'expires_at', 'renewal_date')),
    addedBy: str(pick(r, 'added_by', 'created_by')),
  };
}

export interface NormalTransfer {
  rmLeadId: string | null;
  phoneE164: string | null;
  from: { id: string; name: string } | null;
  to: { id: string; name: string } | null;
  at: Date;
}

export function normalizeTransfer(r: Obj): NormalTransfer {
  return {
    rmLeadId: str(pick(r, 'lead_id', 'lead.id', 'id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'lead.phone_number')),
    from: person(pick(r, 'from_user', 'from', 'transferred_from'), pick(r, 'from_user_id'), pick(r, 'from_user_name')),
    to: person(pick(r, 'to_user', 'to', 'transferred_to', 'assigned_to'), pick(r, 'to_user_id'), pick(r, 'to_user_name')),
    at: rmDate(pick(r, 'at', 'created_at', 'transferred_at')) ?? new Date(),
  };
}

/** "Assigned lead called": the employee marked an assigned lead called / not answered. */
export function normalizeAssignedCall(r: Obj): { rmLeadId: string | null; phoneE164: string | null; outcome: string | null; remark: string | null } {
  return {
    rmLeadId: str(pick(r, 'lead_id', 'lead.id', 'id')),
    phoneE164: rmPhone(pick(r, 'phone_number', 'phone', 'lead.phone_number')),
    outcome: str(pick(r, 'status', 'outcome', 'dialer_outcome')),
    remark: str(pick(r, 'remark', 'note')),
  };
}
