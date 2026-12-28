import { AppError } from '../../../lib/errors.js';
import { basicAuth, providerFetch, seconds } from './http.js';
import type { CallState, CallUpdate, CallingCredentials, CallingProvider } from './types.js';

/** Exotel "Connect two numbers": rings the caller first, then the customer, from the ExoPhone. */

const HOSTS: Record<string, string> = { in: 'https://api.in.exotel.com', sg: 'https://api.exotel.com' };
const base = (c: CallingCredentials) => `${HOSTS[c.region ?? 'in'] ?? HOSTS.in}/v1/Accounts/${encodeURIComponent(c.accountSid ?? '')}`;
const auth = (c: CallingCredentials) => basicAuth(c.apiKey ?? '', c.apiToken ?? '');

function fail(status: number, json: Record<string, unknown>): AppError {
  const message = (json.RestException as { Message?: string } | undefined)?.Message;
  if (status === 401 || status === 403) return new AppError(422, 'CALLING_KEYS_REJECTED', 'Exotel did not accept these keys. Check the API key, API token, account SID and region.');
  return new AppError(422, 'CALLING_PROVIDER_ERROR', message ? `Exotel: ${message.slice(0, 200)}` : `Exotel answered with an error (${status}).`);
}

const STATES: Record<string, CallState> = { queued: 'ringing', 'in-progress': 'in_progress', completed: 'completed', failed: 'failed', busy: 'busy', 'no-answer': 'no_answer' };

interface Leg {
  Status?: string | null;
  OnCallDuration?: number | string | null;
}

/** `completed` only says Exotel is done: the customer answered if both sides talked. */
function outcome(status: string, talk: number, legs: Leg[]): CallUpdate | null {
  const state = STATES[status.toLowerCase()];
  if (!state) return null;
  const agent = legs[0]?.Status?.toLowerCase();
  const customer = legs[1]?.Status?.toLowerCase();
  if (state === 'completed' && !talk) {
    const missed = STATES[customer ?? ''];
    return { state: missed && missed !== 'completed' && missed !== 'in_progress' ? missed : 'no_answer', talkSeconds: 0 };
  }
  if (state !== 'completed' && FINAL.has(state) && agent && agent !== 'completed' && !customer) return { state: 'agent_no_answer', talkSeconds: 0 };
  return { state, ...(state === 'completed' ? { talkSeconds: talk } : {}) };
}
const FINAL = new Set<CallState>(['failed', 'busy', 'no_answer']);

function legsOf(v: unknown): Leg[] {
  let list = v;
  if (typeof v === 'string') {
    try {
      list = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(list) ? list.map((l) => ((l as { Leg?: Leg }).Leg ?? l) as Leg) : [];
}

export const exotel: CallingProvider = {
  key: 'exotel',
  label: 'Exotel',
  fields: [
    { key: 'accountSid', label: 'Account SID', hint: 'Exotel dashboard → API settings', secret: false, required: true },
    { key: 'apiKey', label: 'API key', hint: 'Exotel dashboard → API settings', secret: true, required: true },
    { key: 'apiToken', label: 'API token', hint: 'Shown next to the API key', secret: true, required: true },
    { key: 'callerId', label: 'ExoPhone (caller ID)', hint: 'The number customers see', secret: false, required: true },
    { key: 'region', label: 'Region', hint: 'Shown in API settings as the subdomain', secret: false, required: true, options: [{ value: 'in', label: 'Mumbai (api.in.exotel.com)' }, { value: 'sg', label: 'Singapore (api.exotel.com)' }] },
  ],

  async test(c) {
    const r = await providerFetch('Exotel', `${base(c)}/Calls.json?PageSize=1`, { auth: auth(c) });
    if (r.status !== 200) throw fail(r.status, r.json);
    return { message: 'Exotel accepted the keys.' };
  },

  async startCall(c, input) {
    const r = await providerFetch('Exotel', `${base(c)}/Calls/connect.json`, {
      method: 'POST',
      auth: auth(c),
      form: {
        From: input.agentPhone,
        To: input.customerPhone,
        CallerId: c.callerId,
        CallType: 'trans',
        TimeOut: '40',
        Record: String(input.record),
        ...(input.record ? { RecordingChannels: 'dual' } : {}),
        // "This call is recorded" for the customer only, before both sides are joined.
        ...(input.record && input.announcementAudioUrl ? { StartPlaybackToNew: 'Callee', StartPlaybackValueNew: input.announcementAudioUrl } : {}),
        CustomField: input.reference,
        StatusCallback: input.callbackUrl('status'),
        'StatusCallbackEvents[0]': 'terminal',
        StatusCallbackContentType: 'application/json',
      },
    });
    const sid = (r.json.Call as { Sid?: string } | undefined)?.Sid;
    if (r.status >= 300 || !sid) throw fail(r.status, r.json);
    return { providerCallId: sid };
  },

  handleCallback(step, p) {
    if (step !== 'status') return { update: null };
    const update = outcome(String(p.Status ?? ''), seconds(p.ConversationDuration), legsOf(p.Legs));
    const url = typeof p.RecordingUrl === 'string' && p.RecordingUrl ? p.RecordingUrl : undefined;
    return { update: update && url ? { ...update, recordingUrl: url } : update };
  },

  async fetchCall(c, id) {
    const r = await providerFetch('Exotel', `${base(c)}/Calls/${encodeURIComponent(id)}.json?details=true`, { auth: auth(c) });
    const call = r.json.Call as { Status?: string; RecordingUrl?: string | null; Details?: { ConversationDuration?: number; Leg1Status?: string; Leg2Status?: string } } | undefined;
    if (r.status !== 200 || !call?.Status) return null;
    const d = call.Details;
    const update = outcome(call.Status, seconds(d?.ConversationDuration), [{ Status: d?.Leg1Status }, { Status: d?.Leg2Status }]);
    return update && call.RecordingUrl ? { ...update, recordingUrl: call.RecordingUrl } : update;
  },

  recordingRequest(c, raw): { url: string; headers: Record<string, string> } | null {
    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (url?.protocol !== 'https:') return null;
    if (url.hostname.endsWith('.exotel.com')) return { url: raw, headers: { Authorization: auth(c) } };
    // Signed storage links: the keys must not travel there.
    return url.hostname.endsWith('.amazonaws.com') ? { url: raw, headers: {} } : null;
  },
};
