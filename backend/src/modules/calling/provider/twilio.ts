import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../lib/errors.js';
import { basicAuth, providerFetch, seconds } from './http.js';
import type { CallState, CallUpdate, CallingCredentials, CallingProvider } from './types.js';

/** Twilio: rings the caller, then <Dial>s the customer once the caller picks up. */

const API = 'https://api.twilio.com';
const base = (c: CallingCredentials) => `${API}/2010-04-01/Accounts/${encodeURIComponent(c.accountSid ?? '')}`;
const auth = (c: CallingCredentials) => basicAuth(c.accountSid ?? '', c.authToken ?? '');
const esc = (s: string) => s.replace(/[<>&"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const xml = (inner: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

function fail(status: number, json: Record<string, unknown>): AppError {
  if (status === 401 || status === 403) return new AppError(422, 'CALLING_KEYS_REJECTED', 'Twilio did not accept these keys. Check the account SID and auth token.');
  return new AppError(422, 'CALLING_PROVIDER_ERROR', typeof json.message === 'string' ? `Twilio: ${json.message.slice(0, 200)}` : `Twilio answered with an error (${status}).`);
}

const STATES: Record<string, CallState> = { queued: 'ringing', initiated: 'ringing', ringing: 'ringing', 'in-progress': 'in_progress', completed: 'completed', busy: 'busy', 'no-answer': 'no_answer', canceled: 'no_answer', failed: 'failed' };

export const twilio: CallingProvider = {
  key: 'twilio',
  label: 'Twilio',
  fields: [
    { key: 'accountSid', label: 'Account SID', hint: 'Twilio Console → Account info. Starts with AC.', secret: false, required: true },
    { key: 'authToken', label: 'Auth token', hint: 'Shown under the account SID', secret: true, required: true },
    { key: 'callerId', label: 'Twilio number (caller ID)', hint: 'With country code, e.g. +14155550100', secret: false, required: true },
  ],

  async test(c) {
    const r = await providerFetch('Twilio', `${base(c)}.json`, { auth: auth(c) });
    if (r.status !== 200) throw fail(r.status, r.json);
    if (r.json.status && r.json.status !== 'active') throw new AppError(422, 'CALLING_ACCOUNT_INACTIVE', `This Twilio account is ${String(r.json.status)}.`);
    return { message: `Connected to ${String(r.json.friendly_name ?? 'Twilio')}.` };
  },

  async startCall(c, input) {
    const r = await providerFetch('Twilio', `${base(c)}/Calls.json`, {
      method: 'POST',
      auth: auth(c),
      form: { To: input.agentPhone, From: c.callerId, Url: input.callbackUrl('connect'), StatusCallback: input.callbackUrl('status'), StatusCallbackEvent: 'completed', Timeout: '40' },
    });
    if (r.status >= 300 || typeof r.json.sid !== 'string') throw fail(r.status, r.json);
    return { providerCallId: r.json.sid };
  },

  // X-Twilio-Signature: HMAC-SHA1 over the full URL followed by the sorted POST fields.
  verifyCallback(c, { url, signature, params }) {
    if (!signature) return false;
    const data = Object.keys(params).sort().reduce((s, k) => s + k + params[k], url);
    const expected = createHmac('sha1', c.authToken ?? '').update(data, 'utf8').digest();
    const given = Buffer.from(signature, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  },

  handleCallback(step, p, input) {
    switch (step) {
      case 'connect': {
        const record = input.record ? ` record="record-from-answer-dual" recordingStatusCallback="${esc(input.callbackUrl('recording'))}"` : '';
        const announce = input.record && input.announcementText ? ` url="${esc(input.callbackUrl('announce'))}"` : '';
        return {
          update: { state: 'in_progress' },
          xml: xml(`<Dial callerId="${esc(input.callerId)}" answerOnBridge="true" timeout="35" action="${esc(input.callbackUrl('dialed'))}"${record}><Number${announce}>${esc(input.customerPhone)}</Number></Dial>`),
        };
      }
      case 'announce':
        return { update: null, xml: xml(`<Say>${esc(input.announcementText ?? '')}</Say>`) };
      case 'dialed': {
        const state = STATES[String(p.DialCallStatus ?? '')] ?? 'failed';
        return { update: { state, talkSeconds: state === 'completed' ? seconds(p.DialCallDuration) : 0 }, xml: xml('<Hangup/>') };
      }
      case 'recording':
        if (p.RecordingStatus && p.RecordingStatus !== 'completed') return { update: null };
        return { update: typeof p.RecordingUrl === 'string' ? { recordingUrl: p.RecordingUrl, recordingSeconds: seconds(p.RecordingDuration) } : null };
      case 'status': {
        // The caller's own leg. The customer's result arrives with "dialed"; this only
        // matters when the caller never picked up, or hung up before that.
        const status = String(p.CallStatus ?? '');
        return { update: status === 'completed' ? { state: 'no_answer' } : STATES[status] ? { state: 'agent_no_answer' } : null };
      }
    }
  },

  async fetchCall(c, id) {
    const sid = encodeURIComponent(id);
    const parent = await providerFetch('Twilio', `${base(c)}/Calls/${sid}.json`, { auth: auth(c) });
    const state = STATES[String(parent.json.status ?? '')];
    if (parent.status !== 200 || !state) return null;
    if (state === 'ringing' || state === 'in_progress') return { state };
    if (state !== 'completed') return { state: 'agent_no_answer', talkSeconds: 0 };
    const [children, recordings] = await Promise.all([
      providerFetch('Twilio', `${base(c)}/Calls.json?ParentCallSid=${sid}`, { auth: auth(c) }),
      providerFetch('Twilio', `${base(c)}/Calls/${sid}/Recordings.json`, { auth: auth(c) }),
    ]);
    const child = (children.json.calls as { status?: string; duration?: string }[] | undefined)?.[0];
    const rec = (recordings.json.recordings as { sid?: string; duration?: string }[] | undefined)?.[0];
    const childState = STATES[child?.status ?? ''] ?? 'no_answer';
    const update: CallUpdate = { state: childState, talkSeconds: childState === 'completed' ? seconds(child?.duration) : 0 };
    if (rec?.sid) Object.assign(update, { recordingUrl: `${base(c)}/Recordings/${rec.sid}`, recordingSeconds: seconds(rec.duration) });
    return update;
  },

  recordingRequest(c, raw) {
    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (url?.origin !== API) return null;
    return { url: /\.(mp3|wav)$/.test(url.pathname) ? raw : `${raw}.mp3`, headers: { Authorization: auth(c) } };
  },
};
